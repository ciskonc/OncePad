// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.math-pairing.test.ts —— KaTeX L2 r1
//   P1 缺陷回归：$$ 行两两配对在「≥2 个数学块」文档下丢失奇数索引 $$ 行
//   （L2 oncepad-l2-katex-r1 K1：liveBasicMd 3 块文档 live 仅 2 个渲染块，第二块
//   误把行 9-13「普通段落乙」配成 math 块；中文块与 \frac 块显示源码）。
//
// 根因：mathBlocksFromFroms 配对分支 `i += 2` 与循环末尾统一的 `i += 1` 叠加成
//   i += 3，跳过奇数索引的 $$ 行（[a,b,c,d,e,f] → 配 (a,b)+(d,e)，跳过 c、f）。
//   现有 atomic-blocks.test.ts 的 math 用例均只用 1 个块（2 个 $$），单块在 bug
//   版本下恰好正确，故漏网。本测试用 liveBasicMd 同款结构锁定配对正确性。
//
// 覆盖（lead 要求）：
//   - ≥3 块文档（liveBasicMd：3 块 + 中间普通段落）→ 3 块各 content 正确，
//     无块吞普通段落；
//   - 2 / 4 块文档（原 bug 下 4 个 $$ 即跳过第 3 个）；
//   - 相邻块（$$ 行间仅空行）；
//   - 奇数个 $$ 行 → 末块未闭合到文尾；
//   - 行内 $...$ 混排不干扰独占行 $$ 配对。
//
// 变异自检锚点（把 mathBlocksFromFroms 的 i += 2 改回 + i += 1 叠加 / 改 i += 1 →
// 本测试多块用例红）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { findAtomicBlocks } from './atomic-blocks'

function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

/** 取 math 块（findAtomicBlocks 已按 from 升序去重叠） */
function mathBlocks(doc: string) {
  return findAtomicBlocks(stateWith(doc)).filter((b) => b.kind === 'math')
}

describe('L2 r1 P1 回归 · $$ 行两两配对（≥2 块）', () => {
  // liveBasicMd 同款结构（L2 scaffold drive-katex.mjs L433-441）：
  // 3 个独占行 $$ 块 + 中间普通段落甲/乙
  const liveBasicMd = [
    '$$', 'E=mc^2', '$$', '',
    '普通段落甲，公式块之后的文字。', '',
    '$$', '\\text{中文公式} + x^2', '$$', '',
    '普通段落乙。', '',
    '$$', '\\frac{\\sum_{i=1}^{n} i}{\\sqrt{n+1}}', '$$', '',
  ].join('\n')

  it('★ liveBasicMd（3 块 + 中间普通段落）→ 3 个 math 块各 content 正确', () => {
    const blocks = mathBlocks(liveBasicMd)
    expect(blocks).toHaveLength(3)
    expect(blocks[0].content).toBe('E=mc^2')
    expect(blocks[1].content).toBe('\\text{中文公式} + x^2')
    expect(blocks[2].content).toBe('\\frac{\\sum_{i=1}^{n} i}{\\sqrt{n+1}}')
  })

  it('★ 无块吞掉普通段落（L2 K1 现象：错误块曾把「普通段落乙」当 TeX 渲染）', () => {
    const blocks = mathBlocks(liveBasicMd)
    for (const b of blocks) {
      expect(b.source, `块 source 不应含普通段落甲`).not.toContain('普通段落甲')
      expect(b.source, `块 source 不应含普通段落乙`).not.toContain('普通段落乙')
    }
  })

  it('2 块文档 → 2 个 math 块正确（原 bug 下 4 个 $$ 跳过第 3 个）', () => {
    const doc = '$$\na\n$$\n\n中间段落\n\n$$\nb\n$$'
    const blocks = mathBlocks(doc)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].content).toBe('a')
    expect(blocks[1].content).toBe('b')
    expect(blocks[1].source).not.toContain('中间段落')
  })

  it('4 块文档 → 4 个 math 块各 content 正确', () => {
    const doc = '$$\n1\n$$\n\n$$\n2\n$$\n\n$$\n3\n$$\n\n$$\n4\n$$'
    const blocks = mathBlocks(doc)
    expect(blocks).toHaveLength(4)
    expect(blocks.map((b) => b.content)).toEqual(['1', '2', '3', '4'])
  })

  it('相邻块（$$ 行间仅空行）→ 正确配对', () => {
    const doc = '$$\na\n$$\n\n$$\nb\n$$'
    const blocks = mathBlocks(doc)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].content).toBe('a')
    expect(blocks[1].content).toBe('b')
  })

  it('奇数个 $$ 行 → 末块未闭合延伸到文尾', () => {
    const doc = '$$\na\n$$\n\n$$\nb\n$$\n\n$$\nunclosed tail'
    const blocks = mathBlocks(doc)
    expect(blocks).toHaveLength(3)
    expect(blocks[0].content).toBe('a')
    expect(blocks[1].content).toBe('b')
    expect(blocks[2].content).toBe('unclosed tail')
  })

  it('行内 $...$ 混排不干扰独占行 $$ 配对', () => {
    const doc = '行内 $x$ 公式\n\n$$\na\n$$\n\n行内 $y$\n\n$$\nb\n$$'
    const blocks = mathBlocks(doc)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].content).toBe('a')
    expect(blocks[1].content).toBe('b')
  })
})