// ============================================================================
// platform/electron/export/write-html.ts —— M6 HTML 两形态落盘
// （方案 v1 §6.3 / A-P2-6）
//
// 单文件：<base>.html 经 .tmp-<rand> → rename 原子写。
// 文件夹包：<base>_files/ 不存在则创建、存在则复用（不做整目录 rename，
// Windows 下 rename 到非空目录会失败）；每张图 tmp → rename（同名直接覆盖，
// 内容同哈希等价）；不删除目录内其它文件；HTML 主文件最后原子写；任一步
// 失败即时清理本次 .tmp 并中止，已落地的哈希图片保留（下次复用）。
// 文件夹包整体非原子：以 HTML 主文件是否写成为成败标志。
//
// sanitizeBaseName：去路径分隔符 / 控制字符 / Windows 非法字符，Windows 保留
// 名加后缀，去尾随点与空格，限长 120，空 → 'export'。
//
// fs 操作经可选 deps 注入（默认 node:fs/promises + node:crypto 随机 token），
// 测试可注入失败与调用记录；electron 零依赖。
// ============================================================================

import { randomBytes } from 'node:crypto'
import { mkdir as fsMkdir, rename as fsRename, rm as fsRm, writeFile as fsWriteFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ExportError } from '../../../core/export/images'

const MAX_BASE_LENGTH = 120
const FALLBACK_BASE_NAME = 'export'
const RESERVED_SUFFIX = '_export'

/** Windows 保留设备名（大小写无关；去扩展名后的裸名命中即加后缀） */
const RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

/** 路径分隔符 / 控制字符 / Windows 非法字符（一次移除） */
const UNSAFE_BASE_CHARS = /[\\/\x00-\x1f\x7f<>:"|?*]/g
const TRAILING_DOTS_SPACES = /[. ]+$/g

/**
 * 保存对话框文件名的裸名 sanitize（§6.3）：
 * 移除路径分隔符 / 控制字符 / 非法字符 → 截断 120 → 去尾随点与空格 →
 * Windows 保留名加后缀 → 空回退 'export'。
 */
export function sanitizeBaseName(name: string): string {
  let base = String(name).replace(UNSAFE_BASE_CHARS, '')
  if (base.length > MAX_BASE_LENGTH) base = base.slice(0, MAX_BASE_LENGTH)
  base = base.replace(TRAILING_DOTS_SPACES, '')
  if (RESERVED_NAMES.has(base.toUpperCase())) base = `${base}${RESERVED_SUFFIX}`
  if (base === '') base = FALLBACK_BASE_NAME
  return base
}

/** 落盘文件名安全断言（图片文件名来自 assignBundleNames / hash8 注入；防路径逃逸） */
function assertSafeFileName(name: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || name.includes('..')) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'unsafe file name')
  }
}

/** fs 依赖注入面（默认绑 node:fs/promises；测试注入失败与调用记录） */
export interface WriteHtmlDeps {
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  mkdir: (path: string, opts: { recursive: true }) => Promise<string | undefined>
  rm: (path: string, opts: { force?: boolean; recursive?: boolean }) => Promise<void>
  randomToken: () => string
}

const defaultDeps: WriteHtmlDeps = {
  writeFile: (p, b) => fsWriteFile(p, b),
  rename: (from, to) => fsRename(from, to),
  mkdir: (p, o) => fsMkdir(p, o),
  rm: (p, o) => fsRm(p, o),
  randomToken: () => randomBytes(6).toString('hex'),
}

/** 同目录原子写：.tmp-<token> → rename；失败清理 tmp 后原样抛出 */
async function atomicWrite(
  deps: WriteHtmlDeps,
  dir: string,
  fileName: string,
  bytes: Uint8Array,
): Promise<void> {
  const tmp = join(dir, `.tmp-${deps.randomToken()}`)
  try {
    await deps.writeFile(tmp, bytes)
    await deps.rename(tmp, join(dir, fileName))
  } catch (e) {
    await deps.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

export interface WriteSingleHtmlOptions {
  dir: string
  baseName: string
  html: string
  deps?: WriteHtmlDeps
}

/** 单文件形态：写 <dir>/<base>.html（原子）；返回写入的文件名 */
export async function writeSingleHtml(opts: WriteSingleHtmlOptions): Promise<{ fileName: string }> {
  const deps = opts.deps ?? defaultDeps
  const fileName = `${sanitizeBaseName(opts.baseName)}.html`
  await atomicWrite(deps, opts.dir, fileName, Buffer.from(opts.html, 'utf8'))
  return { fileName }
}

export interface WriteBundleOptions {
  dir: string
  baseName: string
  html: string
  files: Array<{ name: string; bytes: Uint8Array }>
  deps?: WriteHtmlDeps
}

/**
 * 文件夹包形态（§6.3 / A-P2-6）：<_files>/ 复用或创建 → 图片逐张 tmp→rename
 * （同名覆盖；同名单次落盘）→ HTML 主文件最后原子写。返回 HTML 主文件名。
 */
export async function writeBundle(opts: WriteBundleOptions): Promise<{ fileName: string }> {
  const deps = opts.deps ?? defaultDeps
  const base = sanitizeBaseName(opts.baseName)
  const fileName = `${base}.html`
  const filesDir = join(opts.dir, `${base}_files`)
  await deps.mkdir(filesDir, { recursive: true })
  const written = new Set<string>()
  for (const file of opts.files) {
    if (written.has(file.name)) continue
    assertSafeFileName(file.name)
    const tmp = join(filesDir, `.tmp-${deps.randomToken()}`)
    try {
      await deps.writeFile(tmp, file.bytes)
      await deps.rename(tmp, join(filesDir, file.name))
    } catch (e) {
      await deps.rm(tmp, { force: true }).catch(() => undefined)
      throw e
    }
    written.add(file.name)
  }
  await atomicWrite(deps, opts.dir, fileName, Buffer.from(opts.html, 'utf8'))
  return { fileName }
}

/** 保存对话框 defaultPath：目录 + sanitize(suggestedName) + 固定扩展名 */
export function defaultPathFor(dir: string, suggestedName: string, ext: string): string {
  return join(dir, `${sanitizeBaseName(suggestedName)}.${ext}`)
}
