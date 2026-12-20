// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/inline-math-deco.test.ts —— KaTeX Batch 1 路 C：
//   行内数学装饰契约（decoration, never transformation）
//
// ★ 纪律①：新增文件，不改既有测试。锁定的契约（方案 §3.3.B / §5.1）：
//   (1) findInlineMath 识别 $...$ 与单行 $$...$$，skipRanges 跳过代码区间
//       （FencedCode/InlineCode）+ 原子块区间 + 图片块区间（避免双计）；
//   (2) ★ 替换前提门禁：仅 katex ready + 行内渲染器注入 + !mathBudgetExceeded
//       才产 replace 装饰；loading/planned/unavailable/failed/超门禁 → 零替换；
//   (3) ★ U5：光标落在 token 内/紧邻边界 → 显示源码（无 replace）；离开恢复；
//   (4) source 模式零装饰；
//   (5) InlineMathWidget：eq 比 tex/display/renderer 引用；toDOM 调 renderInline；
//       renderInline 抛错回退纯文本源码 span；ignoreEvent=true；
//   (6) $a*b*c$ 整段识别为单 token（不被 emphasis 拆分）；
//   (7) 红线①：装饰只读文档，doc 源码不变；
//   (8) 不污染源文本（货币 $5 and $10 / 转义 \$ 不识别）。
//
// 夹具：headless EditorState + livePreviewExtension（参照 image-deco.test.ts）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewExtension } from './live-preview'
import {
  livePreviewOptionsFacet,
  type LivePreviewOptions,
  type LazyFeatureStates,
  type InlineMathRenderer,
} from './options'
import {
  inlineMathField,
  findInlineMath,
  computeRevealedMath,
  InlineMathWidget,
  type InlineMathNode,
} from './inline-math-deco'
import { atomicBlockField } from './atomic-blocks'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function lazyStates(
  over: Partial<Record<'mermaid' | 'katex' | 'image', { status: string }>> = {},
): LazyFeatureStates {
  return {
    mermaid: { status: 'unavailable' },
    katex: { status: 'unavailable' },
    image: { status: 'unavailable' },
    ...over,
  } as LazyFeatureStates
}

/** 假行内渲染器：返回带标记的 span（测试断言 toDOM 调用与产物） */
const fakeRenderer: InlineMathRenderer = (tex) => {
  const span = document.createElement('span')
  span.className = 'fake-math'
  span.textContent = tex
  return span
}

/** katex ready + 渲染器注入的选项（替换前提满足） */
const readyOpts = {
  lazyFeatures: lazyStates({ katex: { status: 'ready' } }),
  inlineMathRenderers: { math: fakeRenderer },
}

function liveState(doc: string, over: Partial<LivePreviewOptions> = {}): ES {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true, ...over }),
      ...livePreviewExtension,
    ],
  })
}

function sourceState(doc: string, over: Partial<LivePreviewOptions> = {}): ES {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'source', cursorReveal: true, ...over }),
      ...livePreviewExtension,
    ],
  })
}

/** 读某范围上 inlineMathField 的 replace 装饰数量 */
function replaceCount(state: ES, from: number, to: number): number {
  let n = 0
  state.field(inlineMathField).deco.between(from, to, () => {
    n++
  })
  return n
}

/** 读某范围上的 replace 装饰 widget（无则 undefined） */
function widgetAt(state: ES, from: number, to: number): unknown {
  let w: unknown
  state.field(inlineMathField).deco.between(from, to, (_f, _t, value) => {
    w = (value as { widget?: unknown }).widget
  })
  return w
}

function node(from: number, to: number, tex: string, display = false): InlineMathNode {
  return { from, to, tex, display }
}

// ---------------------------------------------------------------------------
// (1) findInlineMath 识别与 skipRanges
// ---------------------------------------------------------------------------

