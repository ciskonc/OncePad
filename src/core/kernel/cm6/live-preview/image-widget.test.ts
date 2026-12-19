// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/image-widget.test.ts —— M3-e：live 模式内联图片
//   widget 的 DOM 构造契约
//
// ★ 纪律①：新增文件，不改既有测试。锁定 M3-e 的 ImagePreviewWidget 契约：
//   (1) toDOM() 造 <img class="cm-live-image">，src 经 resolveImageSrc 解析，
//       alt / title / loading="lazy" / draggable="false" 属性齐备；
//   (2) 点击图片调 opener（resolved src + alt）；无 opener 时点击不抛；
//   (3) eq() 比较 url / alt / title / context 引用 / opener 引用；
//   (4) ignoreEvent() 返回 true（widget 不夺焦点）；
//   (5) 恶意 alt / title 只走属性赋值（setAttribute），不产生任何子元素 /
//       不注入 HTML（与 widgets.dom.test.ts 同一守护口径：改坏实现必须红）。
//
// 独立 oracle：读 toDOM() 返回的真实 DOM（元素查询 + 属性 + 事件派发），
//   不读被测实现自己的任何返回文本。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'
import { ImagePreviewWidget } from './image-widget'

/** 缺省 context（相对路径无法解析 → 原样） */
const EMPTY_CTX = { docPath: null, noteId: null }
/** 外部文档 context（docPath 有值 → 相对路径按文档目录解析） */
const DOC_CTX = { docPath: '/docs/note.md', noteId: null }

// ---------------------------------------------------------------------------
// (1) toDOM：元素 / class / src 解析 / 属性
// ---------------------------------------------------------------------------

