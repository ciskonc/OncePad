// ============================================================================
// platform/electron/export/print.ts —— M6 PDF 打印编排（方案 v1 §7.1–§7.4）
//
// 隐藏窗口离线渲染：
//   - 独立内存态 session（固定分区 oncepad-export，非 persist）；
//   - webRequest.onBeforeRequest 模块级一次性注册（同一 session 只注册一次，
//     A-P2-7）：http:// / https:// 一律 cancel:true（零出站），只计数并经
//     log('[export] blocked-remote n=<n>') 记录（不记 URL）；file: 等放行；
//   - 窗口 show:false + sandbox:true + contextIsolation:true +
//     nodeIntegration:false + webviewTag:false，session 指定，无 preload；
//   - 文档写 app temp 下一次性目录 index.html → loadFile（其 resolve 语义
//     等价 did-finish-load）→ executeJavaScript 等字体与图片就绪 →
//     printToPDF；
//   - 选项映射（§7.2）：printBackground:true、preferCSSPageSize:true、
//     generateDocumentOutline/generateTaggedPDF = pdf.outline、
//     displayHeaderFooter = pdf.headerFooter（开时模板取
//     buildHeaderFooterTemplates）；**不传** pageSize / landscape / margins
//     —— 纸张与方向由 @page + preferCSSPageSize 控制；
//   - 整体超时（默认 60000ms）→ E_EXPORT_PRINT_TIMEOUT；printToPDF 等失败 →
//     E_EXPORT_PRINT_FAILED；任何路径 try/finally 关窗 + 删除临时目录。
//
// electron 对象全经依赖注入（模块仅 import type），单测无需加载 electron。
// 说明：core/kernel/ports/print.ts 的 PrintPort 假设「对当前窗口打印」，与
// 本隐藏窗口方案不匹配（已登记 lead），本模块提供 renderPdf 单方法端口。
// ============================================================================

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildHeaderFooterTemplates } from '../../../core/export/document'
import { ExportError } from '../../../core/export/images'
import type { PdfTargetOptions } from '../../../core/export/types'
import type { BrowserWindow as ElectronBrowserWindow, Session, WebContents } from 'electron'

/** printToPDF 原生选项类型（自 WebContents 方法签名派生，不引运行时） */
type NativePrintToPdfOptions = Parameters<WebContents['printToPDF']>[0]

export interface PrintPortDeps {
  BrowserWindow: typeof ElectronBrowserWindow
  session: typeof import('electron').session
  app: { getPath(name: string): string }
  log: (line: string) => void
  randomId: () => string
  /** 整体超时（load + 就绪 + 打印；默认 60000ms，§7.3） */
  timeoutMs?: number
}

export interface RenderPdfInput {
  html: string
  /** 文档标题（页眉 <title> 占位由 Chromium 从文档 <title> 自动填充） */
  title: string
  pdf: PdfTargetOptions
}

export interface ExportPrintPort {
  renderPdf(input: RenderPdfInput): Promise<Uint8Array>
}

const EXPORT_PARTITION = 'oncepad-export'
const DEFAULT_TIMEOUT_MS = 60_000
const EXPORT_TEMP_PREFIX = 'oncepad-export-'

/** 提取 Node fs 错误的 errno.code（非 string 归一 UNKNOWN；只记码，不记路径） */
function fsErrno(e: unknown): string {
  const code = (e as { code?: unknown }).code
  return typeof code === 'string' ? code : 'UNKNOWN'
}

/** 页面就绪脚本（§7.3 原文；executeJavaScript 不受页面 meta CSP 限制）：
 *  等待字体加载完成与全部图片 complete。仅在页面上下文执行。 */
const READY_SCRIPT =
  'Promise.all([document.fonts.ready, ' +
  '...[...document.images].map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r }))' +
  ']).then(() => true)'

