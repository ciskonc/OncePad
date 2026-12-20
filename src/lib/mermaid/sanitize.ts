// ============================================================================
// lib/mermaid/sanitize.ts —— M4 路 D：mermaid SVG 产物净化（纯函数）
//
// 设计依据：plan-all-20261220-v2 §2.1 / §2.3 M4-b（P1-2 + P2-4/5/6）；
// 路 B 兼容矩阵实证 compat-evidence-20261220.md（优先于方案旧写法）：
//   - DOMPurify USE_PROFILES {svg,svgFilters} 默认保留 <style>（无需 ADD_TAGS）；
//     mermaid 11.17.2 产物 CSS 已按图 id 作用域（57/61 选择器带 #id）→ 无需再加前缀。
//   - foreignObject 必须 FORBID_TAGS 纵深禁止（即使 initialize 配错 htmlLabels:true
//     也不放行；配错时剥 foreignObject 会连 label 一起剥，故 initialize 侧根级
//     htmlLabels:false 是第一道闸，这里是第二道）。
//
// ★ 实测修正（偏离方案/任务旧写法，证据充分，已在交付报告登记）：
//   方案要求显式 ALLOWED_URI_REGEXP: /^#/ 剥外部 url()/data:。**实测（DOMPurify
//   3.4.11 + jsdom；属性过滤为纯 JS 逻辑，与渲染引擎无关，Electron/Chromium 同效）
//   该配置会连带剥掉 mermaid 产物的合法属性**：
//     <rect x y width height fill stroke rx>  → 仅剩 fill="#..."（# 开头值），
//                                                x/y/width/height/rx/stroke 命名色全失；
//     <path d="M0 0" fill="red">              → <path></path>（d/fill 全失）；
//     viewBox / marker-end / role 等亦被剥。
//   即 ALLOWED_URI_REGEXP:/^#/ 会直接破坏边线/节点/箭头渲染，不可用。
//   → URI 白名单目标改由**精准预处理**达成：stripExternalUriAttrs 仅剥
//     href / xlink:href / src 属性的非 #fragment 值（http(s):/data:/javascript:/
//     相对路径），保留 #id 内部引用；FORBID_TAGS 加 image 彻底剥 data:image/svg+xml
//     （路 B 实测 mermaid 标准图型产物 image=0，剥 image 无误伤）。
//   → CSS 文本内的外部 url()/data: 由 sanitizeCss 剥（DOMPurify 不过滤 <style> 文本，
//     实测确认）；style 属性值同样经 sanitizeCss（实测 DOMPurify 保留 style 属性原样，
//     含 behavior:url(...) 等危险值，必须自滤）。
//   → P2-NEW-1（安全审查探针 C1/C2）：危险形态可经 CSS 转义绕过（`u\72 l(` = `url(`、
//     `url\28 …\29`）。sanitizeCss 检测先经 normalizeCssText 转义归一化再进行，命中
//     区间映射回原文本剥除；输出仍为原文本字节，合法转义片段不误伤。
//
// 处理顺序（先 CSS/URI 文本与属性预处理、后 DOMPurify 标签白名单）：
//   1. <style> 元素文本内容 → sanitizeCss；
//   2. style="..." 属性值 → sanitizeCss；
//   3. href/xlink:href/src 属性非 # 值 → 剥（stripExternalUriAttrs）；
//   4. DOMPurify 整体净化（SVG profile + FORBID_TAGS）。
//
// 注意：本模块只产出**字符串**；DOMParser('image/svg+xml') 校验 + importNode 写入 +
// parsererror 降级在 mermaid-renderer.ts（P2-4，绝不用 innerHTML）。
// ============================================================================

import DOMPurify from 'dompurify'

/**
 * DOMPurify 配置（冻结口径，变异自检对象）：
 * - USE_PROFILES svg+svgFilters：保留 SVG 结构 / text / tspan / style / marker / filter 原语；
 * - FORBID_TAGS：foreignObject 纵深禁止 + image（彻底剥 data:image/svg+xml，P2-6）
 *   + 常见脚本/嵌入标签双保险（SVG profile 本就不含 HTML 标签，显式列出为防御性冗余）。
 * - 不设 ALLOWED_URI_REGEXP（实测会剥 d/x/y/width/height/viewBox/stroke 等合法属性，
 *   见文件头「实测修正」）；URI 白名单由 stripExternalUriAttrs 预处理承担。
 */
const PURIFY_OPTIONS = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: ['foreignObject', 'script', 'iframe', 'object', 'embed', 'image'],
}

