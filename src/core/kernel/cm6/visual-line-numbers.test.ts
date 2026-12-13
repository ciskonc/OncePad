// @vitest-environment node
// ============================================================================
// core/kernel/cm6/visual-line-numbers.test.ts —— ③ 视觉行号纯计算单测
//
// ★ M1 新增（纪律①）。computeVisualCounts / computeVisualNumbers 是纯函数，
//   node 环境直接测（gutter 的 DOM 测量部分留 Docker Electron 探针视觉核验）。
//   注入缺陷（round 改 floor / 累加起点改 0 / min 1 兜底删除）应使对应用例红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { computeVisualCounts, computeVisualNumbers } from './visual-line-numbers'

describe('M1 ③ 视觉行号 · 折行数计算', () => {
  it('高度整除行高 → 折行数 = height / lineHeight', () => {
    expect(computeVisualCounts([20, 40, 60], 20)).toEqual([1, 2, 3])
  })

  it('不足一个行高 → 兜底为 1（不会因 round 得 0）', () => {
    // 变异自检：若删除 max(1, ...) 兜底，round(5/20)=0 → 此断言红
    expect(computeVisualCounts([5, 10], 20)).toEqual([1, 1])
  })

  it('四舍五入到最近整数行', () => {
    // 30/20=1.5 → round=2；29/20=1.45 → round=1
    expect(computeVisualCounts([30, 29], 20)).toEqual([2, 1])
  })

  it('空数组 → 空数组', () => {
    expect(computeVisualCounts([], 20)).toEqual([])
  })
})

describe('M1 ③ 视觉行号 · 编号累加', () => {
  it('文档第 1 显示行 = 1，逐行累加折行数', () => {
    // 行1 占 1 显示行 → 起始 1；行2 占 2 → 起始 2；行3 占 1 → 起始 4
    expect(computeVisualNumbers([1, 2, 1])).toEqual([1, 2, 4])
  })

  it('单行 → [1]', () => {
    expect(computeVisualNumbers([3])).toEqual([1])
  })

  it('空文档 → 空数组', () => {
    expect(computeVisualNumbers([])).toEqual([])
  })

  it('累加起点必须是 1（v1 视觉行号语义）', () => {
    // 变异自检：若起点改 0 → 红
    expect(computeVisualNumbers([1])[0]).toBe(1)
  })

  it('连续折行 → 编号连续不跳号', () => {
    // 3 个逻辑行各占 2 显示行 → 起始 1, 3, 5；总显示行 6
    const nums = computeVisualNumbers([2, 2, 2])
    expect(nums).toEqual([1, 3, 5])
    expect(nums[nums.length - 1] + 1).toBe(6) // 最后一行起始 + 其折行数 = 总行数 + 1
  })
})