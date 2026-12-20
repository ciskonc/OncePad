// @vitest-environment jsdom
// ============================================================================
// widgets.a11y.test.ts —— 原子块三态 widget 的无障碍契约（M2 遗留 §四.3 / 设计书 §7.1）
//
// 三态（loading / failed 原因行 / ready）对屏幕阅读器的语义：
//   - LoadingPlaceholderWidget：加载态是「正在进行的临时状态」→ 根节点
//     role="status" + aria-live="polite"（状态变化时礼貌播报，不打断当前朗读）；
//   - SourcePlaceholderWidget 的 failed 原因行：失败/降级原因是需要播报的状态
//     → 原因行 role="status"（隐含 aria-live="polite" + aria-atomic="true"）；
//     中性占位（无 failureNote）不是状态通知，**不得**带 role="status"；
//   - RenderedBlockWidget：ready 态是稳定内容而非瞬时状态，且渲染器产物（如
//     Mermaid SVG）自身负责语义 —— 包装层**不加** role="status"（避免 widget
//     重建时整块重复播报）。本测试锁定该口径，防止将来误加。
//
// 视觉不变：role / aria-* 均为非渲染属性；className 与既有 DOM 结构保持不变。
// 独立 oracle：只读 toDOM() 返回的真实 DOM 属性，不读实现内部状态。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  SourcePlaceholderWidget,
  LoadingPlaceholderWidget,
  RenderedBlockWidget,
} from './widgets'
import type { BlockRenderContext } from './options'

describe('LoadingPlaceholderWidget —— loading 态作为礼貌播报的状态区', () => {
  it('根节点带 role="status" 与 aria-live="polite"', () => {
    const dom = new LoadingPlaceholderWidget('正在加载…').toDOM()
    expect(dom.getAttribute('role'), 'loading 根节点应为 role="status"').toBe('status')
    expect(dom.getAttribute('aria-live'), 'loading 根节点应礼貌播报').toBe('polite')
  })

  it('视觉不变：className 与文案 span 结构保持既有形态', () => {
    const dom = new LoadingPlaceholderWidget('正在加载…').toDOM()
    expect(dom.className).toBe('cm-live-loading')
    expect(dom.querySelector('.cm-live-loading-spinner')).not.toBeNull()
    const text = dom.querySelector('.cm-live-loading-text')
    expect(text).not.toBeNull()
    expect(text!.textContent).toBe('正在加载…')
  })
})

describe('SourcePlaceholderWidget —— failed 原因行播报，中性占位不播报', () => {
  it('带 failureNote 时原因行带 role="status"（隐含 polite 播报）', () => {
    const dom = new SourcePlaceholderWidget('x', '$$', 'cm-live-ph-math', '加载失败：超时').toDOM()
    const note = dom.querySelector('.cm-live-placeholder-failure')
    expect(note, 'failureNote 应渲染原因行（否则向量失效）').not.toBeNull()
    expect(note!.getAttribute('role'), 'failed 原因行应为 role="status"').toBe('status')
  })

  it('视觉不变：原因行 className 与源码 / 标签结构保持既有形态', () => {
    const dom = new SourcePlaceholderWidget('src', 'katex', 'cm-live-ph-math', '原因').toDOM()
    expect(dom.className).toContain('cm-live-placeholder')
    expect(dom.querySelector('.cm-live-placeholder-source')).not.toBeNull()
    expect(dom.querySelector('.cm-live-placeholder-tag')).not.toBeNull()
    expect(dom.querySelector('.cm-live-placeholder-failure')!.className).toBe(
      'cm-live-placeholder-failure',
    )
  })

  it('中性占位（无 failureNote）不得带 role="status"（非状态通知）', () => {
    const dom = new SourcePlaceholderWidget('x', '$$', 'cm-live-ph-math').toDOM()
    expect(dom.querySelector('[role="status"]'), '中性占位不应有状态区').toBeNull()
    expect(dom.getAttribute('role')).toBeNull()
  })
})

describe('RenderedBlockWidget —— ready 稳定内容包装层不加状态区（口径锁定）', () => {
  const ctx: BlockRenderContext = { source: 'graph TD;\nA-->B', kind: 'diagram', info: 'mermaid' }

  it('根节点不带 role="status"（渲染器产物自身负责语义）', () => {
    const render = () => {
      const el = document.createElement('div')
      el.className = 'mermaid-fake-output'
      return el
    }
    const dom = new RenderedBlockWidget(render, ctx).toDOM()
    expect(dom.className).toBe('cm-live-rendered')
    expect(dom.getAttribute('role'), 'ready 包装层不应是状态区').toBeNull()
    expect(dom.querySelector('[role="status"]'), 'ready 内部不应有状态区').toBeNull()
  })

  it('渲染器产物作为后代保留（包装不吞内容）', () => {
    const render = () => {
      const el = document.createElement('div')
      el.textContent = 'rendered'
      return el
    }
    const dom = new RenderedBlockWidget(render, ctx).toDOM()
    expect(dom.textContent).toBe('rendered')
  })
})