// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/block-theme.test.ts —— M4 路 C：主题通道（M4-c）
//
// 验证（方案 §2.3 M4-c / M4-d 单测项）：
//   - makeWidget 把 opts.blockTheme 经 BlockRenderContext.theme 传入渲染器；
//   - 未注入 blockTheme 时 ctx.theme 为 undefined（既有行为不变）；
//   - RenderedBlockWidget.eq 比较 ctx.theme（主题不同 → 不等 → widget 重建）；
//   - kernel.setBlockTheme 触发装饰重建，渲染器收到新 ctx.theme；
//   - kernel.dispose() 后 setBlockTheme 静默忽略（disposed 守卫，不复活幽灵 state）。
//
// oracle 纪律（对齐 kernel.blockRenderer.test.ts）：显示结果读渲染器实际收到的
// ctx（依赖注入捕获）；dispose 守卫以「注入不生效」（facet 的 blockTheme 保持
// undefined）断言。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorView } from '@codemirror/view'
import { atomicBlockField, type AtomicBlock } from './atomic-blocks'
import { livePreviewOptionsFacet, type BlockRenderContext } from './options'
import { RenderedBlockWidget } from './widgets'
import { createCM6Kernel } from '../kernel'
import { createMermaidRenderer, type MermaidLike } from '../../../../lib/mermaid-renderer'
import type { EditorState } from '@codemirror/state'
import type { LazyFeatureState, LazyFeatureStates } from './options'

// ---------------------------------------------------------------------------
// 夹具（对齐 kernel.blockRenderer.test.ts 的同名 helper）
// ---------------------------------------------------------------------------

const MERMAID_DOC = 'pre\n```mermaid\ngraph TD;\nA-->B\n```\npost'

/** 三能力状态快照（默认 unavailable；over 覆盖单键） */
function lazyStates(
  over: Partial<Record<'mermaid' | 'katex' | 'image', LazyFeatureState>> = {},
): LazyFeatureStates {
  return {
    mermaid: { status: 'unavailable' },
    katex: { status: 'unavailable' },
    image: { status: 'unavailable' },
    ...over,
  }
}

/** headless live 模式 kernel */
function kernelWith(doc: string) {
  const k = createCM6Kernel(doc)
  k.setMode('live')
  return k
}

/** 从 field 缓存取指定 kind 的原子块（找不到即夹具失效，抛错让用例红） */
function blockOf(state: EditorState, kind: AtomicBlock['kind']): AtomicBlock {
  const b = state.field(atomicBlockField).blocks.find((x) => x.kind === kind)
  if (!b) throw new Error(`fixture failure: no ${kind} block in doc`)
  return b
}

/** 读块范围上的 replace 装饰 widget（无则 undefined） */
function widgetAt(state: EditorState, b: AtomicBlock): unknown {
  let w: unknown
  state.field(atomicBlockField).deco.between(b.from, b.to, (_f, _t, value) => {
    w = (value as { widget?: unknown }).widget
  })
  return w
}

/** widget.toDOM()（非 widget 返回 null） */
function domOf(w: unknown): HTMLElement | null {
  if (!w || typeof (w as { toDOM?: unknown }).toDOM !== 'function') return null
  return (w as { toDOM: () => HTMLElement }).toDOM()
}

// ---------------------------------------------------------------------------
// (1) makeWidget 传 theme 进 ctx
// ---------------------------------------------------------------------------

