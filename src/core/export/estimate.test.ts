// ============================================================================
// core/export/estimate.test.ts —— 规模预估三档判定与 reasons（方案 v1 §5.6）
// 边界 ±1：chars 200 000 / 2 000 000、diagrams 30、images 50（阈值在 limits.ts）
// ============================================================================

import { describe, it, expect } from 'vitest'
import { estimateExport, type ExportSizeInput } from './estimate'
import { countMathTokens } from '../math/scan'

function input(overrides: Partial<ExportSizeInput> = {}): ExportSizeInput {
  return { chars: 0, images: 0, diagrams: 0, ...overrides }
}

describe('estimateExport 三档判定（边界 ±1）', () => {
  it('全零输入 → ok 且 reasons 空', () => {
    expect(estimateExport(input())).toEqual({ level: 'ok', reasons: [] })
  })
  it('chars：= 200 000 → ok；+1 → large（chars）；= 2 000 000 → large；+1 → too-large', () => {
    expect(estimateExport(input({ chars: 200_000 })).level).toBe('ok')
    const large = estimateExport(input({ chars: 200_001 }))
    expect(large.level).toBe('large')
    expect(large.reasons).toEqual(['chars'])
    expect(estimateExport(input({ chars: 2_000_000 })).level).toBe('large')
    expect(estimateExport(input({ chars: 2_000_001 })).level).toBe('too-large')
  })
  it('diagrams：= 30 → ok；+1 → large（diagrams）', () => {
    expect(estimateExport(input({ diagrams: 30 })).level).toBe('ok')
    const large = estimateExport(input({ diagrams: 31 }))
    expect(large.level).toBe('large')
    expect(large.reasons).toEqual(['diagrams'])
  })
  it('images：= 50 → ok；+1 → large（images）', () => {
    expect(estimateExport(input({ images: 50 })).level).toBe('ok')
    const large = estimateExport(input({ images: 51 }))
    expect(large.level).toBe('large')
    expect(large.reasons).toEqual(['images'])
  })
  it('多维度同时超阈 → reasons 全列', () => {
    const est = estimateExport(input({ chars: 500_000, diagrams: 40, images: 60 }))
    expect(est.level).toBe('large')
    expect(est.reasons).toEqual(['chars', 'diagrams', 'images'])
  })
  it('too-large 时其余超阈维度一并入 reasons（chars 必在）', () => {
    const est = estimateExport(input({ chars: 2_000_001, images: 100 }))
    expect(est.level).toBe('too-large')
    expect(est.reasons).toEqual(['chars', 'images'])
  })
  it('too-large 但其余维度未超 → 仅 chars', () => {
    expect(estimateExport(input({ chars: 3_000_000 })).reasons).toEqual(['chars'])
  })
})

describe('与真实源码统计协同（§11.1：公式计数用真实 countMathTokens）', () => {
  it('countMathTokens 对含公式文本计数（chars 由源码长度给出）', () => {
    const text = '# 标题\n\n$e=mc^2$ 与 $$\\int_a^b f(x)dx$$\n\n```mermaid\ngraph TD\nA-->B\n```\n'
    const tokens = countMathTokens(text)
    expect(tokens).toBeGreaterThan(0)
    // 预估只关心 chars/diagrams；公式计数是渲染层 stats.mathTokens 的来源（契约对齐验证）
    const est = estimateExport(input({ chars: text.length, diagrams: 1 }))
    expect(est.level).toBe('ok')
  })
  it('无公式文本计数为 0（不计入 large 判定）', () => {
    expect(countMathTokens('plain text only')).toBe(0)
  })
})
