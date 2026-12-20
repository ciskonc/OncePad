// ============================================================================
// core/markdown/math-plugin.test.ts —— KaTeX Batch 2 路 D：markdown-it 数学规则
//   单测（方案 v3 §4.3 / §5.1 math-plugin.test.ts）
//
// 覆盖（规则级，独立 MarkdownIt 实例 + createMathPlugin）：
//   - 块规则（before('fence')，独占行 $$ 成对）：math_block token（content/map/占位
//     div 带 data-source-line）；未闭合 $$ → 不产块 token（交回段落/行内，预览侧
//     不吞到文尾，与 live 差异登记）；
//   - 行内规则（before('strikethrough')，backticks 之后）：$...$（display=false）
//     与单行 $$...$$（display=true）→ math_inline token；
//   - 转义：\$ 不产 token；\\$（偶数反斜杠）产 token（P2① 口径）；
//   - 代码跳过：围栏代码块内 $ 不产（fence 消费）；行内代码 `$x$` 不产（backticks
//     先消费，探针实测）；
//   - 货币/空格口径：$5 and $10、$ x $ 不产；
//   - $a*b*c$ 整段单 token（tex 保留 *，不被 emphasis 拆分）；
//   - ★ 占位 idx 用 env.__mathTokens 数组索引（每次 render 重置）—— 同一 md 实例
//     两次 render（不同 env）idx 各自从 0（修复 Batch 0 原型闭包 idx 跨 render 累加
//     越界 bug）；
//   - 中文内容保留。
//
// 变异自检锚点（规则顺序改 before('linkify') / 去 silent 处理 / 占位 idx 改闭包累加 /
// 去 tryMatchMathAt 转义判定 → 对应用例红）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import MarkdownIt from 'markdown-it'
import { createMathPlugin, type MathPluginEnv } from './math-plugin'

/** 启用数学插件的 md 实例（贴近 renderMarkdown 真实配置） */
function mathMd(): MarkdownIt {
  return new MarkdownIt({ breaks: true, html: false, linkify: true }).use(createMathPlugin())
}

/** render 并返回 { html, tokens }（env.__mathTokens 收集） */
function renderWith(md: MarkdownIt, text: string): { html: string; tokens: MathPluginEnv['__mathTokens'] } {
  const env: MathPluginEnv = { __mathTokens: [] }
  const html = md.render(text, env)
  return { html, tokens: env.__mathTokens }
}

// ---------------------------------------------------------------------------
// 块规则（独占行 $$ 成对）
// ---------------------------------------------------------------------------

describe('math-plugin · 块规则（before fence，独占行 $$ 成对）', () => {
  it('$$\\nx^2\\n$$ → math_block token（content=x^2，display=true）+ 占位 div', () => {
    const { html, tokens } = renderWith(mathMd(), '$$\nx^2\n$$')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('x^2')
    expect(tokens![0].display).toBe(true)
    expect(html).toContain('oncepad-math-ph-block')
    expect(html).toContain('data-math-idx="0"')
  })

  it('块占位带 data-source-line（块开始行 +1）', () => {
    const { html } = renderWith(mathMd(), 'pre\n$$\nx\n$$')
    // 块从第 2 行（0-based 1）开始 → data-source-line=2
    expect(html).toContain('data-source-line="2"')
  })

  it('多行块内容保留换行', () => {
    const { tokens } = renderWith(mathMd(), '$$\n\\sum_{i=1}^n\ni\n$$')
    expect(tokens![0].tex).toBe('\\sum_{i=1}^n\ni')
  })

  it('★ 未闭合 $$ → 不产块 token（交回段落/行内；预览侧不吞到文尾）', () => {
    const { tokens, html } = renderWith(mathMd(), '$$\nunclosed math')
    expect(tokens ?? []).toHaveLength(0)
    // 未闭合 → 无块占位；$$ 行交回段落（行内规则也不匹配未闭合 $$）
    expect(html).not.toContain('oncepad-math-ph-block')
    expect(html).toContain('$$')
  })

  it('空内容块（$$ 紧跟 $$）→ math_block token content 空串', () => {
    const { tokens } = renderWith(mathMd(), '$$\n$$')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('')
    expect(tokens![0].display).toBe(true)
  })

  it('奇数个 $$ 行：成对块 + 未闭合尾块（尾块不产 token）', () => {
    // $$ a $$ 成对（1 块）；第三个 $$ 未闭合（不产）→ 共 1 个 math_block token
    const { tokens } = renderWith(mathMd(), '$$\na\n$$\n$$\nb')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('a')
  })
})

// ---------------------------------------------------------------------------
// 行内规则（before strikethrough，backticks 之后）
// ---------------------------------------------------------------------------

