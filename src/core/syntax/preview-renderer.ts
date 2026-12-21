// ============================================================================
// core/syntax/preview-renderer.ts —— M5 L0 预览渲染唯一异步入口（方案 v2.1 §6.1/§6.4）
//
// renderWithSyntaxPacks(text, opts, runtime, analyzerOpt?) → Promise<SyntaxRenderResult>：
//   - 无启用包 / 运行表未加载 → 回落既有 renderMarkdown（baselineHtml，与 M5 前
//     逐字节一致）；
//   - 启用包仅含块容器（无行内规则）→ 同步语法渲染（base + blocks-plugin，不建
//     Worker、不干跑）；
//   - 含行内规则：
//       · N-4：text.length > MAX_ANALYZE_CHARS → 不干跑、不建 Worker，直接终渲
//         块容器（空表）+ 一条 doc-too-large 提示；
//       · 否则干跑（mdDry.parse 收集 inline content → unique contents +
//         occurrences + contentHash）→ analyzer.analyze（Worker 预匹配 + N-1
//         加权预算）→ 终渲（注入 env.__opSyntax 查表）→ DOMPurify + 数学注入；
//       · 装饰触顶（metrics.droppedByDecorationCap）→ 追加一条
//         budget-exhausted/decoration-cap 聚合提示，status='partial'；
//       · analyzer unavailable（Worker 无法就绪）→ 整页回落 baseline + 提示。
//
// M6 导出必须 await 本入口并采用其 html（已过 DOMPurify）；status/notices 供导出
// UI 透出。被 superseded/key 失效的调用由 App 丢弃（requestSeq + key 双重验收）。
//
// 纯渲染层模块；不 import electron / node:* / platform / ui。
// ============================================================================

import { renderMarkdown } from '../markdown/index'
import { renderWithInstance, type RenderMarkdownOptions } from '../markdown/engine'
import { isMathBudgetAllowed } from '../math/scan'
import { buildRuntimeBlockRules, buildRuntimeInlineRules } from './rules-order'
import { getFinalInstance, getDryInstance, syntaxFingerprint } from './compiler'
import { createAnalyzer, createBlobWorker, type Analyzer } from './analyzer'
import type { InlineTables, SyntaxInlineMetrics } from './inline-plugin'
import { MAX_ANALYZE_CHARS } from './limits'
import type { SyntaxEntry, SyntaxNotice, SyntaxMetrics, SyntaxBudget, SyntaxSettingValues } from './types'

/** App 持有的唯一运行态来源（B-P1-6）：一次 syntax:state 的结果 */
export interface SyntaxRuntime {
  loaded: boolean
  revision: number
  packages: SyntaxEntry[]
  storeError?: string
}

export interface SyntaxRenderResult {
  html: string
  /** ok=全部规则正常；partial=有熔断/预算/触顶/超大提示；fallback=回落 baseline */
  status: 'ok' | 'partial' | 'fallback'
  notices: SyntaxNotice[]
  metrics: SyntaxMetrics
  budget: SyntaxBudget
  fingerprint: string
}

const EMPTY_METRICS: SyntaxMetrics = {
  estimatedMatches: 0,
  estimatedCaptureBytes: 0,
  actualDecorations: 0,
  droppedByDecorationCap: false,
}
const EMPTY_BUDGET: SyntaxBudget = {
  estimatedMatches: 0,
  estimatedCaptureBytes: 0,
  rawMatchesUsed: 0,
  rawCaptureBytesUsed: 0,
}

// ---------------------------------------------------------------------------
// 模块级 analyzer（懒创建、跨渲染复用 Worker / fusedSession / retryState）
// ---------------------------------------------------------------------------

let moduleAnalyzer: Analyzer | null = null

/**
 * P1-1：模块 analyzer 同时钟（performance.now 优先，回退 Date.now）。UI 的冷却
 * 倒计时（recheckInfo.lastAttemptAt 由 analyzer 以同时钟写入）必须用同一基准，
 * 否则 Date.now() 与 performance.now() 量级差会使冷却禁用态失效。
 */
