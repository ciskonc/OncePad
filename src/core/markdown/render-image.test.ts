// @vitest-environment jsdom
// ============================================================================
// core/markdown/render-image.test.ts —— ★ M3-b 图片 src 解析与预览净化
//
// 契约：docs/working/m3-plan-20261219.md §1.2 / §1.4；设计书 §9.1 / §20.5 P6。
// 覆盖：
//   ① renderMarkdown(..., { imageContext }) → image 规则用 resolveImageSrc 重写 src
//      （相对路径 + docPath → oncepad-img://doc/…；alt / title 不动）；
//   ② 未传 imageContext / docPath 为 null → 相对路径原样（DOMPurify 保留相对 src）；
//   ③ 远程图片（http / https）与内部图库引用（oncepad-img://note/…）原样；
//   ④ 净化回归：javascript: / data: / <script> 仍被剥、data-source-line 仍在、
//      breaks 选项行为不变（既有 render.test.ts / render-sanitize.test.ts /
//      render-breaks.test.ts 锁定同一批契约；本文件聚焦图片链路）。
//
// 独立 oracle：产物交给 HTML 解析器后查询真实 DOM（与 render-sanitize.test.ts 同风格），
// 不做整串相等判断（属性顺序 / 转义形态不稳定）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderMarkdown } from './index'

