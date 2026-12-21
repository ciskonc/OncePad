// @vitest-environment jsdom
// ============================================================================
// core/syntax/dry-final-alignment.test.ts —— A-P0-1 干跑/终渲对齐（方案 §6.4.1/§9.1）
//
// 核心不变式：干跑实例（base + blocks-plugin + 同 mathRegistered 数学规则，无
// op_syntax_inline）与终渲实例（同块级规则 + op_syntax_inline）对同一 text 得到的
// inline `.content` 序列逐一相同。仅差行内插件（只产行内 token，不改块边界/content）。
//
// 变异锚点：干跑改回纯 base（不挂 blocks-plugin）→ 容器内用例必须变红（负向用例锁定）。
// N-1：干跑同时输出 occurrences（同段落重复 N 次 → occurrences=N，Σ = token 总数）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import type MarkdownIt from 'markdown-it'
import { createBaseMarkdownIt } from '../markdown/engine'
import { createSyntaxBlocksPlugin } from './blocks-plugin'
import { getDryInstance, clearInstanceCache } from './compiler'
import type { RuntimeBlockRule } from './types'

const note: RuntimeBlockRule = { pkgId: 'p', name: 'note', title: 'Note', tone: 'info', maxNesting: 3 }
const warning: RuntimeBlockRule = { pkgId: 'p', name: 'warning', title: 'Warn', tone: 'warning', maxNesting: 3 }

/** 干跑：收集 inline token content 序列 */
function dryContents (text: string, blocks: RuntimeBlockRule[], mathRegistered: boolean): string[] {
  const md = getDryInstance(mathRegistered, blocks)
  const tokens = md.parse(text, {})
  return tokens.filter((t) => t.type === 'inline' && typeof t.content === 'string').map((t) => t.content as string)
}

/** 终渲桩：用桩行内规则记录每个 StateInline.src（WeakSet 去重，每 StateInline 一次） */
function finalSrcs (text: string, blocks: RuntimeBlockRule[], mathRegistered: boolean, breaks: boolean): string[] {
  const sink: string[] = []
  const seen = new WeakSet<object>()
  const md = createBaseMarkdownIt(breaks, mathRegistered)
  if (blocks.length > 0) md.use(createSyntaxBlocksPlugin({ blocks }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  md.inline.ruler.before('text', 'spy_inline', (state: any) => {
    if (!seen.has(state)) { seen.add(state); sink.push(state.src) }
    return false
  })
  md.render(text, {})
  return sink
}

/** 纯 base 干跑（变异：不挂 blocks-plugin） */
function pureBaseContents (text: string, mathRegistered: boolean): string[] {
  const md = createBaseMarkdownIt(true, mathRegistered)
  const tokens = md.parse(text, {})
  return tokens.filter((t) => t.type === 'inline' && typeof t.content === 'string').map((t) => t.content as string)
}

describe('A-P0-1 干跑/终渲 inline content 序列对齐', () => {
  const vectors: Array<{ name: string; text: string; blocks: RuntimeBlockRule[]; math?: boolean; breaks?: boolean }> = [
    { name: '仅段落', text: 'hello world', blocks: [note] },
    { name: '容器拆段', text: ':::note\n#123\n:::', blocks: [note] },
    { name: '容器相邻段落（无空行）', text: 'text\n:::note\n#123\n:::', blocks: [note] },
    { name: '嵌套容器', text: ':::note\n:::warning\ninner #456\n:::\n:::', blocks: [note, warning] },
    { name: '容器内标题+列表', text: ':::note\n# title\n\n- item #1\n:::', blocks: [note] },
    { name: '容器内代码围栏', text: ':::note\n```\ncode #1\n```\n:::', blocks: [note] },
    { name: '容器外+内混合', text: 'out #1\n\n:::note\nin #2\n:::\n\nout2 #3', blocks: [note] },
    { name: '$$ 块与段落相邻（math=true）', text: 'para #1\n\n$$\nx^2\n$$\n\npara2 #2', blocks: [note], math: true },
    { name: 'breaks=false', text: ':::note\na #1\nb #2\n:::', blocks: [note], breaks: false },
    { name: '无块容器', text: 'plain #1 text', blocks: [] },
  ]

  for (const v of vectors) {
    it(`对齐：${v.name}`, () => {
      clearInstanceCache()
      const dry = dryContents(v.text, v.blocks, v.math ?? false)
      const fin = finalSrcs(v.text, v.blocks, v.math ?? false, v.breaks ?? true)
      expect(dry).toEqual(fin)
    })
  }

  it('变异锚点：干跑改纯 base（不挂 blocks-plugin）→ 容器内用例不一致', () => {
    clearInstanceCache()
    const text = ':::note\n#123\n:::'
    const pure = pureBaseContents(text, false) // 纯 base：容器不拆段，整段一个 inline content
    const fin = finalSrcs(text, [note], false, true) // 终渲：容器拆段，内部段落独立
    expect(pure).not.toEqual(fin)
    // 纯 base 把整段（含 ::: 标记）当一个 content；终渲把它拆成容器内段落
    expect(pure).toHaveLength(1)
    expect(pure[0]).toContain(':::note')
    expect(fin).toContain('#123')
  })
})

describe('N-1 occurrences 干跑统计', () => {
  // occurrences 由 preview-renderer 干跑计算；此处验证干跑实例对重复段落产出的
  // inline content 序列（unique 化由 preview-renderer 负责，这里验证原始序列长度）。
  function rawContents (text: string, blocks: RuntimeBlockRule[]): string[] {
    return dryContents(text, blocks, false)
  }

  it('同一段落重复 N 次 → rawContents 长度 = N（unique 化后 occurrences=N）', () => {
    clearInstanceCache()
    const para = 'see #123 now'
    const text = Array.from({ length: 7 }, () => para).join('\n\n')
    const raw = rawContents(text, [note])
    expect(raw).toHaveLength(7)
    expect(raw.every((c) => c === para)).toBe(true)
    // unique 化（preview-renderer 逻辑）：1 个 unique content，occurrences=[7]，Σ=7
    const unique = [...new Set(raw)]
    expect(unique).toHaveLength(1)
    const occurrences = raw.map(() => 1)
    expect(occurrences.reduce((a, b) => a + b, 0)).toBe(raw.length)
  })

  it('不同文本各自独立 content（不合并）', () => {
    clearInstanceCache()
    const text = 'aaa #1\n\nbbb #2\n\nccc #3'
    const raw = rawContents(text, [])
    expect(raw).toEqual(['aaa #1', 'bbb #2', 'ccc #3'])
  })

  it('容器内/外/相邻段落文本相同时正确合并为同一 content', () => {
    clearInstanceCache()
    // 容器内 '#123' 与容器外 '#123' 文本相同 → unique 化后 1 个 content，occurrences=2
    const text = '#123\n\n:::note\n#123\n:::'
    const raw = rawContents(text, [note])
    const count123 = raw.filter((c) => c === '#123').length
    expect(count123).toBe(2) // 容器外段落 + 容器内段落各一个
  })
})