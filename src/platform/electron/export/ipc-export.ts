// ============================================================================
// platform/electron/export/ipc-export.ts —— M6 导出 IPC（方案 v1 §4.4；恰 1 个 invoke）
//
// 通道 EXPORT_CHANNELS.run（export:run）：
//   鉴权（属主窗口 + 主帧；不可信 → E_EXPORT_FORBIDDEN_SENDER 且零写盘零打印）
//   → checkRequestShape（BAD_REQUEST / IMG_ALIAS / TOO_LARGE，错误码直透）
//   → busy 单飞（E_EXPORT_BUSY；同一时刻仅允许一个任务，D-M6-11）
//   → runExport 分派三形态。
//
// runExport 为纯编排：对话框 / 落盘 / 打印 / 日志 / 时间 / 路径全部注入。
//   html-single：resolve(data:) → buildExportDocument → 对话框 → writeSingleHtml；
//   html-bundle：resolve(bundle) → build → 对话框 → writeBundle；
//   pdf：resolve(data:) → build → **先** renderPdf **再**对话框（§7.4）→ 原子写。
//   对话框取消 → { ok:true, canceled:true } 零写盘；扩展名固定追加（§6.3）。
//
// 日志白名单：每条路径恰一行
//   [export] fmt=<kind> mode=<mode> bytes=<n> imgs=<n> diag=<n> ms=<ms> code=<code|ok>
// 字段值经白名单 / 正则过滤；**绝不**记录标题、路径、正文、alt、别名、URL。
// 不可信 sender 仅记 channel 常量（同 syntax-log 范式）。
// ============================================================================

import { createHash } from 'node:crypto'
import { buildExportDocument, buildPrintPageCss } from '../../../core/export/document'
import { BUNDLE_FILES_PLACEHOLDER, ExportError } from '../../../core/export/images'
import { checkIntentBytes, checkRequestShape, MAX_EXPORT_CHARS, utf8ByteLength } from '../../../core/export/limits'
import { EXPORT_CHANNELS } from '../../../core/export/port'
import type { ExportIntent, ExportRequest, ExportResult, ExportTargetKind, PdfTargetOptions } from '../../../core/export/types'
import type { ResolvedExportImages } from './resolve-images'
import { defaultPathFor, sanitizeBaseName } from './write-html'

/** 结构化 event 子集（IpcMainInvokeEvent） */
export interface ExportIpcEvent {
  sender: unknown
  senderFrame: unknown
}

export interface ExportSaveDialogPort {
  showSaveDialog: (owner: unknown, opts: unknown) => Promise<{ canceled: boolean; filePath?: string }>
}

/** 图片解析依赖（registerExportIpc 绑定 node:crypto 实现） */
export interface ExportResolveImagesDeps {
  encodeBase64: (bytes: Uint8Array) => string
  hash8: (bytes: Uint8Array) => string
}

/** 底层图片解析（三参：依赖显式传入） */
export type ExportResolveImagesFn = (
  intent: ExportIntent,
  deps: ExportResolveImagesDeps,
  target: { kind: ExportTargetKind; bundleBaseName?: string },
) => Promise<ResolvedExportImages> | ResolvedExportImages

/** 已绑定依赖的图片解析（runExport 消费） */
export type BoundResolveImagesFn = (
  intent: ExportIntent,
  target: { kind: ExportTargetKind; bundleBaseName?: string },
) => Promise<ResolvedExportImages> | ResolvedExportImages

/** runExport 的注入环境（纯编排：全部副作用经此进入） */
export interface ExportIpcEnv {
  dialog: ExportSaveDialogPort
  /** event 的属主窗口（dialog owner；main 传 BrowserWindow.fromWebContents） */
  ownerWindow: (event: ExportIpcEvent) => unknown | null
  /** 保存对话框默认目录（main 传 app.getPath('downloads') 等） */
  defaultDir: () => string
  /** 图片解析（encodeBase64 / hash8 由本模块绑定 node:crypto 后传入） */
  resolveImages: ExportResolveImagesFn
  writeSingleHtml: (opts: { dir: string; baseName: string; html: string }) => Promise<{ fileName: string }>
  writeBundle: (opts: {
    dir: string
    baseName: string
    html: string
    files: Array<{ name: string; bytes: Uint8Array }>
  }) => Promise<{ fileName: string }>
  renderPdf: (input: { html: string; title: string; pdf: PdfTargetOptions }) => Promise<Uint8Array>
  log: (line: string) => void
  now: () => number
  pathJoin: (...parts: string[]) => string
  pathDirname: (p: string) => string
  pathBasename: (p: string) => string
  fsWriteFileAtomic: (filePath: string, bytes: Uint8Array) => Promise<void>
}

