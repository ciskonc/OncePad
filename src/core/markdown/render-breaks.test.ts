// @vitest-environment jsdom
// ============================================================================
// core/markdown/render-breaks.test.ts —— ★ M1 ④ renderMarkdown breaks 选项单测
//
// 纪律①：M1 新增（既有 render.test.ts 不改，其默认行为用例保持有效）。
// 覆盖 §5.2「Typora 空行开关同时影响 Enter 插入与 markdown-it breaks」的渲染侧。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderMarkdown } from './index'

describe('M1 ④ renderMarkdown · breaks 选项（§5.2 / D11）', () => {
  it('默认（breaks=true）：单换行渲染为 <br>（v1 习惯）', () => {
    const html = renderMarkdown('line1\nline2')
    expect(html).toContain('<br')
  })

  it('breaks=true 显式传入：与默认一致', () => {
    expect(renderMarkdown('line1\nline2', { breaks: true })).toContain('<br')
  })

  it('breaks=false：单换行不产生 <br>（Typora 式：仅空行分段）', () => {
    const html = renderMarkdown('line1\nline2', { breaks: false })
    // 变异自检：若 breaks 选项被忽略（恒用 breaks=true 实例）→ 出现 <br> → 红
    expect(html).not.toContain('<br')
  })

  it('breaks=false：空行仍分两段（<p> ×2）', () => {
    const html = renderMarkdown('line1\n\nline2', { breaks: false })
    expect((html.match(/<p/g) || []).length).toBe(2)
  })

  it('breaks=false：与默认渲染在空行分段上结果一致', () => {
    const a = renderMarkdown('p1\n\np2')
    const b = renderMarkdown('p1\n\np2', { breaks: false })
    expect((a.match(/<p/g) || []).length).toBe((b.match(/<p/g) || []).length)
  })

  it('两个实例都保留 data-source-line 注入（行号映射不回归）', () => {
    expect(renderMarkdown('# heading')).toContain('data-source-line')
    expect(renderMarkdown('# heading', { breaks: false })).toContain('data-source-line')
  })

  it('breaks=false 仍输出合法净化 HTML（DOMPurify 生效）', () => {
    const html = renderMarkdown('<script>alert(1)</script>\ntext', { breaks: false })
    // DOMPurify 剥离 script（html:false + sanitize），不出现可执行 script 标签
    expect(html).not.toContain('<script>')
  })
})