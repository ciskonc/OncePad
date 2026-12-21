// @vitest-environment jsdom
// ============================================================================
// core/syntax/preview-renderer.test.ts —— M5-2b-3/4 预览渲染入口契约（方案 §9.1）
//
// 用假 analyzer（注入）覆盖：baseline、仅块同步、行内装饰生效、N-4 超限不干跑、
// 装饰触顶聚合提示、metrics/budget 返回、unavailable 回落 baseline、notices 透传。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderWithSyntaxPacks, syntaxNow, listFusedRules, listRetryRules, recheckRule, type SyntaxRuntime } from './preview-renderer'
import { renderMarkdown } from '../markdown/index'
import { clearInstanceCache } from './compiler'
import { MAX_ANALYZE_CHARS } from './limits'
import type { Analyzer, AnalyzeRequest, AnalyzeResult } from './analyzer'
import type { InlineTables, InlineRuleTable } from './inline-plugin'
import type { SyntaxEntry, SyntaxPackageSource, ContainerDecl, InlineRuleDecl } from './types'

const noteDecl: ContainerDecl = { kind: 'container', name: 'note', title: 'Note', tone: 'info', maxNesting: 3 }
// 模式核心起始于终止符 '#'（markdown-it text 规则停在终止符前，inline 插件方得匹配；
// 纯字母/中文起始模式会被 text 规则吞掉 —— 见 M5-IMPLEMENTATION 已知限制）
const issueDecl: InlineRuleDecl = { id: 'issue', pattern: '#(\\d+)', flags: 'u' }

function entry (
  id: string,
  opts: { enabled?: boolean; invalid?: string; blocks?: ContainerDecl[]; inline?: InlineRuleDecl[]; values?: Record<string, string | boolean> } = {},
): SyntaxEntry {
  const source = {
    schemaVersion: 1, id, name: id, version: '1.0.0',
    ...(opts.blocks ? { blocks: opts.blocks } : {}),
    ...(opts.inline ? { inline: opts.inline } : {}),
  } as SyntaxPackageSource
  return {
    source, enabled: opts.enabled ?? false, values: opts.values ?? {},
    installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...(opts.invalid ? { invalid: opts.invalid } : {}),
  }
}

function runtime (packages: SyntaxEntry[], loaded = true): SyntaxRuntime {
  return { loaded, revision: 1, packages }
}

// --- 假 analyzer -------------------------------------------------------------

interface FakeAnalyzerOpts {
  tables?: InlineTables
  unavailable?: boolean
  superseded?: boolean
  notices?: AnalyzeResult['notices']
}

function makeFakeAnalyzer (opts: FakeAnalyzerOpts = {}): Analyzer & { analyzeCalls: number; lastReq: AnalyzeRequest | null } {
  // 注意：用自身属性（不展开 state），否则 analyze 内更新的是闭包副本、外部读不到
  const analyzer: Analyzer & { analyzeCalls: number; lastReq: AnalyzeRequest | null } = {
    analyzeCalls: 0,
    lastReq: null,
    async analyze (req: AnalyzeRequest): Promise<AnalyzeResult> {
      analyzer.analyzeCalls++
      analyzer.lastReq = req
      return {
        tables: opts.tables ?? new Map(),
        notices: opts.notices ?? [],
        budget: { estimatedMatches: 0, estimatedCaptureBytes: 0, rawMatchesUsed: 0, rawCaptureBytesUsed: 0 },
        unavailable: opts.unavailable ?? false,
        superseded: opts.superseded ?? false,
      }
    },
    recheck: () => true,
    isUnavailable: () => opts.unavailable ?? false,
    isFused: () => false,
    listFused: () => ({}),
    listRetry: () => ({}),
    dispose: () => undefined,
  }
  return analyzer
}

describe('renderWithSyntaxPacks —— baseline（无包/未加载/invalid）', () => {
  it('无启用包 → 与 renderMarkdown 逐字节一致，无 op-* 类', async () => {
    const text = '# hi\n\n**bold**\n\n`code`\n'
    const r = await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: false, blocks: [noteDecl] })]))
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.html).not.toContain('op-container')
    expect(r.status).toBe('ok')
    expect(r.fingerprint).toBe('')
  })

  it('loaded=false → baseline', async () => {
    const text = ':::note\nx\n:::'
    const r = await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: true, blocks: [noteDecl] })], false))
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.html).not.toContain('op-container')
  })

  it('invalid 条目被过滤 → baseline', async () => {
    const text = ':::note\nx\n:::'
    const r = await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: true, invalid: 'E_SYNTAX_TYPE', blocks: [noteDecl] })]))
    expect(r.html).toBe(renderMarkdown(text, {}))
  })
})

describe('renderWithSyntaxPacks —— 仅块容器同步', () => {
  it('仅块启用 → 同步语法渲染（不建 Worker、不干跑）', async () => {
    clearInstanceCache()
    const r = await renderWithSyntaxPacks(':::note\nhello\n:::', {}, runtime([entry('p', { enabled: true, blocks: [noteDecl] })]))
    expect(r.html).toContain('op-container op-tone-info op-block-note')
    expect(r.html).toContain('hello')
    expect(r.status).toBe('ok')
    expect(r.fingerprint).not.toBe('')
    expect(r.metrics.actualDecorations).toBe(0)
  })
})

