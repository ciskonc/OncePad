// ============================================================================
// platform/electron/protocol/img-uri.ts —— oncepad-img:// URI 解析（纯函数）
//
// M3-a（设计书 §9.1 / 方案 §1.1）：`oncepad-img://` 是图片渲染的特权协议。
// 文档内三种写法（方案 §1.1 契约表）：
//   - 内部便签图片：oncepad-img://note/<noteId>/<fileName>（原样）
//   - 外部文件图片：渲染层把相对/绝对路径解析成绝对路径后
//     oncepad-img://doc/<encodeURIComponent(绝对路径)>（本 handler 无状态，
//     不做 base 解析；相对路径已由渲染层 resolveImageSrc 处理）
//   - 远程图片：http(s)://（不走本协议）
//
// 本模块是**纯函数**（不 import node:*/electron），handler 与单测共用：
//   parseImgUri(url) → { kind:'note', noteId, fileName }
//                     | { kind:'doc',  absPath }
//                     | { kind:'invalid', reason }
// 安全口径（方案 §1.1）：
//   - note 两段 decodeURIComponent 后整体匹配 ^[A-Za-z0-9._-]+$ 且不为 . / ..，
//     禁止 ..、斜杠、反斜杠及其编码变体（%2e%2e%2f 等）；
//   - doc 解码后必须是绝对路径（Windows 盘符 / POSIX）、无 NUL、扩展名在图片
//     白名单；UNC（\\ 或 // 开头）一律拒绝（P2-2，见 parseDoc 内注释）。
// ============================================================================

/** 图片扩展名白名单（大小写不敏感，方案 §1.1）。 */
export const IMAGE_EXT_WHITELIST = [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico',
] as const

export type ImageExt = (typeof IMAGE_EXT_WHITELIST)[number]

const EXT_SET: ReadonlySet<string> = new Set<string>(IMAGE_EXT_WHITELIST)

/** 扩展名 MIME 映射（响应 Content-Type，方案 §1.1）。 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
}

/**
 * 扩展名规范化：去前导点、转小写。非字符串输入返回空串（调用方据此判非法）。
 */
export function normalizeExt(ext: unknown): string {
  if (typeof ext !== 'string') return ''
  return ext.replace(/^\.+/, '').toLowerCase()
}

/** 扩展名是否在图片白名单（大小写不敏感）。 */
export function isImageExt(ext: string): boolean {
  return EXT_SET.has(normalizeExt(ext))
}

/** 按扩展名取 Content-Type；未知扩展名回落 application/octet-stream。 */
export function contentTypeForExt(ext: string): string {
  return MIME_BY_EXT[normalizeExt(ext)] ?? 'application/octet-stream'
}

/**
 * 取路径最后一段的扩展名（小写规范化后由 isImageExt 判定）。
 * 点在最后一个分隔符之前（如目录名含点）视为无扩展名。
 */
export function extOf(p: string): string {
  const base = p.replace(/[\\/]+$/, '')
  const idx = base.lastIndexOf('.')
  const lastSep = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'))
  if (idx <= lastSep) return ''
  return base.slice(idx + 1)
}

export type ImgUri =
  | { kind: 'note'; noteId: string; fileName: string }
  | { kind: 'doc'; absPath: string }
  | { kind: 'invalid'; reason: string }

/** note 段安全字符集（方案 §1.1）：字母数字点连字符下划线。 */
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/
/** noteId 长度上限（与 IPC 契约 noteId [A-Za-z0-9_-]{1,64} 对齐，协议层加严）。 */
const NOTE_ID_MAX = 64
const WIN_ABS = /^[A-Za-z]:[\\/]/
const POSIX_ABS = /^\//

function invalid(reason: string): ImgUri {
  return { kind: 'invalid', reason }
}

/**
 * 解析 oncepad-img:// URL。任何不合法输入都返回 { kind:'invalid' }（不抛异常），
 * handler 据此回 403。URL 解析失败（畸形 / 空串）同样返回 invalid。
 */
