// @vitest-environment jsdom
// ============================================================================
// lib/mermaid/sanitize.test.ts —— M4 路 D：净化纯函数单测（P1-2 / P2-4/5/6）
//
// 覆盖：
//   - sanitizeCss：@import / expression( / behavior: / -moz-binding / 外部 url()
//     剥除；url(#...) 内部引用保留（P2-5）。
//   - sanitizeCss 转义归一化（P2-NEW-1）：CSS 标识符/括号转义绕过（探针 C1
//     `u\72 l(`、C2 `url\28 …\29`）经归一化检测后剥除；归一化仅用于检测，
//     输出保持原文本字节（合法转义片段不误伤）。
//   - sanitizeMermaidSvg：合法 <text> 中文 label 存活、<style> 保留、path d /
//     marker / 几何属性保留（实测修正回归）；script / onload / javascript: /
//     foreignObject / data:image/svg+xml / 外部 href / style 内外部 url / @import /
//     style 属性危险值剥除（P1-2 / P2-6）。
//
// 变异自检锚点（去净化 / 去 foreignObject 禁止 / 放行外部 url / 放行 data:image /
// 去 path-d 保留 → 对应用例红）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { sanitizeMermaidSvg, sanitizeCss } from './sanitize'

// ---------------------------------------------------------------------------
// sanitizeCss · CSS 危险值过滤
// ---------------------------------------------------------------------------

