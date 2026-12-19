// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.lazy.test.ts —— ★ M2-b：原子块三态
//   显示（静默懒加载能力状态 → 原子块 widget 显示规则，设计书 §7.1）
//
// 新增测试（纪律：不改既有测试）。覆盖任务书逐条规则：
//   (R1) 映射：math 块 → katex 状态；diagram 块 → mermaid 状态；table 不走懒加载；
//        image 不是原子块（其状态不影响任何块）。
//   (R2) unavailable / idle / planned / 「ready 但无渲染器」→ 中性源码占位
//        （与 M1 SourcePlaceholderWidget 视觉一致）。
//   (R3) loading → 一行灰字 + 加载态（不显示整块源码）。
//   (R4) failed → 源码 + 简短原因（reason 取状态机，单行截断由状态机负责）。
//   (R5) ready 且已注册渲染器 → 渲染器产出的真实内容。
//   (R6) 光标在块内或紧邻块边界 → 仍显示源码（U5 优先于以上全部规则）。
//   (R7) 状态变化只重建装饰，不重新扫描全文档（复用 AtomicFieldState.blocks，
//        以引用同一性断言；对照：docChanged 才全量扫描）。
//   (R8) kernel 注入位：setLazyFeatureStates / setLazyLabels / registerBlockRenderer
//        （含 dispose 回退、渲染器 ctx 入参）。
//
// oracle 纪律（参照 widgets.dom.test.ts）：显示结果读 widget.toDOM() 的真实 DOM
// （类名 / textContent / 元素查询），不读实现内部返回的类型标记；「不重新扫描」
// 以 blocks 数组引用同一性断言。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { atomicBlockField, findAtomicBlocks, type AtomicBlock } from './atomic-blocks'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'
import { SourcePlaceholderWidget, TablePreviewWidget } from './widgets'
import { createCM6Kernel } from '../kernel'
import type {
  LazyFeatureState,
  LazyFeatureStates,
  LazyLabels,
  BlockRenderContext,
  BlockRendererMap,
} from './options'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const MATH_DOC = 'pre\n$$\nx^2\n$$\npost'
const DIAGRAM_DOC = '```mermaid\ngraph TD;\nA-->B\n```'
const TABLE_DOC = '| A | B |\n| --- | --- |\n| 1 | 2 |'

/** 从 state 中找指定类型的原子块（找不到即夹具失效，直接抛错让用例红） */
function blockOf(state: EditorState, kind: AtomicBlock['kind']): AtomicBlock {
  const b = findAtomicBlocks(state).find((x) => x.kind === kind)
  if (!b) throw new Error(`fixture failure: no ${kind} block in doc`)
  return b
}

/** 三能力状态快照（默认全部 unavailable —— M2 阶段未注册 loader 的真实形态） */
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

const TEST_LABELS: LazyLabels = { loading: 'Loading…', failed: 'Failed to load' }

interface LazyOpts {
  lazyFeatures?: LazyFeatureStates
  lazyLabels?: LazyLabels
  lazyRenderers?: BlockRendererMap
}

/** headless live 模式 EditorState（经 facet 注入懒加载选项；参照 atomic-blocks.test.ts） */
function lazyState(doc: string, over: LazyOpts = {}): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({
        mode: 'live',
        cursorReveal: true,
        lazyFeatures: over.lazyFeatures,
        lazyLabels: over.lazyLabels,
        lazyRenderers: over.lazyRenderers,
      }),
      livePreviewOptionsField,
      atomicBlockField,
    ],
  })
}

