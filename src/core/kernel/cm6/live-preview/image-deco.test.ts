// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/image-deco.test.ts —— M3-e：live 模式图片节点的
//   装饰契约（decoration, never transformation）
//
// ★ 纪律①：新增文件，不改既有测试。锁定的契约：
//   (1) live 模式下 Lezer 的 Image 节点（![alt](url "title")）整段被
//       Decoration.replace({ widget: ImagePreviewWidget }) 替换；
//   (2) ★ U5 同规则：光标（主选区 anchor / head 任一）落在节点范围内或紧邻
//       边界（from / to）时显示源码（无 replace）；光标离开恢复 replace；
//   (3) source 模式不加任何 replace；
//   (4) imageContext 注入后相对路径解析为 oncepad-img://doc/...；缺省 context
//       时相对路径原样；
//   (5) 多个图片互不影响（一个 reveal 不波及另一个）；
//   (6) 既有表格 / 数学 / mermaid 装饰（atomicBlockField）不受影响；
//   (7) 红线①：装饰只读文档，doc 源码不变；
//   (8) 性能分层：选区变化复用已扫描的 images（不重新全文扫描）。
//
// 夹具：headless EditorState + livePreviewExtension（参照 atomic-blocks.cursor.test.ts）。
// 独立 oracle：读 CM6 真实 EditorState 的 imageBlockField（deco / images / revealed），
//   widget DOM 读 toDOM() 真实输出。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewExtension } from './live-preview'
import { livePreviewOptionsFacet, type LivePreviewOptions } from './options'
import { imageBlockField, findImageNodes, computeRevealedImages, stripInlineMarkdown, stripAngleBrackets, type ImageNode } from './image-deco'
import { atomicBlockField, findAtomicBlocks } from './atomic-blocks'
import { ImagePreviewWidget } from './image-widget'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** headless live 模式 EditorState（livePreviewExtension 全量；facet 注入选项覆盖） */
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

function sourceState(doc: string): ES {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'source', cursorReveal: true }),
      ...livePreviewExtension,
    ],
  })
}

/** 读某范围上 imageBlockField 的 replace 装饰 widget（无则 undefined） */
function imageWidgetAt(state: ES, from: number, to: number): unknown {
  let w: unknown
  state.field(imageBlockField).deco.between(from, to, (_f, _t, value) => {
    w = (value as { widget?: unknown }).widget
  })
  return w
}

/** 统计某范围上的 replace 装饰数量 */
function replaceDecoCount(deco: DecorationSet, from: number, to: number): number {
  let n = 0
  deco.between(from, to, () => {
    n++
  })
  return n
}

/** 构造最小 ImageNode（纯函数决策表用） */
function img(from: number, to: number, url = 'u'): ImageNode {
  return { from, to, url, alt: 'alt' }
}

// ---------------------------------------------------------------------------
// (0) findImageNodes / computeRevealedImages 纯函数
// ---------------------------------------------------------------------------

describe('M3-e · findImageNodes（识别与字段提取）', () => {
  it('识别 Image 节点并提取 url / alt / title', () => {
    const s = liveState('pre\n\n![alt text](imgs/a.png "the title")\n\npost')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].url).toBe('imgs/a.png')
    expect(nodes[0].alt).toBe('alt text')
    expect(nodes[0].title).toBe('the title')
    // 范围覆盖整段 ![...](...)
    const doc = s.doc.toString()
    expect(doc.slice(nodes[0].from, nodes[0].to)).toBe('![alt text](imgs/a.png "the title")')
  })

  it('无 title 的图片：title 为 undefined', () => {
    const s = liveState('![a](b.png)')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].url).toBe('b.png')
    expect(nodes[0].alt).toBe('a')
    expect(nodes[0].title).toBeUndefined()
  })

  it('无图片 → 空数组', () => {
    const s = liveState('just text\n\n| A |\n| --- |\n| 1 |')
    expect(findImageNodes(s)).toHaveLength(0)
  })

  it('多个图片按文档序', () => {
    const s = liveState('![a](1.png)\n\nmid\n\n![b](2.png)')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(2)
    expect(nodes[0].url).toBe('1.png')
    expect(nodes[1].url).toBe('2.png')
    expect(nodes[0].from).toBeLessThan(nodes[1].from)
  })
})

