// @vitest-environment jsdom
// ============================================================================
// core/markdown/preview-math.test.ts —— KaTeX Batch 2 路 D：预览模式数学集成
//   单测（方案 v3 §4.6 / §5.1 preview-math.test.ts；派单第 4 点）
//
// jsdom + 真实 katex 0.19.1 + 真实 sanitizeKatexHtml（renderToHtml 内部）+ 真实
// renderMarkdown。覆盖：
//   - 基本渲染：$E=mc^2$ → .katex；$$ 块 / 单行 $$ → .katex-display；$a*b*c$；
//   - 字面不渲染：$ x $ / $5 and $10 / `$x$` / 围栏内 $x$；
//   - ★ 安全（恶意 TeX 属性级，决策 8）：无 script / a[href^=javascript] / img /
//     on* / foreignObject / annotation / semantics（**属性级检查，非全文正则**）；
//   - 降级：非法 TeX 该公式回退源码、其余仍渲染、不抛异常；超长（块 5000/行内
//     2000）回退且假 katex 调用 0 次；
//   - ★ 数量门禁（P1，MAX_MATH_TOKENS=150）：≤150 渲染、>150（如 151）整份字面
//     且 render 调用 0 次（all-or-nothing）；阈值 150/151 边界；
//   - 缺省 math → 输出同旧（无 .katex、字面）；
//   - 占位边界：伪造/越界 data-math-idx 安全移除；data-source-line 保留；
//   - linkify 共存（P2②）：$http://example.com$ → .katex 且内部无 <a>。
//
// 变异自检锚点（去数量门禁 → 超阈值断言红；去 try/catch → 非法 TeX 红；去占位后置
// 注入 → .katex 红；ADD_TAGS annotation → 安全断言红；trust:true → 安全断言红）。
// ============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import katex from 'katex'
import { renderMarkdown, injectMathHtml, type RenderMarkdownOptions } from './index'
import { createKatexRenderer } from '../../lib/katex-renderer'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const renderers: Array<{ dispose(): void }> = []

afterEach(() => {
  for (const r of renderers.splice(0)) r.dispose()
  document.body.innerHTML = ''
})

/** 真实 katex 渲染器（renderToHtml 内部走 sanitizeKatexHtml 净化） */
function realMathOpt(): RenderMarkdownOptions['math'] {
  const renderer = createKatexRenderer({ katex })
  renderers.push(renderer)
  return { render: (tex, display) => renderer.renderToHtml(tex, display) }
}

/** 解析 HTML 串为 body（断言用） */
function parseBody(html: string): HTMLElement {
  return new DOMParser().parseFromString(html, 'text/html').body
}

/** 收集所有 on* 事件属性名 */
function collectOnAttrs(root: Element): string[] {
  const out: string[] = []
  for (const el of root.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name)) out.push(attr.name)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 基本渲染
// ---------------------------------------------------------------------------

describe('preview-math · 基本渲染（真实 katex）', () => {
  it('$E=mc^2$ → .katex', () => {
    const html = renderMarkdown('$E=mc^2$', { math: realMathOpt() })
    expect(parseBody(html).querySelector('.katex')).not.toBeNull()
  })

  it('$$\\nE=mc^2\\n$$ 块 → .katex-display', () => {
    const html = renderMarkdown('$$\nE=mc^2\n$$', { math: realMathOpt() })
    expect(parseBody(html).querySelector('.katex-display')).not.toBeNull()
  })

  it('单行 $$x^2$$ → .katex-display（行内 display=true）', () => {
    const html = renderMarkdown('a $$x^2$$ b', { math: realMathOpt() })
    expect(parseBody(html).querySelector('.katex-display')).not.toBeNull()
  })

  it('$a*b*c$ 正常渲染（整段先于 emphasis 消费）', () => {
    const html = renderMarkdown('$a*b*c$', { math: realMathOpt() })
    const body = parseBody(html)
    expect(body.querySelector('.katex')).not.toBeNull()
    expect(body.querySelector('em')).toBeNull() // 不被 emphasis 拆分
  })

  it('中文公式 \\text{中文} 渲染且文本存活', () => {
    const html = renderMarkdown('$\\text{中文公式}$', { math: realMathOpt() })
    expect(parseBody(html).querySelector('.katex')).not.toBeNull()
    expect(html).toContain('中文公式')
  })
})

// ---------------------------------------------------------------------------
// 字面不渲染
// ---------------------------------------------------------------------------

