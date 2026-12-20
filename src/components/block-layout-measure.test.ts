// @vitest-environment jsdom
// ============================================================================
// components/block-layout-measure.test.ts —— M4 路 C：块布局重测事件接线
// （方案 §2.3 M4-b 布局重测 / 技术席 P2-4 / M4-d 单测项「mock view requestMeasure」）
//
// mermaid 渲染器（lib/mermaid-renderer.ts）在 SVG 写入 / 降级替换后于容器派发
// `oncepad:block-layout-changed`（bubbles）。编辑器容器监听 → view.requestMeasure()
// 重测 CM6 行高，避免异步填充后后续块与 SVG 块重叠 / 留白。
//
// 用 mock view（dom + requestMeasure spy）验证「事件派发 → requestMeasure 被调」
// 与「解绑后不再触发」。事件名为冻结契约（与路 D LAYOUT_EVENT 一致）。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'
import { attachBlockLayoutMeasure, BLOCK_LAYOUT_EVENT } from './CodeMirrorEditor'

describe('M4 · 块布局重测事件接线（attachBlockLayoutMeasure）', () => {
  it('事件名冻结为 oncepad:block-layout-changed（与路 D 派发一致）', () => {
    expect(BLOCK_LAYOUT_EVENT).toBe('oncepad:block-layout-changed')
  })

  it('容器子元素派发事件（bubbles:true）→ view.requestMeasure 被调', () => {
    const dom = document.createElement('div')
    const requestMeasure = vi.fn()
    const detach = attachBlockLayoutMeasure({ dom, requestMeasure })
    // 模拟 mermaid 容器（dom 的后代）派发冒泡事件
    const child = document.createElement('div')
    dom.appendChild(child)
    child.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT, { bubbles: true }))
    expect(requestMeasure).toHaveBeenCalledTimes(1)
    detach()
  })

  it('直接在容器上派发（非冒泡场景）也触发 requestMeasure', () => {
    const dom = document.createElement('div')
    const requestMeasure = vi.fn()
    const detach = attachBlockLayoutMeasure({ dom, requestMeasure })
    dom.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT))
    expect(requestMeasure).toHaveBeenCalledTimes(1)
    detach()
  })

  it('解绑后事件不再触发 requestMeasure（cleanup 语义）', () => {
    const dom = document.createElement('div')
    const requestMeasure = vi.fn()
    const detach = attachBlockLayoutMeasure({ dom, requestMeasure })
    detach()
    dom.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT, { bubbles: true }))
    expect(requestMeasure).not.toHaveBeenCalled()
  })

  it('多次派发多次触发（监听不是一次性）', () => {
    const dom = document.createElement('div')
    const requestMeasure = vi.fn()
    const detach = attachBlockLayoutMeasure({ dom, requestMeasure })
    dom.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT))
    dom.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT))
    dom.dispatchEvent(new CustomEvent(BLOCK_LAYOUT_EVENT))
    expect(requestMeasure).toHaveBeenCalledTimes(3)
    detach()
  })
})