// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.math-content.test.ts —— KaTeX
//   Batch 1 路 A2：math 块 content（D1 同型）+ mathBudgetExceeded 门禁分支
//   （方案 v3 §3.3.A / §1.4.1 / §5.1）
//
// 锁定：
//   (1) math 块补 content —— 去首尾 $$ 定界行的纯 TeX（成对块去首去尾；未闭合块
//       只去首行取到文尾；空内容 → ''）；source 保持完整源码（含 $$ 行）不变；
//   (2) 渲染路径（ready + 渲染器）：RenderedBlockWidget 的渲染器收 content（纯 TeX，
//       不含 $$）—— makeWidget 的 source: b.content ?? b.source 生效；
//   (3) ★ 门禁（方案 §1.4.1 安全 P1）：math 块 + mathBudgetExceeded=true → 中性源码
//       占位（不建 RenderedBlockWidget、不调 katex/渲染器；占位用 source 保真含 $$）；
//       覆盖 loading/failed/ready 全状态（all-or-nothing「块源码占位」）；
//   (4) diagram 块不受数量门禁约束（门禁只针对数学公式）；
//   (5) 红线①：装饰只读，doc 不变。
//
// 变异自检锚点（去 content 剥离 → (1)(2) 红；去门禁分支 → (3) 红；门禁误及 diagram
// → (4) 红）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewExtension } from './live-preview'
import {
  livePreviewOptionsFacet,
  type LivePreviewOptions,
  type LazyFeatureStates,
  type LazyFeatureStatus,
  type BlockRenderContext,
} from './options'
import { findAtomicBlocks, atomicBlockField, type AtomicBlock } from './atomic-blocks'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function lazyStates(katexStatus: LazyFeatureStatus = 'unavailable'): LazyFeatureStates {
  return {
    mermaid: { status: 'unavailable' },
    katex: { status: katexStatus },
    image: { status: 'unavailable' },
  }
}

function atomicState(doc: string, over: Partial<LivePreviewOptions> = {}): ES {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true, ...over }),
      ...livePreviewExtension,
    ],
  })
}

function mathBlock(s: ES): AtomicBlock {
  const b = s.field(atomicBlockField).blocks.find((x) => x.kind === 'math')
  if (!b) throw new Error('fixture failure: no math block')
  return b
}

/** 读某范围上的 replace 装饰 widget（无则 undefined） */
function widgetAt(s: ES, from: number, to: number): { toDOM: () => HTMLElement } | undefined {
  let w: { toDOM?: () => HTMLElement } | undefined
  s.field(atomicBlockField).deco.between(from, to, (_f, _t, value) => {
    w = (value as { widget?: { toDOM?: () => HTMLElement } }).widget
  })
  return w as { toDOM: () => HTMLElement } | undefined
}

// ---------------------------------------------------------------------------
// (1) math 块 content（去首尾 $$ 行纯 TeX）+ source 不变
// ---------------------------------------------------------------------------

describe('路 A2 · math 块 content（D1 同型）', () => {
  it('成对块：content = 中间纯 TeX；source 保持完整（含 $$ 行）', () => {
    const s = atomicState('$$\nx^2\n$$')
    const b = mathBlock(s)
    expect(b.source).toBe('$$\nx^2\n$$')
    expect(b.content).toBe('x^2')
  })

  it('多行 content 保留换行', () => {
    const s = atomicState('$$\n\\sum_{i=1}^n\ni\n$$')
    expect(mathBlock(s).content).toBe('\\sum_{i=1}^n\ni')
  })

  it('空内容块（$$ 紧跟 $$）→ content = 空串', () => {
    const s = atomicState('$$\n$$')
    expect(mathBlock(s).content).toBe('')
  })

  it('未闭合块：只去首行 $$，取到文尾', () => {
    const s = atomicState('$$\nunclosed math to end')
    const b = mathBlock(s)
    expect(b.source).toBe('$$\nunclosed math to end')
    expect(b.content).toBe('unclosed math to end')
  })

  it('单行未闭合 $$ → content = 空串', () => {
    const s = atomicState('pre\n$$')
    const b = mathBlock(s)
    expect(b.kind).toBe('math')
    expect(b.content).toBe('')
  })

  it('findAtomicBlocks（oracle）与 StateField 的 content 一致', () => {
    const s = atomicState('$$\na\nb\n$$')
    const oracle = findAtomicBlocks(s).find((x) => x.kind === 'math')
    const field = mathBlock(s)
    expect(oracle?.content).toBe(field.content)
    expect(oracle?.source).toBe(field.source)
  })

  it('table / diagram 块不受影响（content 仍仅 diagram 有，math 新覆盖）', () => {
    // diagram 块 content = 围栏内容（D1 既有）；此处验证 math 加 content 不破坏 diagram
    const s = atomicState('```mermaid\ngraph TD\nA-->B\n```')
    const d = s.field(atomicBlockField).blocks.find((x) => x.kind === 'diagram')
    expect(d?.content).toBe('graph TD\nA-->B')
  })
})

// ---------------------------------------------------------------------------
// (2) 渲染路径：渲染器收 content（纯 TeX 无 $$）
// ---------------------------------------------------------------------------

