// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/preview-model.normalize.test.ts —— U6：选区跨
//   标记边界归一化（设计书 §4.4「选区跨标记落回源码把 ** 包进去 → 选区边界
//   归一化到内容节点内」/ M1 §7.5 U6 / plan-all-20261220-v2 §三 U6）
//
// ★ Batch 4 路 E 新增（纪律①：不改既有测试）。锁定 normalizeSelectionToContent
//   的契约：选区端点**严格**落在被隐藏（hide 且未 reveal）标记区间内部时，
//   贴到内容侧边界（就近，平距按选区另一端定向）；端点在边界/外部不动；
//   反向选区与折叠光标各自正确处理；归一化幂等。
//
// 两层覆盖：
//   ① 纯函数层——直接构造 hiddenRanges + 选区，精确断言每个 snap 分支；
//   ② 端到端层——collectMarkDecos 取真实 Lezer 隐藏区间（**/~~/行内代码/链接），
//      断言归一化后 state.sliceDoc 选中文本不再包含标记字符。
//
// 每条断言均基于精确位置——若实现被注入缺陷（不贴边 / 贴错侧 / 破坏折叠态 /
// 把边界上的端点也移动），对应用例会红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  collectMarkDecos,
  normalizeSelectionToContent,
  type DocRange,
} from './preview-model'

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