describe('路 C · findInlineMath（识别与 skipRanges）', () => {
  it('识别行内 $...$（from/to/tex/display）', () => {
    const s = liveState('pre $x^2$ post')
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].tex).toBe('x^2')
    expect(nodes[0].display).toBe(false)
    expect(s.doc.toString().slice(nodes[0].from, nodes[0].to)).toBe('$x^2$')
  })

  it('识别单行 $$...$$（display=true）与多个 token', () => {
    const s = liveState('a $x$ b $$y$$ c')
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(2)
    expect(nodes[0].tex).toBe('x')
    expect(nodes[0].display).toBe(false)
    expect(nodes[1].tex).toBe('y')
    expect(nodes[1].display).toBe(true)
  })

  it('代码围栏内 $ 不识别（FencedCode skipRange）', () => {
    const s = liveState('```\n$x$\n```')
    expect(findInlineMath(s)).toHaveLength(0)
  })

  it('行内代码内 $ 不识别（InlineCode skipRange）', () => {
    const s = liveState('inline `$x$` code')
    expect(findInlineMath(s)).toHaveLength(0)
  })

  it('独占行 $$ 块（atomic math 块）内不双计；块外行内仍识别', () => {
    const s = liveState('$$\nx^2\n$$\npre $y$ post')
    // 独占行块由 atomic-blocks 处理（skipRange），行内层只识别块外的 $y$
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].tex).toBe('y')
    // 原子块确实识别了 math 块（夹具自检）
    expect(state_hasMathBlock(s)).toBe(true)
  })

  it('货币 $5 and $10 / 转义 \\$ 不识别', () => {
    expect(findInlineMath(liveState('$5 and $10'))).toHaveLength(0)
    expect(findInlineMath(liveState('\\$x\\$'))).toHaveLength(0)
  })

  it('图片块区间跳过（避免与图片 widget 双计）', () => {
    // 图片节点区间由 imageBlockField 提供 skipRange；图片内无 $，此处验证图片
    // 存在时行内扫描不崩溃且图片外 $ 正常识别
    const s = liveState('![alt](img.png) and $z$')
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].tex).toBe('z')
  })
})

/** 夹具自检：文档含 math 原子块 */
function state_hasMathBlock(s: ES): boolean {
  return s.field(atomicBlockField).blocks.some((b) => b.kind === 'math')
}

// ---------------------------------------------------------------------------
// (2) 替换前提门禁
// ---------------------------------------------------------------------------