export const syntaxNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

function getModuleAnalyzer (): Analyzer {
  if (!moduleAnalyzer) {
    moduleAnalyzer = createAnalyzer({
      now: syntaxNow,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h),
      createWorker: createBlobWorker,
      // M5-2b 阶段 report 为 noop；M5-3 接线 window.electronAPI.syntax.report
      report: () => undefined,
    })
  }
  return moduleAnalyzer
}

// ---------------------------------------------------------------------------
// P1-1：模块 analyzer 的只读查询 / 重检入口（供 App 经协调器动态 import 调用）
// 模块 analyzer 懒创建：尚未渲染过语法预览时 fused/retry 均为空（正确——尚无熔断），
// recheck 返回 false（无从受理）。不在此处主动创建 analyzer（避免无谓 Worker）。
// ---------------------------------------------------------------------------

/** 本会话熔断快照（ruleKey → reason）；analyzer 未创建时为空对象 */
export function listFusedRules (): Record<string, string> {
  return moduleAnalyzer ? moduleAnalyzer.listFused() : {}
}

/** 重检状态快照（ruleKey → { attempts, lastAttemptAt }）；analyzer 未创建时为空对象 */
export function listRetryRules (): Record<string, { attempts: number; lastAttemptAt: number }> {
  return moduleAnalyzer ? moduleAnalyzer.listRetry() : {}
}

/** 用户触发「重新检测」（冷却/每会话上限约束在 analyzer.recheck 内）；未创建时 false */
export function recheckRule (ruleKey: string): boolean {
  return moduleAnalyzer ? moduleAnalyzer.recheck(ruleKey) : false
}

/** fnv1a 32 位 contentHash（只覆盖 unique contents；occurrences 不进哈希） */
function contentHashOf (contents: string[]): string {
  let h = 0x811c9dc5
  const s = contents.join('\u0000')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16)
}

/** 包级参数值（pkgId → values）；inline-plugin 按 rule.pkgId 取 */
function valuesByPkg (packages: SyntaxEntry[]): Record<string, SyntaxSettingValues> {
  const out: Record<string, SyntaxSettingValues> = {}
  for (const e of packages) out[e.source.id] = e.values
  return out
}

function emptyMetrics (): SyntaxInlineMetrics {
  return { decorations: 0, droppedByDecorationCap: false }
}

// ---------------------------------------------------------------------------
// 唯一入口
// ---------------------------------------------------------------------------

