// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/heading-line-deco.test.ts —— 标题行级装饰单测
//
// ★ 审查修复回归（缺陷二）：live 模式标题层级视觉区分。preview-model 对
//   ATXHeading1..6 / SetextHeading1..2 产出 `cm-live-heading cm-live-h{level}`
//   的**零长度** line 装饰规格（action='line'，from==to==行首）；buildDecoSet
//   转成 Decoration.line（CM6 LineDecoration 是 point 装饰，强制 to==from）。
//
// 每条断言基于精确 from/to/cls —— 注入缺陷（级别解析错误 / class 缺失 /
// 规格误用整行范围 / buildDecoSet 漏处理 line）对应用例会红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { collectMarkDecos, cursorLineRange, type MarkDecoSpec } from './preview-model'
import { buildDecoSet } from './live-preview'

function stateWith(doc: string, cursor?: number): EditorState {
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
    { cursorReveal, cursorLineFrom: cr.from, cursorLineTo: cr.to, hasCursor: cursor !== null },
    [{ from: 0, to: s.doc.length }],
  )
}

const lines = (specs: MarkDecoSpec[]) => specs.filter((s) => s.action === 'line')
const hides = (specs: MarkDecoSpec[]) => specs.filter((s) => s.action === 'hide')

describe('审查修复 · 标题行级装饰（preview-model 规格层）', () => {
  it('ATX # → 行首零长度 line 装饰 cm-live-heading cm-live-h1', () => {
    const specs = decosFor('# Title', null)
    const ln = lines(specs)
    // 变异自检：行装饰缺失（缺陷二原状）→ 红
    expect(ln.length).toBe(1)
    expect(ln[0].from).toBe(0)
    expect(ln[0].to).toBe(0) // 零长度（CM6 LineDecoration 契约：行首位置）
    expect(ln[0].cls).toBe('cm-live-heading cm-live-h1')
  })

  it('级别 1-6 各自产出 cm-live-h1..h6', () => {
    const docs = ['# a', '## b', '### c', '#### d', '##### e', '###### f']
    const expected = ['cm-live-h1', 'cm-live-h2', 'cm-live-h3', 'cm-live-h4', 'cm-live-h5', 'cm-live-h6']
    docs.forEach((doc, i) => {
      const ln = lines(decosFor(doc, null))
      expect(ln.length, doc).toBe(1)
      // 变异自检：级别解析错误（如 ATXHeading2 误判 h1）→ 红
      expect(ln[0].cls, doc).toBe(`cm-live-heading ${expected[i]}`)
    })
  })

  it('SetextHeading：=== → h1、--- → h2（只装饰标题文本行首）', () => {
    const h1 = lines(decosFor('Title\n===', null))
    expect(h1.length).toBe(1)
    expect(h1[0].cls).toBe('cm-live-heading cm-live-h1')
    expect(h1[0].from).toBe(0)
    expect(h1[0].to).toBe(0) // 零长度行首（'Title' 行；下划线行不装饰）

    const h2 = lines(decosFor('Title\n---', null))
    expect(h2.length).toBe(1)
    expect(h2[0].cls).toBe('cm-live-heading cm-live-h2')
  })

  it('多行文档：每个标题行首独立装饰，普通段落无 line 装饰', () => {
    const specs = decosFor('# A\n## B\npara text', null)
    const ln = lines(specs)
    expect(ln.length).toBe(2)
    expect(ln[0].cls).toBe('cm-live-heading cm-live-h1')
    expect(ln[0].from).toBe(0)
    expect(ln[0].to).toBe(0) // '# A' 行首
    expect(ln[1].cls).toBe('cm-live-heading cm-live-h2')
    expect(ln[1].from).toBe(4)
    expect(ln[1].to).toBe(4) // '## B' 行首
    // 段落行（'para text' 起于 8）无 line 装饰
    expect(ln.some((s) => s.from === 8)).toBe(false)
  })

  it('标题的标记隐藏行为保持不变：HeaderMark hide 规格仍存在（# 隐藏）', () => {
    const specs = decosFor('# Title', null)
    const hm = hides(specs).find((s) => s.from === 0)
    expect(hm).toBeDefined()
    expect(hm!.to).toBe(2) // '#' + ' '
    expect(hm!.revealed).toBe(false)
  })

  it('cursor reveal 不影响 line 装饰；光标在标题行时 # 仍显形', () => {
    const onLine = lines(decosFor('# Title', 3))
    const offLine = lines(decosFor('# Title\nsecond', 8))
    expect(onLine[0].cls).toBe('cm-live-heading cm-live-h1')
    expect(offLine[0].cls).toBe('cm-live-heading cm-live-h1')
    // reveal 仍工作：光标行 HeaderMark 显形
    const hm = hides(decosFor('# Title', 3)).find((s) => s.from === 0)
    expect(hm!.revealed).toBe(true)
  })
})