describe('sanitizeCss · CSS 危险值过滤（P2-5）', () => {
  it('@import 整条剥除，后续合法规则保留', () => {
    const out = sanitizeCss('@import url("evil.css"); body{color:red}')
    expect(out).not.toContain('@import')
    expect(out).not.toContain('evil.css')
    expect(out).toContain('body{color:red}')
  })

  it('expression( 剥除', () => {
    expect(sanitizeCss('a{width:expression(alert(1))}')).not.toContain('expression')
  })

  it('behavior: 声明剥除', () => {
    expect(sanitizeCss('a{behavior:url(#default#time2)}')).not.toContain('behavior')
  })

  it('-moz-binding: 声明剥除', () => {
    expect(sanitizeCss('a{-moz-binding:url(http://e.com/x.xml#y)}')).not.toContain('-moz-binding')
  })

  it('外部 url() → none', () => {
    const out = sanitizeCss('a{background:url(http://evil.com/x.png)}')
    expect(out).not.toContain('http://evil.com')
    expect(out).toContain('none')
  })

  it('data: url() → none（P2-6）', () => {
    const out = sanitizeCss('a{background:url(data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)}')
    expect(out).not.toContain('data:image/svg+xml')
    expect(out).toContain('none')
  })

  it('url(#...) 内部片段引用保留', () => {
    expect(sanitizeCss('a{filter:url(#f1)}')).toContain('url(#f1)')
  })

  it('带引号 url("#...") 内部引用保留', () => {
    expect(sanitizeCss('a{fill:url("#arrow")}')).toContain('url("#arrow")')
  })

  it('空输入返回空串', () => {
    expect(sanitizeCss('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// sanitizeCss · CSS 转义归一化（P2-NEW-1：探针 C1/C2 标识符转义绕过修复）
//
// 绕过原理：CSS 标识符/括号支持转义（\72 = 'r'、\28 = '('），原文本 `u\72 l(`
// 不含明文 `url(`，旧实现正则在原文本上匹配而漏检。修法：先做转义归一化
// （解码 CSS 转义序列）得到归一化副本，在副本上检测危险形态，再映射回原文本
// 剥除——输出保持原文本字节，合法转义片段不受影响。
// 变异自检锚点：去掉归一化（直接在原文本检测）→ 本组绕过用例红。
// ---------------------------------------------------------------------------

describe('sanitizeCss · CSS 转义归一化（P2-NEW-1 绕过剥除）', () => {
  it('C1 探针原用例：u\\72 l( 标识符转义绕过被剥为 none', () => {
    const out = sanitizeCss('.a{background:u\\72 l(http://evil.com/x.png)}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('C1 变体：hex 转义无空白终止符（u\\72l(）同样剥除', () => {
    const out = sanitizeCss('.a{background:u\\72l(http://evil.com/x.png)}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('C1 变体：首字符转义 \\75 rl(（u 自身转义）剥除', () => {
    const out = sanitizeCss('.a{background:\\75 rl(http://evil.com/x.png)}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('C1 变体：前导零 hex \\000075 rl( 剥除', () => {
    const out = sanitizeCss('.a{background:\\000075 rl(http://evil.com/x.png)}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('C2 探针原用例：url\\28 ...\\29 转义括号剥除', () => {
    const out = sanitizeCss('.a{background:url\\28 http://evil.com/x.png\\29}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('混合转义 u\\72 l\\28 ...\\29 剥除', () => {
    const out = sanitizeCss('.a{background:u\\72 l\\28 http://evil.com/x.png\\29}')
    expect(out).not.toContain('evil.com')
    expect(out).toContain('none')
  })

  it('expression 转义形态 expr\\65 ssion( 剥除', () => {
    const out = sanitizeCss('.a{width:expr\\65 ssion(alert(1))}')
    expect(out).not.toContain('expression')
    expect(out).not.toContain('alert')
  })

  it('behavior 转义形态 beh\\61 vior: 声明整体剥除（非仅载荷）', () => {
    const out = sanitizeCss('.a{beh\\61 vior:url(x.htc)}')
    // 严格断言：转义属性名本身须被识别剥除（旧实现仅 url 过滤器剥载荷、声明残留 → 红）
    expect(out).not.toContain('vior')
    expect(out).not.toContain('.htc')
  })

  it('-moz-binding 转义形态声明整体剥除（非仅载荷）', () => {
    const out = sanitizeCss('.a{-moz-bind\\69 ng:url(http://evil/x.xml#y)}')
    expect(out).not.toContain('bind')
    expect(out).not.toContain('evil')
  })

  it('@import 转义形态 @\\69 mport 指令整体剥除，后续合法规则保留', () => {
    const out = sanitizeCss('@\\69 mport url("evil.css"); body{color:red}')
    expect(out).not.toContain('mport')
    expect(out).not.toContain('evil.css')
    expect(out).toContain('body{color:red}')
  })

  it('data: url 转义形态剥除', () => {
    const out = sanitizeCss('.a{background:url\\28 data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=\\29}')
    expect(out).not.toContain('data:image/svg+xml')
    expect(out).toContain('none')
  })
})

describe('sanitizeCss · 合法 CSS 转义不误伤（P2-NEW-1 回归）', () => {
  it('归一化仅用于检测：url(\\23 f1) 内部引用保留原文本转义形态', () => {
    // \23 = '#'，归一化后判定为内部引用 → 不剥，输出保留原转义字节
    expect(sanitizeCss('.a{filter:url(\\23 f1)}')).toBe('.a{filter:url(\\23 f1)}')
  })

  it('content 中文字符转义原样保留', () => {
    const src = '.a::before{content:"\\201C 开始 \\201D"}'
    expect(sanitizeCss(src)).toBe(src)
  })

  it('转义类名/标识符原样保留', () => {
    const src = '.\\66 o\\6f { color: red }'
    expect(sanitizeCss(src)).toBe(src)
  })

  it('font-family 中文转义原样保留', () => {
    const src = '.a{font-family:"\\5B8B\\4F53", serif}'
    expect(sanitizeCss(src)).toBe(src)
  })

  it('url(#id) 各合法形态保留（明文/带引号/带空格）', () => {
    expect(sanitizeCss('.a{filter:url(#f1)}')).toBe('.a{filter:url(#f1)}')
    expect(sanitizeCss('.a{fill:url("#arrow")}')).toBe('.a{fill:url("#arrow")}')
    expect(sanitizeCss('.a{marker-end:url(  #arrow  )}')).toBe('.a{marker-end:url(  #arrow  )}')
  })

  it('属性选择器与原样文本（含裸 url 字样但非 url() 函数）保留', () => {
    const src = 'a[href^="#x"], a[data-k="url"] { color: red }'
    expect(sanitizeCss(src)).toBe(src)
  })

  it('mermaid themeCSS 典型片段原样保留', () => {
    const src =
      '#fc1 .node{fill:#333;stroke:#666;font-size:16px}' +
      '#fc1 .edgeLabel{background:#fff}' +
      '#fc1 .arrowheadPath{fill:#333}'
    expect(sanitizeCss(src)).toBe(src)
  })

  it('末尾孤立反斜杠不崩溃、原样保留', () => {
    const src = '.a{color:red}\\'
    expect(sanitizeCss(src)).toBe(src)
  })
})

// ---------------------------------------------------------------------------
// sanitizeMermaidSvg · 合法内容存活
// ---------------------------------------------------------------------------

describe('sanitizeMermaidSvg · 合法内容存活（P1-2）', () => {
  it('合法 <text> 中文 label 存活', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><g class="node"><text x="10" y="20">开始节点</text></g></svg>'
    const out = sanitizeMermaidSvg(svg)
    expect(out).toContain('开始节点')
    expect(out).toContain('<text')
  })

  it('<style> 元素保留且内容不被破坏（主题色依赖）', () => {
    const svg = '<svg><style>#fc1 .node{fill:#333;font-size:16px}</style><text>x</text></svg>'
    const out = sanitizeMermaidSvg(svg)
    expect(out).toContain('<style')
    expect(out).toContain('#fc1 .node{fill:#333;font-size:16px}')
  })

  it('path d / marker / stroke 等几何属性保留（实测修正回归：不得用 ALLOWED_URI_REGEXP 误剥）', () => {
    const svg =
      '<svg><defs><marker id="m"><path d="M0 0 L4 4"></path></marker></defs>' +
      '<path d="M10 10 L20 20" stroke="#333" stroke-width="2"></path></svg>'
    const out = sanitizeMermaidSvg(svg)
    expect(out).toContain('d="M10 10 L20 20"')
    expect(out).toContain('<marker')
    expect(out).toContain('stroke="#333"')
    expect(out).toContain('stroke-width="2"')
  })

  it('空输入返回空串', () => {
    expect(sanitizeMermaidSvg('')).toBe('')
  })
})

// ---------------------------------------------------------------------------
// sanitizeMermaidSvg · 危险载荷剥除
// ---------------------------------------------------------------------------

describe('sanitizeMermaidSvg · 危险载荷剥除', () => {
  it('script 标签（含内容）剥除', () => {
    const out = sanitizeMermaidSvg('<svg><script>alert(1)</script><text>ok</text></svg>')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('alert(1)')
    expect(out).toContain('ok')
  })

  it('onload 事件属性剥除', () => {
    const out = sanitizeMermaidSvg('<svg><text onload="alert(1)">x</text></svg>')
    expect(out).not.toContain('onload')
    expect(out).not.toContain('alert')
  })

  it('javascript: URI 剥除', () => {
    const out = sanitizeMermaidSvg('<svg><a href="javascript:alert(1)"><text>x</text></a></svg>')
    expect(out).not.toContain('javascript:')
    expect(out).toContain('x')
  })

  it('foreignObject 剥除（纵深防御，即使 initialize 配错也不放行）', () => {
    const out = sanitizeMermaidSvg(
      '<svg><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject><text>ok</text></svg>',
    )
    expect(out.toLowerCase()).not.toContain('foreignobject')
    expect(out).toContain('ok')
  })

  it('data:image/svg+xml 的 <image> 剥除（P2-6）', () => {
    const out = sanitizeMermaidSvg(
      '<svg><image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="></image><text>ok</text></svg>',
    )
    expect(out).not.toContain('data:image/svg+xml')
    expect(out.toLowerCase()).not.toContain('<image')
    expect(out).toContain('ok')
  })

  it('外部 http href 剥除，# 内部引用保留', () => {
    const out = sanitizeMermaidSvg(
      '<svg><a href="http://evil.com"><text>e</text></a><a href="#local"><text>l</text></a></svg>',
    )
    expect(out).not.toContain('http://evil.com')
    expect(out).toContain('href="#local"')
  })

  it('<style> 内外部 url() 剥除（sanitizeCss 管线生效）', () => {
    const out = sanitizeMermaidSvg(
      '<svg><style>.a{background:url(http://evil.com/x.png)}</style><text>ok</text></svg>',
    )
    expect(out).not.toContain('http://evil.com')
    expect(out).toContain('<style')
  })

  it('<style> 内 @import 剥除', () => {
    const out = sanitizeMermaidSvg('<svg><style>@import url("evil.css");</style><text>ok</text></svg>')
    expect(out).not.toContain('@import')
    expect(out).not.toContain('evil.css')
  })

  it('<style> 内 url(#...) 保留', () => {
    const out = sanitizeMermaidSvg('<svg><style>.a{marker-end:url(#arrow)}</style><text>ok</text></svg>')
    expect(out).toContain('url(#arrow)')
  })

  it('style 属性内危险值剥除（behavior / 外部 url），合法 fill 保留', () => {
    const out = sanitizeMermaidSvg(
      '<svg><rect style="fill:#333;behavior:url(x);background:url(http://evil/y)"></rect></svg>',
    )
    expect(out).not.toContain('behavior')
    expect(out).not.toContain('http://evil')
    expect(out).toContain('fill:#333')
  })
})