export function parseImgUri(url: string): ImgUri {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return invalid('bad-url')
  }
  if (u.protocol !== 'oncepad-img:') return invalid('bad-scheme')
  // standard scheme 的 host 会被 URL 解析器小写化。
  const host = u.host
  const pathname = u.pathname
  if (host === 'note') return parseNote(pathname)
  if (host === 'doc') return parseDoc(pathname)
  return invalid('bad-host')
}

/**
 * note 分支：pathname 形如 /<noteId>/<fileName>（split 后 ['', noteId, fileName]）。
 * 明文 `..` 段会被 URL 解析器规范化掉（段数 ≠ 3 → invalid）；编码变体
 * （%2e%2e%2f 等）保留在 pathname 中，解码后含 .. / 斜杠 / 反斜杠 → invalid。
 */
function parseNote(pathname: string): ImgUri {
  const segs = pathname.split('/')
  // 期望恰好三段：['', noteId, fileName]
  if (segs.length !== 3) return invalid('note-segments')
  const rawNoteId = segs[1]
  const rawFile = segs[2]
  if (!rawNoteId || !rawFile) return invalid('note-empty-segment')
  let noteId: string
  let fileName: string
  try {
    noteId = decodeURIComponent(rawNoteId)
    fileName = decodeURIComponent(rawFile)
  } catch {
    return invalid('note-decode')
  }
  if (!safeSegment(noteId) || !safeSegment(fileName)) return invalid('note-chars')
  // 解码后仍须拒绝 . / .. 及任何含 .. 的段（防路径穿越）。
  if (noteId === '.' || noteId === '..' || fileName === '.' || fileName === '..') {
    return invalid('note-dot')
  }
  if (noteId.includes('..') || fileName.includes('..')) return invalid('note-dotdot')
  // noteId 长度加严（与 store / IPC 的 noteId 规则对齐；契约 §1.3）。
  if (noteId.length > NOTE_ID_MAX) return invalid('note-toolong')
  return { kind: 'note', noteId, fileName }
}

/** 段内不得含路径分隔符（SAFE_SEGMENT 字符集已排除，此处双保险）。 */
function safeSegment(s: string): boolean {
  if (!SAFE_SEGMENT.test(s)) return false
  if (s.includes('/') || s.includes('\\')) return false
  return true
}

/**
 * doc 分支：pathname 形如 /<encodeURIComponent(绝对路径)>。
 * 去掉首段前导 `/` 后解码（渲染层生成时盘符前没有 `/`，编码形态同样无 `/`），
 * 解码结果必须是绝对路径、无 NUL、扩展名在白名单。无状态：不做 base 解析。
 */
function parseDoc(pathname: string): ImgUri {
  if (!pathname || pathname === '/') return invalid('doc-empty')
  // pathname 以 `/` 开头，首个 `/` 是 host 与 path 的分隔，去掉后才是编码的绝对路径。
  const encoded = pathname.slice(1)
  let abs: string
  try {
    abs = decodeURIComponent(encoded)
  } catch {
    return invalid('doc-decode')
  }
  if (abs.includes('\0')) return invalid('doc-nul')
  // 拒绝 UNC 网络路径（\\ 或 // 开头）：主进程 fs 访问 UNC 会触发 SMB 客户端向
  // 目标主机认证（NTLM hash 可被捕获 / 内网探测），便签场景不做内网共享盘用图，
  // 安全优先（P2-2 裁决）。注意 // 开头是 UNC（拒），单 / 开头是 POSIX 本地
  // 路径（放行）；Windows 盘符 C:/ 不受影响。
  if (abs.startsWith('\\\\') || abs.startsWith('//')) return invalid('doc-unc')
  const isAbsolute = WIN_ABS.test(abs) || POSIX_ABS.test(abs)
  if (!isAbsolute) return invalid('doc-not-absolute')
  if (!isImageExt(extOf(abs))) return invalid('doc-not-image')
  return { kind: 'doc', absPath: abs }
}
