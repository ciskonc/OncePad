// ============================================================================
// lib/syntax-recheck.test.ts —— P2-3b：「受理才触发」判定小函数单测
//
// App.handleSyntaxRecheck 只应在 recheckRule(ruleKey) 返回 true（受理）时递增
// syntaxNonce 触发重新分析；被拒（冷却 / 每会话次数上限 / analyzer 未创建 /
// 懒 chunk 加载失败）时不触发；快照刷新始终执行（按钮态实时）。
// App 级单测不可行（3743 行组件 + 大量 electronAPI 依赖），按方案 §3.1 把判定
// 抽成本文件被测的纯函数（零中文字符串，check:arch 中文基线 0）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { planSyntaxRecheck } from './syntax-recheck'

describe('planSyntaxRecheck（P2-3b：受理才触发重新分析）', () => {
  it('受理（accepted=true）→ reanalyze=true，refreshFuseState=true', () => {
    const plan = planSyntaxRecheck(true)
    expect(plan.accepted).toBe(true)
    expect(plan.reanalyze).toBe(true)
    expect(plan.refreshFuseState).toBe(true)
  })

  it('被拒（accepted=false：冷却 / 次数上限 / analyzer 未创建 / chunk 失败）→ reanalyze=false，refreshFuseState 仍 true', () => {
    const plan = planSyntaxRecheck(false)
    expect(plan.accepted).toBe(false)
    expect(plan.reanalyze).toBe(false)
    expect(plan.refreshFuseState).toBe(true)
  })
})
