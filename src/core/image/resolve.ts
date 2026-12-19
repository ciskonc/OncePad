// ============================================================================
// core/image/resolve.ts —— resolveImageSrc：渲染层图片 src 解析纯函数
//
// 契约：docs/working/m3-plan-20261219.md §1.2；设计书 §9.1。
// core 纯函数：不 import node:* / electron / platform / ui（架构门禁①）；
// 路径规范化用纯字符串实现（不引 node:path）。
//
// 解析规则（按序，详见 §1.2）：
//   1. 空串 → 原样。
//   2. http:// / https:// / oncepad-img: 开头 → 原样（远程图片与内部图库引用
//      已是最终形态；oncepad-img://doc/... 不会二次编码）。
//   2b. data: 开头 → 原样（★ P3-1：M3 不支持 data: 图片，原样交给 DOMPurify
//      决定去留，与 docPath 解耦——消除「docPath 有值被拼接、null 时原样」的不一致）。
//   3. file:// → 去 scheme（先 decodeURIComponent）→ 走 5。
//      file:///C:/a.png → C:/a.png；file:///home/x/a.png → /home/x/a.png。
//   4. Windows 绝对（^[A-Za-z]:[\\/] 或 \\ UNC）或 POSIX 绝对（/ 开头）→ 走 5。
//   5. 绝对路径 → 'oncepad-img://doc/' + encodeURIComponent(规范化后的绝对路径)
//      （分隔符统一成 /，Windows 盘符保留，UNC 保留 //server/share 形态）。
//   6. 相对路径（其余）→ ctx.docPath 为空则原样返回（无法解析）；否则
//      dirname(docPath) + 相对路径（先 decodeURIComponent 再拼，允许 ..，
//      拼后规范化：折叠 . / .. 段、去重复分隔符）→ 走 5。
//
// ★ data: 图片不在 M3 支持范围（m3-plan §0「不在范围：data: 图片」）。
//   ★ P3-1 修复：resolveImageSrc 对 data: 有专门分支，原样返回（交给 DOMPurify
//   决定去留，与 docPath 解耦）。修复前无专门分支 —— data: 既非 http/https/
//   oncepad-img:/file://，也非绝对路径，落入相对路径分支：docPath 为 null 时
//   原样返回，docPath 有值时被当作相对路径拼到文档目录下，生成无效 doc URI
//   （图片加载失败），两种情形行为不一致。
//   实测注意（DOMPurify 3.4 的 DATA_URI_TAGS 机制，与 ALLOWED_URI_REGEXP 无关）：
//   <img src="data:image/*"> 会被 DOMPurify 保留（图片类 MIME 放行），而
//   data:text/html 等可执行载荷仍被剥。即 data:image 实际可能进入 DOM —— 这不构成
//   脚本执行面（img src 不执行脚本），但「data:image 被 DOMPurify 剥掉」并非事实。
//   本项目不承诺支持 data: 图片（文档不应依赖它）；详见交付报告「偏离与待裁决项」。
// ============================================================================

/** 图片解析上下文：外部文档有 docPath（绝对路径）；内部便签 docPath 为 null */
export interface ImageContext {
  docPath: string | null
  noteId: string | null
}

/** doc URI 前缀（handler 侧：decodeURIComponent → 绝对路径校验 → 图片扩展名白名单） */
const DOC_URI_PREFIX = 'oncepad-img://doc/'

/**
 * 把图片 src 解析成渲染层可加载的形态（契约 §1.2，规则按序）。
 * 纯函数：不抛异常、无副作用；无法解析时原样返回。
 */