describe('preview-math · 字面不渲染', () => {
  it.each([
    ['$ x $（起始后空格）', '$ x $'],
    ['$5 and $10（货币）', '$5 and $10'],
    ['行内代码 `$x$`', 'inline `$x$` code'],
    ['围栏内 $x$', '```\n$x$\n```'],
    ['转义 \\$x\\$', '\\$x\\$'],
  ])('%s → 无 .katex、字面保留', (_name, text) => {
    const html = renderMarkdown(text, { math: realMathOpt() })
    expect(parseBody(html).querySelector('.katex'), text).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// ★ 安全：恶意 TeX 属性级全 0（决策 8，非全文正则）
// ---------------------------------------------------------------------------

describe('preview-math · 安全（恶意 TeX 属性级）', () => {
  const malicious = [
    '\\href{javascript:alert(1)}{x}',
    '\\href{https://evil.example}{x}',
    '\\url{http://evil.example}',
    '\\includegraphics{http://evil.example/x.png}',
    '\\htmlClass{x}{evil}',
    '\\htmlId{x}{evil}',
    '\\htmlStyle{x}{position:fixed;top:0}',
    '\\htmlData{x}{y}',
    '\\text{<img src=x onerror=alert(1)>}',
    '\\text{<script>alert(1)</script>}',
  ]

  it.each(malicious)('属性级全 0：%s', (tex) => {
    const html = renderMarkdown(`$${tex}$`, { math: realMathOpt() })
    const body = parseBody(html)
    expect(body.querySelector('script'), tex).toBeNull()
    expect(body.querySelector('img'), tex).toBeNull()
    expect(body.querySelector('foreignObject'), tex).toBeNull()
    expect(body.querySelector('annotation'), tex).toBeNull()
    expect(body.querySelector('semantics'), tex).toBeNull()
    // 无 a[href^=javascript]（实际 trust:false 下无 <a>）
    expect(body.querySelector('a[href^="javascript"]'), tex).toBeNull()
    expect(collectOnAttrs(body), tex).toEqual([])
    expect(html).not.toContain('__pwned')
  })

  it('合法公式净化后无 annotation/semantics（P2⑥）', () => {
    const html = renderMarkdown('$x^2 + \\sqrt{x}$', { math: realMathOpt() })
    const body = parseBody(html)
    expect(body.querySelector('.katex')).not.toBeNull()
    expect(body.querySelector('annotation')).toBeNull()
    expect(body.querySelector('semantics')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 降级：非法 TeX / 超长
// ---------------------------------------------------------------------------

describe('preview-math · 降级', () => {
  it('非法 TeX 该公式回退源码、其余仍渲染、不抛异常', () => {
    let html = ''
    expect(() => {
      html = renderMarkdown('$\\undefinedcmd$ and $x^2$', { math: realMathOpt() })
    }).not.toThrow()
    const body = parseBody(html)
    // 非法公式回退源码（fallback span 含字面 tex）
    expect(body.querySelector('.katex-preview-fallback')).not.toBeNull()
    expect(body.textContent).toContain('\\undefinedcmd')
    // 其余合法公式仍渲染
    expect(body.querySelector('.katex')).not.toBeNull()
  })

  it('超长块（>5000）→ 回退源码，假 katex 调用 0 次', () => {
    let calls = 0
    const fakeKatex = {
      renderToString: (tex: string) => {
        calls++
        return `<span class="katex">${tex}</span>`
      },
    }
    const renderer = createKatexRenderer({ katex: fakeKatex })
    renderers.push(renderer)
    const long = 'x'.repeat(5001)
    const html = renderMarkdown(`$$\n${long}\n$$`, {
      math: { render: (tex, display) => renderer.renderToHtml(tex, display) },
    })
    expect(calls).toBe(0) // 长度门禁拦截，不调 katex
    expect(html).toContain('katex-preview-fallback')
    expect(html).not.toContain('class="katex"')
  })

  it('超长行内（>2000）→ 回退源码，假 katex 调用 0 次', () => {
    let calls = 0
    const fakeKatex = {
      renderToString: (tex: string) => {
        calls++
        return `<span class="katex">${tex}</span>`
      },
    }
    const renderer = createKatexRenderer({ katex: fakeKatex })
    renderers.push(renderer)
    const long = 'x'.repeat(2001)
    const html = renderMarkdown(`$${long}$`, {
      math: { render: (tex, display) => renderer.renderToHtml(tex, display) },
    })
    expect(calls).toBe(0)
    expect(html).toContain('katex-preview-fallback')
  })

  it('opts.math.render 抛异常 → 该公式回退源码，整页不失败', () => {
    const html = renderMarkdown('$x^2$ and $y^2$', {
      math: {
        render: (tex) => {
          if (tex === 'x^2') throw new Error('boom')
          return `<span class="katex">${tex}</span>`
        },
      },
    })
    const body = parseBody(html)
    expect(body.querySelector('.katex-preview-fallback')).not.toBeNull() // x^2 回退
    expect(body.textContent).toContain('x^2')
    expect(html).not.toContain('boom') // 异常细节不进输出
  })
})

// ---------------------------------------------------------------------------
// ★ 数量门禁（P1，MAX_MATH_TOKENS=150，all-or-nothing）
// ---------------------------------------------------------------------------

describe('preview-math · 数量门禁（150 边界）', () => {
  function makeSpy() {
    let calls = 0
    const render = (tex: string, display: boolean) => {
      calls++
      return `<span class="katex">${tex}</span>`
    }
    return { render, getCalls: () => calls }
  }

  it('150 个 $x$（= 阈值）→ 渲染，render 调用 150 次', () => {
    const spy = makeSpy()
    const text = Array.from({ length: 150 }, () => '$x$').join(' ')
    const html = renderMarkdown(text, { math: spy })
    expect(spy.getCalls()).toBe(150)
    expect(html).toContain('class="katex"')
  })

  it('★ 151 个 $x$（> 阈值）→ 整份字面，render 调用 0 次（all-or-nothing）', () => {
    const spy = makeSpy()
    const text = Array.from({ length: 151 }, () => '$x$').join(' ')
    const html = renderMarkdown(text, { math: spy })
    expect(spy.getCalls()).toBe(0) // 门禁拦截，一个都不渲
    expect(parseBody(html).querySelector('.katex')).toBeNull() // 无 .katex
    expect(html).toContain('$x$') // 字面保留
  })

  it('250 个混合公式（> 阈值）→ 整份字面', () => {
    const spy = makeSpy()
    const text = Array.from({ length: 250 }, () => '$y$').join('\n')
    const html = renderMarkdown(text, { math: spy })
    expect(spy.getCalls()).toBe(0)
    expect(parseBody(html).querySelector('.katex')).toBeNull()
  })

  it('阈值内少量公式正常渲染（门禁不误伤）', () => {
    const spy = makeSpy()
    const html = renderMarkdown('$a$ $b$ $c$', { math: spy })
    expect(spy.getCalls()).toBe(3)
    expect(html).toContain('class="katex"')
  })
})

// ---------------------------------------------------------------------------
// 缺省 math → 输出同旧
// ---------------------------------------------------------------------------

describe('preview-math · 缺省 math 兼容', () => {
  it('不传 math → 无 .katex、字面保留（既有行为不变）', () => {
    const html = renderMarkdown('$x^2$ and $$y$$', {})
    expect(parseBody(html).querySelector('.katex')).toBeNull()
    expect(parseBody(html).querySelector('.katex-display')).toBeNull()
    expect(html).toContain('$x^2$')
  })

  it('math 选项存在但文本无公式 → 无占位、输出同旧', () => {
    const spy = makeSpySafe()
    const html = renderMarkdown('plain text only', { math: spy })
    expect(spy.getCalls()).toBe(0)
    expect(html).toBe(renderMarkdown('plain text only', {}))
  })
})

function makeSpySafe() {
  let calls = 0
  return {
    render: (tex: string, display: boolean) => {
      calls++
      return `<span class="katex">${tex}</span>`
    },
    getCalls: () => calls,
  }
}

// ---------------------------------------------------------------------------
// 占位边界：伪造/越界 data-math-idx 安全移除；data-source-line 保留
// ---------------------------------------------------------------------------

describe('preview-math · injectMathHtml 边界', () => {
  it('越界 idx（99）与非数字 idx（abc）→ 安全移除，有效 idx 正常替换', () => {
    const sanitized =
      '<div><p data-math-idx="99"></p><span data-math-idx="abc"></span><em data-math-idx="0"></em></div>'
    const tokens = [{ tex: 'x^2', display: false }]
    const out = injectMathHtml(sanitized, tokens, () => '<span class="katex">x2</span>')
    const body = parseBody(out)
    expect(body.querySelector('[data-math-idx="99"]')).toBeNull() // 越界移除
    expect(body.querySelector('[data-math-idx="abc"]')).toBeNull() // 非数字移除
    expect(body.querySelector('.katex')).not.toBeNull() // idx 0 有效 → 替换
  })

  it('块占位 data-source-line 保留到渲染产物', () => {
    const html = renderMarkdown('pre\n\n$$\nx^2\n$$', { math: realMathOpt() })
    const body = parseBody(html)
    // 块渲染产物（.katex-display 或其祖先）带 data-source-line（块开始行 +1 = 3）
    const withLine = body.querySelector('[data-source-line="3"]')
    expect(withLine).not.toBeNull()
    expect(body.querySelector('.katex-display')).not.toBeNull()
  })

  it('伪造占位（无对应 token）不抛错', () => {
    expect(() => {
      injectMathHtml('<span data-math-idx="5"></span>', [], () => '<span class="katex"></span>')
    }).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// linkify 共存（P2②）
// ---------------------------------------------------------------------------

describe('preview-math · linkify 共存（P2②）', () => {
  it('$http://example.com$ → .katex 且内部无 <a>（URL 在数学内）', () => {
    const html = renderMarkdown('$http://example.com$', { math: realMathOpt() })
    const body = parseBody(html)
    expect(body.querySelector('.katex')).not.toBeNull()
    expect(body.querySelector('.katex a')).toBeNull() // 数学内无链接
  })

  it('数学外裸 URL 仍被 linkify 链接化', () => {
    const html = renderMarkdown('see http://example.com now', { math: realMathOpt() })
    expect(parseBody(html).querySelector('a[href="http://example.com"]')).not.toBeNull()
  })
})