describe('路 A2 · 渲染器收 content', () => {
  it('ready + math 渲染器 → RenderedBlockWidget 的渲染器 ctx.source = content', () => {
    let received: BlockRenderContext | undefined
    const renderer = (ctx: BlockRenderContext): HTMLElement => {
      received = ctx
      const el = document.createElement('div')
      el.className = 'fake-math-render'
      return el
    }
    const s = atomicState('$$\nx^2\n$$', {
      lazyFeatures: lazyStates('ready'),
      lazyRenderers: { math: renderer },
    })
    const b = mathBlock(s)
    const w = widgetAt(s, b.from, b.to)
    expect(w).toBeDefined()
    const dom = w!.toDOM()
    expect(dom.className).toBe('cm-live-rendered')
    expect(dom.querySelector('.fake-math-render')).not.toBeNull()
    // 渲染器收纯 TeX（content），不含 $$ 定界行
    expect(received?.source).toBe('x^2')
    expect(received?.kind).toBe('math')
  })
})

// ---------------------------------------------------------------------------
// (3) ★ mathBudgetExceeded 门禁分支（方案 §1.4.1）
// ---------------------------------------------------------------------------

describe('路 A2 · mathBudgetExceeded 门禁', () => {
  it('ready + 渲染器 + 超门禁 → 中性源码占位（不建 RenderedBlockWidget、不调渲染器）', () => {
    let renderCalls = 0
    const renderer = (): HTMLElement => {
      renderCalls++
      const el = document.createElement('div')
      el.className = 'fake-math-render'
      return el
    }
    const s = atomicState('$$\nx^2\n$$', {
      lazyFeatures: lazyStates('ready'),
      lazyRenderers: { math: renderer },
      mathBudgetExceeded: true,
    })
    const b = mathBlock(s)
    const w = widgetAt(s, b.from, b.to)
    const dom = w!.toDOM()
    // 中性源码占位（cm-live-placeholder，非 cm-live-rendered）
    expect(dom.className).toContain('cm-live-placeholder')
    expect(dom.className).not.toContain('cm-live-rendered')
    // 占位用 source 保真（含 $$ 定界行）
    expect(dom.textContent).toContain('$$')
    expect(dom.textContent).toContain('x^2')
    // 不调渲染器（katex）
    expect(renderCalls).toBe(0)
  })

  it('对照：超门禁标志缺省 → ready + 渲染器正常建 RenderedBlockWidget', () => {
    let renderCalls = 0
    const renderer = (): HTMLElement => {
      renderCalls++
      return document.createElement('div')
    }
    const s = atomicState('$$\nx^2\n$$', {
      lazyFeatures: lazyStates('ready'),
      lazyRenderers: { math: renderer },
    })
    const b = mathBlock(s)
    const dom = widgetAt(s, b.from, b.to)!.toDOM()
    expect(dom.className).toBe('cm-live-rendered')
    expect(renderCalls).toBe(1)
  })

  it('mathBudgetExceeded=false → 正常渲染（显式 false 不拦截）', () => {
    const renderer = (): HTMLElement => document.createElement('div')
    const s = atomicState('$$\nx^2\n$$', {
      lazyFeatures: lazyStates('ready'),
      lazyRenderers: { math: renderer },
      mathBudgetExceeded: false,
    })
    const b = mathBlock(s)
    expect(widgetAt(s, b.from, b.to)!.toDOM().className).toBe('cm-live-rendered')
  })

  it('门禁覆盖 loading 态：超门禁时 loading 块也显示源码占位（all-or-nothing）', () => {
    const s = atomicState('$$\nx^2\n$$', {
      lazyFeatures: lazyStates('loading'),
      lazyLabels: { loading: 'L', failed: 'F' },
      mathBudgetExceeded: true,
    })
    const b = mathBlock(s)
    const dom = widgetAt(s, b.from, b.to)!.toDOM()
    // 源码占位（非 loading 占位 cm-live-loading）
    expect(dom.className).toContain('cm-live-placeholder')
    expect(dom.className).not.toContain('cm-live-loading')
  })
})

// ---------------------------------------------------------------------------
// (4) diagram 不受数量门禁约束
// ---------------------------------------------------------------------------

describe('路 A2 · diagram 不受门禁约束', () => {
  it('mathBudgetExceeded=true 时 diagram 块仍走渲染器（门禁只针对 math）', () => {
    let renderCalls = 0
    const renderer = (): HTMLElement => {
      renderCalls++
      return document.createElement('div')
    }
    const s = atomicState('```mermaid\ngraph TD\n```', {
      lazyFeatures: {
        mermaid: { status: 'ready' },
        katex: { status: 'ready' },
        image: { status: 'unavailable' },
      },
      lazyRenderers: { diagram: renderer },
      mathBudgetExceeded: true,
    })
    const d = s.field(atomicBlockField).blocks.find((x) => x.kind === 'diagram')
    expect(d).toBeDefined()
    const dom = widgetAt(s, d!.from, d!.to)!.toDOM()
    expect(dom.className).toBe('cm-live-rendered')
    expect(renderCalls).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// (5) 红线①：装饰只读
// ---------------------------------------------------------------------------

describe('路 A2 · 红线①（装饰不改文档）', () => {
  it('content 提取与门禁分支后 doc 源码不变', () => {
    const doc = 'pre\n$$\nx^2\n$$\npost'
    const s = atomicState(doc, { mathBudgetExceeded: true })
    expect(s.doc.toString()).toBe(doc)
  })
})