export async function renderWithSyntaxPacks (
  text: string,
  opts: RenderMarkdownOptions,
  runtime: SyntaxRuntime,
  analyzerOpt?: Analyzer,
): Promise<SyntaxRenderResult> {
  const enabled = runtime.packages.filter((e) => e.enabled && !e.invalid)

  // 无启用包 / 未加载 → 回落既有 renderMarkdown（与 M5 前逐字节一致）
  if (!runtime.loaded || enabled.length === 0) {
    return { html: renderMarkdown(text, opts), status: 'ok', notices: [], metrics: EMPTY_METRICS, budget: EMPTY_BUDGET, fingerprint: '' }
  }

  const mathRegistered = opts.math !== undefined && isMathBudgetAllowed(text)
  const blocks = buildRuntimeBlockRules(runtime.packages)
  const inlineRules = buildRuntimeInlineRules(runtime.packages)
  const fingerprint = syntaxFingerprint(blocks, inlineRules)
  const breaks = opts.breaks ?? true

  // 仅块容器（无行内规则）→ 同步语法渲染（不建 Worker、不干跑）
  if (inlineRules.length === 0) {
    const md = getFinalInstance(breaks, mathRegistered, blocks, inlineRules)
    const html = renderWithInstance(md, text, opts, {})
    return { html, status: 'ok', notices: [], metrics: EMPTY_METRICS, budget: EMPTY_BUDGET, fingerprint }
  }

  // N-4：超 MAX_ANALYZE_CHARS → 不干跑、不建 Worker，直接终渲块容器（空表）
  if (text.length > MAX_ANALYZE_CHARS) {
    const md = getFinalInstance(breaks, mathRegistered, blocks, inlineRules)
    const env = {
      __opSyntax: {
        tables: new Map() as InlineTables,
        values: valuesByPkg(runtime.packages),
        rules: inlineRules,
        metrics: emptyMetrics(),
      },
    }
    const html = renderWithInstance(md, text, opts, env)
    return {
      html,
      status: 'partial',
      notices: [{ kind: 'doc-too-large', reason: 'text-too-large' }],
      metrics: EMPTY_METRICS,
      budget: EMPTY_BUDGET,
      fingerprint,
    }
  }

  // 干跑：收集 inline token content → unique contents + occurrences（N-1）
  const mdDry = getDryInstance(mathRegistered, blocks)
  const tokens = mdDry.parse(text, {})
  const rawContents: string[] = []
  for (const t of tokens) {
    if (t.type === 'inline' && typeof t.content === 'string') rawContents.push(t.content)
  }
  const contents: string[] = []
  const occurrences: number[] = []
  const indexMap = new Map<string, number>()
  for (const c of rawContents) {
    const idx = indexMap.get(c)
    if (idx === undefined) {
      indexMap.set(c, contents.length)
      contents.push(c)
      occurrences.push(1)
    } else {
      occurrences[idx]++
    }
  }
  const contentHash = contentHashOf(contents)

  // Worker 预匹配 + N-1 加权预算
  const analyzer = analyzerOpt ?? getModuleAnalyzer()
  const analysis = await analyzer.analyze({ contents, occurrences, contentHash, rules: inlineRules })

  // Worker 不可用 → 整页回落 baseline（L0 不生效）
  if (analysis.unavailable) {
    return {
      html: renderMarkdown(text, opts),
      status: 'fallback',
      notices: [{ kind: 'worker-unavailable', reason: 'consecutive-failures' }],
      metrics: EMPTY_METRICS,
      budget: EMPTY_BUDGET,
      fingerprint,
    }
  }
  // superseded（被更新 analyze 覆盖）→ 返回 baseline 安全默认；App 层 key/序号丢弃本结果
  if (analysis.superseded) {
    return { html: renderMarkdown(text, opts), status: 'fallback', notices: [], metrics: EMPTY_METRICS, budget: EMPTY_BUDGET, fingerprint }
  }

  // 终渲：注入 env.__opSyntax（查表 + 按包 values + 装饰计数）
  const metrics: SyntaxInlineMetrics = emptyMetrics()
  const md = getFinalInstance(breaks, mathRegistered, blocks, inlineRules)
  const env = {
    __opSyntax: {
      tables: analysis.tables,
      values: valuesByPkg(runtime.packages),
      rules: inlineRules,
      metrics,
    },
  }
  const html = renderWithInstance(md, text, opts, env)

  // 提示聚合：analyzer notices + 装饰触顶聚合提示（N-1）
  const notices: SyntaxNotice[] = [...analysis.notices]
  if (metrics.droppedByDecorationCap) {
    notices.push({ kind: 'budget-exhausted', reason: 'decoration-cap' })
  }
  const status: SyntaxRenderResult['status'] = notices.length === 0 ? 'ok' : 'partial'

  return {
    html,
    status,
    notices,
    metrics: {
      estimatedMatches: analysis.budget.estimatedMatches,
      estimatedCaptureBytes: analysis.budget.estimatedCaptureBytes,
      actualDecorations: metrics.decorations,
      droppedByDecorationCap: metrics.droppedByDecorationCap,
    },
    budget: analysis.budget,
    fingerprint,
  }
}