/** runExport 消费的环境：resolveImages 已绑定依赖 */
export type BoundExportIpcEnv = Omit<ExportIpcEnv, 'resolveImages'> & {
  resolveImages: BoundResolveImagesFn
}

const HTML_FILTERS = [{ name: 'HTML', extensions: ['html'] }]
const PDF_FILTERS = [{ name: 'PDF', extensions: ['pdf'] }]

function safeKind(v: unknown): string {
  return v === 'html-single' || v === 'html-bundle' || v === 'pdf' ? v : 'invalid'
}

function safeMode(v: unknown): string {
  return v === 'theme' || v === 'print' ? v : '-'
}

function safeInt(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
}

function safeCode(code: string): string {
  return code === 'ok' || /^[A-Z_0-9]+$/.test(code) ? code : 'E_EXPORT_IO'
}

/** 白名单日志行（§4.4；字段值全部经过滤，无自由文本） */
function exportLogLine(
  kind: unknown,
  mode: unknown,
  images: unknown,
  diagrams: unknown,
  bytes: number,
  elapsedMs: number,
  code: string,
): string {
  return (
    `[export] fmt=${safeKind(kind)} mode=${safeMode(mode)} bytes=${safeInt(bytes)}` +
    ` imgs=${safeInt(images)} diag=${safeInt(diagrams)} ms=${safeInt(elapsedMs)} code=${safeCode(code)}`
  )
}

/** PdfTargetOptions 形状校验（checkRequestShape 不覆盖 pdf 选项，主进程补验） */
function isPdfTargetOptions(v: unknown): v is PdfTargetOptions {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const p = v as Record<string, unknown>
  if (p.paper !== 'A4' && p.paper !== 'Letter' && p.paper !== 'Legal') return false
  return (
    typeof p.landscape === 'boolean' &&
    typeof p.headerFooter === 'boolean' &&
    typeof p.outline === 'boolean'
  )
}

/** 用户改名后可能残留错误扩展名：固定追加正确扩展名前先剥离（§6.3） */
function stripKnownExt(name: string): string {
  return name.replace(/\.(html|pdf)$/i, '')
}

function baseFileName(base: string, ext: string): string {
  return `${base}.${ext}`
}

/**
 * D2（L2，2026-12-22）：resolve-images 的 bundle 分支以唯一占位前缀写引用
 * （保存对话框之前拿不到用户最终文件名）；本函数在拿到保存路径、确定实际
 * baseName 后整体替换为 `<实际 base>_files/`。改名与不改名走同一路径。
 * 防御：有图片清单时占位必须至少出现一次（引用链完整性，断为 IMG_ALIAS）；
 * 替换后零占位残留（占位出现在正文文本中也会被替换，不影响正确性）。
 */
export function applyBundleFilesPrefix(html: string, base: string): string {
  const occurrences = html.split(BUNDLE_FILES_PLACEHOLDER).length - 1
  let replaced = html
  if (occurrences > 0) replaced = html.split(BUNDLE_FILES_PLACEHOLDER).join(`${base}_files/`)
  if (replaced.includes(BUNDLE_FILES_PLACEHOLDER)) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'bundle placeholder residue')
  }
  return replaced
}

/**
 * 导出编排（§4.4 分派）。req 运行时来自 IPC（可能脏），内部先 checkRequestShape
 * 防御再分派；任何失败返回错误码，绝不向渲染层抛原始异常 / 路径。
 */