describe('M3-e · computeRevealedImages（纯函数，U5 同规则）', () => {
  it('光标在节点内 → revealed', () => {
    const nodes = [img(3, 10)]
    expect(computeRevealedImages(nodes, 5, 5)).toEqual(nodes)
  })

  it('紧邻节点首（pos === from）→ revealed', () => {
    const nodes = [img(3, 10)]
    expect(computeRevealedImages(nodes, 3, 3)).toEqual(nodes)
  })

  it('紧邻节点尾（pos === to）→ revealed', () => {
    const nodes = [img(3, 10)]
    expect(computeRevealedImages(nodes, 10, 10)).toEqual(nodes)
  })

  it('光标在节点前 / 后 → 不 revealed', () => {
    const nodes = [img(3, 10)]
    expect(computeRevealedImages(nodes, 2, 2)).toHaveLength(0)
    expect(computeRevealedImages(nodes, 11, 11)).toHaveLength(0)
  })

  it('anchor / head 任一触碰即 reveal（兼容反向选区）', () => {
    const nodes = [img(0, 5)]
    expect(computeRevealedImages(nodes, 2, 20)).toEqual(nodes)
    expect(computeRevealedImages(nodes, 20, 3)).toEqual(nodes)
  })

  it('多节点：仅 reveal 光标触碰的', () => {
    const a = img(0, 5)
    const b = img(8, 12)
    expect(computeRevealedImages([a, b], 9, 9)).toEqual([b])
  })

  it('空列表 → 空', () => {
    expect(computeRevealedImages([], 0, 0)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// (1)(2)(3) live / U5 reveal / source 装饰
// ---------------------------------------------------------------------------

const IMG_DOC = 'text\n\n![alt](imgs/a.png)\n\nafter'

describe('M3-e · live 模式图片装饰', () => {
  it('图片节点整段被 replace 为 ImagePreviewWidget', () => {
    const s = liveState(IMG_DOC)
    const node = findImageNodes(s)[0]
    expect(node).toBeDefined()
    const w = imageWidgetAt(s, node.from, node.to)
    expect(w).toBeInstanceOf(ImagePreviewWidget)
  })

  it('★ U5：光标在节点内 → 显示源码（无 replace）', () => {
    const s0 = liveState(IMG_DOC)
    const node = findImageNodes(s0)[0]
    const s1 = s0.update({ selection: { anchor: node.from + 3 } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, node.from, node.to)).toBe(0)
    expect(s1.field(imageBlockField).revealed).toHaveLength(1)
    // 红线①：装饰不改文档
    expect(s1.doc.toString()).toBe(IMG_DOC)
  })

  it('★ U5：紧邻节点首（pos === from）→ 显示源码', () => {
    const s0 = liveState(IMG_DOC)
    const node = findImageNodes(s0)[0]
    const s1 = s0.update({ selection: { anchor: node.from } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, node.from, node.to)).toBe(0)
  })

  it('★ U5：紧邻节点尾（pos === to）→ 显示源码', () => {
    const s0 = liveState(IMG_DOC)
    const node = findImageNodes(s0)[0]
    const s1 = s0.update({ selection: { anchor: node.to } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, node.from, node.to)).toBe(0)
  })

  it('光标离开节点：恢复 replace', () => {
    const s0 = liveState(IMG_DOC)
    const node = findImageNodes(s0)[0]
    const s1 = s0.update({ selection: { anchor: node.from + 3 } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, node.from, node.to)).toBe(0)
    const s2 = s1.update({ selection: { anchor: 0 } }).state
    expect(replaceDecoCount(s2.field(imageBlockField).deco, node.from, node.to)).toBe(1)
    expect(s2.field(imageBlockField).revealed).toHaveLength(0)
  })

  it('source 模式：无 replace（field 为 source 空态）', () => {
    const s = sourceState(IMG_DOC)
    const f = s.field(imageBlockField)
    expect(f.mode).toBe('source')
    expect(f.images).toHaveLength(0)
    expect(f.revealed).toHaveLength(0)
    const node = findImageNodes(s)[0]
    expect(replaceDecoCount(f.deco, node.from, node.to)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// (4) imageContext 注入 → src 解析
// ---------------------------------------------------------------------------

describe('M3-e · imageContext 与 widget src 解析', () => {
  it('注入 imageContext：相对路径解析为 oncepad-img://doc/...', () => {
    const s = liveState('![a](imgs/x.png)', {
      imageContext: { docPath: '/docs/note.md', noteId: null },
    })
    const node = findImageNodes(s)[0]
    const w = imageWidgetAt(s, node.from, node.to) as ImagePreviewWidget
    expect(w).toBeInstanceOf(ImagePreviewWidget)
    expect(w.toDOM().getAttribute('src')).toBe(
      'oncepad-img://doc/' + encodeURIComponent('/docs/imgs/x.png'),
    )
  })

  it('缺省 context：相对路径原样', () => {
    const s = liveState('![a](imgs/x.png)')
    const node = findImageNodes(s)[0]
    const w = imageWidgetAt(s, node.from, node.to) as ImagePreviewWidget
    expect(w.toDOM().getAttribute('src')).toBe('imgs/x.png')
  })

  it('远程图片：有 context 也原样', () => {
    const s = liveState('![a](https://x/y.png)', {
      imageContext: { docPath: '/docs/note.md', noteId: null },
    })
    const node = findImageNodes(s)[0]
    const w = imageWidgetAt(s, node.from, node.to) as ImagePreviewWidget
    expect(w.toDOM().getAttribute('src')).toBe('https://x/y.png')
  })
})

// ---------------------------------------------------------------------------
// (5) 多个图片互不影响
// ---------------------------------------------------------------------------

describe('M3-e · 多个图片互不影响', () => {
  const TWO = '![a](1.png)\n\nmid\n\n![b](2.png)'

  it('光标在第一个内：第一个 reveal、第二个仍 replace', () => {
    const s0 = liveState(TWO)
    const nodes = findImageNodes(s0)
    expect(nodes).toHaveLength(2)
    const s1 = s0.update({ selection: { anchor: nodes[0].from + 2 } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, nodes[0].from, nodes[0].to)).toBe(0)
    expect(replaceDecoCount(s1.field(imageBlockField).deco, nodes[1].from, nodes[1].to)).toBe(1)
  })

  it('光标在第二个内：第二个 reveal、第一个仍 replace', () => {
    const s0 = liveState(TWO)
    const nodes = findImageNodes(s0)
    const s1 = s0.update({ selection: { anchor: nodes[1].from + 2 } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, nodes[0].from, nodes[0].to)).toBe(1)
    expect(replaceDecoCount(s1.field(imageBlockField).deco, nodes[1].from, nodes[1].to)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// (6) 既有原子块装饰不受影响
// ---------------------------------------------------------------------------

describe('M3-e · 既有表格 / 数学 / mermaid 装饰不受影响', () => {
  const MIXED =
    'text\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx^2\n$$\n\n```mermaid\ngraph TD;\nA-->B;\n```\n\n![img](a.png)'

  it('表格 / 数学 / mermaid 仍被 atomicBlockField 替换，图片仍被 imageBlockField 替换', () => {
    const s = liveState(MIXED)
    const blocks = findAtomicBlocks(s)
    expect(blocks.map((b) => b.kind).sort()).toEqual(['diagram', 'math', 'table'])
    for (const b of blocks) {
      let w: unknown
      s.field(atomicBlockField).deco.between(b.from, b.to, (_f, _t, value) => {
        w = (value as { widget?: unknown }).widget
      })
      expect(w, `${b.kind} 块应仍被 replace 为 widget`).toBeDefined()
    }
    const node = findImageNodes(s)[0]
    expect(imageWidgetAt(s, node.from, node.to)).toBeInstanceOf(ImagePreviewWidget)
  })

  it('光标在图片内：图片 reveal，但表格仍 replace（互不干扰）', () => {
    const s0 = liveState(MIXED)
    const node = findImageNodes(s0)[0]
    const table = findAtomicBlocks(s0).find((b) => b.kind === 'table')!
    const s1 = s0.update({ selection: { anchor: node.from + 2 } }).state
    expect(replaceDecoCount(s1.field(imageBlockField).deco, node.from, node.to)).toBe(0)
    let tableWidget: unknown
    s1.field(atomicBlockField).deco.between(table.from, table.to, (_f, _t, value) => {
      tableWidget = (value as { widget?: unknown }).widget
    })
    expect(tableWidget).toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// (8) 性能分层：选区变化复用 images（不重新扫描）
// ---------------------------------------------------------------------------

describe('M3-e · 性能分层（§4.4 同 atomic-blocks）', () => {
  it('仅选区变化：images 引用不变（未重新扫描），revealed 随光标更新', () => {
    const s0 = liveState(IMG_DOC)
    const f0 = s0.field(imageBlockField)
    const node = f0.images[0]
    const s1 = s0.update({ selection: { anchor: node.from + 2 } }).state
    const f1 = s1.field(imageBlockField)
    expect(f1.images).toBe(f0.images)
    expect(f1.revealed).toHaveLength(1)
  })

  it('docChanged：images 重新扫描（新引用）', () => {
    const s0 = liveState('plain')
    const f0 = s0.field(imageBlockField)
    const s1 = s0.update({ changes: { from: 5, insert: '\n\n![a](x.png)' } }).state
    const f1 = s1.field(imageBlockField)
    expect(f1.images).not.toBe(f0.images)
    expect(f1.images).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// ★ Batch 4 路 F1（M3 遗留 §五）：alt 剥行内格式 + URL 尖括号去壳
//   纯函数单测 + findImageNodes 集成断言（既有测试只读，此处仅追加）
// ---------------------------------------------------------------------------

describe('M3-e · stripInlineMarkdown / stripAngleBrackets（★ 路 F1 纯函数）', () => {
  it('stripInlineMarkdown 剥 ** / __ / * / _ / ~~ / ` 成对标记', () => {
    expect(stripInlineMarkdown('**bold** alt')).toBe('bold alt')
    expect(stripInlineMarkdown('~~strike~~ `code` _em_ **b**')).toBe('strike code em b')
    expect(stripInlineMarkdown('__bold__ and *em*')).toBe('bold and em')
    expect(stripInlineMarkdown('plain alt')).toBe('plain alt')
  })

  it('stripInlineMarkdown 嵌套标记：先双后单（**a *b* c** → a b c）', () => {
    expect(stripInlineMarkdown('**a *b* c**')).toBe('a b c')
  })

  it('stripInlineMarkdown 不配对标记原样保留（轻量剥离的已知边界）', () => {
    expect(stripInlineMarkdown('*')).toBe('*')
    expect(stripInlineMarkdown('**abc')).toBe('**abc')
    expect(stripInlineMarkdown('a ` b')).toBe('a ` b')
  })

  it('stripAngleBrackets 去首尾成对 <>（仅一层；<> → 空串）', () => {
    expect(stripAngleBrackets('<my pic.png>')).toBe('my pic.png')
    expect(stripAngleBrackets('plain.png')).toBe('plain.png')
    expect(stripAngleBrackets('<>')).toBe('')
    expect(stripAngleBrackets('<<a>>')).toBe('<a>')
    expect(stripAngleBrackets('<a>')).toBe('a')
  })
})

describe('M3-e · ★ 路 F1：findImageNodes 集成（alt 剥格式 / URL 去 <>）', () => {
  it('alt 含行内格式：提取值为剥离后纯文本', () => {
    const s = liveState('![**bold** alt ~~x~~ `c`](u.png)')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].alt).toBe('bold alt x c')
  })

  it('尖括号 URL：去首尾 <>（Lezer 原样保留 <>，实测 URL 节点 = <my pic.png>）', () => {
    const s = liveState('![a](<my pic.png>)')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].url).toBe('my pic.png')
  })

  it('尖括号 URL + title：url 去壳、title 去引号', () => {
    const s = liveState('![a](<my pic.png> "the title")')
    const nodes = findImageNodes(s)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].url).toBe('my pic.png')
    expect(nodes[0].title).toBe('the title')
  })

  it('无格式 alt / 普通 URL：行为不变（既有契约回归锁定）', () => {
    const s = liveState('pre\n\n![alt text](imgs/a.png "the title")\n\npost')
    const nodes = findImageNodes(s)
    expect(nodes[0].url).toBe('imgs/a.png')
    expect(nodes[0].alt).toBe('alt text')
    expect(nodes[0].title).toBe('the title')
  })
})