export function resolveImageSrc(src: string, ctx: ImageContext): string {
  // 1. 空串 → 原样
  if (!src) return src

  // 2. 已是最终形态：远程图片与 oncepad-img:（含 oncepad-img://doc/...）原样透传
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('oncepad-img:')
  ) {
    return src
  }

  // 2b. ★ P3-1：data: 专门分支原样返回（M3 不支持 data: 图片，交给 DOMPurify
  //   决定去留）。若无此分支，data: 落入相对路径分支：docPath 有值时被拼到文档
  //   目录下生成无效 doc URI（图片加载失败），与 docPath 为 null 时不一致。
  if (src.startsWith('data:')) return src

  // 3. file:// → 去 scheme（先解码）→ 走 5（绝对路径）
  if (src.startsWith('file://')) {
    const decoded = safeDecodeURIComponent(src.slice('file://'.length))
    // file:///C:/... 去掉 file:// 后多一个前导 /（host 为空），Windows 盘符形态需去掉
    const abs = decoded.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
    return toDocUri(abs)
  }

  // 4. 绝对路径 → 走 5
  if (isAbsolutePath(src)) {
    return toDocUri(src)
  }

  // 6. 相对路径：无 docPath → 无法解析，原样返回
  if (!ctx.docPath) return src

  const decodedRel = safeDecodeURIComponent(src)
  const dir = dirNameOf(ctx.docPath)
  // 防御：docPath 无目录分量时（filePath 理论上总是绝对路径）无法拼基目录
  if (!dir) return src
  const joined = dir.endsWith('/') ? `${dir}${decodedRel}` : `${dir}/${decodedRel}`
  return toDocUri(joined)
}

/** 是否绝对路径：Windows 盘符（C:/ 或 C:\）/ UNC（\\ 或 //）/ POSIX 根（/） */
function isAbsolutePath(p: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/.test(p) ||
    p.startsWith('\\\\') ||
    p.startsWith('/') // 含 //（正斜杠 UNC 形态亦以 / 开头）
  )
}

/** 绝对路径 → doc URI（先规范化再编码） */
function toDocUri(absPath: string): string {
  return DOC_URI_PREFIX + encodeURIComponent(normalizePath(absPath))
}

/**
 * 绝对路径的纯字符串规范化（不引 node:path，架构门禁①）：
 * - 分隔符统一为 /；
 * - 折叠 . 段、解析 .. 段（越界 .. 丢弃，与 path.resolve 语义一致）；
 * - 去重复分隔符；
 * - 保留 Windows 盘符（C:/）与 UNC 根（//server/share）。
 *
 * 已知边界（契约未覆盖，登记备查）：
 * - UNC 根下 .. 不退回 server 级（//server/share/.. → //server/share；
 *   node path.win32 会给 //server）；
 * - file://server/share（UNC 经 file URI）非契约形态，handler 侧对非绝对路径 403 兜底。
 */
function normalizePath(p: string): string {
  const s = p.replace(/\\/g, '/')
  let root = ''
  let rest = s
  if (/^\/\/[^/]/.test(s)) {
    // UNC：//server/share/... → 根保留 //server/share（仅 //server 时根为 //server）
    const segs = s.split('/') // ['', '', 'server', 'share', ...]
    if (segs.length >= 4 && segs[3] !== '' && segs[3] !== '.' && segs[3] !== '..') {
      root = `//${segs[2]}/${segs[3]}`
      rest = segs.slice(4).join('/')
    } else {
      root = `//${segs[2]}`
      rest = segs.slice(3).join('/')
    }
  } else if (/^[A-Za-z]:\//.test(s)) {
    root = `${s[0]}:/`
    rest = s.slice(3)
  } else if (s.startsWith('/')) {
    root = '/'
    rest = s.slice(1)
  }
  const out: string[] = []
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length > 0) out.pop()
      continue // 越界 .. 丢弃（path.resolve 语义）
    }
    out.push(seg)
  }
  if (out.length === 0) return root
  // UNC 根（//server/share）不含尾分隔符，POSIX 根（/）与盘符根（C:/）已含 —— 据此补缝
  const sep = root === '' || root.endsWith('/') ? '' : '/'
  return `${root}${sep}${out.join('/')}`
}

/** dirname（纯字符串）：去掉最后一段后的目录部分；无分隔符时返回 ''（防御） */
function dirNameOf(p: string): string {
  const s = p.replace(/\\/g, '/')
  const i = s.lastIndexOf('/')
  if (i < 0) return ''
  if (i === 0) return '/'
  return s.slice(0, i)
}

/** decodeURIComponent，失败（非法 % 序列，如 '100%'）回退原串，保证纯函数不抛异常 */
function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}