/**
 * CSS 转义归一化（P2-NEW-1）：把 CSS 转义序列解码为对应字符，并记录
 * 「归一化字符 → 原文本区间」映射，使危险检测在归一化副本上进行、剥除回到
 * 原文本——输出保持原文本字节，合法转义片段（类名/content/字体名/url(#id)）
 * 不被改写。
 *
 * 解码规则（CSS Syntax-3 §5，与浏览器解析口径一致，避免检测/执行口径分歧）：
 *   - \<hex>{1,6} 后跟可选单个空白终止符：解码为对应码点；码点 0 / 代理区 /
 *     超 U+10FFFF 时以 U+FFFD 替换（不会引入危险字符）；
 *   - \c（c 为普通字符）：解码为 c 本身；
 *   - \<换行>：字符串内续行，解码为空（不贡献归一化字符；其原文区间成为映射
 *     空洞，被任何覆盖其前后的剥除区间自动包含）；
 *   - 末尾孤立反斜杠：原样保留为普通字符。
 *
 * segs[i] = 归一化文本第 i 个字符对应的原文本区间 [s, e)；每个 seg 恰好贡献
 * 1 个归一化字符，故 norm 下标与 segs 下标一一对应。
 */
interface CssEscapeSeg {
  s: number
  e: number
}

function normalizeCssText(css: string): { text: string; segs: CssEscapeSeg[] } {
  const isHex = (c: string) =>
    (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
  let text = ''
  const segs: CssEscapeSeg[] = []
  let i = 0
  const n = css.length
  while (i < n) {
    const ch = css[i]
    if (ch === '\\' && i + 1 < n) {
      const next = css[i + 1]
      if (isHex(next)) {
        let j = i + 1
        let hex = ''
        while (j < n && hex.length < 6 && isHex(css[j])) {
          hex += css[j]
          j++
        }
        if (j < n && /\s/.test(css[j])) j++ // 消耗恰好一个终止空白
        const cp = parseInt(hex, 16)
        const out =
          cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)
            ? '\uFFFD'
            : String.fromCodePoint(cp)
        text += out
        segs.push({ s: i, e: j })
        i = j
        continue
      }
      if (next === '\n' || next === '\r' || next === '\f') {
        i += 2 // 续行：解码为空，不入 segs
        continue
      }
      text += next
      segs.push({ s: i, e: i + 2 })
      i += 2
      continue
    }
    text += ch
    segs.push({ s: i, e: i + 1 })
    i++
  }
  return { text, segs }
}

/** 归一化下标区间 [ni, nj) → 原文本区间 [s, e)（nj 可为 segs.length，表文本尾）。 */
function mapNormRange(
  css: string,
  segs: CssEscapeSeg[],
  ni: number,
  nj: number,
): [number, number] {
  if (ni >= nj) return [0, 0]
  const s = segs[ni].s
  const e = nj >= segs.length ? css.length : segs[nj - 1].e
  return [s, e]
}

interface CssEdit {
  s: number
  e: number
  replacement: string
}

/**
 * CSS 危险值过滤（纯函数；<style> 文本与 style 属性值共用）。
 *
 * 剥除（P2-5 + P2-NEW-1）：
 *   - @import 整条规则（外部样式表注入面）；
 *   - expression(...)（IE 动态属性，现代引擎虽不执行，仍显式剥除）；
 *   - behavior: / -moz-binding: 声明（HTC / XBL 绑定面）；
 *   - 外部 url(...)：仅保留 url(#...) 内部片段引用，其余替换为 none。
 *
 * P2-NEW-1（探针 C1/C2）：上述危险形态可经 CSS 转义绕过（`u\72 l(` = `url(`、
 * `url\28 …\29` 转义括号）。故检测先经 normalizeCssText 归一化副本进行，命中区间
 * 映射回原文本剥除；输出不改写合法片段的原转义字节（归一化仅用于检测）。
 *
 * 不做选择器作用域加前缀：路 B 实证 mermaid 11.17.2 产物 CSS 已按图 id 作用域
 * （57/61 选择器带 #id），方案 §2.3 M4-b「若未以图 id 限定则统一加前缀」的前置
 * 条件不成立，故不加（加了反而可能破坏 #id 作用域规则）。
 */
