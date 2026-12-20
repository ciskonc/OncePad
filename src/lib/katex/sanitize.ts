// ============================================================================
// lib/katex/sanitize.ts —— KaTeX Batch 1 路 A1：KaTeX HTML 产物净化（纯函数）
//
// 设计依据：方案 v3 §3.4（KaTeX-d 安全设计，含审查 P2⑥⑦⑧⑨）；Batch 0 实证
// helpers/sanitize.js 原型 + exp2/exp7 实测结论（compat-matrix-oncepad_20261220-1819）：
//   - output:'htmlAndMathml' 原始产物含 <semantics>/<annotation encoding=
//     "application/x-tex">；DOMPurify 3.4.11 的 mathMl profile **默认剥除**二者
//     （exp2 cleanAnnotationRemoved/cleanSemanticsRemoved = true），MathML 视觉/
//     读屏主体（math/mrow/mi/mo）与 <svg>（根号等）保留（cleanMathKept/cleanSvgKept）。
//   - ★ P2⑥ 硬规则：**禁止为保留 LaTeX 源/无障碍而 ADD_TAGS annotation/semantics**
//     （DOMPurify mathMl profile 默认禁，防 mXSS 攻击面）。若实测剥除破坏 MathML
//     结构，只能退 output:'html'，不得通过 ADD_TAGS 解决。
//   - ★ P2⑦：stripUriAttrs 本模块自带实现，覆盖 href | xlink:href | src | action |
//     formaction（非 # 值整属性移除）—— 不依赖 mermaid 的 stripExternalUriAttrs
//     （它不含 action/formaction，且不动 M4 代码避免回归）。
//   - 不设 ALLOWED_URI_REGEXP:/^#/（M4 实测会误剥合法属性，见 lib/mermaid/sanitize.ts
//     文件头「实测修正」）；URI 白名单由 stripUriAttrs 预处理承担。
//   - trust:false 是**第一道闸**（不产生危险输出：\href/\url/\includegraphics/
//     \htmlClass/\htmlId/\htmlStyle/\htmlData 不被放行，按错误/普通文本处理）；本模块
//     净化是**纵深**兜底 —— 二者叠加（Batch 0 exp7 attrLevelSafety 属性级全 0）。
//
// sanitizeCss **复用 M4 实现**（lib/mermaid/sanitize.ts 导出，含 P2-NEW-1 转义归一化
// 堵 u\72 l( 绕过）—— 不另写副本、不动 M4 代码（方案 §3.4「复用或抽公共 util」取
// 「复用」，避免触碰 M4 已审代码；Rollup tree-shake 下 katex chunk 仅含 sanitizeCss，
// sanitizeMermaidSvg 不进入）。
//
// 处理顺序（与 Batch 0 原型一致：先预处理、后 DOMPurify）：
//   1. <style> 元素整体剥除（KaTeX 产物应无；FORBID_TAGS 纵深双保险）；
//   2. style="..." 属性值 → sanitizeCss；
//   3. href/xlink:href/src/action/formaction 非 # 值 → 整属性移除（stripUriAttrs）；
//   4. DOMPurify 净化（USE_PROFILES {html,svg,svgFilters[,mathMl]} + FORBID_TAGS）。
//
// 注意：本模块只产出**字符串**；调用方（katex-renderer.ts）须再用 DOMParser('text/html')
// 校验 + importNode 安全写入（绝不用 innerHTML，见方案 §3.4.4）。
//
// 依赖方向：lib/，import dompurify 与 lib/mermaid/sanitize 的 sanitizeCss；
// 不 import electron / node:* / platform / ui。需要 DOM（DOMParser / DOMPurify），
// 仅在渲染层 / jsdom 测试调用（node 纯逻辑测试不得导入本模块）。
// ============================================================================

import DOMPurify from 'dompurify'
// ★ 复用 M4 sanitizeCss（含 P2-NEW-1 转义归一化）；只取 sanitizeCss，不取 SVG 净化器
import { sanitizeCss } from '../mermaid/sanitize'