/** 把 HTML 字符串交给解析器，得到可查询的真实 DOM */
function toDom(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

/** 取产物中第一个 <img> 的 src 属性（无 img 时 null） */
function imgSrc(html: string): string | null {
  return toDom(html).querySelector('img')?.getAttribute('src') ?? null
}

const CTX_DOC = { docPath: 'C:\\docs\\n.md', noteId: null }

describe('M3-b ① imageContext → 图片 src 解析（m3-plan §1.2）', () => {
  it('相对路径 + docPath → oncepad-img://doc/ 编码绝对路径', () => {
    const html = renderMarkdown('![a](x.png)', { imageContext: { docPath: 'C:\\docs\\n.md', noteId: null } })
    expect(imgSrc(html)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })

  it('alt 与 title 不动', () => {
    const html = renderMarkdown('![a](x.png "t")', { imageContext: { docPath: 'C:\\docs\\n.md', noteId: null } })
    const img = toDom(html).querySelector('img')
    expect(img?.getAttribute('alt')).toBe('a')
    expect(img?.getAttribute('title')).toBe('t')
    expect(imgSrc(html)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })

  it('POSIX docPath + 相对路径 → POSIX 绝对编码', () => {
    const html = renderMarkdown('![a](pic.png)', { imageContext: { docPath: '/home/x/n.md', noteId: null } })
    expect(imgSrc(html)).toBe('oncepad-img://doc/%2Fhome%2Fx%2Fpic.png')
  })

  it('`..` 折叠（越出根折叠进根，path.resolve 语义）', () => {
    const html = renderMarkdown('![a](../../../x.png)', { imageContext: { docPath: 'C:\\docs\\sub\\n.md', noteId: null } })
    expect(imgSrc(html)).toBe('oncepad-img://doc/C%3A%2Fx.png')
  })
})

describe('M3-b ② 未传 imageContext / docPath 为 null → 相对路径原样', () => {
  it('未传 imageContext → 相对路径原样', () => {
    expect(imgSrc(renderMarkdown('![a](x.png)'))).toBe('x.png')
  })

  it('docPath 为 null（内部便签）→ 相对路径原样', () => {
    const html = renderMarkdown('![a](x.png)', { imageContext: { docPath: null, noteId: 'note-1' } })
    expect(imgSrc(html)).toBe('x.png')
  })
})

describe('M3-b ③ 远程图片与内部图库引用原样', () => {
  it('http 原样', () => {
    const html = renderMarkdown('![a](http://x.example/a.png)', { imageContext: CTX_DOC })
    expect(imgSrc(html)).toBe('http://x.example/a.png')
  })

  it('https 原样', () => {
    const html = renderMarkdown('![a](https://x.example/a.png)', { imageContext: CTX_DOC })
    expect(imgSrc(html)).toBe('https://x.example/a.png')
  })

  it('oncepad-img://note/… 原样（内部图库）', () => {
    const html = renderMarkdown('![a](oncepad-img://note/note-1/a.png)', {
      imageContext: { docPath: 'C:\\docs\\n.md', noteId: 'note-1' },
    })
    expect(imgSrc(html)).toBe('oncepad-img://note/note-1/a.png')
  })

  it('oncepad-img://doc/… 不二次编码', () => {
    const html = renderMarkdown('![a](oncepad-img://doc/C%3A%2Fx.png)', { imageContext: CTX_DOC })
    expect(imgSrc(html)).toBe('oncepad-img://doc/C%3A%2Fx.png')
  })
})

describe('M3-b ④ 净化回归（既有契约不变）', () => {
  it('javascript: src 仍被剥（docPath null → resolve 原样 → DOMPurify 剥）', () => {
    const html = renderMarkdown('![i](javascript:alert(1))', { imageContext: { docPath: null, noteId: null } })
    // 字符串形态：不得出现 src="javascript:…（markdown-it validateLink 或 DOMPurify 任一层剥掉均满足）
    expect(html).not.toContain('src="javascript:')
    // DOM 形态：不存在带 javascript: src 的 img
    const img = toDom(html).querySelector('img')
    expect(img?.getAttribute('src') ?? '').not.toMatch(/^javascript:/i)
  })

  it('data:text/html 可执行载荷被剥（白名单不含 data: 可执行形态）', () => {
    const html = renderMarkdown('![i](data:text/html;base64,PHNjcmlwdD4=)')
    expect(html).not.toContain('src="data:text/html')
    const img = toDom(html).querySelector('img')
    expect(img?.getAttribute('src') ?? '').not.toMatch(/^data:text\/html/i)
  })

  // ★ 实测偏离登记（待 lead 裁决）：DOMPurify 的 DATA_URI_TAGS 机制对 <img> 放行
  //   图片类 MIME 的 data: URI（与 ALLOWED_URI_REGEXP 无关），故 data:image/png 在
  //   默认与扩展白名单下都【保留】——任务书「data:image 被剥」的字面假设与实测不符。
  //   既有 render.test.ts「剥离 data: 的可执行载荷（保留普通 data:image）」同此认知。
  //   img src 的 data:image 无脚本执行面；M3 明确不支持 data: 图片（m3-plan §0）。
  //   本用例锁定【现状】（保留），若未来裁决改为剥除，应同步更新此处与 resolve.ts 注释。
  it('data:image PNG 现状保留（DOMPurify DATA_URI_TAGS 机制，非脚本执行面）', () => {
    const html = renderMarkdown('![i](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)')
    const img = toDom(html).querySelector('img')
    expect(img?.getAttribute('src') ?? '').toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')
  })

  // ★ P3-1：外部文档（docPath 有值）含 data:image 时，src 仍为 data: 原样。
  //   修复前：data: 无专门分支，落入相对路径分支 + docPath 有值 → 被拼成
  //   oncepad-img://doc/...（无效 URI，图片加载失败），与 docPath null 时不一致。
  it('★ P3-1：外部文档（docPath 有值）data:image PNG → src 仍 data: 原样（不被拼接破坏）', () => {
    const html = renderMarkdown('![i](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)', { imageContext: CTX_DOC })
    const img = toDom(html).querySelector('img')
    expect(img?.getAttribute('src') ?? '').toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')
  })

  it('<script> 仍被剥（html:false + DOMPurify 双保险）', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n![a](x.png)', { imageContext: CTX_DOC })
    expect(html).not.toContain('<script>')
    expect(imgSrc(html)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })

  it('data-source-line 仍在（行号映射不回归）', () => {
    const html = renderMarkdown('![a](x.png)', { imageContext: CTX_DOC })
    expect(html).toContain('data-source-line')
  })

  it('breaks 选项行为不变（两实例均注入 imageContext）', () => {
    expect(renderMarkdown('a\nb', { imageContext: CTX_DOC })).toContain('<br')
    expect(renderMarkdown('a\nb', { breaks: false, imageContext: CTX_DOC })).not.toContain('<br')
  })
})