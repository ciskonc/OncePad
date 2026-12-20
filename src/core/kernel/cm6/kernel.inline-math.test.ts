// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/kernel.inline-math.test.ts —— KaTeX Batch 1 路 C：行内数学
//   注入通道（kernel.setInlineMathRenderer / setMathBudgetExceeded）契约
//
// 锁定（与 registerBlockRenderer / setBlockTheme 同型纪律）：
//   (1) setMathBudgetExceeded(flag) → livePreviewOptions.mathBudgetExceeded 注入；
//   (2) setInlineMathRenderer(render) → livePreviewOptions.inlineMathRenderers.math
//       注入；返回 Disposable，dispose 后撤销（math 渲染器移除）；
//   (3) 句柄对称：重复注册时旧句柄 dispose 不误删新注册者（C1 同款）；
//   (4) disposed 守卫：kernel.dispose() 后 setter 静默忽略（不注入、不复活幽灵
//       EditorState，C1 同款）。
//
// oracle 纪律：注入结果读 state.facet(livePreviewOptionsFacet) 的真实字段。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { livePreviewOptionsFacet } from './live-preview/options'
import { createCM6Kernel } from './kernel'
import type { InlineMathRenderer } from './live-preview/options'

function kernelWith(doc: string) {
  const k = createCM6Kernel(doc)
  k.setMode('live')
  return k
}

describe('路 C · setMathBudgetExceeded 注入', () => {
  it('true / false 注入到 livePreviewOptions.mathBudgetExceeded', () => {
    const k = kernelWith('text')
    expect(k.state.facet(livePreviewOptionsFacet).mathBudgetExceeded).toBeUndefined()
    k.setMathBudgetExceeded(true)
    expect(k.state.facet(livePreviewOptionsFacet).mathBudgetExceeded).toBe(true)
    k.setMathBudgetExceeded(false)
    expect(k.state.facet(livePreviewOptionsFacet).mathBudgetExceeded).toBe(false)
  })
})

describe('路 C · setInlineMathRenderer 注入与句柄', () => {
  const renderA: InlineMathRenderer = () => document.createElement('span')
  const renderB: InlineMathRenderer = () => document.createElement('span')

  it('注入后 inlineMathRenderers.math 为传入渲染器', () => {
    const k = kernelWith('text')
    expect(k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math).toBeUndefined()
    k.setInlineMathRenderer(renderA)
    expect(k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math).toBe(renderA)
  })

  it('句柄 dispose 后撤销注入（唯一注册者）', () => {
    const k = kernelWith('text')
    const d = k.setInlineMathRenderer(renderA)
    expect(k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math).toBe(renderA)
    d.dispose()
    expect(k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math).toBeUndefined()
  })

  it('句柄对称：重复注册后旧句柄 dispose 不误删新注册者（C1 同款）', () => {
    const k = kernelWith('text')
    const dA = k.setInlineMathRenderer(renderA)
    k.setInlineMathRenderer(renderB) // B 覆盖
    expect(k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math).toBe(renderB)
    dA.dispose() // 当前注册者是 B，不得删除
    expect(
      k.state.facet(livePreviewOptionsFacet).inlineMathRenderers?.math,
      '旧句柄 dispose 不得误删新注册者',
    ).toBe(renderB)
  })
})

describe('路 C · disposed 守卫（C1 同款）', () => {
  it('kernel.dispose() 后 setMathBudgetExceeded / setInlineMathRenderer 静默忽略', () => {
    const k = createCM6Kernel('doc')
    k.dispose()
    expect(() => {
      k.setMathBudgetExceeded(true)
      const d = k.setInlineMathRenderer(() => document.createElement('span'))
      d.dispose()
    }).not.toThrow()
    const opts = k.state.facet(livePreviewOptionsFacet)
    expect(opts.mathBudgetExceeded, 'dispose 后不得注入 mathBudgetExceeded').toBeUndefined()
    expect(opts.inlineMathRenderers?.math, 'dispose 后不得注入行内渲染器').toBeUndefined()
  })
})