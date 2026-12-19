// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/kernel.blockRenderer.test.ts —— C1 加固：
//   registerBlockRenderer 句柄对称 + kernel.dispose() 后注入位静默忽略
//
// ★ 来源（三路对抗审查 C1）：
//   (1) 句柄不对称：重复注册同 kind 时，旧 Disposable 的 dispose() 无条件
//       delete 该 kind → 误删**新**注册者。修复：dispose 时校验「当前注册者
//       是否仍是自己」，不是则不动。
//   (2) dispose 后注入位未守卫：kernel.dispose() 之后调用 registerBlockRenderer /
//       setLazyFeatureStates / setLazyLabels 会经 applyTr → get state() 把 _state
//       从 null 复活成幽灵 EditorState（disposed 语义被破坏）。修复：检查 disposed
//       标志，静默忽略。
//
// oracle 纪律：显示结果读 widget.toDOM() 的真实 DOM（类名查询）；dispose 守卫以
// 「注入不生效」（state facet 的 lazyFeatures/lazyLabels 保持未注入）断言。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { atomicBlockField, findAtomicBlocks, type AtomicBlock } from './live-preview/atomic-blocks'
import { livePreviewOptionsFacet } from './live-preview/options'
import { createCM6Kernel } from './kernel'
import type { EditorState } from '@codemirror/state'
import type { LazyFeatureState, LazyFeatureStates } from './live-preview/options'

// ---------------------------------------------------------------------------
// 夹具（对齐 atomic-blocks.lazy.test.ts 的同名 helper）
// ---------------------------------------------------------------------------

const MATH_DOC = 'pre\n$$\nx^2\n$$\npost'

/** 三能力状态快照（默认 unavailable；over 覆盖单键） */
function lazyStates(
  over: Partial<Record<'mermaid' | 'katex' | 'image', LazyFeatureState>> = {},
): LazyFeatureStates {
  return {
    mermaid: { status: 'unavailable', reason: 'no loader registered for "mermaid"' },
    katex: { status: 'unavailable', reason: 'no loader registered for "katex"' },
    image: { status: 'unavailable', reason: 'no loader registered for "image"' },
    ...over,
  }
}

/** headless live 模式 kernel（M2-b 注入位载体） */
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
// (1) 句柄对称：重复注册同 kind，旧句柄 dispose 不误删新注册者
// ---------------------------------------------------------------------------

describe('C1 · registerBlockRenderer 句柄对称', () => {
  it('重复注册同 kind：旧句柄 dispose 不误删新注册者（修复前红）', () => {
    const k = kernelWith(MATH_DOC)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'ready' } }))
    const renderA = () => {
      const el = document.createElement('div')
      el.className = 'renderer-A'
      return el
    }
    const renderB = () => {
      const el = document.createElement('div')
      el.className = 'renderer-B'
      return el
    }
    const dA = k.registerBlockRenderer('math', renderA)
    // 前置自检：A 生效（math 块由 renderA 渲染）
    let b = blockOf(k.state, 'math')
    expect(domOf(widgetAt(k.state, b))!.querySelector('.renderer-A')).not.toBeNull()
    // B 覆盖同 kind
    k.registerBlockRenderer('math', renderB)
    b = blockOf(k.state, 'math')
    expect(domOf(widgetAt(k.state, b))!.querySelector('.renderer-B')).not.toBeNull()
    // ★ 核心：A 的句柄 dispose —— 当前注册者是 B 而非 A，不得删除 B
    dA.dispose()
    b = blockOf(k.state, 'math')
    const dom = domOf(widgetAt(k.state, b))!
    expect(dom.querySelector('.renderer-B'), '旧句柄 dispose 不得误删新注册者').not.toBeNull()
    expect(dom.matches('.cm-live-placeholder'), '不得回退中性占位').toBe(false)
  })

  it('对照：唯一注册者的句柄 dispose 后正确回退中性占位（既有语义不变）', () => {
    const k = kernelWith(MATH_DOC)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'ready' } }))
    const d = k.registerBlockRenderer('math', () => {
      const el = document.createElement('div')
      el.className = 'only-renderer'
      return el
    })
    let b = blockOf(k.state, 'math')
    expect(domOf(widgetAt(k.state, b))!.querySelector('.only-renderer')).not.toBeNull()
    d.dispose()
    b = blockOf(k.state, 'math')
    const dom = domOf(widgetAt(k.state, b))!
    expect(dom.querySelector('.only-renderer')).toBeNull()
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// (2) disposed 守卫：kernel.dispose() 后注入位静默忽略（不复活幽灵 state）
// ---------------------------------------------------------------------------

describe('C1 · kernel.dispose() 后注入位静默忽略', () => {
  it('dispose 后 setLazy*/registerBlockRenderer 不注入、不复活幽灵 state（修复前红）', () => {
    const k = createCM6Kernel('doc')
    k.dispose()
    // 这些调用都应被 disposed 守卫静默忽略（不抛错；返回的句柄 dispose 也安全）
    expect(() => {
      k.setLazyFeatureStates(lazyStates({
        mermaid: { status: 'ready' },
        katex: { status: 'ready' },
        image: { status: 'ready' },
      }))
      k.setLazyLabels({ loading: 'L', failed: 'F' })
      const d = k.registerBlockRenderer('math', () => document.createElement('div'))
      d.dispose()
    }).not.toThrow()
    // ★ 核心断言：dispose 后的注入不得生效。修复前（无守卫）setLazyFeatureStates
    //   会更新 livePreviewOptions 并经 applyTr → get state() 把 _state 从 null 复活
    //   成幽灵 EditorState，facet 带 lazyFeatures/lazyLabels → 红。修复后守卫在注入
    //   前拦截，get state() 重建的 state facet 保持未注入（disposed 语义守恒）。
    const opts = k.state.facet(livePreviewOptionsFacet)
    expect(opts.lazyFeatures, 'dispose 后不得注入 lazyFeatures').toBeUndefined()
    expect(opts.lazyLabels, 'dispose 后不得注入 lazyLabels').toBeUndefined()
  })
})
