// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.test.ts —— 原子块识别 + 表格解析单测
//
// ★ M1 新增（纪律①）。覆盖：表格/Mermaid/数学 $$ 识别、去重叠、管道表解析。
//   每条断言基于精确块边界 —— 注入缺陷（$$ 漏识别 / 分隔行校验缺失）应使对应用例红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { findAtomicBlocks, atomicBlockField } from './atomic-blocks'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'
import { parsePipeTable } from './widgets'

function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

describe('M1 ④ 原子块 · 识别（§4.3）', () => {
  it('管道表格 → table 块，边界覆盖整个表', () => {
    const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |'
    const blocks = findAtomicBlocks(stateWith(doc))
    const table = blocks.find((b) => b.kind === 'table')
    // 变异自检：表格漏识别 → 红
    expect(table).toBeDefined()
    expect(table!.from).toBe(0)
    expect(table!.to).toBe(doc.length)
  })

  it('mermaid fence → diagram 块（info=mermaid）', () => {
    const doc = '```mermaid\ngraph TD;\n```'
    const blocks = findAtomicBlocks(stateWith(doc))
    const d = blocks.find((b) => b.kind === 'diagram')
    expect(d).toBeDefined()
    expect(d!.info).toBe('mermaid')
  })

  it('普通代码块（js）→ 不产生 diagram 块', () => {
    const doc = '```js\nconst x=1\n```'
    const blocks = findAtomicBlocks(stateWith(doc))
    // 变异自检：若把任意 fence 都当 mermaid → 此断言红
    expect(blocks.some((b) => b.kind === 'diagram')).toBe(false)
  })

  it('$$ 围栏 → math 块（Lezer 不认识，行级识别）', () => {
    const doc = '$$\nx^2\n$$'
    const blocks = findAtomicBlocks(stateWith(doc))
    const m = blocks.find((b) => b.kind === 'math')
    // 变异自检：$$ 行级识别漏掉 → 红
    expect(m).toBeDefined()
    expect(m!.from).toBe(0)
    expect(m!.to).toBe(doc.length)
  })

  it('未闭合 $$ → math 块延伸到文档尾', () => {
    const doc = 'text\n$$\nx^2'
    const blocks = findAtomicBlocks(stateWith(doc))
    const m = blocks.find((b) => b.kind === 'math')
    expect(m).toBeDefined()
    expect(m!.to).toBe(doc.length)
  })

  it('块按 from 升序且互不重叠', () => {
    const doc = '| A |\n| --- |\n| 1 |\n\n$$\nx\n$$\n\n```mermaid\ng\n```'
    const blocks = findAtomicBlocks(stateWith(doc))
    expect(blocks.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < blocks.length; i++) {
      expect(blocks[i].from).toBeGreaterThanOrEqual(blocks[i - 1].to)
    }
  })

  it('纯文本 → 无原子块', () => {
    const blocks = findAtomicBlocks(stateWith('just plain text\nno blocks here'))
    expect(blocks).toHaveLength(0)
  })
})

describe('M1 ④ 原子块 · 管道表解析（widgets）', () => {
  it('标准表 → headers + rows', () => {
    const t = parsePipeTable('| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |')
    expect(t).not.toBeNull()
    expect(t!.headers).toEqual(['A', 'B'])
    expect(t!.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ])
  })

  it('无分隔行（次行非 ---）→ null（不误判为表）', () => {
    // 变异自检：分隔行校验若移除，普通文本会被误解析 → 此断言红
    const t = parsePipeTable('| A | B |\n| not | delim |')
    expect(t).toBeNull()
  })

  it('对齐分隔符 :---: / ---: 均合法', () => {
    const t = parsePipeTable('| L | C | R |\n|:---|:---:|---:|\n| a | b | c |')
    expect(t).not.toBeNull()
    expect(t!.headers).toEqual(['L', 'C', 'R'])
    expect(t!.rows[0]).toEqual(['a', 'b', 'c'])
  })

  it('单行（无数据）→ 仍解析出空 rows', () => {
    const t = parsePipeTable('| A |\n| --- |')
    expect(t).not.toBeNull()
    expect(t!.rows).toHaveLength(0)
  })

  it('不足两行 → null', () => {
    expect(parsePipeTable('| A | B |')).toBeNull()
    expect(parsePipeTable('')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// ★ 回归测试：atomicBlockField 在 live 模式 + 原子块下的 StateField 创建
//   （覆盖 Docker Electron 探针发现的 "undefined.point" 运行时崩溃 ——
//    RangeSetBuilder.add 的 value 不可为 undefined；变异注入即红）
// ---------------------------------------------------------------------------
describe('M1 ④ 原子块 · atomicBlockField StateField 集成（回归 .point 崩溃）', () => {
  const liveState = (doc: string): EditorState =>
    EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM] }),
        livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true }),
        livePreviewOptionsField,
        atomicBlockField,
      ],
    })

  it('live 模式 + 表格：StateField 创建不抛错且产生原子范围', () => {
    // 变异自检：若 rangeBuilder.add 的 value 为 undefined，EditorState.create
    // 会在 atomicBlockField.create → computeAtomic → RangeSetBuilder.addInner 抛
    // "Cannot read properties of undefined (reading 'point')" → 此用例红
    const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |'
    const s = liveState(doc)
    const field = s.field(atomicBlockField)
    expect(field.mode).toBe('live')
    expect(field.blocks.some((b) => b.kind === 'table')).toBe(true)
    let rangeCount = 0
    field.ranges.between(0, s.doc.length, () => {
      rangeCount++
    })
    expect(rangeCount).toBeGreaterThanOrEqual(1)
  })

  it('live 模式 + 数学/Mermaid：原子范围数量与块数一致', () => {
    const doc = '$$\nx\n$$\n\n```mermaid\ngraph TD;\n```'
    const s = liveState(doc)
    const field = s.field(atomicBlockField)
    expect(field.blocks.some((b) => b.kind === 'math')).toBe(true)
    expect(field.blocks.some((b) => b.kind === 'diagram')).toBe(true)
    let rangeCount = 0
    field.ranges.between(0, s.doc.length, () => {
      rangeCount++
    })
    expect(rangeCount).toBe(field.blocks.length)
  })

  it('source 模式：不产生原子范围（装饰层停用）', () => {
    const doc = '| A |\n| --- |\n| 1 |'
    const s = EditorState.create({
      doc,
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM] }),
        livePreviewOptionsFacet.of({ mode: 'source', cursorReveal: true }),
        livePreviewOptionsField,
        atomicBlockField,
      ],
    })
    const field = s.field(atomicBlockField)
    expect(field.mode).toBe('source')
    expect(field.blocks).toHaveLength(0)
  })
})