describe('renderWithSyntaxPacks —— 行内装饰（假 analyzer 供 tables）', () => {
  it('含行内规则 + analyzer 供 tables → 装饰生效', async () => {
    clearInstanceCache()
    const content = 'see #123 now'
    const table: InlineRuleTable = {
      ruleKey: 'p/issue/h', pkgId: 'p', ruleId: 'issue', leadGuard: false,
      matches: [{ start: 4, len: 4, captures: ['123'] }],
    }
    const analyzer = makeFakeAnalyzer({ tables: new Map([[content, [table]]]) })
    const r = await renderWithSyntaxPacks('see #123 now', {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })]), analyzer)
    expect(r.html).toContain('op-syn-inline')
    expect(analyzer.analyzeCalls).toBe(1)
    expect(r.metrics.actualDecorations).toBe(1)
    expect(r.status).toBe('ok')
  })

  it('干跑收集 contents + occurrences（重复段落 → occurrences 加权）', async () => {
    clearInstanceCache()
    const para = 'see #123 now'
    const text = Array.from({ length: 5 }, () => para).join('\n\n')
    const analyzer = makeFakeAnalyzer({})
    await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })]), analyzer)
    // 干跑应收集 1 个 unique content（重复 5 次）→ occurrences=[5]；Σ occurrences = inline token 总数
    expect(analyzer.lastReq).toBeDefined()
    expect(analyzer.lastReq!.contents).toEqual([para])
    expect(analyzer.lastReq!.occurrences).toEqual([5])
    expect(analyzer.lastReq!.occurrences.reduce((a, b) => a + b, 0)).toBe(5)
    expect(analyzer.lastReq!.contentHash).toMatch(/^[0-9a-f]+$/)
  })

  it('N-4：超 MAX_ANALYZE_CHARS → 不干跑、不 analyze、块容器仍生效、doc-too-large', async () => {
    clearInstanceCache()
    const big = ':::note\n' + 'x'.repeat(MAX_ANALYZE_CHARS + 100) + '\n:::'
    const analyzer = makeFakeAnalyzer({})
    const r = await renderWithSyntaxPacks(big, {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })]), analyzer)
    expect(analyzer.analyzeCalls).toBe(0) // 未调用 analyze（不干跑、不建 Worker）
    expect(r.html).toContain('op-block-note') // 块容器仍生效
    expect(r.notices.some((n) => n.kind === 'doc-too-large')).toBe(true)
    expect(r.status).toBe('partial')
    expect(r.metrics.actualDecorations).toBe(0)
  })

  it('装饰触顶 → actualDecorations=8000 + decoration-cap 聚合提示 + status partial', async () => {
    clearInstanceCache()
    // 200 段相同内容（每段 50 匹配）→ 候选 10000 > 8000 → 触顶
    const paraParts: string[] = []
    const matches = []
    for (let i = 0; i < 50; i++) { paraParts.push('#x'); matches.push({ start: i * 3, len: 2, captures: [] }) }
    const para = paraParts.join(' ')
    const text = Array.from({ length: 200 }, () => para).join('\n\n')
    const table: InlineRuleTable = { ruleKey: 'p/dec/h', pkgId: 'p', ruleId: 'dec', leadGuard: false, matches }
    const decDecl: InlineRuleDecl = { id: 'dec', pattern: 'x', flags: 'u' }
    const analyzer = makeFakeAnalyzer({ tables: new Map([[para, [table]]]) })
    const r = await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [decDecl] })]), analyzer)
    expect(r.metrics.actualDecorations).toBe(8000)
    expect(r.metrics.droppedByDecorationCap).toBe(true)
    expect(r.notices.some((n) => n.kind === 'budget-exhausted' && n.reason === 'decoration-cap')).toBe(true)
    expect(r.status).toBe('partial')
    const spanCount = (r.html.match(/op-syn-inline/g) || []).length
    expect(spanCount).toBe(8000)
  })

  it('analyzer unavailable → 回落 baseline + worker-unavailable 提示 + status fallback', async () => {
    clearInstanceCache()
    const text = 'see #123 now'
    const analyzer = makeFakeAnalyzer({ unavailable: true })
    const r = await renderWithSyntaxPacks(text, {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })]), analyzer)
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.status).toBe('fallback')
    expect(r.notices.some((n) => n.kind === 'worker-unavailable')).toBe(true)
    expect(r.html).not.toContain('op-syn-inline')
  })

  it('analyzer notices 透传 + status partial', async () => {
    clearInstanceCache()
    const analyzer = makeFakeAnalyzer({ notices: [{ kind: 'rule-fused', pkgId: 'p', ruleId: 'issue', reason: 'timeout' }] })
    const r = await renderWithSyntaxPacks('see #123 now', {}, runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })]), analyzer)
    expect(r.status).toBe('partial')
    expect(r.notices.some((n) => n.kind === 'rule-fused' && n.ruleId === 'issue')).toBe(true)
  })
})

describe('P1-1 模块级查询 / 重检入口', () => {
  it('syntaxNow 返回有限数（performance.now 优先，回退 Date.now）', () => {
    expect(Number.isFinite(syntaxNow())).toBe(true)
  })

  it('模块 analyzer 未创建时查询入口安全返回空 / false（不主动创建 Worker）', () => {
    // 本文件全部注入假 analyzer（renderWithSyntaxPacks 第 4 参），moduleAnalyzer
    // 始终未创建 → 入口返回空快照 / false（懒创建语义，不无谓拉起 Worker）
    expect(typeof listFusedRules()).toBe('object')
    expect(listFusedRules()).toEqual({})
    expect(listRetryRules()).toEqual({})
    expect(recheckRule('p/r/h')).toBe(false)
  })
})
