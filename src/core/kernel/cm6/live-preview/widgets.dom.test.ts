// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/widgets.dom.test.ts —— 原子块 widget 的 DOM 构造安全性回归
//
// ★ 来源：M1 对抗审查（安全与 Electron 路）的变异实证 —— 把 widgets.ts 里的
//   `textContent` 改成 `innerHTML`，全部用例无一变红：widget「只以字面文本写入 DOM」
//   这一安全属性此前没有任何测试守着（设计书 §26.3 第 9 条：改坏实现而测试不红 =
//   断言空转）。
//
// 锁定的契约：live 模式下表格 / 数学 / Mermaid 被整体替换为 widget，其内容来自
//   用户文档（不可信）。widget 的 toDOM() 输出必须满足：
//   ① 不含可执行 / 可外部加载 / 可嵌套文档的元素；
//   ② 不含事件属性，也不含任何可承载 URL 或脚本的属性；
//   ③ 恶意字符串以**字面文本**原样保留（不能靠丢弃内容来换取安全）。
//
// 独立 oracle：读 toDOM() 返回的真实 DOM（元素查询 + 属性遍历 + textContent），
//   不读被测实现自己的任何返回文本。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { TablePreviewWidget, SourcePlaceholderWidget, LoadingPlaceholderWidget, parsePipeTable } from './widgets'

/** 可执行、可加载外部资源、或可嵌套文档的元素（CSS 选择器列表） */
const FORBIDDEN_ELEMENTS =
  'script, img, svg, iframe, object, embed, video, audio, picture, source, link, style, meta, base, ' +
  'form, input, button, textarea, select, a, math, frame, frameset'

/** 可承载 URL / 脚本的属性（事件属性另按 on* 前缀判定） */
const FORBIDDEN_ATTRS = [
  'href', 'src', 'xlink:href', 'action', 'formaction', 'data', 'srcdoc', 'ping',
  'poster', 'background', 'dynsrc', 'lowsrc',
]

/** 恶意载荷：覆盖标签注入、事件属性、危险协议、嵌套文档、样式外链 */
const MALICIOUS = [
  '<img src=x onerror=alert(1)>',
  '<svg onload=alert(1)></svg>',
  '"><script>alert(1)</script>',
  '<a href="javascript:alert(1)">c</a>',
  '<iframe src="data:text/html,<script>alert(1)</script>"></iframe>',
  '<a href="vbscript:msgbox(1)">v</a>',
  '<video><source onerror="alert(1)"></video>',
  '<style>@import url(//evil.example/x.css)</style>',
  '[x](javascript:alert(1))',
]

/** 列出 DOM 中所有违规项（元素 / 事件属性 / URL 承载属性），空数组 = 安全 */
function forbiddenHits(root: HTMLElement): string[] {
  const hits: string[] = []
  for (const el of Array.from(root.querySelectorAll(FORBIDDEN_ELEMENTS))) {
    hits.push(`<${el.tagName.toLowerCase()}>`)
  }
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || FORBIDDEN_ATTRS.includes(name)) {
        hits.push(`${el.tagName.toLowerCase()}[${attr.name}]`)
      }
    }
  }
  return hits
}

/** 安全性 + 保真性双重断言；literal = 应以字面文本出现的原字符串 */
function expectSafeLiteralDom(root: HTMLElement, literal: string, where: string): void {
  expect(
    forbiddenHits(root),
    `${where}：不应出现可执行元素 / 事件属性 / URL 承载属性`,
  ).toEqual([])
  expect(
    root.textContent,
    `${where}：恶意字符串应以字面文本原样保留`,
  ).toContain(literal)
}

// ---------------------------------------------------------------------------
// TablePreviewWidget（表格）：四个写入点中的两个 —— 表头 th / 数据格 td
// ---------------------------------------------------------------------------

