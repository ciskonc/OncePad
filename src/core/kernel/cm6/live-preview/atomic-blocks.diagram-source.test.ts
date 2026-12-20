// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.diagram-source.test.ts —— ★ D1（P0）：
//   mermaid 围栏源码污染渲染的回归测试（修复前红）
//
// 根因（L2 证据 05_CACHE/agent_ws/oncepad/l2-oncepad-m4_20261220-2000/out/l2-evidence/
// A1.json，真实 Electron 主进程日志）：
//   findAtomicBlocks 对 FencedCode 取 source = doc.sliceString(node.from, node.to)
//   —— 含开栏 ```mermaid 与闭栏 ```。makeWidget 把这个 source 原样放进
//   RenderedBlockWidget 的 ctx.source 传给渲染器 → mermaid.render 收到带围栏的文本
//   → 「No diagram type detected ... text: ```mermaid」，所有图降级为源码占位。
//   路 B 已验证 mermaid 11.17.2 纯源码可渲染；lib/mermaid-renderer.ts 的
//   MermaidRenderContext.source 契约注释即「mermaid 源码（fence 内容）」。
//
// 修复契约（本测试锁定）：
//   - AtomicBlock 增 content 字段 = FencedCode 的 CodeText 子节点文本：开栏行之后到
//     闭栏行之前；无闭栏到节点末尾；空块为空串；保留内容原换行与缩进；``` / ~~~ /
//     更长围栏均支持；info 额外文本（```mermaid extra）不影响提取。
//   - 渲染器（RenderedBlockWidget → BlockRenderer）对 diagram 收纯源码（content）。
//   - 占位 widget（SourcePlaceholderWidget）仍用 source（完整源码保真），不受影响。
//
// oracle 纪律：剥围栏正确性以 findAtomicBlocks 的 content 纯函数断言；渲染器入参用
//   lazyRenderers 闭包捕获 ctx 断言；占位保真读 widget.toDOM() 的真实 DOM。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { findAtomicBlocks, atomicBlockField, type AtomicBlock } from './atomic-blocks'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'
import { SourcePlaceholderWidget } from './widgets'
import type {
  LazyFeatureState,
  LazyFeatureStates,
  BlockRenderContext,
  BlockRendererMap,
} from './options'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 仅 markdown 语言的 headless state（供 findAtomicBlocks 纯函数扫描；不含装饰层） */
function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

/** 取第一个 diagram 块（找不到即夹具失效，抛错让用例红） */
function firstDiagram(state: EditorState): AtomicBlock {
  const b = findAtomicBlocks(state).find((x) => x.kind === 'diagram')
  if (!b) throw new Error('fixture failure: no diagram block')
  return b
}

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

interface LazyOpts {
  lazyFeatures?: LazyFeatureStates
  lazyRenderers?: BlockRendererMap
}

/** headless live 模式 EditorState（经 facet 注入懒加载选项；参照 atomic-blocks.lazy.test.ts） */
function lazyState(doc: string, over: LazyOpts = {}): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({
        mode: 'live',
        cursorReveal: true,
        lazyFeatures: over.lazyFeatures,
        lazyRenderers: over.lazyRenderers,
      }),
      livePreviewOptionsField,
      atomicBlockField,
    ],
  })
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
// Part 1：findAtomicBlocks 的 content 剥围栏（纯函数，逐围栏形态）
// ---------------------------------------------------------------------------