/**
 * DOMPurify 配置（冻结口径，变异自检对象；方案 §3.4.2）：
 * - USE_PROFILES {html, svg, svgFilters, mathMl}：保留 KaTeX 的 span 布局结构、
 *   SVG 根号/伸缩、MathML 视觉主体；output:'html' 时去掉 mathMl（无 MathML 产物）。
 * - FORBID_TAGS：脚本/嵌入/表单/媒体/链接类标签 + foreignObject/use/image（SVG
 *   外部引用面）纵深禁止。mathMl profile 默认已禁 annotation/semantics（P2⑥，
 *   **不加 ADD_TAGS**）。
 * - 不设 ALLOWED_URI_REGEXP（M4 实测误剥合法属性）；URI 白名单由 stripUriAttrs 承担。
 */
const FORBID_TAGS = [
  'script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
  'form', 'input', 'button', 'select', 'textarea', 'img', 'video', 'audio', 'a',
  'foreignObject', 'use', 'image',
]

/**
 * stripUriAttrs 覆盖的 URI 属性（P2⑦：含 action/formaction —— mermaid 现有
 * stripExternalUriAttrs 不含二者，故本模块自带实现）。
 * 注：xlink:href 带冒号，CSS 选择器 [xlink:href] 非法 → 用 DOM 遍历
 * hasAttribute/getAttribute/removeAttribute（Batch 0 原型同款）。
 */
const URI_ATTRS = ['href', 'xlink:href', 'src', 'action', 'formaction'] as const

/**
 * 剥离 root 子树中所有 URI 类属性的非 #fragment 值（整属性移除）。
 * # 内部引用（url(#id) / href="#frag"）保留。DOM 遍历，不解析/执行内容。
 */
function stripUriAttrs(root: Element): void {
  const els = root.querySelectorAll('*')
  for (const el of els) {
    for (const attr of URI_ATTRS) {
      let has = false
      try {
        has = el.hasAttribute(attr)
      } catch {
        has = false
      }
      if (!has) continue
      const value = el.getAttribute(attr) ?? ''
      if (!value.trim().startsWith('#')) {
        el.removeAttribute(attr)
      }
    }
  }
}

export interface SanitizeKatexHtmlOptions {
  /**
   * KaTeX 渲染 output 口径（决定是否启用 mathMl profile）。
   * 缺省 'htmlAndMathml'（Batch 0 定稿，与 KATEX_OPTIONS.output 一致）；
   * 'html' 时不含 mathMl（无 MathML 产物可保留）。
   */
  output?: 'html' | 'htmlAndMathml'
}

/**
 * KaTeX renderToString 产物整体净化（纯函数，返回净化后的 HTML 字符串）。
 * live 与预览共用（方案 §3.4）。调用方拿到返回值后必须再经 DOMParser('text/html')
 * 校验 + importNode 安全写入（见 katex-renderer.ts）；绝不对返回值用 innerHTML。
 */
export function sanitizeKatexHtml(
  html: string,
  opts?: SanitizeKatexHtmlOptions,
): string {
  if (typeof html !== 'string' || html.length === 0) return ''

  // ---- 预处理（DOM 遍历；DOMParser('text/html') 解析片段） ----
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const body = doc.body

  // 1. <style> 元素整体剥除（KaTeX 产物应无；FORBID_TAGS 之外的预处理纵深）
  body.querySelectorAll('style').forEach((s) => s.remove())

  // 2. style="..." 属性值 → sanitizeCss（剥 @import/expression/behavior/外部 url()，
  //    含 P2-NEW-1 转义归一化；合法布局属性 em 值原样保留）
  body.querySelectorAll('[style]').forEach((el) => {
    el.setAttribute('style', sanitizeCss(el.getAttribute('style') ?? ''))
  })

  // 3. URI 属性非 # 值整属性移除（P2⑦：href|xlink:href|src|action|formaction）
  stripUriAttrs(body)

  // ---- 4. DOMPurify 标签/属性白名单净化 ----
  const withMathMl = (opts?.output ?? 'htmlAndMathml') !== 'html'
  return DOMPurify.sanitize(body.innerHTML, {
    USE_PROFILES: withMathMl
      ? { html: true, svg: true, svgFilters: true, mathMl: true }
      : { html: true, svg: true, svgFilters: true },
    FORBID_TAGS,
  })
}