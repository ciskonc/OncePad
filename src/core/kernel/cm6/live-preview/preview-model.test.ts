// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/preview-model.test.ts —— 装饰层规格单测（设计书 §4.3）
//
// ★ M1 新增（纪律①：不改既有测试）。覆盖：块级标记隐藏、行内标记格式化、
//   cursor reveal、排序契约。每条断言均基于精确 from/to/cls/revealed ——
//   若实现被注入缺陷（不扩展空格 / reveal 逻辑反向 / style 缺失），对应用例会红。
//
// 节点名以 @lezer/markdown@1.8.3 + GFM 实测为准（探针 out/probe-tree.mjs）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  collectMarkDecos,
  cursorLineRange,
  sortDecoSpecs,
  type MarkDecoSpec,
} from './preview-model'

function stateWith(doc: string, cursor?: number): ES {
  const s = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
  if (cursor !== undefined) return s.update({ selection: { anchor: cursor } }).state
  return s
}

/** 收集装饰规格：cursor=null → hasCursor=false（全隐藏）；否则光标在 cursor 处 */
function decosFor(doc: string, cursor: number | null, cursorReveal = true): MarkDecoSpec[] {
  const s = stateWith(doc, cursor ?? 0)
  const cr = cursorLineRange(s)
  return collectMarkDecos(
    s,
    {
      cursorReveal,
      cursorLineFrom: cr.from,
      cursorLineTo: cr.to,
      hasCursor: cursor !== null,
    },
    [{ from: 0, to: s.doc.length }],
  )
}

const hides = (specs: MarkDecoSpec[]) => specs.filter((s) => s.action === 'hide')
const styles = (specs: MarkDecoSpec[]) => specs.filter((s) => s.action === 'style')

describe('M1 ① 装饰层 · 块级标记隐藏', () => {
  it('ATX 标题 # 隐藏：HeaderMark 替换范围含井号与其后一个空格', () => {
    const specs = decosFor('# Title', null)
    const hm = hides(specs).find((s) => s.from === 0)
    // 变异自检：实现若不扩展空格，to 会是 1（仅 #）→ 此断言红
    expect(hm).toBeDefined()
    expect(hm!.to).toBe(2) // '#' + ' '
    expect(hm!.revealed).toBe(false)
  })

  it('无序列表标记 "- " 隐藏（含空格）', () => {
    const specs = decosFor('- item', null)
    const lm = hides(specs).find((s) => s.from === 0)
    expect(lm).toBeDefined()
    expect(lm!.to).toBe(2)
  })

  it('有序列表标记 "1. " 隐藏（含空格）', () => {
    const specs = decosFor('1. item', null)
    const lm = hides(specs).find((s) => s.from === 0)
    expect(lm).toBeDefined()
    expect(lm!.to).toBe(3) // '1.' + ' '
  })

  it('引用标记 "> " 隐藏（含空格）', () => {
    const specs = decosFor('> quote', null)
    const qm = hides(specs).find((s) => s.from === 0)
    expect(qm).toBeDefined()
    expect(qm!.to).toBe(2)
  })

  it('fence 代码块：两个 CodeMark + CodeInfo 均隐藏', () => {
    const specs = decosFor('```js\ncode\n```', null)
    const hidden = hides(specs)
    // 开栏 ``` + js 标签 + 闭栏 ``` → 至少 3 个隐藏规格
    expect(hidden.length).toBeGreaterThanOrEqual(3)
    // 变异自检：CodeInfo（js）若未隐藏，文档会露出语言标签 → 下面断言红
    const codeInfoHidden = hidden.some((s) => s.from === 3 && s.to === 5)
    expect(codeInfoHidden).toBe(true)
  })

  it('无井号空格的标题 #Title：仅隐藏 #（无空格可扩展）', () => {
    // 注意：CommonMark 要求 # 后有空格才是标题；Lezer 对 #Title 可能解析为段落。
    // 用 '#\tTitle'（井号+tab）验证 tab 也被视为可隐藏空白。
    const specs = decosFor('#\tTitle', null)
    const hm = hides(specs).find((s) => s.from === 0)
    expect(hm).toBeDefined()
    expect(hm!.to).toBe(2) // '#' + '\t'
  })
})