describe('D1 · findAtomicBlocks content 剥围栏', () => {
  it('普通 ```mermaid：content 为纯源码，source 仍为完整源码', () => {
    const doc = '```mermaid\ngraph TD;\nA-->B\n```'
    const b = firstDiagram(stateWith(doc))
    expect(b.content).toBe('graph TD;\nA-->B')
    expect(b.source).toBe(doc) // 占位保真：source 保留完整源码（含围栏）
  })

  it('~~~mermaid：content 同样剥掉 ~~~ 围栏', () => {
    const b = firstDiagram(stateWith('~~~mermaid\ngraph TD;\nA-->B\n~~~'))
    expect(b.content).toBe('graph TD;\nA-->B')
  })

  it('更长 ```` 围栏（内含 ``` 行）：只剥最外层长围栏', () => {
    const b = firstDiagram(stateWith('````mermaid\n```\ninner\n````'))
    expect(b.content).toBe('```\ninner')
  })

  it('无闭栏：content 到节点末尾', () => {
    const doc = '```mermaid\ngraph TD;\nA-->B'
    const b = firstDiagram(stateWith(doc))
    expect(b.content).toBe('graph TD;\nA-->B')
    expect(b.to).toBe(doc.length)
  })

  it('内容含空行/中文：保留原换行与空行', () => {
    const b = firstDiagram(stateWith('```mermaid\n\n中文内容\n\n```'))
    expect(b.content).toBe('\n中文内容\n')
  })

  it('info 带额外文本（```mermaid extra）：不影响内容提取', () => {
    const b = firstDiagram(stateWith('```mermaid extra\ngraph TD;\n```'))
    expect(b.content).toBe('graph TD;') // ★ 额外文本不影响 content 提取
    // info 取 FENCE_INFO_RE 第一个 token（既有行为）：'mermaid'，非完整 info string
    expect(b.info).toBe('mermaid')
  })

  it('缩进围栏：content 保留内容行缩进', () => {
    const b = firstDiagram(stateWith('  ```mermaid\n  graph TD;\n  ```'))
    expect(b.content).toBe('  graph TD;')
  })

  it('空块（```mermaid 紧跟 ```）：content 为空串', () => {
    const b = firstDiagram(stateWith('```mermaid\n```'))
    expect(b.content).toBe('')
  })

  it('多图：各图 content 独立剥离', () => {
    const doc =
      '```mermaid\ngraph TD;\nA-->B\n```\n\ntext\n\n```mermaid\nsequenceDiagram\nA->>B: hi\n```'
    const diagrams = findAtomicBlocks(stateWith(doc)).filter((x) => x.kind === 'diagram')
    expect(diagrams).toHaveLength(2)
    expect(diagrams[0].content).toBe('graph TD;\nA-->B')
    expect(diagrams[1].content).toBe('sequenceDiagram\nA->>B: hi')
  })

  it('非 mermaid 围栏不产生 diagram 块（content 逻辑不误伤识别）', () => {
    const blocks = findAtomicBlocks(stateWith('```\nplain code\n```'))
    expect(blocks.filter((x) => x.kind === 'diagram')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Part 2：渲染器收到纯源码（ctx.source 不含围栏行）
// ---------------------------------------------------------------------------

describe('D1 · 渲染器 ctx.source 为纯源码', () => {
  // ★ 块前留前缀行：headless 初始光标在 0，若块 from=0 会被 U5 reveal（不加装饰）。
  //   前缀行使块 from>0，装饰正常构建（参照 atomic-blocks.lazy.test.ts R8）。
  const PREFIXED = 'title\n\n```mermaid\ngraph TD;\nA-->B\n```'

  it('mermaid=ready + 渲染器：ctx.source 为纯源码，不含 ``` 围栏', () => {
    let seen: BlockRenderContext | null = null
    const s = lazyState(PREFIXED, {
      lazyFeatures: lazyStates({ mermaid: { status: 'ready' } }),
      lazyRenderers: {
        diagram: (ctx) => {
          seen = ctx
          return document.createElement('div')
        },
      },
    })
    const b = findAtomicBlocks(s).find((x) => x.kind === 'diagram')!
    // headless 装饰不自动绘制：显式取 widget 调 toDOM() 触发渲染器
    expect(domOf(widgetAt(s, b))).not.toBeNull()
    expect(seen).not.toBeNull()
    expect(seen!.kind).toBe('diagram')
    expect(seen!.source).toBe('graph TD;\nA-->B') // ★ 纯源码
    expect(seen!.source).not.toContain('```') // ★ 不含围栏行
    expect(seen!.info).toBe('mermaid')
  })

  it('~~~mermaid：渲染器同样收纯源码', () => {
    let seen: BlockRenderContext | null = null
    const s = lazyState('title\n\n~~~mermaid\ngraph TD;\n~~~', {
      lazyFeatures: lazyStates({ mermaid: { status: 'ready' } }),
      lazyRenderers: {
        diagram: (ctx) => {
          seen = ctx
          return document.createElement('div')
        },
      },
    })
    const b = findAtomicBlocks(s).find((x) => x.kind === 'diagram')!
    domOf(widgetAt(s, b))
    expect(seen!.source).toBe('graph TD;')
    expect(seen!.source).not.toContain('~~~')
  })

  it('多图：各渲染任务收到各自纯源码', () => {
    const seen: string[] = []
    const s = lazyState(
      'title\n\n```mermaid\ngraph TD;\nA-->B\n```\n\n```mermaid\nsequenceDiagram\nA->>B: hi\n```',
      {
        lazyFeatures: lazyStates({ mermaid: { status: 'ready' } }),
        lazyRenderers: {
          diagram: (ctx) => {
            seen.push(ctx.source)
            return document.createElement('div')
          },
        },
      },
    )
    const diagrams = findAtomicBlocks(s).filter((x) => x.kind === 'diagram')
    expect(diagrams).toHaveLength(2)
    for (const b of diagrams) domOf(widgetAt(s, b))
    expect(seen).toEqual(['graph TD;\nA-->B', 'sequenceDiagram\nA->>B: hi'])
  })
})

// ---------------------------------------------------------------------------
// Part 3：降级占位保留完整源码（保真不受 content 影响）
// ---------------------------------------------------------------------------

describe('D1 · 占位 widget 保留完整源码', () => {
  it('mermaid=unavailable：SourcePlaceholderWidget 显示完整源码（含 ``` 围栏行）', () => {
    const doc = 'title\n\n```mermaid\ngraph TD;\nA-->B\n```'
    const s = lazyState(doc, { lazyFeatures: lazyStates() })
    const b = findAtomicBlocks(s).find((x) => x.kind === 'diagram')!
    const w = widgetAt(s, b)
    expect(w).toBeInstanceOf(SourcePlaceholderWidget)
    const dom = domOf(w)!
    const src = dom.querySelector('.cm-live-placeholder-source')!.textContent!
    // ★ 占位保真：完整源码（含开栏 ```mermaid 与闭栏 ```），不受 content 改动影响
    expect(src).toContain('```mermaid')
    expect(src).toContain('graph TD;')
    expect(src).toContain('```')
  })
})