/** headless kernel（M2-b 注入位载体） */
function kernelWith(doc: string) {
  const k = createCM6Kernel(doc)
  k.setMode('live')
  return k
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

/** 块范围上的 replace 装饰数量（0 = 显示源码） */
function replaceCount(state: EditorState, b: AtomicBlock): number {
  let n = 0
  state.field(atomicBlockField).deco.between(b.from, b.to, () => {
    n++
  })
  return n
}

// ---------------------------------------------------------------------------
// R2：中性源码占位（unavailable / idle / planned / ready 无渲染器 / 未注入）
// ---------------------------------------------------------------------------

describe('M2-b · R2 中性源码占位', () => {
  it('未注入任何懒加载选项 → math 块为中性源码占位（M1 行为不变）', () => {
    const s = lazyState(MATH_DOC)
    const b = blockOf(s, 'math')
    const w = widgetAt(s, b)
    expect(w).toBeInstanceOf(SourcePlaceholderWidget)
    expect(domOf(w)!.querySelector('.cm-live-placeholder-source')!.textContent).toContain('x^2')
  })

  it('未注入任何懒加载选项 → diagram 块为中性源码占位（M1 行为不变）', () => {
    const s = lazyState(DIAGRAM_DOC)
    const b = blockOf(s, 'diagram')
    expect(widgetAt(s, b)).toBeInstanceOf(SourcePlaceholderWidget)
  })

  it('katex=unavailable（显式注入带 reason）→ 中性占位，不显示 reason', () => {
    const s = lazyState(MATH_DOC, { lazyFeatures: lazyStates(), lazyLabels: TEST_LABELS })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    // ★ box 自身类名用 matches（querySelector 只查后代，不匹配调用元素自身）
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
    expect(dom.textContent).not.toContain('no loader registered')
    expect(dom.matches('.cm-live-loading')).toBe(false)
  })

  it.each([
    ['idle', { status: 'idle' } as LazyFeatureState],
    ['planned', { status: 'planned' } as LazyFeatureState],
  ])('katex=%s → math 块中性源码占位', (_name, st) => {
    const s = lazyState(MATH_DOC, { lazyFeatures: lazyStates({ katex: st }), lazyLabels: TEST_LABELS })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
    expect(dom.querySelector('.cm-live-placeholder-source')!.textContent).toContain('x^2')
    expect(dom.matches('.cm-live-loading')).toBe(false)
  })

  it('katex=ready 但未注册渲染器 → 中性源码占位', () => {
    const s = lazyState(MATH_DOC, { lazyFeatures: lazyStates({ katex: { status: 'ready' } }) })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
    expect(dom.querySelector('.cm-live-placeholder-source')!.textContent).toContain('x^2')
  })
})

// ---------------------------------------------------------------------------
// R3：loading → 一行灰字 + 加载态（不显示整块源码）
// ---------------------------------------------------------------------------

describe('M2-b · R3 loading 占位', () => {
  it('katex=loading → math 块为 loading 占位（加载态 + 文案，不含源码）', () => {
    const s = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'loading' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.matches('.cm-live-loading')).toBe(true)
    expect(dom.querySelector('.cm-live-loading-spinner')).not.toBeNull()
    expect(dom.textContent).toContain('Loading…')
    // 不显示整块源码
    expect(dom.querySelector('.cm-live-placeholder-source')).toBeNull()
    expect(dom.textContent).not.toContain('x^2')
  })

  it('mermaid=loading → diagram 块为 loading 占位（加载态 + 文案，不含源码）', () => {
    const s = lazyState(DIAGRAM_DOC, {
      lazyFeatures: lazyStates({ mermaid: { status: 'loading' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'diagram')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.matches('.cm-live-loading')).toBe(true)
    expect(dom.querySelector('.cm-live-loading-spinner')).not.toBeNull()
    expect(dom.textContent).toContain('Loading…')
    expect(dom.textContent).not.toContain('graph TD;')
  })
})

// ---------------------------------------------------------------------------
// R4：failed → 源码 + 简短原因
// ---------------------------------------------------------------------------

describe('M2-b · R4 failed 降级显示', () => {
  it('katex=failed → math 块显示源码 + labels.failed 前缀 + reason', () => {
    const s = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'failed', reason: 'katex bundle exploded' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    // 源码仍在（failed 不隐藏源码）
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
    expect(dom.querySelector('.cm-live-placeholder-source')!.textContent).toContain('x^2')
    // 简短原因行
    const failure = dom.querySelector('.cm-live-placeholder-failure')
    expect(failure).not.toBeNull()
    expect(failure!.textContent).toContain('Failed to load')
    expect(failure!.textContent).toContain('katex bundle exploded')
  })

  it('mermaid=failed → diagram 块显示源码 + reason', () => {
    const s = lazyState(DIAGRAM_DOC, {
      lazyFeatures: lazyStates({ mermaid: { status: 'failed', reason: 'mermaid parse error' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'diagram')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.querySelector('.cm-live-placeholder-source')!.textContent).toContain('graph TD;')
    const failure = dom.querySelector('.cm-live-placeholder-failure')
    expect(failure).not.toBeNull()
    expect(failure!.textContent).toContain('mermaid parse error')
  })

  it('failed reason 以字面文本写入 DOM（恶意载荷不产生元素/事件属性）', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const s = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'failed', reason: evil } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.querySelector('img')).toBeNull()
    // 恶意字符串以字面文本原样保留
    expect(dom.textContent).toContain(evil)
    // 无事件属性
    for (const el of [dom, ...Array.from(dom.querySelectorAll('*'))]) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.startsWith('on'), `事件属性 ${attr.name}`).toBe(false)
      }
    }
  })
})