export async function runExport(
  req: ExportRequest,
  env: BoundExportIpcEnv,
  event: ExportIpcEvent,
): Promise<ExportResult> {
  const started = env.now()
  let bytes = 0

  function logLine(kind: unknown, mode: unknown, images: unknown, diagrams: unknown, code: string): void {
    env.log(exportLogLine(kind, mode, images, diagrams, bytes, env.now() - started, code))
  }

  // ---- 形状校验（主进程再次校验，不信任渲染层，§9）----
  const shape = checkRequestShape(req)
  if (shape !== null) {
    const raw = req as { target?: { kind?: unknown }; intent?: { style?: { mode?: unknown } } } | null
    logLine(raw?.target?.kind, raw?.intent?.style?.mode, 0, 0, shape)
    return { ok: false, code: shape }
  }
  const target = req.target
  const intent = req.intent
  if (target.kind === 'pdf' && !isPdfTargetOptions(target.pdf)) {
    logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'E_EXPORT_BAD_REQUEST')
    return { ok: false, code: 'E_EXPORT_BAD_REQUEST' }
  }
  // ---- 意图字节上限（§9：全部上限主进程再次校验；D-M6-13）----
  // 上界近似：bodyHtml / css / pageCss / 图片字节为意图负载大头；cssVars 与
  // 骨架常量量级远小于 200MB 上限，不计入。零副作用拒绝（在 resolve 之前）。
  const intentApproxBytes =
    utf8ByteLength(intent.bodyHtml) +
    utf8ByteLength(intent.style.css) +
    utf8ByteLength(intent.style.pageCss) +
    intent.images.reduce((n, img) => n + img.bytes.byteLength, 0)
  const intentTooLarge = checkIntentBytes(intentApproxBytes)
  if (intentTooLarge !== null) {
    logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, intentTooLarge)
    return { ok: false, code: intentTooLarge }
  }
  // A-P2-1（终审 R1）：字符数硬上限主进程复验（渲染层 estimate 已拒，此处
  // 不信任渲染层同一常量复验）；零副作用拒绝，在 resolve 之前。
  if (intent.stats.chars > MAX_EXPORT_CHARS) {
    logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'E_EXPORT_BAD_REQUEST')
    return { ok: false, code: 'E_EXPORT_BAD_REQUEST' }
  }
  // B-P2-1（终审 R2）：pageCss 不信任渲染层 —— 由已通过 isPdfTargetOptions
  // 校验的 target.pdf 在主进程重建（非 PDF 形态置空串）；渲染层注入的任意
  // pageCss 片段在此整体失效，嵌入点只接受 buildPrintPageCss 产物。
  const safePageCss =
    target.kind === 'pdf' && isPdfTargetOptions(target.pdf) ? buildPrintPageCss(target.pdf) : ''
  const safeIntent: ExportIntent = { ...intent, style: { ...intent.style, pageCss: safePageCss } }

  try {
    // ---- 图片落地决策与替换（超单文件上限 / 别名缺失在此拒绝）----
    const resolved = await env.resolveImages(safeIntent, {
      kind: target.kind,
      bundleBaseName: target.kind === 'html-bundle' ? sanitizeBaseName(req.suggestedName) : undefined,
    })
    // 骨架组装：正文已零别名，清单清空仅保留骨架层零残留断言（§6.1）
    const doc = buildExportDocument({ ...safeIntent, bodyHtml: resolved.html, images: [] }, () => '')
    bytes = doc.bytes

    const owner = env.ownerWindow(event)
    const defaultPath = defaultPathFor(env.defaultDir(), req.suggestedName, target.kind === 'pdf' ? 'pdf' : 'html')

    if (target.kind === 'pdf') {
      // §7.4：先 renderPdf（失败/超时在对话框之前发生）再保存对话框
      const pdf = target.pdf as PdfTargetOptions
      const pdfBytes = await env.renderPdf({ html: doc.html, title: intent.title, pdf })
      bytes = pdfBytes.length
      const save = await env.dialog.showSaveDialog(owner, { defaultPath, filters: PDF_FILTERS })
      if (save.canceled || !save.filePath) {
        logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'ok')
        return { ok: true, canceled: true }
      }
      const dir = env.pathDirname(save.filePath)
      const base = sanitizeBaseName(stripKnownExt(env.pathBasename(save.filePath)))
      await env.fsWriteFileAtomic(env.pathJoin(dir, baseFileName(base, 'pdf')), pdfBytes)
      logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'ok')
      return {
        ok: true,
        canceled: false,
        fileName: baseFileName(base, 'pdf'),
        warnings: resolved.warnings,
      }
    }

    // ---- html 两形态：先对话框（取消零写盘）再落盘 ----
    const save = await env.dialog.showSaveDialog(owner, { defaultPath, filters: HTML_FILTERS })
    if (save.canceled || !save.filePath) {
      logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'ok')
      return { ok: true, canceled: true }
    }
    const dir = env.pathDirname(save.filePath)
    const base = sanitizeBaseName(stripKnownExt(env.pathBasename(save.filePath)))
    if (target.kind === 'html-bundle') {
      // D2：占位 → 实际 <base>_files/（在对话框确认之后、落盘之前）。
      if (resolved.files.length > 0 && !doc.html.includes(BUNDLE_FILES_PLACEHOLDER)) {
        throw new ExportError('E_EXPORT_IMG_ALIAS')
      }
      const written = await env.writeBundle({
        dir,
        baseName: base,
        html: applyBundleFilesPrefix(doc.html, base),
        files: resolved.files,
      })
      logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'ok')
      return {
        ok: true,
        canceled: false,
        fileName: written.fileName,
        warnings: resolved.warnings,
      }
    }
    const written = await env.writeSingleHtml({ dir, baseName: base, html: doc.html })
    logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, 'ok')
    return {
      ok: true,
      canceled: false,
      fileName: written.fileName,
      warnings: resolved.warnings,
    }
  } catch (e) {
    const code = e instanceof ExportError ? e.code : 'E_EXPORT_IO'
    logLine(target.kind, intent.style.mode, intent.images.length, intent.stats.diagrams, code)
    return { ok: false, code }
  }
}

