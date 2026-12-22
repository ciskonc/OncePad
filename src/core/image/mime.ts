// ============================================================================
// core/image/mime.ts —— 图片扩展名白名单与 MIME 映射的唯一数据源（M6-A-P2-3）
//
// 从 platform/electron/protocol/img-uri.ts 原样搬来（零行为变化）。img-uri.ts
// 改为从本模块 re-export。渲染层 / core / platform 三侧同源：
//   - platform img-handler：协议 handler 扩展名白名单（既有消费方）；
//   - 渲染层导出（M6 §5.3）：fetch 响应 Content-Type 缺失 / octet-stream 时
//     按本模块从 URL 扩展名推断 MIME（渲染层不得 import platform 层）；
//   - 主进程导出（M6 resolve-images）：别名清单 MIME 兜底校验。
//
// 纯数据 + 纯函数：不 import node:* / electron / DOM（架构门禁①）。
// ============================================================================

/** 图片扩展名白名单（大小写不敏感，方案 §1.1 / M3 契约）。 */
export const IMAGE_EXT_WHITELIST = [
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico',
] as const

export type ImageExt = (typeof IMAGE_EXT_WHITELIST)[number]

const EXT_SET: ReadonlySet<string> = new Set<string>(IMAGE_EXT_WHITELIST)

/** 扩展名 MIME 映射（响应 Content-Type，方案 §1.1）。 */
export const MIME_BY_EXT: Record<string, string> = {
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
