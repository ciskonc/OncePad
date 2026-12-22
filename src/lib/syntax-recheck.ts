// ============================================================================
// lib/syntax-recheck.ts —— P2-3b：syntax recheck 受理判定的纯函数（零副作用）
//
// App.handleSyntaxRecheck 经 preview-coordinator 调 recheckRule(ruleKey)：
//   - 返回 true  = 受理（冷却 / 每会话上限 / analyzer 就绪检查均通过）；
//   - 返回 false = 被拒（冷却中 / 次数达上限 / analyzer 未创建）或懒 chunk 加载失败。
//
// 旧实现无论受理与否都递增 syntaxNonce（被拒时也触发一次全文档重新分析，浪费算力）。
// P2-3b：仅受理时递增 nonce；快照刷新始终执行（按钮冷却 / 上限禁用态实时）。
// 本文件只做判定，不含任何 UI / IPC / 中文字符串（check:arch 中文基线 0）。
// ============================================================================

/** recheck 流程的执行计划 */
export interface SyntaxRecheckPlan {
  /** recheckRule 是否受理本次重检 */
  accepted: boolean
  /** 是否递增 syntaxNonce 触发当前文档重新分析（仅受理时为 true） */
  reanalyze: boolean
  /** 是否刷新熔断 / 重检快照（始终 true：按钮禁用态需要实时） */
  refreshFuseState: boolean
}

/** 由 recheckRule 的受理结果推导执行计划：受理才重新分析，快照始终刷新 */
export function planSyntaxRecheck (accepted: boolean): SyntaxRecheckPlan {
  return { accepted, reanalyze: accepted, refreshFuseState: true }
}
