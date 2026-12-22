// ============================================================================
// core/export/images.ts —— 导出图片别名规则与替换（方案 v1 §4.3 / §5.3 / §6.1）
//
// 纯函数模块（零 electron / node:* / DOM）。职责：
//   1. 别名生成：`oncepad-export-img://<nonce>/<n>`；nonce = 每次导出随机
//      8 字节 hex（16 字符小写），由调用方注入（渲染层 plan 生成；本模块不引入
//      crypto —— core 禁 node:crypto，WebCrypto 需 lib DOM，均不可用）。
//   2. 别名替换：对清单中每个 alias 全局替换为 resolveAlias(image) 的产物
//      （data: / 相对路径 / 占位 span，§5.3）；每个别名至少出现 1 次，替换后
//      零残留 `oncepad-export-img:`，违反任一条 → E_EXPORT_IMG_ALIAS。
//   3. MIME 兜底：清单 mime 缺失 / octet-stream 时按 core/image/mime 从 ext 推断。
//   4. bundle 文件名：同内容同名（img-<hash8>.<ext>，§6.3）；sha1-8 哈希由
//      调用方注入（主进程有 node:crypto，core 无）。
// ============================================================================

import { contentTypeForExt, normalizeExt } from '../image/mime'
import type { ExportErrorCode, ExportImage } from './types'

/** 别名协议前缀（含 trailing `//`，拼 nonce 用） */
export const ALIAS_SCHEME = 'oncepad-export-img://'
/** 残留断言前缀（不含 `//`，覆盖一切别名 URL 形态） */
export const ALIAS_PREFIX = 'oncepad-export-img:'

/**
 * html-bundle 图片目录占位前缀（L2 D2，2026-12-22）。
 * resolve-images 在保存对话框**之前**运行，拿不到用户最终确认的文件名；
 * bundle 形态的引用一律先写成此占位前缀，主进程拿到保存路径后由
 * ipc-export.applyBundleFilesPrefix 整体替换为 `<实际 base>_files/`。
 * 字符集不含引号 / 空白 / `<>`，可安全出现在 HTML 属性值中；与别名前缀
 * （oncepad-export-img:）及产物校验器的残留探针互不冲突。
 */
export const BUNDLE_FILES_PLACEHOLDER = '__oncepad_export_files__/'

/** nonce 规则：8 字节 = 16 个小写 hex 字符 */
const NONCE_RE = /^[0-9a-f]{16}$/
/** 完整别名规则：协议 + nonce + 正整数序号（从 1 起） */
const ALIAS_RE = /^oncepad-export-img:\/\/[0-9a-f]{16}\/[1-9][0-9]*$/

/** 跨层错误的统一载体：主进程 / 渲染层按 code 映射 i18n 文案 */
export class ExportError extends Error {
  readonly code: ExportErrorCode
  constructor(code: ExportErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'ExportError'
    this.code = code
  }
}

/** nonce 是否合法（16 小写 hex 字符） */
export function isValidNonce(nonce: string): boolean {
  return NONCE_RE.test(nonce)
}

/** 生成第 index 个别名（index 从 1 起的正整数；nonce 非法即抛 BAD_REQUEST） */
export function makeAlias(nonce: string, index: number): string {
  if (!isValidNonce(nonce)) throw new ExportError('E_EXPORT_BAD_REQUEST', 'alias nonce')
  if (!Number.isInteger(index) || index < 1) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'alias index')
  }
  return `${ALIAS_SCHEME}${nonce}/${index}`
}

/** 批量生成 count 个别名（序号 start 起，默认 1；保证互不相同） */
export function generateAliases(count: number, nonce: string, start = 1): string[] {
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(start) || start < 1) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'alias count')
  }
  const out: string[] = []
  for (let i = 0; i < count; i++) out.push(makeAlias(nonce, start + i))
  return out
}

/** 别名格式校验（主进程 limits.checkIntentShape 与渲染层共用同一规则） */
export function isValidAlias(alias: unknown): boolean {
  return typeof alias === 'string' && ALIAS_RE.test(alias)
}

/** 别名替换的解析器：清单项 → data: URL / 相对路径 / 占位 span（§5.3 三形态） */
export type AliasResolver = (image: ExportImage) => string

/** replaceAliases 结果：成功带替换后的 html 与总替换次数；失败带错误码 */
export type AliasReplaceResult =
  | { ok: true; html: string; count: number }
  | { ok: false; code: ExportErrorCode }

/**
 * 逐别名全局替换（纯字符串操作，§5.3）。
 * 失败条件（任一命中 → E_EXPORT_IMG_ALIAS，§4.3 断言）：
 *   - 清单中某别名在 bodyHtml 中出现 0 次；
 *   - 全部替换后仍残留 `oncepad-export-img:`（清单缺项 / 别名拼写不一致）。
 */
export function replaceAliases(
  bodyHtml: string,
  images: readonly ExportImage[],
  resolve: AliasResolver,
): AliasReplaceResult {
  let html = bodyHtml
  let count = 0
  // A-P0-1（2026-12-22）：序号无尾分隔符，短别名是长别名的字符串前缀
  // （…/<nonce>/1 ⊂ …/<nonce>/10）；清单序（渲染层序号递增）处理 ≥10 张时
  // 短别名会误切长别名前缀并留下残尾，导致后续长别名命中 0 次。
  // 按别名长度降序替换：长别名先整体落位，短别名不再误伤；排序稳定，
  // 等长别名互不为前缀（前缀包含 + 等长 ⇒ 相同串），结果与并列次序无关。
  const ordered = [...images].sort((a, b) => b.alias.length - a.alias.length)
  for (const image of ordered) {
    const replacement = resolve(image)
    const parts = html.split(image.alias)
    const hits = parts.length - 1
    if (hits < 1) return { ok: false, code: 'E_EXPORT_IMG_ALIAS' }
    html = parts.join(replacement)
    count += hits
  }
  if (html.includes(ALIAS_PREFIX)) return { ok: false, code: 'E_EXPORT_IMG_ALIAS' }
  return { ok: true, html, count }
}

/**
 * 清单项的生效 MIME：mime 已是具体图片类型 → 原样；缺失 / octet-stream →
 * 按扩展名推断（core/image/mime 唯一数据源，A-P2-3；仍未知 → octet-stream）。
 */
export function effectiveMime(image: { mime: string; ext: string }): string {
  const mime = typeof image.mime === 'string' ? image.mime : ''
  if (mime && mime !== 'application/octet-stream') return mime
  return contentTypeForExt(image.ext)
}

/**
 * bundle 文件名分配（§6.3：img-<sha1-8>.<ext>，同内容哈希同名复用）。
 * hash8 由调用方注入（主进程 node:crypto sha1 前 8 hex）；本模块按哈希值
 * 去重 —— 相同 bytes → 相同 hash → 相同文件名，与调用次数无关。
 * 返回 alias → 文件名 的 Map（保序，可直接遍历落盘）。
 */
export function assignBundleNames(
  images: readonly ExportImage[],
  hash8: (bytes: Uint8Array) => string,
): Map<string, string> {
  const byAlias = new Map<string, string>()
  const byHash = new Map<string, string>()
  for (const image of images) {
    const h = hash8(image.bytes)
    let name = byHash.get(h)
    if (name === undefined) {
      const ext = normalizeExt(image.ext) || 'bin'
      name = `img-${h}.${ext}`
      byHash.set(h, name)
    }
    byAlias.set(image.alias, name)
  }
  return byAlias
}