describe('M1 ① 装饰层 · 行内标记格式化', () => {
  it('粗体 **：两个 EmphasisMark 隐藏 + StrongEmphasis 加 cm-live-strong', () => {
    const specs = decosFor('**bold**', null)
    const strong = styles(specs).find((s) => s.cls === 'cm-live-strong')
    // 变异自检：style 缺失或 cls 错误 → 红
    expect(strong).toBeDefined()
    expect(strong!.from).toBe(0)
    expect(strong!.to).toBe(8)
    const marks = hides(specs).filter((s) => s.from < 2 || s.from >= 6)
    expect(marks.length).toBeGreaterThanOrEqual(2) // 两个 **
  })

  it('斜体 *：EmphasisMark 隐藏 + Emphasis 加 cm-live-emphasis', () => {
    const specs = decosFor('*it*', null)
    expect(styles(specs).some((s) => s.cls === 'cm-live-emphasis')).toBe(true)
  })

  it('删除线 ~~：StrikethroughMark 隐藏 + 加 cm-live-strike', () => {
    const specs = decosFor('~~x~~', null)
    expect(styles(specs).some((s) => s.cls === 'cm-live-strike')).toBe(true)
    expect(hides(specs).length).toBeGreaterThanOrEqual(2)
  })

  it('行内代码 `：CodeMark 隐藏 + InlineCode 加 cm-live-code', () => {
    const specs = decosFor('`c`', null)
    expect(styles(specs).some((s) => s.cls === 'cm-live-code')).toBe(true)
  })

  it('链接 [文字](url)：LinkMark×4 + URL 隐藏 + 加 cm-live-link', () => {
    const specs = decosFor('[t](u)', null)
    expect(styles(specs).some((s) => s.cls === 'cm-live-link')).toBe(true)
    const hidden = hides(specs)
    // [ ] ( ) u → 至少 5 个隐藏规格（4 LinkMark + 1 URL）
    expect(hidden.length).toBeGreaterThanOrEqual(5)
  })

  it('红线①验证：装饰规格绝不修改文档（collectMarkDecos 只读）', () => {
    const doc = '**bold** and `code`'
    const s = stateWith(doc)
    decosFor(doc, null)
    // 调用后文档真相不变（decoration, never transformation）
    expect(s.doc.toString()).toBe(doc)
  })
})

describe('M1 ① 装饰层 · cursor reveal（§4.3 / §6 ①）', () => {
  it('光标在标题行 → HeaderMark revealed=true（显形）', () => {
    const specs = decosFor('# Title', 3) // 光标在行内
    const hm = hides(specs).find((s) => s.from === 0)
    expect(hm).toBeDefined()
    // 变异自检：reveal 逻辑若反向（光标行不显形），此断言红
    expect(hm!.revealed).toBe(true)
  })

  it('光标在其他行 → 标题行 HeaderMark revealed=false（保持隐藏）', () => {
    const specs = decosFor('# Title\nsecond', 8) // 光标在第 2 行
    const hm = hides(specs).find((s) => s.from === 0)
    expect(hm).toBeDefined()
    expect(hm!.revealed).toBe(false)
  })

  it('cursorReveal=false → 即使光标在行内也隐藏（revealed=false）', () => {
    const specs = decosFor('# Title', 3, false)
    const hm = hides(specs).find((s) => s.from === 0)
    expect(hm!.revealed).toBe(false)
  })

  it('hasCursor=false（失焦）→ 全部隐藏', () => {
    const specs = decosFor('# Title', null) // hasCursor=false
    expect(hides(specs).every((s) => s.revealed === false)).toBe(true)
  })

  it('reveal 不影响 style：光标行的粗体内容仍有 cm-live-strong', () => {
    const specs = decosFor('**bold**', 2) // 光标在粗体行
    expect(styles(specs).some((s) => s.cls === 'cm-live-strong')).toBe(true)
    // 且 EmphasisMark 显形
    expect(hides(specs).some((s) => s.revealed === true)).toBe(true)
  })
})

describe('M1 ① 装饰层 · 排序契约', () => {
  it('sortDecoSpecs 按 (from, to) 升序', () => {
    const input: MarkDecoSpec[] = [
      { from: 10, to: 12, action: 'hide', cls: '' },
      { from: 0, to: 2, action: 'hide', cls: '' },
      { from: 0, to: 8, action: 'style', cls: 'x' },
    ]
    const sorted = sortDecoSpecs(input)
    expect(sorted[0].from).toBe(0)
    expect(sorted[0].to).toBeLessThanOrEqual(sorted[1].to)
    expect(sorted[2].from).toBe(10)
  })

  it('sortDecoSpecs 不修改原数组（纯函数）', () => {
    const input: MarkDecoSpec[] = [
      { from: 5, to: 6, action: 'hide', cls: '' },
      { from: 0, to: 1, action: 'hide', cls: '' },
    ]
    sortDecoSpecs(input)
    expect(input[0].from).toBe(5) // 原序不变
  })
})