/** PdfTargetOptions → printToPDF 选项映射（§7.2；不传 pageSize/landscape/margins） */
function mapPrintOptions(pdf: PdfTargetOptions): NativePrintToPdfOptions {
  const options: NativePrintToPdfOptions = {
    printBackground: true,
    preferCSSPageSize: true,
    generateDocumentOutline: pdf.outline,
    generateTaggedPDF: pdf.outline,
    displayHeaderFooter: pdf.headerFooter,
  }
  if (pdf.headerFooter) {
    const templates = buildHeaderFooterTemplates(pdf)
    options.headerTemplate = templates.headerTemplate
    options.footerTemplate = templates.footerTemplate
  }
  return options
}

/** 创建 PDF 打印端口（隐藏窗口离线渲染；main 接线注入 electron 对象） */
export function createPrintPort(deps: PrintPortDeps): ExportPrintPort {
  // ★ A-P2-5（M7 D-M7-16）：拦截注册去重与拦截计数均为 createPrintPort 实例级
  //   （原为模块级：多端口实例共享计数、且拦截器固化创建时的 deps.log）。
  //   拦截器回调每次读当前 deps.log，不缓存引用。
  const interceptedSessions = new WeakSet<object>()
  let blockedRemoteCount = 0

  /** 实例内一次性注册远程请求拦截：http/https 全 cancel（零出站），其余放行 */
  const ensureRemoteInterceptor = (ses: Session): void => {
    if (interceptedSessions.has(ses as object)) return
    interceptedSessions.add(ses as object)
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (details.url.startsWith('http://') || details.url.startsWith('https://')) {
        blockedRemoteCount += 1
        deps.log(`[export] blocked-remote n=${blockedRemoteCount}`)
        callback({ cancel: true })
        return
      }
      callback({ cancel: false })
    })
  }

  return {
    async renderPdf(input: RenderPdfInput): Promise<Uint8Array> {
      const ses = deps.session.fromPartition(EXPORT_PARTITION)
      ensureRemoteInterceptor(ses)
      const dir = join(deps.app.getPath('temp'), `${EXPORT_TEMP_PREFIX}${deps.randomId()}`)
      let win: ElectronBrowserWindow | null = null
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        // 临时目录阶段（建目录 + 写文档）单独分诊：安全软件按进程拦截
        // OncePad.exe 写 %TEMP% 时 mkdir 抛 EPERM，此前被统一映射为
        // PRINT_FAILED，用户只看到「打印失败，请重试」而无从诊断。现单列
        // TEMPDIR 码并记 errno（不记路径）；printToPDF / loadFile 失败仍为
        // PRINT_FAILED，超时 / 不支持态不变。
        const htmlPath = join(dir, 'index.html')
        try {
          await mkdir(dir, { recursive: true })
          await writeFile(htmlPath, Buffer.from(input.html, 'utf8'))
        } catch (e) {
          deps.log(`[export] tempdir-fail reason=tempdir code=${fsErrno(e)}`)
          throw new ExportError('E_EXPORT_PRINT_TEMPDIR')
        }
        const w = new deps.BrowserWindow({
          show: false,
          webPreferences: {
            session: ses,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
          },
        })
        win = w
        const work = (async (): Promise<Uint8Array> => {
          await w.loadFile(htmlPath) // resolve 语义等价 did-finish-load（§7.3 步骤 1）
          await w.webContents.executeJavaScript(READY_SCRIPT) // 步骤 2：字体 + 图片就绪
          // B-P2-7（终审 R2）：printToPDF 不可用（嵌入式运行时裁剪等）是明确
          // 的不支持态，单列错误码，不再落到 PRINT_FAILED。
          if (typeof w.webContents.printToPDF !== 'function') {
            throw new ExportError('E_EXPORT_PRINT_UNSUPPORTED')
          }
          const buf = await w.webContents.printToPDF(mapPrintOptions(input.pdf)) // 步骤 3
          return new Uint8Array(buf)
        })()
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new ExportError('E_EXPORT_PRINT_TIMEOUT')),
            deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          )
        })
        return await Promise.race([work, timeout])
      } catch (e) {
        if (e instanceof ExportError) throw e
        throw new ExportError('E_EXPORT_PRINT_FAILED')
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        try {
          win?.destroy()
        } catch {
          // 窗口已销毁：忽略
        }
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    },
  }
}