describe('math-plugin · 行内规则（before strikethrough）', () => {
  it('$x^2$ → math_inline token（display=false）', () => {
    const { html, tokens } = renderWith(mathMd(), 'pre $x^2$ post')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('x^2')
    expect(tokens![0].display).toBe(false)
    expect(html).toContain('oncepad-math-ph')
    expect(html).not.toContain('oncepad-math-ph-block')
  })

  it('单行 $$x$$ → math_inline token（display=true）', () => {
    const { tokens } = renderWith(mathMd(), 'a $$x^2$$ b')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('x^2')
    expect(tokens![0].display).toBe(true)
  })

  it('一行多 token → 逐个产', () => {
    const { tokens } = renderWith(mathMd(), '$a$ and $b$ and $$c$$')
    expect(tokens).toHaveLength(3)
    expect(tokens!.map((t) => t.tex)).toEqual(['a', 'b', 'c'])
    expect(tokens!.map((t) => t.display)).toEqual([false, false, true])
  })

  it('$a*b*c$ 整段单 token（tex 保留 *，不被 emphasis 拆分）', () => {
    const { tokens, html } = renderWith(mathMd(), 'a $a*b*c$ b')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('a*b*c')
    // emphasis 不会拆分数学内容（无 <em>）
    expect(html).not.toContain('<em>')
  })

  it('中文内容保留', () => {
    const { tokens } = renderWith(mathMd(), '$\\text{中文}$')
    expect(tokens![0].tex).toBe('\\text{中文}')
  })
})

// ---------------------------------------------------------------------------
// 转义口径（P2①：连续反斜杠奇偶）
// ---------------------------------------------------------------------------

describe('math-plugin · 转义口径', () => {
  it('\\$x\\$ → 无 math token（奇数反斜杠转义）', () => {
    const { tokens } = renderWith(mathMd(), '\\$x\\$')
    expect(tokens ?? []).toHaveLength(0)
  })

  it('\\\\$x$ → 产 token（偶数反斜杠后合法开定界）', () => {
    const { tokens } = renderWith(mathMd(), '\\\\$x$')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('x')
  })

  it('货币 $5 and $10 → 无 token（终止前空格/终止后数字）', () => {
    const { tokens } = renderWith(mathMd(), '$5 and $10')
    expect(tokens ?? []).toHaveLength(0)
  })

  it('$ x $ → 无 token（起始后空格）', () => {
    const { tokens } = renderWith(mathMd(), '$ x $')
    expect(tokens ?? []).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// 代码跳过（围栏 / 行内代码）
// ---------------------------------------------------------------------------

describe('math-plugin · 代码跳过', () => {
  it('围栏代码块内 $ 不产 token（fence 规则先消费）', () => {
    const { tokens, html } = renderWith(mathMd(), '```\n$x$\n```')
    expect(tokens ?? []).toHaveLength(0)
    expect(html).toContain('<code>')
  })

  it('行内代码 `$x$` 不产 token（backticks 先消费，探针实测）', () => {
    const { tokens, html } = renderWith(mathMd(), 'inline `$x$` code')
    expect(tokens ?? []).toHaveLength(0)
    expect(html).toContain('<code>$x$</code>')
  })

  it('围栏外行内 $ 仍产 token', () => {
    const { tokens } = renderWith(mathMd(), '```\ncode\n```\n$z$')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('z')
  })
})

// ---------------------------------------------------------------------------
// ★ 占位 idx 用 env 索引（每次 render 重置；修复原型闭包累加 bug）
// ---------------------------------------------------------------------------

describe('math-plugin · 占位 idx 每次 render 重置', () => {
  it('同一 md 实例两次 render（不同 env）→ idx 各自从 0', () => {
    const md = mathMd()
    const r1 = renderWith(md, '$a$ $b$')
    const r2 = renderWith(md, '$c$')
    expect(r1.tokens).toHaveLength(2)
    expect(r2.tokens).toHaveLength(1)
    // 两次 render 的占位 idx 都从 0 开始（无跨 render 累加）
    expect(r1.html).toContain('data-math-idx="0"')
    expect(r1.html).toContain('data-math-idx="1"')
    expect(r2.html).toContain('data-math-idx="0"')
    expect(r2.html).not.toContain('data-math-idx="1"')
    // idx 与各自 env 的 tokens 索引一致
    expect(r1.tokens![0].tex).toBe('a')
    expect(r2.tokens![0].tex).toBe('c')
  })

  it('块 + 行内混合 → idx 按文档序连续', () => {
    const { html, tokens } = renderWith(mathMd(), '$a$\n$$\nb\n$$\n$c$')
    expect(tokens).toHaveLength(3)
    expect(tokens!.map((t) => t.tex)).toEqual(['a', 'b', 'c'])
    expect(html).toContain('data-math-idx="0"')
    expect(html).toContain('data-math-idx="1"')
    expect(html).toContain('data-math-idx="2"')
  })
})

// ---------------------------------------------------------------------------
// 与 renderMarkdown 真实配置一致性（linkify 开启下数学内 URL 不被链接化）
// ---------------------------------------------------------------------------

describe('math-plugin · linkify 共存（P2②）', () => {
  it('$http://example.com$ → math token（URL 在数学内，不被 linkify 先消费）', () => {
    const { tokens, html } = renderWith(mathMd(), '$http://example.com$')
    expect(tokens).toHaveLength(1)
    expect(tokens![0].tex).toBe('http://example.com')
    // 占位输出（URL 尚未渲染，无 <a>）
    expect(html).not.toContain('<a ')
  })

  it('数学外的裸 URL 仍被 linkify 链接化', () => {
    const { html } = renderWith(mathMd(), 'see http://example.com now')
    expect(html).toContain('<a href="http://example.com"')
  })
})