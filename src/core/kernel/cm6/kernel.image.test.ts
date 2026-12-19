// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/kernel.image.test.ts —— M3-e：kernel.setImageContext /
//   setImageOpener 注入位契约
//
// ★ 纪律①：新增文件，不改既有测试。锁定的契约：
//   (1) setImageContext(ctx) 生效：live 模式图片 widget 的 src 按注入的 context
//       经 resolveImageSrc 解析（相对路径 → oncepad-img://doc/...）；
//   (2) setImageOpener(fn) 生效：点击图片调 fn（resolved src + alt）；
//   (3) 缺省（未注入）：相对路径原样、点击不抛；
//   (4) 注入为快照副本（外部变更原对象不串扰，与 setLazyFeatureStates 同模式）；
//   (5) ★ C1 同口径：kernel.dispose() 后调用静默忽略、不复活幽灵 state 注入
//       （disposed 守卫与既有 setLazy* / registerBlockRenderer 一致）。
//
// oracle 纪律：解析 / 点击结果读 widget.toDOM() 的真实 DOM 与事件派发；
//   dispose 守卫以「注入不生效」（state facet 的 imageContext / imageOpener
//   保持未注入）断言（参照 kernel.blockRenderer.test.ts）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { createCM6Kernel } from './kernel'
import { livePreviewOptionsField, livePreviewOptionsFacet } from './live-preview/options'
import { imageBlockField, findImageNodes, type ImageNode } from './live-preview/image-deco'
import { ImagePreviewWidget } from './live-preview/image-widget'
import type { EditorState } from '@codemirror/state'

/** 从 imageBlockField 缓存取指定图片节点的 replace widget（找不到即夹具失效，返回 undefined） */
function widgetAt(state: EditorState, node: ImageNode): unknown {
  let w: unknown
  state.field(imageBlockField).deco.between(node.from, node.to, (_f, _t, value) => {
    w = (value as { widget?: unknown }).widget
  })
  return w
}

/** headless live 模式 kernel（M3-e 注入位载体） */
function kernelWith(doc: string) {
  const k = createCM6Kernel(doc)
  k.setMode('live')
  return k
}

// ★ 夹具说明：文档前置 'pre\n\n'，使图片节点不在位置 0 —— headless kernel 默认
//   光标在 0，若图片从 0 开始则光标落在图片内，U5 会正确 reveal（显示源码、无
//   replace），widget 不存在。前置文本让图片离开默认光标，widget 装饰才可见。
const PRE = 'pre\n\n'

describe('M3-e · kernel.setImageContext 生效', () => {
  it('注入 context：相对路径 widget src 解析为 oncepad-img://doc/...', () => {
    const k = kernelWith(PRE + '![a](imgs/x.png)')
    k.setImageContext({ docPath: '/docs/note.md', noteId: null })
    const node = findImageNodes(k.state)[0]
    expect(node).toBeDefined()
    const w = widgetAt(k.state, node) as ImagePreviewWidget
    expect(w).toBeInstanceOf(ImagePreviewWidget)
    expect(w.toDOM().getAttribute('src')).toBe(
      'oncepad-img://doc/' + encodeURIComponent('/docs/imgs/x.png'),
    )
  })

  it('options 镜像更新（imageContext 字段可经 facet 读回）', () => {
    const k = kernelWith('x')
    const ctx = { docPath: '/a/b.md', noteId: 'n9' }
    k.setImageContext(ctx)
    const opts = k.state.field(livePreviewOptionsField)
    expect(opts.imageContext).toEqual(ctx)
  })

  it('注入为快照副本：外部变更原对象不串扰（与 setLazyFeatureStates 同模式）', () => {
    const k = kernelWith('x')
    const ctx = { docPath: '/a/b.md', noteId: 'n9' }
    k.setImageContext(ctx)
    ctx.docPath = '/changed.md' // 外部变更原对象
    const opts = k.state.field(livePreviewOptionsField)
    expect(opts.imageContext!.docPath).toBe('/a/b.md')
    expect(opts.imageContext!.noteId).toBe('n9')
  })
})

describe('M3-e · kernel.setImageOpener 生效', () => {
  it('注入 opener：点击图片调 opener（resolved src + alt）', () => {
    const k = kernelWith(PRE + '![alt text](https://x/y.png)')
    const calls: Array<{ src: string; alt: string }> = []
    k.setImageOpener((src, alt) => {
      calls.push({ src, alt })
    })
    const node = findImageNodes(k.state)[0]
    const w = widgetAt(k.state, node) as ImagePreviewWidget
    expect(w).toBeInstanceOf(ImagePreviewWidget)
    w.toDOM().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(calls).toEqual([{ src: 'https://x/y.png', alt: 'alt text' }])
  })

  it('opener 与 context 组合：相对路径点击收到解析后的 src', () => {
    const k = kernelWith(PRE + '![a](imgs/x.png)')
    k.setImageContext({ docPath: '/docs/note.md', noteId: null })
    const calls: Array<{ src: string; alt: string }> = []
    k.setImageOpener((src, alt) => {
      calls.push({ src, alt })
    })
    const node = findImageNodes(k.state)[0]
    const w = widgetAt(k.state, node) as ImagePreviewWidget
    w.toDOM().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(calls).toEqual([
      { src: 'oncepad-img://doc/' + encodeURIComponent('/docs/imgs/x.png'), alt: 'a' },
    ])
  })
})

describe('M3-e · 缺省注入位', () => {
  it('未注入 context / opener：相对路径原样、点击不抛', () => {
    const k = kernelWith(PRE + '![a](imgs/x.png)')
    const node = findImageNodes(k.state)[0]
    const w = widgetAt(k.state, node) as ImagePreviewWidget
    expect(w.toDOM().getAttribute('src')).toBe('imgs/x.png')
    expect(() => w.toDOM().dispatchEvent(new MouseEvent('click', { bubbles: true }))).not.toThrow()
    const opts = k.state.field(livePreviewOptionsField)
    expect(opts.imageContext).toBeUndefined()
    expect(opts.imageOpener).toBeUndefined()
  })
})

describe('M3-e · C1 同口径：kernel.dispose() 后注入位静默忽略', () => {
  it('dispose 后 setImageContext / setImageOpener 不注入、不复活幽灵 state 注入', () => {
    const k = createCM6Kernel('doc')
    k.dispose()
    // 这两个调用都应被 disposed 守卫静默忽略（不抛错）
    expect(() => {
      k.setImageContext({ docPath: '/docs/note.md', noteId: null })
      k.setImageOpener(() => {})
    }).not.toThrow()
    // ★ 核心断言：dispose 后的注入不得生效。无守卫时 setImageContext 会更新
    //   livePreviewOptions 并经 applyTr → get state() 把 _state 从 null 复活成幽灵
    //   EditorState（facet 带 imageContext）→ 红。守卫在注入前拦截，get state()
    //   重建的 state facet 保持未注入（disposed 语义守恒）。
    const opts = k.state.facet(livePreviewOptionsFacet)
    expect(opts.imageContext, 'dispose 后不得注入 imageContext').toBeUndefined()
    expect(opts.imageOpener, 'dispose 后不得注入 imageOpener').toBeUndefined()
  })
})