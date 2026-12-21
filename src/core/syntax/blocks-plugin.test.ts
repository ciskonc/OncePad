// @vitest-environment jsdom
// ============================================================================
// core/syntax/blocks-plugin.test.ts —— M5-2a 块容器契约（方案 v2.1 §9.1）
//
// 覆盖：单/多/嵌套/超 maxNesting/未闭合/空容器/未知 name 原样/:::notebook 不误开/
// :::: 不开行/围栏内 ::: 字面/标题转义/data-source-line/tone 类/四实例一致/
// 段落中断/递归 markdown；N-2 类名向量（name 不冒用宿主固定类）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { createBaseMarkdownIt } from '../markdown/engine'
import { createSyntaxBlocksPlugin, escapeHtml } from './blocks-plugin'
import type { RuntimeBlockRule } from './types'

function renderWith (blocks: RuntimeBlockRule[], text: string, breaks = true, math = false): string {
  const md = createBaseMarkdownIt(breaks, math)
  if (blocks.length > 0) md.use(createSyntaxBlocksPlugin({ blocks }))
  return md.render(text, {})
}

const note: RuntimeBlockRule = { pkgId: 'p', name: 'note', title: 'Note', tone: 'info', maxNesting: 3 }
const warning: RuntimeBlockRule = { pkgId: 'p', name: 'warning', title: 'Warn', tone: 'warning', maxNesting: 3 }

describe('块容器基本渲染', () => {
  it('单容器：类名 op-container op-tone-info op-block-note + data-source-line', () => {
    const html = renderWith([note], ':::note\nhello\n:::')
    expect(html).toContain('class="op-container op-tone-info op-block-note"')
    expect(html).toContain('data-source-line="1"')
    expect(html).toContain('hello')
    expect(html).toContain('<div class="op-container-title">Note</div>')
    expect(html).toMatch(/<\/div>\s*$/)
  })

  it('文档标题优先于 block.title 默认', () => {
    const html = renderWith([note], ':::note My Title\nx\n:::')
    expect(html).toContain('<div class="op-container-title">My Title</div>')
    expect(html).not.toContain('>Note<')
  })

  it('无文档标题时用 block.title 默认', () => {
    const html = renderWith([note], ':::note\nx\n:::')
    expect(html).toContain('<div class="op-container-title">Note</div>')
  })

  it('标题为空（无文档标题且默认空）省略标题 div', () => {
    const noTitle: RuntimeBlockRule = { pkgId: 'p', name: 'note', title: '', tone: 'neutral', maxNesting: 3 }
    const html = renderWith([noTitle], ':::note\nx\n:::')
    expect(html).not.toContain('op-container-title')
  })

  it('多容器', () => {
    const html = renderWith([note, warning], ':::note\na\n:::\n\n:::warning\nb\n:::')
    expect(html).toContain('op-block-note')
    expect(html).toContain('op-block-warning')
    expect(html).toContain('op-tone-warning')
  })

  it('嵌套容器（maxNesting 足够）', () => {
    const html = renderWith([note, warning], ':::note\n:::warning\ninner\n:::\n:::')
    expect(html).toContain('op-block-note')
    expect(html).toContain('op-block-warning')
    // 内层在 outer 内（嵌套结构）
    const outerIdx = html.indexOf('op-block-note')
    const innerIdx = html.indexOf('op-block-warning')
    expect(outerIdx).toBeLessThan(innerIdx)
  })

  it('超 maxNesting：内层 ::: 按普通文本', () => {
    const tight: RuntimeBlockRule = { pkgId: 'p', name: 'note', title: '', tone: 'neutral', maxNesting: 1 }
    const html = renderWith([tight], ':::note\n:::note\ninner\n:::\n:::')
    // 外层容器存在
    expect(html).toContain('op-block-note')
    // 内层 :::note 标记按普通文本出现（不被当作容器开行）
    expect(html).toContain(':::note')
  })

  it('未闭合 → 收口到文末', () => {
    const html = renderWith([note], ':::note\ncontent without close')
    expect(html).toContain('op-block-note')
    expect(html).toContain('content without close')
  })

  it('空容器合法（open+close 相邻）', () => {
    const html = renderWith([note], ':::note\n:::')
    expect(html).toContain('op-block-note')
    // 有 title div（默认 Note）+ 空内容
    expect(html).toContain('op-container-title')
  })

  it('未知 ::: 名原样（普通段落文本）', () => {
    const html = renderWith([note], ':::other\nx\n:::')
    expect(html).not.toContain('op-container')
    expect(html).toContain(':::other')
  })

  it(':::notebook 不误开 note 容器（仅 note 启用）', () => {
    const html = renderWith([note], ':::notebook\nx\n:::')
    expect(html).not.toContain('op-block-note"')
    expect(html).not.toContain('op-container')
    expect(html).toContain(':::notebook')
  })

  it(':::: 不视为开行', () => {
    const html = renderWith([note], '::::\nx\n::::')
    expect(html).not.toContain('op-container')
  })

  it('围栏代码块内 ::: 为字面（不生成容器）', () => {
    const html = renderWith([note], '```\n:::note\nx\n:::\n```')
    expect(html).not.toContain('op-container')
    expect(html).toContain('<code')
    expect(html).toContain(':::note')
  })

  it(':::note 中断段落（前一行普通文本）', () => {
    const html = renderWith([note], 'para text\n:::note\ninside\n:::')
    // 段落被中断（p 带 data-source-line 属性，base 实例既有规则）
    expect(html).toMatch(/<p[^>]*>para text<\/p>/)
    expect(html).toContain('op-block-note')
    expect(html).toContain('inside')
  })

  it('容器内容递归解析 markdown（粗体/列表）', () => {
    const html = renderWith([note], ':::note\n**bold**\n\n- item\n:::')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toMatch(/<li[^>]*>item<\/li>/)
  })

  it('标题 HTML 转义（注入向量）', () => {
    const html = renderWith([note], ':::note <img src=x onerror=alert(1)>\nx\n:::')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toContain('onerror')  // 作为转义文本出现，非属性
  })

  it('data-source-line 为开行行号（1 基，段落之后）', () => {
    const html = renderWith([note], 'first para\n\n:::note\nx\n:::')
    expect(html).toContain('data-source-line="3"')
  })

  it('breaks true/false 两实例块容器一致', () => {
    const a = renderWith([note], ':::note\nx\n:::', true)
    const b = renderWith([note], ':::note\nx\n:::', false)
    expect(a).toContain('op-block-note')
    expect(b).toContain('op-block-note')
  })
})

