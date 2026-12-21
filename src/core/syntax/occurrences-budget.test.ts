// @vitest-environment jsdom
// ============================================================================
// core/syntax/occurrences-budget.test.ts —— N-1 专项（方案 §9.1）
//
// 交叉校验三口径：analyzer 加权估算（estimatedMatches = count × occurrences）
// vs 终渲实际装饰（metrics.actualDecorations）vs DOM 实际 .op-syn-inline 计数。
// 候选 <8000 对照（无触顶、与不上限实现一致）+ 候选 >8000（触顶恰 8000）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderWithSyntaxPacks, type SyntaxRuntime } from './preview-renderer'
import { clearInstanceCache } from './compiler'
import type { Analyzer, AnalyzeRequest, AnalyzeResult } from './analyzer'
import type { InlineTables, InlineRuleTable } from './inline-plugin'
import type { SyntaxEntry, SyntaxPackageSource, ContainerDecl, InlineRuleDecl } from './types'

const noteDecl: ContainerDecl = { kind: 'container', name: 'note', title: 'Note', tone: 'info', maxNesting: 3 }
const decDecl: InlineRuleDecl = { id: 'dec', pattern: 'a', flags: 'u' }

function entry (): SyntaxEntry {
  const source = { schemaVersion: 1, id: 'p', name: 'p', version: '1.0.0', blocks: [noteDecl], inline: [decDecl] } as SyntaxPackageSource
  return { source, enabled: true, values: {}, installedAt: '', updatedAt: '' }
}
function runtime (): SyntaxRuntime {
  return { loaded: true, revision: 1, packages: [entry()] }
}

/**
 * 假 analyzer：对单 unique content 提供 perMatches 个匹配，并按 occurrences 加权
 * 计算 budget.estimatedMatches（模拟 N-1 加权口径：count × occurrences）。
 */
function makeWeightedAnalyzer (para: string, perMatches: number): Analyzer & { lastReq: AnalyzeRequest | null } {
  const matches = []
  for (let i = 0; i < perMatches; i++) matches.push({ start: i * 3, len: 2, captures: [] })
  const table: InlineRuleTable = { ruleKey: 'p/dec/h', pkgId: 'p', ruleId: 'dec', leadGuard: false, matches }
  // 注意：用自身属性（不展开 state），否则 analyze 内更新的是闭包副本、外部读不到
  const analyzer: Analyzer & { lastReq: AnalyzeRequest | null } = {
    lastReq: null,
    async analyze (req: AnalyzeRequest): Promise<AnalyzeResult> {
      analyzer.lastReq = req
      // 加权估算：每 content 命中 perMatches，按 occurrences 加权（上界口径）
      const totalOcc = req.occurrences.reduce((a, b) => a + b, 0)
      const estMatches = perMatches * totalOcc
      return {
        tables: new Map([[para, [table]]]) as InlineTables,
        notices: [],
        budget: { estimatedMatches: estMatches, estimatedCaptureBytes: 0, rawMatchesUsed: perMatches * req.contents.length, rawCaptureBytesUsed: 0 },
        unavailable: false,
        superseded: false,
      }
    },
    recheck: () => true, isUnavailable: () => false, isFused: () => false,
    listFused: () => ({}), listRetry: () => ({}), dispose: () => undefined,
  }
  return analyzer
}

// 构造含 perMatches 个 '#a' 匹配的段落（'#' 终止符起始，inline 插件可匹配）
function makePara (perMatches: number): string {
  return Array.from({ length: perMatches }, () => '#a').join(' ')
}

describe('N-1 交叉校验：候选 <8000（无触顶对照）', () => {
  it('100 段 × 10 匹配 = 1000 候选 → actualDecorations=1000=DOM 计数，无触顶', async () => {
    clearInstanceCache()
    const para = makePara(10)
    const text = Array.from({ length: 100 }, () => para).join('\n\n')
    const analyzer = makeWeightedAnalyzer(para, 10)
    const r = await renderWithSyntaxPacks(text, {}, runtime(), analyzer)
    // 干跑：1 个 unique content，occurrences=[100]
    expect(analyzer.lastReq!.contents).toHaveLength(1)
    expect(analyzer.lastReq!.occurrences).toEqual([100])
    // 加权估算 = 10 × 100 = 1000
    expect(r.metrics.estimatedMatches).toBe(1000)
    // 实际装饰 = 100 段 × 10 = 1000（每段独立 StateInline，各 10 匹配）
    expect(r.metrics.actualDecorations).toBe(1000)
    expect(r.metrics.droppedByDecorationCap).toBe(false)
    // DOM 计数 === actualDecorations（交叉校验）
    const spanCount = (r.html.match(/op-syn-inline/g) || []).length
    expect(spanCount).toBe(r.metrics.actualDecorations)
    expect(spanCount).toBe(1000)
    // 无触顶提示，status ok
    expect(r.notices.some((n) => n.reason === 'decoration-cap')).toBe(false)
    expect(r.status).toBe('ok')
  })
})

describe('N-1 交叉校验：候选 >8000（触顶）', () => {
  it('200 段 × 50 匹配 = 10000 候选 → 触顶恰 8000、DOM 计数一致、decoration-cap 提示', async () => {
    clearInstanceCache()
    const para = makePara(50)
    const text = Array.from({ length: 200 }, () => para).join('\n\n')
    const analyzer = makeWeightedAnalyzer(para, 50)
    const r = await renderWithSyntaxPacks(text, {}, runtime(), analyzer)
    // 加权估算 = 50 × 200 = 10000（> 8000，上界口径如实返回）
    expect(r.metrics.estimatedMatches).toBe(10000)
    // 实际装饰硬封顶 8000
    expect(r.metrics.actualDecorations).toBe(8000)
    expect(r.metrics.droppedByDecorationCap).toBe(true)
    const spanCount = (r.html.match(/op-syn-inline/g) || []).length
    expect(spanCount).toBe(8000)
    expect(spanCount).toBe(r.metrics.actualDecorations)
    expect(r.notices.some((n) => n.kind === 'budget-exhausted' && n.reason === 'decoration-cap')).toBe(true)
    expect(r.status).toBe('partial')
  })
})

describe('N-1 加权口径：occ≡1 退化为 raw', () => {
  it('单段落（occurrences=[1]）→ 加权估算 = raw 命中数', async () => {
    clearInstanceCache()
    const para = makePara(5)
    const analyzer = makeWeightedAnalyzer(para, 5)
    const r = await renderWithSyntaxPacks(para, {}, runtime(), analyzer)
    expect(analyzer.lastReq!.occurrences).toEqual([1])
    // occ=1 → 加权 = raw = 5
    expect(r.metrics.estimatedMatches).toBe(5)
    expect(r.metrics.actualDecorations).toBe(5)
    expect(r.metrics.droppedByDecorationCap).toBe(false)
  })
})