describe('ImagePreviewWidget.toDOM —— 元素与属性', () => {
  it('造 <img class="cm-live-image">，src 经 resolveImageSrc 解析为 doc URI', () => {
    const w = new ImagePreviewWidget('imgs/a.png', 'alt text', 'the title', DOC_CTX, undefined)
    const dom = w.toDOM()
    expect(dom.tagName).toBe('IMG')
    expect(dom.className).toBe('cm-live-image')
    // resolveImageSrc('imgs/a.png', { docPath: '/docs/note.md' })
    //   → dirname '/docs' + 'imgs/a.png' → 规范化 '/docs/imgs/a.png' → 编码
    expect(dom.getAttribute('src')).toBe('oncepad-img://doc/' + encodeURIComponent('/docs/imgs/a.png'))
    expect(dom.getAttribute('alt')).toBe('alt text')
    expect(dom.getAttribute('title')).toBe('the title')
    expect(dom.getAttribute('loading')).toBe('lazy')
    expect(dom.getAttribute('draggable')).toBe('false')
  })

  it('http(s) 远程图片原样透传', () => {
    const w = new ImagePreviewWidget('https://x.example/y.png', 'a', undefined, DOC_CTX, undefined)
    expect(w.toDOM().getAttribute('src')).toBe('https://x.example/y.png')
  })

  it('oncepad-img: 内部图库引用原样透传（不二次编码）', () => {
    const uri = 'oncepad-img://note/n1/a.png'
    const w = new ImagePreviewWidget(uri, 'a', undefined, DOC_CTX, undefined)
    expect(w.toDOM().getAttribute('src')).toBe(uri)
  })

  it('缺省 context（undefined）：按空 context 解析，相对路径原样', () => {
    const w = new ImagePreviewWidget('imgs/a.png', 'a', undefined, undefined, undefined)
    expect(w.toDOM().getAttribute('src')).toBe('imgs/a.png')
  })

  it('空 context 对象：相对路径同样原样', () => {
    const w = new ImagePreviewWidget('imgs/a.png', 'a', undefined, EMPTY_CTX, undefined)
    expect(w.toDOM().getAttribute('src')).toBe('imgs/a.png')
  })

  it('无 title（undefined）：不设 title 属性', () => {
    const w = new ImagePreviewWidget('a.png', 'alt', undefined, EMPTY_CTX, undefined)
    expect(w.toDOM().hasAttribute('title')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// (2) 点击 → opener（resolved src + alt）
// ---------------------------------------------------------------------------

describe('ImagePreviewWidget 点击', () => {
  it('点击图片调 opener，入参为 resolved src + alt', () => {
    const opener = vi.fn()
    const w = new ImagePreviewWidget('imgs/a.png', 'alt text', 't', DOC_CTX, opener)
    const dom = w.toDOM()
    dom.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(opener).toHaveBeenCalledTimes(1)
    expect(opener).toHaveBeenCalledWith(
      'oncepad-img://doc/' + encodeURIComponent('/docs/imgs/a.png'),
      'alt text',
    )
  })

  it('远程图片点击：opener 收到原样 src', () => {
    const opener = vi.fn()
    const w = new ImagePreviewWidget('http://x/y.png', 'a', undefined, EMPTY_CTX, opener)
    w.toDOM().dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(opener).toHaveBeenCalledWith('http://x/y.png', 'a')
  })

  it('无 opener 时点击不抛（缺省渲染、点击无动作）', () => {
    const w = new ImagePreviewWidget('a.png', 'alt', undefined, EMPTY_CTX, undefined)
    const dom = w.toDOM()
    expect(() => dom.dispatchEvent(new MouseEvent('click', { bubbles: true }))).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// (3) eq：url / alt / title / context 引用 / opener 引用
// ---------------------------------------------------------------------------

describe('ImagePreviewWidget.eq', () => {
  const ctx = { docPath: '/docs/note.md', noteId: null }
  const opener = (): void => {}
  const base = () => new ImagePreviewWidget('u', 'alt', 't', ctx, opener)

  it('全同（含 context / opener 引用同一）→ true', () => {
    expect(base().eq(new ImagePreviewWidget('u', 'alt', 't', ctx, opener))).toBe(true)
  })

  it('url 不同 → false', () => {
    expect(base().eq(new ImagePreviewWidget('u2', 'alt', 't', ctx, opener))).toBe(false)
  })

  it('alt 不同 → false', () => {
    expect(base().eq(new ImagePreviewWidget('u', 'alt2', 't', ctx, opener))).toBe(false)
  })

  it('title 不同 → false', () => {
    expect(base().eq(new ImagePreviewWidget('u', 'alt', 't2', ctx, opener))).toBe(false)
  })

  it('context 引用不同（即使值同）→ false（引用比较）', () => {
    expect(base().eq(new ImagePreviewWidget('u', 'alt', 't', { ...ctx }, opener))).toBe(false)
  })

  it('opener 引用不同（即使行为同）→ false（引用比较）', () => {
    expect(base().eq(new ImagePreviewWidget('u', 'alt', 't', ctx, (): void => {}))).toBe(false)
  })

  it('title undefined vs 有值 → false', () => {
    const a = new ImagePreviewWidget('u', 'alt', undefined, ctx, opener)
    const b = new ImagePreviewWidget('u', 'alt', 't', ctx, opener)
    expect(a.eq(b)).toBe(false)
    expect(b.eq(a)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// (4) ignoreEvent
// ---------------------------------------------------------------------------

describe('ImagePreviewWidget.ignoreEvent', () => {
  it('返回 true（widget 不夺焦点）', () => {
    const w = new ImagePreviewWidget('u', 'a', undefined, EMPTY_CTX, undefined)
    expect(w.ignoreEvent()).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// (5) 安全：恶意 alt / title 只走属性赋值，不产生元素 / 不注入 HTML
// ---------------------------------------------------------------------------

describe('ImagePreviewWidget 安全 —— 恶意 alt / title 只以属性字面文本保留', () => {
  const MALICIOUS = [
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)></svg>',
    '"><script>alert(1)</script>',
    '<a href="javascript:alert(1)">c</a>',
    '"><iframe src="data:text/html,<script>alert(1)</script>"></iframe>',
  ]

  it.each(MALICIOUS)('恶意 alt：%s', (payload) => {
    const w = new ImagePreviewWidget('a.png', payload, undefined, EMPTY_CTX, undefined)
    const dom = w.toDOM()
    // 只有一个 <img> 根元素，无任何后代元素（恶意串不得变成元素）
    expect(dom.children).toHaveLength(0)
    expect(dom.querySelector('*')).toBeNull()
    expect(dom.innerHTML).toBe('')
    // alt 以字面文本保留在属性上
    expect(dom.getAttribute('alt')).toBe(payload)
  })

  it.each(MALICIOUS)('恶意 title：%s', (payload) => {
    const w = new ImagePreviewWidget('a.png', 'alt', payload, EMPTY_CTX, undefined)
    const dom = w.toDOM()
    expect(dom.children).toHaveLength(0)
    expect(dom.querySelector('*')).toBeNull()
    expect(dom.innerHTML).toBe('')
    expect(dom.getAttribute('title')).toBe(payload)
  })

  it('恶意 src 也不得注入元素（src 只走属性）', () => {
    const payload = '"><script>alert(1)</script>'
    const w = new ImagePreviewWidget(payload, 'alt', undefined, EMPTY_CTX, undefined)
    const dom = w.toDOM()
    expect(dom.children).toHaveLength(0)
    expect(dom.querySelector('*')).toBeNull()
    // src 属性保留原串（resolveImageSrc 对非法 % 序列回退原串）
    expect(dom.getAttribute('src')).toBe(payload)
  })
})