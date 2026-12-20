// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.incremental.test.ts —— ★ U8 性质测试
//   （Batch 5 路 U8 / 纪律「先红后绿」的回归保护）
//
// 契约：docChanged 增量路径（computeAtomicIncremental）的结果必须与全量扫描
//   findAtomicBlocks **逐块一致**（from / to / kind / source / info），在任意随机
//   编辑序列下成立。这是 U8 增量优化（mathFroms mapPos 复用 + 受影响行窗口重判）
//   的正确性底线 —— 注入增量缺陷（窗口判定错误 / mapPos 方向错 / 配对错位）应使
//   对应用例红。
//
// 方法：seeded 伪随机生成编辑序列（插入字符 / 删除区间 / 插入结构行），每步编辑后
//   断言 field.blocks（增量）=== findAtomicBlocks(state)（全量 oracle）。覆盖多种
//   文档结构（表格 / mermaid / $$ 配对 / 图片 / 普通文本混合）× 多个 seed。
//
// 夹具：headless EditorState + live 模式 atomicBlockField（参照 atomic-blocks.test.ts）。
// 小文档下语法树完整，增量路径（ensureTreeForScan）与全量 oracle（ensureFullTree）
// 看到同一棵树，差异只可能来自增量逻辑本身。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  atomicBlockField,
  findAtomicBlocks,
  isU8IncrementalEnabled,
  setU8IncrementalEnabled,
} from './atomic-blocks'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'

function liveState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true }),
      livePreviewOptionsField,
      atomicBlockField,
    ],
  })
}

// ---------------------------------------------------------------------------
// seeded 伪随机（确定性，测试可复现）
// ---------------------------------------------------------------------------

function makeRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    // xorshift32
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x100000000
  }
}

interface Edit {
  from: number
  to: number
  insert: string
}

const STRUCT_LINES = [
  '$$',
  '```mermaid',
  '```',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  'plain text line',
  'x',
]

/** 随机编辑：插入字符 / 删除区间 / 插入结构行（覆盖 $$ / fence / 表格 / 文本） */
function randomEdit(docLen: number, rng: () => number): Edit {
  const r = rng()
  const pos = Math.floor(rng() * (docLen + 1))
  if (r < 0.34) {
    // 插入单个字符（含可能破坏 $$ / fence 的字符）
    const chars = ['a', 'x', '$', '`', '\n', '|', '-', ' ']
    return { from: pos, to: pos, insert: chars[Math.floor(rng() * chars.length)] }
  } else if (r < 0.62) {
    // 删除一个区间（可能跨行 / 删除结构行）
    const to = Math.min(docLen, pos + 1 + Math.floor(rng() * 6))
    return { from: pos, to, insert: '' }
  } else if (r < 0.85) {
    // 插入一行结构（$$ / fence / 表格行 / 文本）
    const line = STRUCT_LINES[Math.floor(rng() * STRUCT_LINES.length)]
    return { from: pos, to: pos, insert: line + '\n' }
  } else {
    // 在行首插入（保证插入的是完整行而非行中片段）
    return { from: pos, to: pos, insert: '\n' + STRUCT_LINES[Math.floor(rng() * STRUCT_LINES.length)] }
  }
}

/** 对文档应用 editCount 步随机编辑，每步断言增量 === 全量 */
function assertIncrementalMatchesFull(doc: string, seed: number, editCount: number): void {
  const rng = makeRng(seed)
  let s = liveState(doc)
  // 初始基线（create 走全量 computeAtomic，mathFroms 基线建立）
  expect(s.field(atomicBlockField).blocks, `seed=${seed} initial`).toEqual(findAtomicBlocks(s))
  for (let k = 0; k < editCount; k++) {
    const text = s.doc.toString()
    const edit = randomEdit(text.length, rng)
    s = s.update({ changes: { from: edit.from, to: edit.to, insert: edit.insert } }).state
    const incremental = s.field(atomicBlockField).blocks
    const full = findAtomicBlocks(s)
    expect(incremental, `seed=${seed} edit=${k} doc=${JSON.stringify(s.doc.toString())}`).toEqual(full)
  }
}

// ---------------------------------------------------------------------------
// 文档种子（覆盖表格 / mermaid / $$ 配对 / 图片 / 块间距）
// ---------------------------------------------------------------------------

const DOC_SEEDS: string[] = [
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntext\n\n$$\nx^2\n$$\n\n```mermaid\ngraph TD;\n```\n\n![img](a.png)',
  '$$\na\n$$\nmiddle\n$$\nb\n$$\n\n| t |\n| --- |\n\nplain',
  '```mermaid\nA-->B\n```\n\n$$\nx\n$$\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntail text here\n',
  '$$\nunclosed math to end',
  '| only |\n| --- |\n| table |\n\n$$\nm1\n$$\n\nmore\n\n$$\nm2\n$$',
  'head\n\n$$\nfirst\n$$\n\nmid\n\n```mermaid\nq\n```\n\n$$\nsecond\n$$\n\nfoot',
]

describe('★ U8 性质测试：随机编辑后增量结果 === 全量扫描结果', () => {
  it('增量开关默认启用', () => {
    expect(isU8IncrementalEnabled()).toBe(true)
  })

  it('多种文档结构 × 多 seed 随机编辑序列：field.blocks 逐块等于 findAtomicBlocks', () => {
    for (let di = 0; di < DOC_SEEDS.length; di++) {
      for (let seed = 1; seed <= 15; seed++) {
        assertIncrementalMatchesFull(DOC_SEEDS[di], seed * 7919 + di * 104729, 25)
      }
    }
  })

  it('长编辑序列（60 步）累积正确性', () => {
    for (let seed = 1; seed <= 8; seed++) {
      assertIncrementalMatchesFull(DOC_SEEDS[seed % DOC_SEEDS.length], seed * 15485863, 60)
    }
  })

  it('开关回滚（setU8IncrementalEnabled(false) → 全量 computeAtomic）结果同样一致', () => {
    setU8IncrementalEnabled(false)
    try {
      for (let di = 0; di < DOC_SEEDS.length; di++) {
        for (let seed = 1; seed <= 6; seed++) {
          assertIncrementalMatchesFull(DOC_SEEDS[di], seed * 31 + di, 20)
        }
      }
    } finally {
      setU8IncrementalEnabled(true)
    }
    expect(isU8IncrementalEnabled()).toBe(true)
  })
})