// @vitest-environment jsdom
// ============================================================================
// core/markdown/render-sanitize.test.ts —— renderMarkdown 端到端净化回归（阅读模式防线）
//
// ★ 来源：M1 对抗审查（安全与 Electron 路）的变异实证 —— 以下两种改坏实现的方式，
//   全部用例无一变红：
//     (a) 删掉 renderMarkdown 里的 DOMPurify.sanitize，直接返回 markdown-it 的 HTML；
//     (b) 把 markdown-it 的 html:false 改成 html:true。
//   既有 render.test.ts 的「双保险」用例只验到 markdown-it 的转义层（html:false 已把
//   <script> 转义，删 sanitize 依旧通过）；其「净化层独立验证」直接调 DOMPurify，
//   保护不到 renderMarkdown 这条调用链。
//
// 锁定的契约（设计书 R12：renderMarkdown 的产物经 dangerouslySetInnerHTML 进入 DOM，
//   是提权面的最后防线）：
//   ① 原始 HTML 不被解析（html:false）—— 输出保持转义文本形态；
//   ② renderMarkdown 必经 DOMPurify —— 用「markdown-it 放行、DOMPurify 拒绝」的协议向量区分；
//   ③ 任意输入的产物解析成 DOM 后，无危险元素 / 事件属性 / 危险协议。
//   以上三条对 breaks=true / false 两个 markdown-it 实例都必须成立（两实例各自构造）。
//
// 独立 oracle：把产物交给 HTML 解析器后查询真实 DOM，不做字符串包含判断
//   （① 除外 —— 它锁定的正是字符串形态）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderMarkdown } from './index'

/** 把 HTML 字符串交给解析器，得到可查询的真实 DOM */
function toDom(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

/** 可执行 / 可嵌套文档的元素（img 属正常内容，不在此列，由属性断言约束） */
const DANGEROUS_ELEMENTS = 'script, iframe, object, embed, svg, math, base, form, link, style'

/** 可承载 URL / 脚本的属性（事件属性另按 on* 前缀判定） */
const URL_ATTRS = ['href', 'src', 'xlink:href', 'action', 'formaction', 'data', 'srcdoc', 'poster', 'background']

/** 浏览器会当作脚本或本地文件执行的协议（data:image/* 为正常图片，不在此列） */
const DANGEROUS_PROTOCOL = /^\s*(?:javascript|vbscript|file|data\s*:\s*text\/html)\s*:/i

/** 断言产物解析成 DOM 后无危险内容；返回根节点供调用方追加正向断言 */
function expectSanitizedDom(html: string, where: string): HTMLElement {
  const host = toDom(html)
  for (const el of Array.from(host.querySelectorAll(DANGEROUS_ELEMENTS))) {
    expect.fail(`${where}：不应出现 <${el.tagName.toLowerCase()}>`)
  }
  for (const el of Array.from(host.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const tag = el.tagName.toLowerCase()
      expect(
        name.startsWith('on'),
        `${where}：<${tag}> 不应有事件属性 ${attr.name}`,
      ).toBe(false)
      if (URL_ATTRS.includes(name)) {
        expect(
          DANGEROUS_PROTOCOL.test(attr.value),
          `${where}：<${tag} ${name}> 不应为危险协议（实际值：${attr.value}）`,
        ).toBe(false)
      }
    }
  }
  return host
}

const BOTH_BREAKS = [true, false] as const

// ---------------------------------------------------------------------------
// ① 原始 HTML 不被解析（锁 markdown-it html:false）
// ---------------------------------------------------------------------------

describe('① 原始 HTML 不被解析 —— 输出保持转义文本', () => {
  const RAW_TAGS = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(1)</script>',
    '<iframe src="//evil.example"></iframe>',
  ]

  it.each(BOTH_BREAKS)('breaks=%s', (breaks) => {
    for (const raw of RAW_TAGS) {
      const where = `breaks=${breaks} 输入=${JSON.stringify(raw)}`
      const html = renderMarkdown(`${raw}\n\ntail`, { breaks })
      // 字符串形态：标签被转义（html:true 时此处会直接输出 <img …>）
      expect(html, `${where}：应输出转义后的标签`).toContain('&lt;')
      for (const tag of ['<img', '<script', '<iframe']) {
        expect(html, `${where}：不应输出原始标签 ${tag}`).not.toContain(tag)
      }
      // DOM 形态：解析后不存在这些元素，且原文以字面文本保留
      const host = expectSanitizedDom(html, where)
      expect(host.querySelector('img, script, iframe'), `${where}：不应解析出元素`).toBeNull()
      expect(host.textContent, `${where}：原文应以字面文本保留`).toContain(raw)
    }
  })
})

// ---------------------------------------------------------------------------
// ② renderMarkdown 必经 DOMPurify（锁 sanitize 调用本身）
// ---------------------------------------------------------------------------

// 区分向量：markdown-it 的 validateLink 只黑名单 javascript / vbscript / file / data，
// magnet: 被放行；DOMPurify 的协议白名单不含 magnet:，会移除 href。
// → 若删掉 renderMarkdown 里的 DOMPurify.sanitize，<a> 会带着 href 出来。
const PROBE_URL = 'magnet:?xt=urn:btih:0123456789abcdef'

describe('② renderMarkdown 必经 DOMPurify —— 用协议白名单差异区分', () => {
  it.each(BOTH_BREAKS)('breaks=%s', (breaks) => {
    const where = `breaks=${breaks}`
    const html = renderMarkdown(`[x](${PROBE_URL})`, { breaks })

    // 向量有效性自检：markdown-it 必须确实渲染出了 <a>，否则本用例失去区分力（防空转）
    const a = toDom(html).querySelector('a')
    expect(a, `${where}：markdown-it 应渲染出 <a>（否则该向量失效）`).not.toBeNull()
    expect(a!.textContent).toBe('x')

    expect(
      a!.getAttribute('href'),
      `${where}：DOMPurify 协议白名单应移除 magnet: 的 href`,
    ).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// ③ 恶意 Markdown 输入的产物解析成 DOM 后无危险内容（行为锁定）
// ---------------------------------------------------------------------------

describe('③ 恶意 Markdown 输入 → 产物无危险元素 / 事件属性 / 危险协议', () => {
  const PAYLOADS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)></svg>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<a href="javascript:alert(1)">c</a>',
    '[c](javascript:alert(1))',
    '[c](JaVaScRiPt:alert(1))',
    '[c](vbscript:msgbox(1))',
    '[c](file:///etc/passwd)',
    '[c](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '![i](javascript:alert(1))',
    // 链接 title 内的属性注入：引号必须被转义，不能长出 onmouseover 属性
    '[c](http://ok.example "t\\" onmouseover=\\"alert(1)")',
  ]

  it.each(BOTH_BREAKS)('breaks=%s', (breaks) => {
    for (const payload of PAYLOADS) {
      const where = `breaks=${breaks} 输入=${JSON.stringify(payload)}`
      const html = renderMarkdown(`${payload}\n\ntail`, { breaks })
      const host = expectSanitizedDom(html, where)
      // 正向断言：正常内容仍在（不是靠清空输出换取安全）
      expect(host.textContent, `${where}：正文 tail 应保留`).toContain('tail')
    }
  })
})
