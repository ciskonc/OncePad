// ============================================================================
// lib/image-insert.ts —— ★ M3-c 粘贴 / 拖拽图片落盘并插入引用：纯逻辑
//   （m3-plan §2.2 / §2 M3-c；设计书 §9.2）
//
// 四个纯函数 + 一个图片判定助手，全部不依赖 DOM / Electron / node:*，可直接单测
// （src/lib/image-insert.test.ts）：
//   - extFromImageFile：扩展名判定（MIME 优先 → 文件名扩展名兜底；白名单外 null）；
//   - baseNameFromImageFile：文件名清洗为安全基名（去扩展名 / 去路径 / 字符白名单 /
//     64 截断 / 空兜底 image）；
//   - buildImageMarkdown：拼 ![alt](ref)，alt 中 \ [ ] ( ) 转义、换行折成空格；
//   - isImageFileLike：drop 拦截判定（MIME 以 image/ 开头，或扩展名在白名单）；
//   - insertImageRef：经 EditorHandle.applyPatch 单事务插入 / 替换选区。
//
// 图片扩展名白名单与主进程 oncepad-img 协议 handler / assets IPC 一致
// （m3-plan §1.1 / §1.3）：png jpg jpeg gif webp bmp avif svg ico。
// ============================================================================

/** 图片扩展名白名单（与主进程 oncepad-img 协议 / assets IPC 一致；大小写不敏感） */
export const IMAGE_EXT_WHITELIST: readonly string[] = [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico',
]

/** MIME → 扩展名映射（值全部落在白名单内） */
const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
}

/** 文件样对象（File 结构兼容；单测可传纯对象） */
export interface ImageFileLike {
  name?: string
  type?: string
}

/**
 * 从图片文件推导扩展名（不含点）：MIME 优先，其次文件名扩展名；白名单外返回 null。
 * MIME 大小写不敏感；未映射的 image/*（如 image/tiff）落到扩展名兜底。
 */
export function extFromImageFile(file: ImageFileLike): string | null {
  const type = (file.type ?? '').trim().toLowerCase()
  if (type) {
    const fromMime = MIME_TO_EXT[type]
    if (fromMime) return fromMime
  }
  const name = file.name ?? ''
  const dot = name.lastIndexOf('.')
  if (dot >= 0) {
    const ext = name.slice(dot + 1).toLowerCase()
    if (IMAGE_EXT_WHITELIST.includes(ext)) return ext
  }
  return null
}

/**
 * 文件名清洗为安全基名（assets.save 的 baseName）：
 * 去扩展名 → 去路径分隔符 → 只留 [A-Za-z0-9._-] → 最长 64 → 空则 'image'。
 */
export function baseNameFromImageFile(file: ImageFileLike): string {
  let name = file.name ?? ''
  const dot = name.lastIndexOf('.')
  if (dot >= 0) name = name.slice(0, dot)
  const sep = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  if (sep >= 0) name = name.slice(sep + 1)
  name = name.replace(/[^A-Za-z0-9._-]/g, '')
  if (name.length > 64) name = name.slice(0, 64)
  return name.length > 0 ? name : 'image'
}

/**
 * 拼 Markdown 图片引用 ![alt](ref)。alt 中可能破坏语法的字符转义：
 * 反斜杠先转义（避免与后续转义叠加错乱），换行折成空格，[ ] ( ) 加反斜杠。
 */
export function buildImageMarkdown(alt: string, ref: string): string {
  const safeAlt = alt
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
  return `![${safeAlt}](${ref})`
}

/**
 * drop 拦截判定：MIME 以 image/ 开头，或扩展名在白名单（extFromImageFile 非 null）。
 * 比 extFromImageFile 宽 —— image/tiff 等未映射 MIME 也先拦下（阻止 Electron 把拖入
 * 文件当导航），是否落盘由 App 侧 extFromImageFile 再过滤（null 跳过）。
 */
export function isImageFileLike(file: ImageFileLike): boolean {
  const type = (file.type ?? '').trim().toLowerCase()
  if (type.startsWith('image/')) return true
  return extFromImageFile(file) !== null
}

/** insertImageRef 所需的最小编辑器接口（EditorHandle 结构兼容，避免 lib→components 依赖） */
export interface ImageInsertEditor {
  getSelection(): { from: number; to: number }
  applyPatch(patches: Array<{ from: number; to: number; text: string }>): void
}

/**
 * 在当前选区单事务插入 / 替换图片引用（EditorHandle.applyPatch，可撤销）。
 * editor 为 null / undefined 时返回 false（编辑器未挂载）。
 */
export function insertImageRef(
  editor: ImageInsertEditor | null | undefined,
  ref: string,
  alt: string,
): boolean {
  if (!editor) return false
  const sel = editor.getSelection()
  editor.applyPatch([{ from: sel.from, to: sel.to, text: buildImageMarkdown(alt, ref) }])
  return true
}