// @vitest-environment node
// ============================================================================
// core/kernel/cm6/commands.test.ts —— ② 标题 # Backspace 去标记 + ④ Typora 空行 Enter
//
// ★ M1 新增（纪律①）。覆盖：deleteHeadingMarkupBackward 的触发/不触发表、
//   oncepadEnter 的 Typora 分支、isPlainParagraphAt 判定。
//   注入缺陷（删除范围错 / Typora 分支误触发 / 段落判定漏代码块）应使对应用例红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES, type StateCommand, type Transaction, type Extension } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  deleteHeadingMarkupBackward,
  oncepadEnter,
  isPlainParagraphAt,
  typoraBlankLineFacet,
} from './commands'

function runCommand(cmd: StateCommand, state: ES): { state: ES; handled: boolean } {
  let next = state
  const handled = cmd({
    state,
    dispatch: (tr: Transaction) => {
      next = tr.state
    },
  })
  return { state: next, handled }
}

function stateWith(doc: string, cursor?: number, typora = false): ES {
  const exts: Extension[] = [markdown({ base: markdownLanguage, extensions: [GFM] })]
  if (typora) exts.push(typoraBlankLineFacet.of({ enabled: true }))
  const s = EditorState.create({ doc, extensions: exts })
  if (cursor !== undefined) return s.update({ selection: { anchor: cursor } }).state
  return s
}

describe('M1 ② 标题 # 的 Backspace 去标记（§24.4 前置 2）', () => {
  it('"# Title" 光标在 "# " 后 → 删除 # 与空格，得 "Title"', () => {
    const s = stateWith('# Title', 2)
    const { state: s2, handled } = runCommand(deleteHeadingMarkupBackward, s)
    // 变异自检：删除范围若不含空格或不含 # → 红
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('Title')
    expect(s2.selection.main.head).toBe(0)
  })

  it('"## Sub" 光标在 "## " 后 → 删除 ## 与空格', () => {
    const s = stateWith('## Sub', 3)
    const { state: s2, handled } = runCommand(deleteHeadingMarkupBackward, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('Sub')
  })

  it('光标在 ## 之内（##|）→ 仍可删除整个标记', () => {
    const s = stateWith('## Sub', 2) // 光标在两个 # 之后、空格之前
    const { state: s2, handled } = runCommand(deleteHeadingMarkupBackward, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('Sub')
  })

  it('光标在内容区（标题文字中）→ 不处理（handled=false，交默认 Backspace）', () => {
    const s = stateWith('# Title', 5) // 光标在 'Tit' 后
    const { handled } = runCommand(deleteHeadingMarkupBackward, s)
    // 变异自检：若无条件删除标记 → 此断言红
    expect(handled).toBe(false)
  })

  it('光标在行首（# 之前）→ 不处理', () => {
    const s = stateWith('# Title', 0)
    const { handled } = runCommand(deleteHeadingMarkupBackward, s)
    expect(handled).toBe(false)
  })

  it('非标题行 → 不处理', () => {
    const s = stateWith('plain text', 3)
    const { handled } = runCommand(deleteHeadingMarkupBackward, s)
    expect(handled).toBe(false)
  })

  it('非空选区 → 不处理', () => {
    const s = stateWith('# Title', 2)
    const s2 = s.update({ selection: { anchor: 0, head: 4 } }).state
    const { handled } = runCommand(deleteHeadingMarkupBackward, s2)
    expect(handled).toBe(false)
  })

  it('列表标记 "- " 不被本命令处理（交官方 deleteMarkupBackward）', () => {
    const s = stateWith('- item', 2)
    const { handled } = runCommand(deleteHeadingMarkupBackward, s)
    expect(handled).toBe(false)
  })
})

describe('M1 ④ isPlainParagraphAt 普通段落判定', () => {
  it('普通文本行 → true', () => {
    expect(isPlainParagraphAt(stateWith('hello world', 5), 5)).toBe(true)
  })

  it('标题行 → false', () => {
    expect(isPlainParagraphAt(stateWith('# Title', 3), 3)).toBe(false)
  })

  it('列表项行 → false', () => {
    expect(isPlainParagraphAt(stateWith('- item', 3), 3)).toBe(false)
    expect(isPlainParagraphAt(stateWith('1. item', 3), 3)).toBe(false)
  })

  it('引用行 → false', () => {
    expect(isPlainParagraphAt(stateWith('> quote', 3), 3)).toBe(false)
  })

  it('代码块内 → false', () => {
    const s = stateWith('```js\ncode here\n```')
    // 光标在 code 行（第 2 行）
    const line2 = s.doc.line(2)
    expect(isPlainParagraphAt(s, line2.from + 2)).toBe(false)
  })

  it('表格内 → false', () => {
    const s = stateWith('| A | B |\n| --- | --- |\n| 1 | 2 |')
    const line1 = s.doc.line(1)
    expect(isPlainParagraphAt(s, line1.from + 2)).toBe(false)
  })
})

describe('M1 ④ Typora 式空行 Enter（§5.2 / D11）', () => {
  it('默认（关）：普通段落 Enter 放行（handled=false，交默认插单个 \\n）', () => {
    const s = stateWith('hello world', 5, false)
    const { handled } = runCommand(oncepadEnter, s)
    expect(handled).toBe(false)
  })

  it('开启：普通段落 Enter 插入空行 \\n\\n', () => {
    const s = stateWith('ab', 1, true) // 光标在 a|b 之间
    const { state: s2, handled } = runCommand(oncepadEnter, s)
    // 变异自检：Typora 分支若未触发或插入内容错 → 红
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('a\n\nb')
    expect(s2.selection.main.head).toBe(3)
  })

  it('开启：列表项 Enter 仍放行（不插空行，交官方续行）', () => {
    const s = stateWith('- item', 6, true)
    const { handled } = runCommand(oncepadEnter, s)
    // 变异自检：若 Typora 分支误吞列表项 → 红
    expect(handled).toBe(false)
  })

  it('开启：标题行 Enter 仍转正文（插单个 \\n，不受 Typora 影响）', () => {
    const s = stateWith('# Title', 7, true)
    const { state: s2, handled } = runCommand(oncepadEnter, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('# Title\n')
  })

  it('开启：代码块内 Enter 放行', () => {
    const s = stateWith('```js\ncode\n```')
    const line2 = s.doc.line(2)
    const s2 = s.update({ selection: { anchor: line2.from + 4 } }).state
    const { handled } = runCommand(oncepadEnter, s2)
    expect(handled).toBe(false)
  })
})