export interface RegisterExportIpcOptions extends ExportIpcEnv {
  /** invoke 注册（main 传 (ch, h) => ipcMain.handle(ch, h)） */
  registerIpc: (channel: string, handler: (event: ExportIpcEvent, ...args: unknown[]) => unknown) => void
  /** sender 鉴权（main 闭包捕获 windows + BrowserWindow.fromWebContents） */
  isTrustedSender: (event: ExportIpcEvent) => boolean
}

/**
 * 注册导出 IPC：恰 1 个 invoke（通道 EXPORT_CHANNELS.run）。绑定 node:crypto
 * 的 base64 / sha1-8；busy 为注册闭包内的单飞标志。
 */
export function registerExportIpc(options: RegisterExportIpcOptions): void {
  const { registerIpc, isTrustedSender, ...env } = options
  const encodeBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
  const hash8 = (bytes: Uint8Array): string =>
    createHash('sha1').update(bytes).digest('hex').slice(0, 8)
  const resolveImages: BoundResolveImagesFn = (
    intent: ExportIntent,
    target: { kind: ExportTargetKind; bundleBaseName?: string },
  ) => env.resolveImages(intent, { encodeBase64, hash8 }, target)
  const boundEnv: BoundExportIpcEnv = { ...env, resolveImages }

  let busy = false
  registerIpc(EXPORT_CHANNELS.run, async (event, req) => {
    if (!isTrustedSender(event)) {
      env.log(`[export] kind=sender-rejected channel=${EXPORT_CHANNELS.run}`)
      return { ok: false, code: 'E_EXPORT_FORBIDDEN_SENDER' }
    }
    // 形状校验先行（busy 行需可信字段；校验为纯函数幂等，runExport 内再防御一遍）
    const shape = checkRequestShape(req)
    if (shape !== null) {
      return runExport(req as ExportRequest, boundEnv, event)
    }
    if (busy) {
      const r = req as ExportRequest
      env.log(
        exportLogLine(
          r.target.kind,
          r.intent.style.mode,
          r.intent.images.length,
          r.intent.stats.diagrams,
          0,
          0,
          'E_EXPORT_BUSY',
        ),
      )
      return { ok: false, code: 'E_EXPORT_BUSY' }
    }
    busy = true
    try {
      return await runExport(req as ExportRequest, boundEnv, event)
    } finally {
      busy = false
    }
  })
}
