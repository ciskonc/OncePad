// ============================================================================
// core/syntax/preview-renderer.ts —— M5 L0 预览渲染唯一异步入口（方案 v2.1 §6.1/§6.4）
//
// renderWithSyntaxPacks(text, opts, runtime) → Promise<SyntaxRenderResult>：
//   - 无启用包 / 运行表未加载 → 回落既有 renderMarkdown（baselineHtml，与 M5 前
//     逐字节一致）；
//   - 有启用包 → M5-2a 块容器**同步**渲染（base + blocks-plugin，不建 Worker）；
//     M5-2b 在含行内规则时追加干跑 + Worker 预匹配 + 查表终渲（异步行内装饰）。
//
// M5-2a 阶段：含行内规则的包仅块容器生效，行内匹配按原文纯文本（不装饰）；
//   异步行内（MAX_DECORATIONS_PER_DOC、occurrences 加权预算、Worker）在 M5-2b 落地。
//
// 纯渲染层模块（DOM：renderWithInstance 经 engine 用 DOMPurify/document）；
// 不 import electron / node:* / platform / ui。
// ============================================================================

import { renderMarkdown } from '../markdown/index'
import { renderWithInstance, type RenderMarkdownOptions } from '../markdown/engine'
import { isMathBudgetAllowed } from '../math/scan'
import { buildRuntimeBlockRules, buildRuntimeInlineRules } from './rules-order'
import { getFinalInstance, syntaxFingerprint } from './compiler'
import type { SyntaxEntry, SyntaxNotice, SyntaxMetrics, SyntaxBudget } from './types'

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

/**
 * 预览渲染唯一入口（只读预览 + 未来 M6 导出复用）。
 *
 * M5-2a：块容器同步路径。无启用包 → baseline；有启用包 → 同步语法渲染
 * （base + blocks-plugin），行内规则暂不生效（M5-2b 接入异步行内）。
 * 始终返回 Promise（接口对 M5-2b/M6 稳定）；被 superseded/key 失效的调用由
 * App 丢弃结果（§6.4.5）。
 */
export async function renderWithSyntaxPacks (
  text: string,
  opts: RenderMarkdownOptions,
  runtime: SyntaxRuntime,
): Promise<SyntaxRenderResult> {
  const enabled = runtime.packages.filter((e) => e.enabled && !e.invalid)

  // 无启用包 / 未加载 → 回落既有 renderMarkdown（与 M5 前逐字节一致）
  if (!runtime.loaded || enabled.length === 0) {
    return {
      html: renderMarkdown(text, opts),
      status: 'ok',
      notices: [],
      metrics: EMPTY_METRICS,
      budget: EMPTY_BUDGET,
      fingerprint: '',
    }
  }

  // 选 breaks/mathRegistered（与既有 renderMarkdown 完全同口径）
  const mathRegistered = opts.math !== undefined && isMathBudgetAllowed(text)
  const blocks = buildRuntimeBlockRules(runtime.packages)
  const inlineRules = buildRuntimeInlineRules(runtime.packages)
  const fingerprint = syntaxFingerprint(blocks, inlineRules)

  // M5-2a：块容器同步渲染（不建 Worker、不干跑）。含行内规则的包此阶段行内
  //   匹配按原文纯文本（M5-2b 接入干跑 + Worker + 查表终渲）。
  const md = getFinalInstance(opts.breaks ?? true, mathRegistered, blocks, inlineRules)
  const html = renderWithInstance(md, text, opts)

  return {
    html,
    status: 'ok',
    notices: [],
    metrics: EMPTY_METRICS,
    budget: EMPTY_BUDGET,
    fingerprint,
  }
}