// ---------------------------------------------------------------------------
// R5：ready 且已注册渲染器 → 真实内容
// ---------------------------------------------------------------------------

describe('M2-b · R5 ready + 渲染器', () => {
  it('katex=ready 且注册 math 渲染器 → 渲染器产出的真实内容', () => {
    const s = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'ready' } }),
      lazyRenderers: {
        math: (ctx) => {
          const el = document.createElement('div')
          el.className = 'fake-katex'
          el.textContent = `rendered:${ctx.kind}:${ctx.source.includes('x^2')}`
          return el
        },
      },
    })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    expect(dom.querySelector('.fake-katex')).not.toBeNull()
    expect(dom.textContent).toContain('rendered:math:true')
  })

  it('mermaid=ready 且注册 diagram 渲染器 → 渲染器产出的真实内容', () => {
    const s = lazyState(DIAGRAM_DOC, {
      lazyFeatures: lazyStates({ mermaid: { status: 'ready' } }),
      lazyRenderers: {
        diagram: () => {
          const el = document.createElement('div')
          el.className = 'fake-mermaid'
          return el
        },
      },
    })
    const b = blockOf(s, 'diagram')
    expect(domOf(widgetAt(s, b))!.querySelector('.fake-mermaid')).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// R1：映射（image 不映射 / table 不走懒加载）
// ---------------------------------------------------------------------------

describe('M2-b · R1 能力映射', () => {
  it('image 状态不影响原子块（image 不是原子块；math 块只随 katex）', () => {
    const s = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ image: { status: 'loading' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s, 'math')
    const dom = domOf(widgetAt(s, b))!
    // katex 仍 unavailable → 中性占位，不因 image=loading 变 loading
    expect(dom.matches('.cm-live-loading')).toBe(false)
    expect(dom.matches('.cm-live-placeholder')).toBe(true)
  })

  it('table 块不走懒加载：katex/mermaid=loading 时仍为 M1 表格 widget', () => {
    const s = lazyState(`${TABLE_DOC}\n\n${MATH_DOC}`, {
      lazyFeatures: lazyStates({ katex: { status: 'loading' }, mermaid: { status: 'loading' } }),
      lazyLabels: TEST_LABELS,
    })
    const t = blockOf(s, 'table')
    expect(widgetAt(s, t)).toBeInstanceOf(TablePreviewWidget)
    // 同一文档的 math 块按 katex=loading 走 loading 占位（映射不串块）
    const m = blockOf(s, 'math')
    expect(domOf(widgetAt(s, m))!.matches('.cm-live-loading')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// R6：光标 reveal 优先（U5 优先于三态）
// ---------------------------------------------------------------------------

describe('M2-b · R6 光标 reveal 优先（U5）', () => {
  it('光标在块内 → 显示源码（U5 优先于 loading 三态）', () => {
    const s0 = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'loading' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s0, 'math')
    // 选区事务进入块内（selectionSet 路径，复用 blocks）。
    // ★ EditorState.update() 返回 Transaction（非 EditorState），新状态取 .state。
    const s1 = s0.update({ selection: { anchor: b.from + 2 } }).state
    const f = s1.field(atomicBlockField)
    expect(f.revealed.some((x) => x.from === b.from && x.to === b.to)).toBe(true)
    expect(replaceCount(s1, b)).toBe(0)
  })

  it('光标紧邻块尾（pos === to）→ revealed（U5 优先于 failed 三态）', () => {
    const s0 = lazyState(MATH_DOC, {
      lazyFeatures: lazyStates({ katex: { status: 'failed', reason: 'boom' } }),
      lazyLabels: TEST_LABELS,
    })
    const b = blockOf(s0, 'math')
    // ★ EditorState.update() 返回 Transaction，新状态取 .state
    const s1 = s0.update({ selection: { anchor: b.to } }).state
    expect(replaceCount(s1, b)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// R7：状态变化只重建装饰，不重新扫描（性能分层）
// ---------------------------------------------------------------------------

describe('M2-b · R7 状态变化不重新扫描', () => {
  it('setLazyFeatureStates → blocks 引用复用（未重新扫描）且装饰已更新', () => {
    const k = kernelWith(MATH_DOC)
    const f0 = k.state.field(atomicBlockField)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'loading' } }))
    k.setLazyLabels(TEST_LABELS)
    const f1 = k.state.field(atomicBlockField)
    // ★ 核心断言：blocks 数组引用同一 = 复用已扫描结果，未重新扫描全文档
    expect(f1.blocks).toBe(f0.blocks)
    const b = f1.blocks.find((x) => x.kind === 'math')!
    const dom = domOf(widgetAt(k.state, b))!
    expect(dom.matches('.cm-live-loading')).toBe(true)
  })

  it('setLazyLabels → blocks 引用复用（未重新扫描）', () => {
    const k = kernelWith(MATH_DOC)
    const f0 = k.state.field(atomicBlockField)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'loading' } }))
    k.setLazyLabels(TEST_LABELS)
    const f1 = k.state.field(atomicBlockField)
    expect(f1.blocks).toBe(f0.blocks)
  })

  it('registerBlockRenderer → blocks 引用复用（未重新扫描）', () => {
    const k = kernelWith(MATH_DOC)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'ready' } }))
    const f0 = k.state.field(atomicBlockField)
    k.registerBlockRenderer('math', () => {
      const el = document.createElement('div')
      el.className = 'fake-katex'
      return el
    })
    const f1 = k.state.field(atomicBlockField)
    expect(f1.blocks).toBe(f0.blocks)
  })

  it('对照：docChanged 才全量扫描（blocks 引用变化，块集合不变）', () => {
    const k = kernelWith(MATH_DOC)
    const f0 = k.state.field(atomicBlockField)
    k.applyPatch([{ from: 0, to: 0, text: 'head\n' }])
    const f1 = k.state.field(atomicBlockField)
    expect(f1.blocks).not.toBe(f0.blocks)
    expect(f1.blocks.length).toBe(f0.blocks.length)
  })
})

