// @vitest-environment jsdom
// ============================================================================
// core/markdown/render.test.ts —— markdown 渲染管线迁移回归（设计书 §3.1 / §16 M0a）
//
// markdown.ts 从 lib/ 迁至 core/markdown/，导出签名不变（renderMarkdown /
// detectMarkdownSyntax），并新增 mermaid/KaTeX 懒加载入口占位（§8.1/§8.2）。
// 本测试在 jsdom 环境验证渲染管线不回归 + 懒加载占位行为。
//
// 边界（诚实标注）：M0a 不引入 CM6；live-preview 装饰层测试留 M0b/M1。
// ============================================================================

import { describe, it, expect } from 'vitest'
import DOMPurify from 'dompurify'
import { renderMarkdown, detectMarkdownSyntax, createMermaidLoader, createKatexLoader } from './index'
// 兼容再导出路径（lib/markdown）必须与 core 路径行为一致
import { renderMarkdown as renderViaLib, detectMarkdownSyntax as detectViaLib } from '../../lib/markdown'

describe('renderMarkdown —— 管线不回归', () => {
  it('标题渲染为 <h1> 且带 data-source-line', () => {
    const html = renderMarkdown('# 标题\n\n正文')
    expect(html).toContain('<h1')
    expect(html).toContain('data-source-line')
    expect(html).toContain('正文')
  })

  it('DOMPurify 剥离脚本注入（html:false + sanitize 双保险）', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\nsafe')
    expect(html).not.toContain('<script>')
    expect(html).toContain('safe')
  })

  it('换行转 <br>（breaks:true）', () => {
    const html = renderMarkdown('a\nb')
    expect(html).toContain('<br')
  })

  it('兼容再导出 lib/markdown 与 core/markdown 行为一致', () => {
    expect(renderViaLib('# x')).toBe(renderMarkdown('# x'))
    expect(detectViaLib('# x')).toBe(detectMarkdownSyntax('# x'))
  })
})

// ============================================================================
// ★ M0a 审查 P2-3（测试可信度）：原用例只测了 <script>，而 markdown-it 的 html:false
//   已经把标签转义了 —— **DOMPurify 层本身没被独立验证**。这里直接喂 DOMPurify
//   恶意 HTML，验证净化层确实兜底（img onerror / javascript: URI / 事件属性）。
// ============================================================================
describe('DOMPurify 净化层独立验证（P2-3）', () => {
  it('剥离 img 的 onerror 事件属性', () => {
    const dirty = '<img src="x.png" onerror="alert(1)">'
    const clean = DOMPurify.sanitize(dirty)
    expect(clean).not.toContain('onerror')
    expect(clean).toContain('<img')
  })

  it('剥离 javascript: URI', () => {
    const clean = DOMPurify.sanitize('<a href="javascript:alert(1)">x</a>')
    expect(clean).not.toContain('javascript:')
  })

  it('剥离 data: 的可执行载荷（保留普通 data:image）', () => {
    const clean = DOMPurify.sanitize('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>')
    expect(clean).not.toContain('text/html')
  })

  it('保留 data-source-line（渲染管线依赖它做预览↔源码定位）', () => {
    const clean = DOMPurify.sanitize('<p data-source-line="42">x</p>')
    expect(clean).toContain('data-source-line="42"')
  })

  it('默认剥掉自定义协议的 src（oncepad-img: 需显式扩白名单，§9.1）', () => {
    const clean = DOMPurify.sanitize('<img src="oncepad-img://note/a.png">')
    expect(clean).not.toContain('oncepad-img:')
  })

  it('扩 ALLOWED_URI_REGEXP 后保留 oncepad-img: 且不放行 javascript:', () => {
    const opts = {
      ALLOWED_URI_REGEXP:
        /^(?:(?:f|ht)tps?:|mailto:|tel:|callto:|sms:|cid:|xmpp:|oncepad-img:|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
    }
    const kept = DOMPurify.sanitize('<img src="oncepad-img://note/a.png">', opts)
    expect(kept).toContain('oncepad-img://note/a.png')
    const blocked = DOMPurify.sanitize('<a href="javascript:alert(1)">x</a>', opts)
    expect(blocked).not.toContain('javascript:')
  })
})

describe('detectMarkdownSyntax —— 语法特征检测', () => {
  it('含标题 → true', () => expect(detectMarkdownSyntax('# t')).toBe(true)
  )
  it('含列表 → true', () => expect(detectMarkdownSyntax('- a\n- b')).toBe(true)
  )
  it('含粗体 → true', () => expect(detectMarkdownSyntax('**bold**')).toBe(true)
  )
  it('纯文本 → false', () => expect(detectMarkdownSyntax('just plain words')).toBe(false)
  )
  it('空串 → false', () => expect(detectMarkdownSyntax('')).toBe(false)
  )
})

describe('mermaid / KaTeX 懒加载入口（§8.1/§8.2 占位）', () => {
  it('mermaid loader 未加载且 load 抛错（留 M4）', async () => {
    const l = createMermaidLoader()
    expect(l.isLoaded()).toBe(false)
    await expect(l.load()).rejects.toThrow(/M4/)
  })
  it('KaTeX loader 未加载且 load 抛错（留 M7）', async () => {
    const l = createKatexLoader()
    expect(l.isLoaded()).toBe(false)
    await expect(l.load()).rejects.toThrow(/M7/)
  })
})