describe('TablePreviewWidget.toDOM —— 单元格内容只以字面文本写入', () => {
  it.each(MALICIOUS)('表头 th：%s', (payload) => {
    const dom = new TablePreviewWidget({ headers: [payload], rows: [] }).toDOM()
    expect(dom.querySelectorAll('th')).toHaveLength(1)
    expectSafeLiteralDom(dom, payload, '表头')
  })

  it.each(MALICIOUS)('数据格 td：%s', (payload) => {
    const dom = new TablePreviewWidget({ headers: ['h'], rows: [[payload]] }).toDOM()
    expect(dom.querySelectorAll('td')).toHaveLength(1)
    expectSafeLiteralDom(dom, payload, '数据格')
  })

  it.each(MALICIOUS)('端到端（恶意 Markdown 表格 → parsePipeTable → widget）：%s', (payload) => {
    const md = `| ${payload} | h2 |\n| --- | --- |\n| r1 | ${payload} |`
    const parsed = parsePipeTable(md)
    // 向量有效性自检：载荷必须真的进了表格结构，否则下面的断言是空转
    expect(parsed, 'parsePipeTable 应识别出该表格（否则向量失效）').not.toBeNull()
    expect(parsed!.headers[0]).toBe(payload)
    expect(parsed!.rows[0][1]).toBe(payload)
    expectSafeLiteralDom(new TablePreviewWidget(parsed!).toDOM(), payload, '端到端')
  })
})

// ---------------------------------------------------------------------------
// SourcePlaceholderWidget（数学 / Mermaid 源码占位）：另两个写入点 —— 类型标签 / 源码
// ---------------------------------------------------------------------------

describe('SourcePlaceholderWidget.toDOM —— 类型标签与源码只以字面文本写入', () => {
  it.each(MALICIOUS)('占位源码 pre：%s', (payload) => {
    const dom = new SourcePlaceholderWidget(payload, '$$', 'cm-live-ph-math').toDOM()
    expect(dom.querySelector('pre')).not.toBeNull()
    expectSafeLiteralDom(dom, payload, '占位源码')
  })

  it.each(MALICIOUS)('类型标签 span（来自文档 fence info，同样不可信）：%s', (payload) => {
    const dom = new SourcePlaceholderWidget('x', payload, 'cm-live-ph-diagram').toDOM()
    expect(dom.querySelector('.cm-live-placeholder-tag')).not.toBeNull()
    expectSafeLiteralDom(dom, payload, '类型标签')
  })
})

// ---------------------------------------------------------------------------
// ★ M2 修复（三路对抗审查 C5）：M2 新增的两个 textContent 写入点并入「字面文本
//   写入」变异守护集 —— SourcePlaceholderWidget.failureNote（failed 原因行）与
//   LoadingPlaceholderWidget.label（loading 灰字）。若把这两处写入点改成 innerHTML，
//   本组用例必须变红（与表头 / 数据格 / 占位源码 / 类型标签同一守护口径，
//   设计书 §26.3 第 9 条：改坏实现而测试不红 = 断言空转）。
// ---------------------------------------------------------------------------

describe('M2 新增写入点 · failureNote / label 只以字面文本写入', () => {
  it.each(MALICIOUS)('SourcePlaceholderWidget 失败原因行 div：%s', (payload) => {
    const dom = new SourcePlaceholderWidget('x', '$$', 'cm-live-ph-math', payload).toDOM()
    const note = dom.querySelector('.cm-live-placeholder-failure')
    expect(note, 'failureNote 应渲染原因行（否则向量失效）').not.toBeNull()
    expectSafeLiteralDom(dom, payload, 'failureNote')
  })

  it.each(MALICIOUS)('LoadingPlaceholderWidget 加载文案 span：%s', (payload) => {
    const dom = new LoadingPlaceholderWidget(payload).toDOM()
    const text = dom.querySelector('.cm-live-loading-text')
    expect(text, 'label 应渲染文案 span（否则向量失效）').not.toBeNull()
    expectSafeLiteralDom(dom, payload, 'label')
  })
})