// ---------------------------------------------------------------------------
// R8：kernel 注入位（registerBlockRenderer 生命周期 / ctx 入参）
// ---------------------------------------------------------------------------

describe('M2-b · R8 kernel 注入位', () => {
  it('registerBlockRenderer 返回 Disposable：dispose 后回中性占位', () => {
    const k = kernelWith(MATH_DOC)
    k.setLazyFeatureStates(lazyStates({ katex: { status: 'ready' } }))
    const d = k.registerBlockRenderer('math', () => {
      const el = document.createElement('div')
      el.className = 'fake-katex'
      return el
    })
    const b = k.state.field(atomicBlockField).blocks.find((x) => x.kind === 'math')!
    expect(domOf(widgetAt(k.state, b))!.querySelector('.fake-katex')).not.toBeNull()
    d.dispose()
    const dom2 = domOf(widgetAt(k.state, b))!
    expect(dom2.querySelector('.fake-katex')).toBeNull()
    expect(dom2.matches('.cm-live-placeholder')).toBe(true)
  })

  it('渲染器 ctx 携带块源码 / kind / info', () => {
    // ★ 块前留一行前缀：kernel.setMode('live') 走 computeAtomic(useCursor=true)，
    //   headless 初始光标在 0；若块 from=0 会被 U5 reveal（光标触碰块首 → 显示源码、
    //   不加装饰）。前缀行使块 from>0，初始光标不触碰，装饰正常构建。
    const k = kernelWith('title\n\n```mermaid\ngraph TD;\nA-->B\n```')
    k.setLazyFeatureStates(lazyStates({ mermaid: { status: 'ready' } }))
    let seen: BlockRenderContext | null = null
    k.registerBlockRenderer('diagram', (ctx) => {
      seen = ctx
      return document.createElement('div')
    })
    // headless 下装饰不自动绘制：显式取 widget 调 toDOM() 触发渲染器
    const b = k.state.field(atomicBlockField).blocks.find((x) => x.kind === 'diagram')!
    expect(domOf(widgetAt(k.state, b))).not.toBeNull()
    expect(seen).not.toBeNull()
    expect(seen!.kind).toBe('diagram')
    expect(seen!.source).toContain('graph TD;')
    expect(seen!.info).toBe('mermaid')
  })
})