describe('M4-c · makeWidget 把 opts.blockTheme 经 ctx.theme 传入渲染器', () => {
  it('setBlockTheme("dark") 后渲染器收到 ctx.theme === "dark"', () => {
    const k = kernelWith(MERMAID_DOC)
    k.setLazyFeatureStates(lazyStates({ mermaid: { status: 'ready' } }))
    let captured: BlockRenderContext | null = null
    k.registerBlockRenderer('diagram', (ctx) => {
      captured = ctx
      const el = document.createElement('div')
      el.className = 'diagram-rendered'
      return el
    })
    k.setBlockTheme('dark')
    const b = blockOf(k.state, 'diagram')
    domOf(widgetAt(k.state, b)) // toDOM → render(ctx)
    expect(captured).not.toBeNull()
    expect(captured!.theme).toBe('dark')
    expect(captured!.kind).toBe('diagram')
  })

  it('未注入 blockTheme 时 ctx.theme 为 undefined（既有行为不变）', () => {
    const k = kernelWith(MERMAID_DOC)
    k.setLazyFeatureStates(lazyStates({ mermaid: { status: 'ready' } }))
    let captured: BlockRenderContext | null = null
    k.registerBlockRenderer('diagram', (ctx) => {
      captured = ctx
      return document.createElement('div')
    })
    // 不调 setBlockTheme —— 既有路径
    const b = blockOf(k.state, 'diagram')
    domOf(widgetAt(k.state, b))
    expect(captured).not.toBeNull()
    expect(captured!.theme).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// (2) RenderedBlockWidget.eq 比较 ctx.theme
// ---------------------------------------------------------------------------

describe('M4-c · RenderedBlockWidget.eq 比较 ctx.theme', () => {
  const r = (): HTMLElement => document.createElement('div')

  it('主题不同（dark vs default）→ 不等（触发 widget 重建）', () => {
    const dark = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram', theme: 'dark' })
    const light = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram', theme: 'default' })
    expect(dark.eq(light)).toBe(false)
  })

  it('主题相同 → 等（其余字段亦同）', () => {
    const a = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram', theme: 'dark' })
    const b = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram', theme: 'dark' })
    expect(a.eq(b)).toBe(true)
  })

  it('显式主题 vs 缺省（undefined）→ 不等', () => {
    const dark = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram', theme: 'dark' })
    const none = new RenderedBlockWidget(r, { source: 'x', kind: 'diagram' })
    expect(dark.eq(none)).toBe(false)
    expect(none.eq(dark)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// (3) kernel.setBlockTheme 触发重建 + disposed 守卫
// ---------------------------------------------------------------------------

describe('M4-c · kernel.setBlockTheme', () => {
  it('主题切换触发装饰重建，渲染器先后收到 dark / default', () => {
    const k = kernelWith(MERMAID_DOC)
    k.setLazyFeatureStates(lazyStates({ mermaid: { status: 'ready' } }))
    const seen: Array<string | undefined> = []
    k.registerBlockRenderer('diagram', (ctx) => {
      seen.push(ctx.theme)
      return document.createElement('div')
    })
    k.setBlockTheme('dark')
    domOf(widgetAt(k.state, blockOf(k.state, 'diagram')))
    k.setBlockTheme('default')
    domOf(widgetAt(k.state, blockOf(k.state, 'diagram')))
    expect(seen).toContain('dark')
    expect(seen).toContain('default')
  })

  it('facet 反映最新 blockTheme（options 通道生效）', () => {
    const k = kernelWith(MERMAID_DOC)
    k.setBlockTheme('dark')
    expect(k.state.facet(livePreviewOptionsFacet).blockTheme).toBe('dark')
    k.setBlockTheme('default')
    expect(k.state.facet(livePreviewOptionsFacet).blockTheme).toBe('default')
  })

  it('dispose 后 setBlockTheme 静默忽略（不注入、不复活幽灵 state）', () => {
    const k = createCM6Kernel('doc')
    k.dispose()
    expect(() => k.setBlockTheme('dark')).not.toThrow()
    const opts = k.state.facet(livePreviewOptionsFacet)
    expect(opts.blockTheme, 'dispose 后不得注入 blockTheme').toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// (4) ★ D3 回归（L2 D3 / P1，2026-12-20）：端到端主题切换
//     真实 EditorView + kernel + mermaid 渲染器接线，按 CodeMirrorEditor.tsx 的
//     effect 声明顺序模拟主题切换（先 kernel.setBlockTheme 触发装饰重建 →
//     render() 创建新主题任务；后 renderer.setTheme 递增 epoch）。
//     修复前：canWrite 的 epoch 比对拦截新主题任务 → 容器永久空（无 SVG 无降级，
//     75s 不恢复）；修复后：任务主题与当前主题一致 → 放行 → 新主题 SVG 写入。
//     变异自检锚点：canWrite 还原为仅 epoch 比对 → 本用例红（waitUntil 超时）。
// ---------------------------------------------------------------------------

/** 轮询等待条件成立（与 mermaid-renderer.test.ts 同款） */
async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timeout')
    await new Promise((r) => setTimeout(r, 5))
  }
}

/** 构造合法 mermaid 风格 SVG（能通过 sanitizeMermaidSvg 校验） */
function svgFor(id: string): string {
  return `<svg id="${id}" xmlns="http://www.w3.org/2000/svg"><g class="node"><text>x</text></g></svg>`
}

describe('D3 回归 · 端到端主题切换（真实 EditorView + kernel + 渲染器接线）', () => {
  it('setBlockTheme → setTheme（CodeMirrorEditor effect 顺序）后 mermaid 容器渲染新主题 SVG', async () => {
    const k = kernelWith(MERMAID_DOC)
    k.setLazyFeatureStates(lazyStates({ mermaid: { status: 'ready' } }))
    const fake: MermaidLike = {
      initialize: () => {},
      render: (id) => Promise.resolve({ svg: svgFor(id) }),
    }
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'dark' })
    k.registerBlockRenderer('diagram', (ctx) => r.render(ctx))
    k.setBlockTheme('dark')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const view = new EditorView({ state: k.state, parent: host })
    k.attachView(view)
    // 初始 dark 渲染（L2 A4 基线态：容器有 SVG、data-theme=dark）
    await waitUntil(() => host.querySelector('.cm-live-rendered-mermaid svg') !== null)
    const baseline = host.querySelector('.cm-live-rendered-mermaid')!
    expect(baseline.getAttribute('data-theme')).toBe('dark')
    // 模拟主题切换（CodeMirrorEditor.tsx effect 声明顺序）：
    // effect A：kernel.setBlockTheme → compartment reconfigure → 装饰重建 →
    //   RenderedBlockWidget.toDOM → render({theme:'default'}) 新任务（epoch 取旧值）
    //   + CM6 同步插入新容器；effect B：renderer.setTheme → epoch 递增（只取消旧主题 pending）
    k.setBlockTheme('default')
    r.setTheme('default')
    // 修复前：canWrite 拦截（epoch 旧 ≠ 新）→ 容器空 → waitUntil 超时红
    await waitUntil(() => {
      const el = host.querySelector('.cm-live-rendered-mermaid')
      return el !== null && el.getAttribute('data-theme') === 'default' && el.querySelector('svg') !== null
    })
    const el = host.querySelector('.cm-live-rendered-mermaid')!
    expect(el.getAttribute('data-theme')).toBe('default')
    expect(el.querySelector('svg')).not.toBeNull()
    // 清理（顺序：先 dispose 渲染器，再 destroy view，最后 dispose kernel）
    r.dispose()
    view.destroy()
    k.dispose()
    host.remove()
  })
})