describe('审查修复 · buildDecoSet 转换层（CM6 Decoration）', () => {
  /** 收集 set 内所有装饰的 class（mark/line 的 spec.class；replace 无 class）。
   *  DecorationSet 的遍历 API 是 between（"touch the region"，含边界接触，
   *  故零长度 line range 也会被报告），不是 iterate。 */
  function collectClasses(set: ReturnType<typeof buildDecoSet>, to: number): string[] {
    const classes: string[] = []
    set.between(0, to, (_from, _to, value) => {
      const spec = (value as unknown as { spec?: { class?: string } }).spec
      if (spec?.class) classes.push(spec.class)
    })
    return classes
  }

  it('line + hide + style 混合：不抛错（排序契约）且各 class 落入 set', () => {
    const specs: MarkDecoSpec[] = [
      { from: 0, to: 0, action: 'line', cls: 'cm-live-heading cm-live-h1' },
      { from: 0, to: 2, action: 'hide', cls: '', revealed: false },
      { from: 2, to: 7, action: 'style', cls: 'cm-live-strong' },
    ]
    // 变异自检：buildDecoSet 漏处理 line / 排序键错误 → RangeSetBuilder 抛
    // "Ranges must be added sorted" 或 class 缺失 → 红
    const set = buildDecoSet(specs)
    expect(set.size).toBeGreaterThanOrEqual(3)
    const classes = collectClasses(set, 7)
    expect(classes).toContain('cm-live-heading cm-live-h1')
    expect(classes).toContain('cm-live-strong')
  })

  it('line 装饰落入 set 时是零长度 point 且位于行首（真实规格输出）', () => {
    // 用 collectMarkDecos 真实输出，锁定「规格层零长度 → buildDecoSet 零长度
    // add → between 报告零长度」全链路。变异自检：规格层误产整行范围 [0,7] →
    // sortDecoSpecs 把它排在 hide 之后 → RangeSetBuilder 排序抛错 → 红。
    const specs = decosFor('# Title', null)
    const set = buildDecoSet(specs)
    let seen = false
    set.between(0, 7, (from, to, value) => {
      const spec = (value as unknown as { spec?: { class?: string } }).spec
      if (spec?.class === 'cm-live-heading cm-live-h1') {
        seen = true
        expect(from).toBe(to) // CM6 LineDecoration 零长度契约
        expect(from).toBe(0) // 行首
      }
    })
    expect(seen).toBe(true)
  })

  it('端到端：collectMarkDecos 真实输出 → buildDecoSet 不抛错且标题 class 落入', () => {
    const doc = '# Title\nbody **bold**'
    const specs = decosFor(doc, null)
    // 变异自检：line 排序/零长度契约破坏 → RangeSetBuilder 抛错 → 红
    const set = buildDecoSet(specs)
    const classes = collectClasses(set, doc.length)
    expect(classes).toContain('cm-live-heading cm-live-h1')
    expect(classes).toContain('cm-live-strong')
    // 红线①：装饰构建不改文档
    expect(stateWith(doc).doc.toString()).toBe(doc)
  })
})