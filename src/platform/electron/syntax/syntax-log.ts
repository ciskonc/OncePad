// ============================================================================
// platform/electron/syntax/syntax-log.ts —— M5 L0 主进程结构化白名单诊断（方案 §5.2.2）
//
// formatSyntaxDiag(raw)：仅接受自有属性、逐字段检查（不 JSON.stringify(raw)）。
// 输出只来自枚举 / 正则替换后的 token / 整数，**不含自由文本、换行、控制字符**，
// 天然防日志注入。禁记正文/捕获/参数值/URL/path/detail/message/stack。
//
// 主进程写既有日志一行（由 main 注入 writeLine，等价 writeErrorLog('WARN', line)）；
// 不经渲染层通用 write-error-log（B-P1-7）。
// ============================================================================

import type { SyntaxDiagEvent } from '../../../core/syntax/port'

const RE_PKG = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const RE_RULE = /^[a-z][a-z0-9-]{0,23}$/

const KINDS = new Set([
  'rule-fused', 'rule-worker-error', 'worker-unavailable',
  'budget-exhausted', 'doc-too-large', 'render-fallback',
])

/** kind → 允许的 reason 子集（§5.2.2） */
const KIND_REASONS: Record<string, Set<string>> = {
  'rule-fused': new Set(['timeout']),
  'rule-worker-error': new Set(['rule-error', 'worker-error']),
  'worker-unavailable': new Set(['boot-timeout', 'consecutive-failures', 'worker-error']),
  'budget-exhausted': new Set(['budget-time', 'budget-matches', 'budget-capture', 'decoration-cap']),
  'doc-too-large': new Set(['text-too-large']),
  'render-fallback': new Set(['render-error']),
}

/** sender-rejected 的合法 channel（仅常量，不含 URL/路径） */
const SEND_CHANNELS = new Set([
  'syntax:state', 'syntax:upsert', 'syntax:update', 'syntax:delete',
  'syntax:reset', 'syntax:import', 'syntax:export', 'syntax:report',
])

/**
 * 格式化渲染层上报事件为单行白名单日志。返回 null 表示非法（kind 缺失/非法）。
 * 所有输出值只来自枚举/正则 token/整数；decoration-cap 清空 pkg/rule。
 */
export function formatSyntaxDiag (raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>

  const kind = typeof r.kind === 'string' && KINDS.has(r.kind) ? r.kind : null
  if (!kind) return null

  // pkgId / ruleId：缺省 '-'；提供但非法（不匹配正则/超长）替换为 '?'（§5.2.2）
  let pkg = '-'
  if (r.pkgId !== undefined) {
    pkg = (typeof r.pkgId === 'string' && RE_PKG.test(r.pkgId) && r.pkgId.length <= 64) ? r.pkgId : '?'
  }
  let rule = '-'
  if (r.ruleId !== undefined) {
    rule = (typeof r.ruleId === 'string' && RE_RULE.test(r.ruleId)) ? r.ruleId : '?'
  }

  // reason：按 kind 允许子集，非法 → other
  const allowed = KIND_REASONS[kind]
  let reason = 'other'
  if (typeof r.reason === 'string' && allowed.has(r.reason)) reason = r.reason

  // decoration-cap 上报不得携带 pkgId/ruleId（清空）
  if (reason === 'decoration-cap') {
    pkg = '-'
    rule = '-'
  }

  // elapsedMs / textLength：有限数 → 整数 clamp；缺省 '-'
  let elapsed = '-'
  if (typeof r.elapsedMs === 'number' && Number.isFinite(r.elapsedMs)) {
    elapsed = String(Math.min(60000, Math.max(0, Math.round(r.elapsedMs))))
  }
  let textLen = '-'
  if (typeof r.textLength === 'number' && Number.isFinite(r.textLength)) {
    textLen = String(Math.min(1000000000, Math.max(0, Math.trunc(r.textLength))))
  }

  return `[syntax] kind=${kind} pkg=${pkg} rule=${rule} reason=${reason} elapsedMs=${elapsed} textLength=${textLen}`
}

/** sender-rejected 日志行（仅 channel 常量） */
export function formatSenderRejected (channel: unknown): string {
  const ch = typeof channel === 'string' && SEND_CHANNELS.has(channel) ? channel : 'syntax:unknown'
  return `[syntax] kind=sender-rejected channel=${ch}`
}

/** 存储侧拒绝/错误日志行（仅枚举码 + 可选字节数） */
export function formatStoreRejected (code: string, bytes?: number): string {
  const safeCode = /^[A-Z_]+$/.test(code) ? code : 'E_SYNTAX_UNKNOWN'
  let suffix = ''
  if (typeof bytes === 'number' && Number.isFinite(bytes)) {
    suffix = ` bytes=${Math.min(1000000000, Math.max(0, Math.trunc(bytes)))}`
  }
  return `[syntax] kind=store-rejected code=${safeCode}${suffix}`
}

export type { SyntaxDiagEvent }