describe('路 C · 替换前提门禁（ready + renderer + 预算内）', () => {
  it('katex ready + 渲染器注入 → 产 replace 装饰', () => {
    const s = liveState('pre $x^2$ post', readyOpts)
    const nodes = findInlineMath(s)
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(1)
  })

  it.each(['loading', 'planned', 'unavailable', 'failed'])(
    'katex %s → 零替换（保留源码）',
    (status) => {
      const s = liveState('pre $x^2$ post', {
        lazyFeatures: lazyStates({ katex: { status } }),
        inlineMathRenderers: { math: fakeRenderer },
      })
      const nodes = findInlineMath(s)
      expect(nodes).toHaveLength(1)
      expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(0)
    },
  )

  it('渲染器未注入 → 零替换', () => {
    const s = liveState('pre $x^2$ post', {
      lazyFeatures: lazyStates({ katex: { status: 'ready' } }),
    })
    const nodes = findInlineMath(s)
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(0)
  })

  it('★ mathBudgetExceeded=true → 零替换（all-or-nothing，方案 §1.4.1）', () => {
    const s = liveState('pre $x^2$ post', { ...readyOpts, mathBudgetExceeded: true })
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1) // 仍识别（扫描不受门禁影响）
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(0) // 但不替换
  })

  it('mathBudgetExceeded 缺省（undefined）视为未超限 → 替换', () => {
    const s = liveState('pre $x^2$ post', readyOpts)
    const nodes = findInlineMath(s)
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// (3) U5 reveal
// ---------------------------------------------------------------------------

describe('路 C · U5 光标 reveal', () => {
  it('computeRevealedMath：光标在 token 内/紧邻边界 → revealed', () => {
    const n = node(0, 5, 'x^2')
    expect(computeRevealedMath([n], 0, 0)).toHaveLength(1) // anchor 在 from
    expect(computeRevealedMath([n], 5, 5)).toHaveLength(1) // head 在 to
    expect(computeRevealedMath([n], 3, 3)).toHaveLength(1) // 内部
    expect(computeRevealedMath([n], 6, 6)).toHaveLength(0) // 外部
    expect(computeRevealedMath([n], -1, -1)).toHaveLength(0)
  })

  it('光标在 token 内 → 该 token 显示源码（无 replace）；初始基线（create）全替换', () => {
    // create 基线 useCursor=false → 全替换（即使光标默认在 0）
    const s = liveState('pre $x^2$ post', readyOpts)
    const nodes = findInlineMath(s)
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(1)
  })

  it('选区移入 token → 触发 rebuildForSelection → 该 token 取消 replace', () => {
    const s0 = liveState('pre $x^2$ post', readyOpts)
    const nodes = findInlineMath(s0)
    const { from, to } = nodes[0]
    // 模拟选区移入 token 内部的事务
    const s1 = s0.update({ selection: { anchor: from + 1, head: from + 1 } }).state
    expect(replaceCount(s1, from, to)).toBe(0) // revealed → 无 replace
    // 选区移开 → 恢复 replace
    const s2 = s1.update({ selection: { anchor: 0, head: 0 } }).state
    expect(replaceCount(s2, from, to)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// (4) source 模式
// ---------------------------------------------------------------------------

describe('路 C · source 模式零装饰', () => {
  it('source 模式即使前提满足也无 replace', () => {
    const s = sourceState('pre $x^2$ post', readyOpts)
    expect(s.field(inlineMathField).nodes).toHaveLength(0)
    expect(s.field(inlineMathField).deco).toBeDefined()
    // 装饰集为空（between 零命中）
    let n = 0
    s.field(inlineMathField).deco.between(0, s.doc.length, () => {
      n++
    })
    expect(n).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// (5) InlineMathWidget
// ---------------------------------------------------------------------------

describe('路 C · InlineMathWidget', () => {
  it('eq：tex/display/renderer 引用全等才相等', () => {
    const w1 = new InlineMathWidget('x^2', false, fakeRenderer)
    const w2 = new InlineMathWidget('x^2', false, fakeRenderer)
    const w3 = new InlineMathWidget('y^2', false, fakeRenderer)
    const w4 = new InlineMathWidget('x^2', true, fakeRenderer)
    const otherRenderer: InlineMathRenderer = () => document.createElement('span')
    const w5 = new InlineMathWidget('x^2', false, otherRenderer)
    expect(w1.eq(w2)).toBe(true)
    expect(w1.eq(w3)).toBe(false) // tex 不同
    expect(w1.eq(w4)).toBe(false) // display 不同
    expect(w1.eq(w5)).toBe(false) // renderer 引用不同
  })

  it('toDOM 调 renderInline（产物为渲染器返回的 span）', () => {
    const w = new InlineMathWidget('x^2', false, fakeRenderer)
    const dom = w.toDOM()
    expect(dom.className).toBe('fake-math')
    expect(dom.textContent).toBe('x^2')
  })

  it('toDOM：renderInline 抛错 → 回退纯文本源码 span（不弹窗不占块）', () => {
    const throwing: InlineMathRenderer = () => {
      throw new Error('boom')
    }
    const w = new InlineMathWidget('<img src=x>', false, throwing)
    const dom = w.toDOM()
    expect(dom.textContent).toBe('<img src=x>') // 源码字面（转义为文本）
    expect(dom.className).toContain('cm-live-math-inline-fallback')
    expect((dom as HTMLElement).querySelector('img')).toBeNull()
  })

  it('ignoreEvent=true（不夺焦点）', () => {
    const w = new InlineMathWidget('x', false, fakeRenderer)
    expect(w.ignoreEvent()).toBe(true)
  })

  it('装饰 widget 的 toDOM 接入渲染器（端到端）', () => {
    const s = liveState('pre $x^2$ post', readyOpts)
    const nodes = findInlineMath(s)
    const w = widgetAt(s, nodes[0].from, nodes[0].to) as InlineMathWidget
    expect(w).toBeInstanceOf(InlineMathWidget)
    const dom = w.toDOM()
    expect(dom.className).toBe('fake-math')
  })
})

// ---------------------------------------------------------------------------
// (6) $a*b*c$ 共存（整段单 token）
// ---------------------------------------------------------------------------

describe('路 C · $a*b*c$ 整段识别', () => {
  it('$a*b*c$ → 单 token（tex 保留 *，不被 emphasis 拆分）', () => {
    const s = liveState('a $a*b*c$ b')
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].tex).toBe('a*b*c')
    expect(nodes[0].display).toBe(false)
  })

  it('emphasis 标记与行内数学共存不互相破坏', () => {
    const s = liveState('**bold** and $x^2$ and *em*', readyOpts)
    const nodes = findInlineMath(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].tex).toBe('x^2')
    // 前提满足 → 替换
    expect(replaceCount(s, nodes[0].from, nodes[0].to)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// (7) 红线①：装饰只读，doc 不变
// ---------------------------------------------------------------------------

describe('路 C · 红线①（装饰不改文档）', () => {
  it('装饰构建后 doc 源码逐字节不变', () => {
    const doc = 'pre $x^2$ post $$y$$ end'
    const s = liveState(doc, readyOpts)
    expect(s.doc.toString()).toBe(doc)
    // 选区事务后仍不变
    const s2 = s.update({ selection: { anchor: 5, head: 5 } }).state
    expect(s2.doc.toString()).toBe(doc)
  })
})