describe('N-2 类名向量（name 不冒用宿主固定类）', () => {
  const hostClasses = ['op-container', 'op-tone-info', 'op-tone-warning', 'op-syn-inline', 'op-link', 'op-container-title', 'op-syntax-notice']

  it('name 取宿主类同名值时只生成 op-block-<name>', () => {
    for (const name of ['container', 'tone-info', 'tone-warning', 'syn-inline', 'inline-x', 'link', 'notice', 'container-title']) {
      const rule: RuntimeBlockRule = { pkgId: 'p', name, title: '', tone: 'neutral', maxNesting: 3 }
      const html = renderWith([rule], `:::${name}\nx\n:::`)
      // 生成 op-block-<name>
      expect(html).toContain(`op-block-${name}`)
      // 类名集合中，除宿主自身添加的 op-container 外，name 不直接拼 op-
      const classMatch = html.match(/class="([^"]*op-block-[^"]*)"/)
      expect(classMatch).not.toBeNull()
      const classes = classMatch![1].split(/\s+/)
      // 每个类要么是宿主固定前缀（op-container / op-tone-<合法tone> / op-block-），
      // 不得出现由 name 直接拼出的 op-<name> 冒充宿主类
      for (const c of classes) {
        if (c.startsWith('op-') && c !== 'op-container' && !c.startsWith('op-tone-') && !c.startsWith('op-block-')) {
          throw new Error(`unexpected host-class impersonation: ${c}`)
        }
      }
      // 显式：name='container' 不得产生裸 op-container 之外的 op-container 变体
      if (name === 'container') {
        expect(classes).toContain('op-block-container')
        expect(classes.filter((x) => x === 'op-container')).toHaveLength(1) // 仅宿主自身那一个
      }
    }
  })

  it('tone 类只取合法枚举', () => {
    for (const tone of ['neutral', 'info', 'success', 'warning', 'danger'] as const) {
      const rule: RuntimeBlockRule = { pkgId: 'p', name: 'x', title: '', tone, maxNesting: 3 }
      const html = renderWith([rule], ':::x\ny\n:::')
      expect(html).toContain(`op-tone-${tone}`)
    }
  })
})

describe('escapeHtml', () => {
  it('转义 & < > " \'', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;')
  })
})