function stateOf(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

/** 取文档全部被隐藏（hide 且未 reveal）标记区间（hasCursor=false → 全隐藏） */
function hiddenRangesOf(doc: string): DocRange[] {
  const s = stateOf(doc)
  const specs = collectMarkDecos(
    s,
    { cursorReveal: true, cursorLineFrom: 0, cursorLineTo: s.doc.length, hasCursor: false },
    [{ from: 0, to: s.doc.length }],
  )
  return specs
    .filter((sp) => sp.action === 'hide' && !sp.revealed)
    .map((sp) => ({ from: sp.from, to: sp.to }))
}

/** 归一化后选中文本（按 anchor/head 较小→较大切片） */
function selectedText(doc: string, anchor: number, head: number): string {
  const lo = Math.min(anchor, head)
  const hi = Math.max(anchor, head)
  return stateOf(doc).sliceDoc(lo, hi)
}

// ---------------------------------------------------------------------------
// ① 纯函数层：snap 分支逐一锁定
// ---------------------------------------------------------------------------

describe('U6 归一化 · 纯函数层', () => {
  const BOLD: DocRange[] = [
    { from: 0, to: 2 },
    { from: 6, to: 8 },
  ] // 模拟 `**bold**` 的两个 ** 区间

  it('端点偏左（dFrom < dTo）→ 贴 to 标记的 from 边界', () => {
    // head=5 落在 [4,7) 内，5-4=1 < 7-5=2 → 贴 4
    const r = normalizeSelectionToContent([{ from: 4, to: 7 }], { anchor: 1, head: 5 })
    expect(r).toEqual({ anchor: 1, head: 4 })
  })

  it('端点偏右（dTo < dFrom）→ 贴 to 标记的 to 边界', () => {
    // head=6 落在 [4,7) 内，6-4=2 > 7-6=1 → 贴 7
    const r = normalizeSelectionToContent([{ from: 4, to: 7 }], { anchor: 1, head: 6 })
    expect(r).toEqual({ anchor: 1, head: 7 })
  })

  it('平距 + 另一端在标记左侧 → 贴 from（本端是选区尾，向左出标记）', () => {
    // head=7 落在 [6,8) 正中（7-6==8-7），other=anchor=2 < 6 → 贴 6
    const r = normalizeSelectionToContent(BOLD, { anchor: 2, head: 7 })
    expect(r).toEqual({ anchor: 2, head: 6 })
  })

  it('平距 + 另一端在标记右侧 → 贴 to（本端是选区首，向右出标记）', () => {
    // anchor=1 落在 [0,2) 正中，other=head=4 > 2 → 贴 2
    const r = normalizeSelectionToContent(BOLD, { anchor: 1, head: 4 })
    expect(r).toEqual({ anchor: 2, head: 4 })
  })

  it('平距 + 另一端也在标记内/相等 → 默认贴 from', () => {
    // 折叠光标 head=anchor=7 落在 [6,8) 正中，other=7 既不小于 6 也不大于 8 → 贴 6
    const r = normalizeSelectionToContent([{ from: 6, to: 8 }], { anchor: 7, head: 7 })
    expect(r).toEqual({ anchor: 6, head: 6 })
  })

  it('端点恰在标记边界（==from / ==to）→ 不移动', () => {
    const H: DocRange[] = [{ from: 2, to: 5 }]
    expect(normalizeSelectionToContent(H, { anchor: 2, head: 7 })).toEqual({ anchor: 2, head: 7 })
    expect(normalizeSelectionToContent(H, { anchor: 0, head: 5 })).toEqual({ anchor: 0, head: 5 })
  })

  it('端点在标记外部 → 不移动', () => {
    const r = normalizeSelectionToContent(BOLD, { anchor: 3, head: 5 })
    expect(r).toEqual({ anchor: 3, head: 5 })
  })

  it('两端点落在同一标记内部 → 各自就近贴出（覆盖整标记）', () => {
    // anchor=3 偏左贴 0；head=7 偏右贴 10
    const r = normalizeSelectionToContent([{ from: 0, to: 10 }], { anchor: 3, head: 7 })
    expect(r).toEqual({ anchor: 0, head: 10 })
  })

  it('反向选区（head < anchor）→ 两端点各自独立归一化，方向保持', () => {
    // anchor=7 落在 [6,8) 正中，other=head=2 < 6 → 贴 6；head=2 不动
    const r = normalizeSelectionToContent(BOLD, { anchor: 7, head: 2 })
    expect(r).toEqual({ anchor: 6, head: 2 })
    expect(r.head).toBeLessThan(r.anchor) // 仍为反向
  })

  it('折叠光标（anchor == head）→ 归一化后仍折叠', () => {
    const r1 = normalizeSelectionToContent([{ from: 0, to: 2 }], { anchor: 1, head: 1 })
    expect(r1).toEqual({ anchor: 0, head: 0 })
    const r2 = normalizeSelectionToContent([{ from: 6, to: 8 }], { anchor: 7, head: 7 })
    expect(r2).toEqual({ anchor: 6, head: 6 })
    expect(r1.anchor).toBe(r1.head)
    expect(r2.anchor).toBe(r2.head)
  })

  it('空 hiddenRanges → 选区原样返回', () => {
    const r = normalizeSelectionToContent([], { anchor: 3, head: 7 })
    expect(r).toEqual({ anchor: 3, head: 7 })
  })

  it('幂等：归一化结果再归一化不变', () => {
    const once = normalizeSelectionToContent(BOLD, { anchor: 1, head: 7 })
    expect(once).toEqual({ anchor: 2, head: 6 })
    const twice = normalizeSelectionToContent(BOLD, once)
    expect(twice).toEqual(once)
  })

  it('纯函数：不修改输入对象', () => {
    const sel = { anchor: 1, head: 7 }
    const frozen = { ...sel }
    normalizeSelectionToContent(BOLD, sel)
    expect(sel).toEqual(frozen)
  })
})

// ---------------------------------------------------------------------------
// ② 端到端层：真实 Lezer 隐藏区间 + 选中文本断言
// ---------------------------------------------------------------------------

describe('U6 归一化 · 端到端（真实标记）', () => {
  it('跨 ** 粗体：选区尾落在第二个 ** 内 → 贴到内容侧，选中文本不含 **', () => {
    const doc = '**bold**'
    const hidden = hiddenRangesOf(doc)
    expect(hidden).toEqual([
      { from: 0, to: 2 },
      { from: 6, to: 8 },
    ])
    const r = normalizeSelectionToContent(hidden, { anchor: 2, head: 7 })
    expect(r).toEqual({ anchor: 2, head: 6 })
    // 变异自检锚点：若未归一化，slice(2,7)='bold*' 含 *；归一化后 = 'bold'
    expect(selectedText(doc, r.anchor, r.head)).toBe('bold')
    expect(selectedText(doc, r.anchor, r.head)).not.toContain('*')
  })

  it('跨 ** 粗体（反向）：选区首落在第一个 ** 内 → 贴到内容侧，选中文本不含 **', () => {
    const doc = '**bold**'
    const hidden = hiddenRangesOf(doc)
    // 反向选区：anchor=7（尾，落在第二个 ** 内），head=2（首，内容起点）
    const r = normalizeSelectionToContent(hidden, { anchor: 7, head: 2 })
    expect(r).toEqual({ anchor: 6, head: 2 })
    expect(selectedText(doc, r.anchor, r.head)).toBe('bold')
    expect(selectedText(doc, r.anchor, r.head)).not.toContain('*')
  })

  it('跨 ~~ 删除线：选区尾落在第二个 ~~ 内 → 选中文本只剩内容 x', () => {
    const doc = '~~x~~'
    const hidden = hiddenRangesOf(doc)
    expect(hidden).toEqual([
      { from: 0, to: 2 },
      { from: 3, to: 5 },
    ])
    const r = normalizeSelectionToContent(hidden, { anchor: 2, head: 4 })
    expect(r).toEqual({ anchor: 2, head: 3 })
    expect(selectedText(doc, r.anchor, r.head)).toBe('x')
    expect(selectedText(doc, r.anchor, r.head)).not.toContain('~')
  })

  it('行内代码 `c`：单字符标记无内部位置，内容选区不误动', () => {
    const doc = '`c`'
    const hidden = hiddenRangesOf(doc)
    expect(hidden).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 3 },
    ])
    const r = normalizeSelectionToContent(hidden, { anchor: 1, head: 2 })
    expect(r).toEqual({ anchor: 1, head: 2 })
    expect(selectedText(doc, r.anchor, r.head)).toBe('c')
  })

  it('跨链接 URL（长度 3 标记）：选区尾落在 URL 内偏左 → 贴 URL 的 from', () => {
    const doc = '[t](url)'
    const hidden = hiddenRangesOf(doc)
    // URL 区间 [4,7)；选区 (1,5)：head=5 在 URL 内偏左（5-4=1 < 7-5=2）→ 贴 4
    const r = normalizeSelectionToContent(hidden, { anchor: 1, head: 5 })
    expect(r).toEqual({ anchor: 1, head: 4 })
    // URL 字符已不在选区内（选区尾停在 URL 起点）
    expect(selectedText(doc, r.anchor, r.head)).not.toContain('url')
  })

  it('折叠光标落在 ** 内 → 归一化后仍折叠（不产生选区）', () => {
    const doc = '**bold**'
    const hidden = hiddenRangesOf(doc)
    const r = normalizeSelectionToContent(hidden, { anchor: 1, head: 1 })
    expect(r.anchor).toBe(r.head) // 仍折叠
    expect(r.anchor).toBe(0) // 贴到第一个 ** 的 from（平距 + other 相等默认贴 from）
  })

  it('选区完全在内容内 → 原样（不误伤正常选区）', () => {
    const doc = '**bold**'
    const hidden = hiddenRangesOf(doc)
    const r = normalizeSelectionToContent(hidden, { anchor: 2, head: 6 })
    expect(r).toEqual({ anchor: 2, head: 6 })
    expect(selectedText(doc, r.anchor, r.head)).toBe('bold')
  })

  it('光标 reveal 行的标记不隐藏 → 该行标记不参与归一化', () => {
    // cursor 在标记行内时该标记 revealed=true，collectMarkDecos 不产 hide 规格；
    // 此处用 hasCursor=false 的 hiddenRangesOf 已保证全隐藏，另验证 cursor reveal
    // 开启且光标在行内时 hidden 集合缩小（reveal 的 ** 不在 hidden 里）。
    const doc = '**bold**'
    const s = stateOf(doc)
    const cursorLine = s.doc.lineAt(3) // 光标在行内（pos=3 在 bold 中）
    const specs = collectMarkDecos(
      s,
      {
        cursorReveal: true,
        cursorLineFrom: cursorLine.from,
        cursorLineTo: cursorLine.to,
        hasCursor: true,
      },
      [{ from: 0, to: s.doc.length }],
    )
    const hidden = specs
      .filter((sp) => sp.action === 'hide' && !sp.revealed)
      .map((sp) => ({ from: sp.from, to: sp.to }))
    // 光标在唯一一行 → 两个 ** 都 revealed → hidden 为空
    expect(hidden).toEqual([])
    // hidden 为空时选区原样（reveal 兜底：光标进去标记显形，选区无需归一化）
    expect(normalizeSelectionToContent(hidden, { anchor: 1, head: 7 })).toEqual({
      anchor: 1,
      head: 7,
    })
  })
})