export function sanitizeCss(css: string): string {
  if (typeof css !== 'string' || css.length === 0) return ''
  const { text: norm, segs } = normalizeCssText(css)
  const edits: CssEdit[] = []
  const push = (ni: number, nj: number, replacement: string) => {
    const [s, e] = mapNormRange(css, segs, ni, nj)
    if (e > s) edits.push({ s, e, replacement })
  }
  // @import 整条删除（到分号止；无分号时删至规则边界）
  for (const m of norm.matchAll(/@import[^;}]*;?/gi)) {
    const at = m.index ?? 0
    push(at, at + m[0].length, '')
  }
  // IE expression(...)（参数不含嵌套右括号——mermaid 产物无此形态；删除后
  // 即便残留不平衡括号也无执行面，现代引擎不识别 expression）
  for (const m of norm.matchAll(/expression\s*\([^)]*\)/gi)) {
    const at = m.index ?? 0
    push(at, at + m[0].length, '')
  }
  // behavior / -moz-binding 声明删除（到分号或规则边界）
  for (const m of norm.matchAll(/behavior\s*:[^;}]*/gi)) {
    const at = m.index ?? 0
    push(at, at + m[0].length, '')
  }
  for (const m of norm.matchAll(/-moz-binding\s*:[^;}]*/gi)) {
    const at = m.index ?? 0
    push(at, at + m[0].length, '')
  }
  // 外部 url(...) → none；仅 url(#...) 内部片段引用原样保留（含带引号形态）
  for (const m of norm.matchAll(/url\(([^)]*)\)/gi)) {
    const inner = m[1].trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim()
    if (!inner.startsWith('#')) {
      const at = m.index ?? 0
      push(at, at + m[0].length, 'none')
    }
  }
  if (edits.length === 0) return css
  // 按原文本起点排序（同起点大区间在前），合并重叠/相邻区间；替换值以删除（''）优先
  edits.sort((a, b) => a.s - b.s || b.e - a.e)
  let out = ''
  let cursor = 0
  let idx = 0
  while (idx < edits.length) {
    let { s, e, replacement } = edits[idx]
    while (idx + 1 < edits.length && edits[idx + 1].s <= e) {
      const nx = edits[idx + 1]
      if (nx.e > e) e = nx.e
      if (nx.replacement === '') replacement = ''
      idx++
    }
    out += css.slice(cursor, s) + replacement
    cursor = e
    idx++
  }
  out += css.slice(cursor)
  return out
}

/**
 * URI 属性外部引用剥除（替代 ALLOWED_URI_REGEXP 的精准方案，见文件头「实测修正」）：
 * 仅对 href / xlink:href / src 属性，剥除非 #fragment 的值（http(s):/data:/javascript:/
 * 相对路径），保留 #id 内部引用。正则替换属性值文本，不解析/执行内容，安全。
 *
 * 局限（登记）：只处理带引号属性值（mermaid/SVG 序列化的标准形态）；无引号属性值
 * （如 href=#x）不在正则覆盖内——此类形态 mermaid 产物不出现，且 DOMPurify 后续
 * 仍会剥危险标签，纵深防御不破。
 */
function stripExternalUriAttrs(svg: string): string {
  return svg.replace(
    /(\s(?:href|xlink:href|src)\s*=\s*)(['"])([\s\S]*?)\2/gi,
    (whole: string, _pre: string, _quote: string, val: string) =>
      val.trim().startsWith('#') ? whole : '',
  )
}

/**
 * mermaid SVG 产物整体净化（纯函数，返回净化后的 SVG 字符串）。
 *
 * 调用方（渲染器）拿到返回值后必须再经 DOMParser('image/svg+xml') 校验 +
 * importNode 写入（P2-4，见 mermaid-renderer.ts）；绝不对返回值用 innerHTML。
 */
export function sanitizeMermaidSvg(svg: string): string {
  if (typeof svg !== 'string' || svg.length === 0) return ''
  // 1. <style> 元素文本内容过滤（DOMPurify 保留 <style> 但不审其 CSS 文本）
  let out = svg.replace(
    /<style(\s[^>]*)?>([\s\S]*?)<\/style>/gi,
    (_whole: string, attrs: string | undefined, css: string) =>
      `<style${attrs ?? ''}>${sanitizeCss(css)}</style>`,
  )
  // 2. style="..." / style='...' 属性值过滤（反向引用 \2 保证引号配对）
  out = out.replace(
    /(\sstyle\s*=\s*)(['"])([\s\S]*?)\2/gi,
    (_whole: string, pre: string, quote: string, val: string) =>
      `${pre}${quote}${sanitizeCss(val)}${quote}`,
  )
  // 3. URI 属性外部引用剥除（href/xlink:href/src 非 # 值 → 移除整个属性）
  out = stripExternalUriAttrs(out)
  // 4. DOMPurify 标签/属性白名单净化（剥 foreignObject/image/script 等危险标签）
  return DOMPurify.sanitize(out, PURIFY_OPTIONS)
}
