// ============================================================================
// core/export/document.test.ts —— 导出文档组装契约（方案 v1 §6.1 / §6.4；
// §11.1 document 行：骨架 / CSP / title 转义 / 别名三形态 / 零脚本 /
// @page / 页眉页脚 / 变量非法形态丢弃 / 字节计数）
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  buildExportDocument,
  buildHeaderFooterTemplates,
  buildPrintPageCss,
  escapeHtml,
} from './document'
import { ExportError, makeAlias } from './images'
import { PRINT_VARS } from '../theme/print'
import type { ExportIntent, PdfTargetOptions } from './types'

const NONCE = 'deadbeef00112233'
const alias1 = makeAlias(NONCE, 1)
const alias2 = makeAlias(NONCE, 2)

function pdfOpts(overrides: Partial<PdfTargetOptions> = {}): PdfTargetOptions {
  return { paper: 'A4', landscape: false, headerFooter: true, outline: true, ...overrides }
}

function intent(overrides: Partial<ExportIntent> = {}): ExportIntent {
  return {
    schemaVersion: 1,
    title: 'My Doc',
    lang: 'zh-CN',
    bodyHtml: `<p>hello <img src="${alias1}"></p>`,
    style: {
      mode: 'print',
      cssVars: { '--export-bg': '#ffffff', '--export-text': '#000000' },
      css: '.op-export{color:var(--export-text)}',
      pageCss: '',
    },
    images: [{ alias: alias1, mime: 'image/png', ext: 'png', bytes: new Uint8Array([0, 1, 2]) }],
    notices: [],
    stats: { chars: 6, images: 1, diagrams: 0, diagramsDegraded: 0, mathTokens: 0, katex: false },
    ...overrides,
  } as ExportIntent
}

const dataUri = (image: { mime: string }): string => `data:${image.mime};base64,AAEC`

// ---------------------------------------------------------------------------
// escapeHtml
// ---------------------------------------------------------------------------

describe('escapeHtml', () => {
  it('转义 <>&"\' 五类字符', () => {
    expect(escapeHtml('<b class="x">&\'y\'</b>')).toBe(
      '&lt;b class=&quot;x&quot;&gt;&amp;&#39;y&#39;&lt;/b&gt;',
    )
  })
  it('无特殊字符原样返回', () => {
    expect(escapeHtml('plain- text_1.0')).toBe('plain- text_1.0')
  })
})

// ---------------------------------------------------------------------------
// buildPrintPageCss（§6.2 / §6.4）
// ---------------------------------------------------------------------------

describe('buildPrintPageCss', () => {
  it('A4 纵向 / 横向；Letter / Legal', () => {
    expect(buildPrintPageCss(pdfOpts())).toBe('@page { size: A4 portrait; margin: 18mm 16mm; }')
    expect(buildPrintPageCss(pdfOpts({ landscape: true }))).toBe(
      '@page { size: A4 landscape; margin: 18mm 16mm; }',
    )
    expect(buildPrintPageCss(pdfOpts({ paper: 'Letter', landscape: true }))).toBe(
      '@page { size: Letter landscape; margin: 18mm 16mm; }',
    )
    expect(buildPrintPageCss(pdfOpts({ paper: 'Legal' }))).toBe(
      '@page { size: Legal portrait; margin: 18mm 16mm; }',
    )
  })
})

// ---------------------------------------------------------------------------
// buildHeaderFooterTemplates（§6.4）
// ---------------------------------------------------------------------------

describe('buildHeaderFooterTemplates', () => {
  const templates = buildHeaderFooterTemplates(pdfOpts())

  it('页眉含 title 占位；页脚含 pageNumber / totalPages 占位', () => {
    expect(templates.headerTemplate).toContain('<span class="title"></span>')
    expect(templates.footerTemplate).toContain('<span class="pageNumber"></span>')
    expect(templates.footerTemplate).toContain('<span class="totalPages"></span>')
    expect(templates.footerTemplate).toContain('/')
  })
  it('内联字号 9px；色值取 PRINT_VARS（主进程代码零色值）', () => {
    expect(templates.headerTemplate).toContain('font-size:9px')
    expect(templates.footerTemplate).toContain('font-size:9px')
    expect(templates.headerTemplate).toContain(`color:${PRINT_VARS['--print-hf-color']}`)
    expect(templates.footerTemplate).toContain(`color:${PRINT_VARS['--print-hf-color']}`)
  })
  it('无脚本、无事件属性', () => {
    for (const tpl of [templates.headerTemplate, templates.footerTemplate]) {
      expect(tpl).not.toMatch(/<\s*script/i)
      expect(tpl).not.toMatch(/\son\w+=/i)
      expect(tpl).not.toContain('javascript:')
    }
  })
})

// ---------------------------------------------------------------------------
// buildExportDocument：骨架（§6.1）
// ---------------------------------------------------------------------------

describe('buildExportDocument 文档骨架', () => {
  const doc = buildExportDocument(intent(), dataUri)

  it('DOCTYPE / lang / charset / viewport / generator 逐项在位', () => {
    expect(doc.html.startsWith('<!DOCTYPE html>\n')).toBe(true)
    expect(doc.html).toContain('<html lang="zh-CN">')
    expect(doc.html).toContain('<meta charset="utf-8">')
    expect(doc.html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">')
    expect(doc.html).toContain('<meta name="generator" content="OncePad">')
    expect(doc.html).toContain('<main class="op-export">')
    expect(doc.html.endsWith('</html>\n')).toBe(true)
  })
  it('CSP meta 含 script-src \'none\'（及 default-src / base-uri / form-action）', () => {
    expect(doc.html).toContain('http-equiv="Content-Security-Policy"')
    expect(doc.html).toContain("script-src 'none'")
    expect(doc.html).toContain("default-src 'none'")
    expect(doc.html).toContain("base-uri 'none'")
    expect(doc.html).toContain("form-action 'none'")
  })
  it('<title> HTML 转义（<>&"）', () => {
    const doc2 = buildExportDocument(intent({ title: 'a<b>&c"d' }), dataUri)
    expect(doc2.html).toContain('<title>a&lt;b&gt;&amp;c&quot;d</title>')
  })
  it('lang 属性转义（防属性逃逸）', () => {
    const doc2 = buildExportDocument(intent({ lang: 'zh"onmouseover=x' }), dataUri)
    expect(doc2.html).toContain('<html lang="zh&quot;onmouseover=x">')
  })
  it(':root 变量块含 cssVars 全部条目', () => {
    expect(doc.html).toContain('<style>:root{--export-bg:#ffffff;--export-text:#000000;}</style>')
  })
})

// ---------------------------------------------------------------------------
// 别名替换三形态与断言（§5.3 / §11.1）
// ---------------------------------------------------------------------------

describe('buildExportDocument 别名处理', () => {
  it('形态一：data: 内嵌（单文件 / PDF）', () => {
    const doc = buildExportDocument(intent(), dataUri)
    expect(doc.html).toContain('<img src="data:image/png;base64,AAEC">')
    expect(doc.html).not.toContain('oncepad-export-img:')
  })
  it('形态二：相对路径（文件夹包）', () => {
    const doc = buildExportDocument(intent(), (image) => `files/${image.ext}/${image.alias.slice(-1)}.png`)
    expect(doc.html).toContain('<img src="files/png/1.png">')
    expect(doc.html).not.toContain('oncepad-export-img:')
  })
  it('形态三：占位 span（图片不可读）', () => {
    const doc = buildExportDocument(intent(), () => '<span class="op-export-img-missing">[missing]</span>')
    expect(doc.html).toContain('<span class="op-export-img-missing">[missing]</span>')
    expect(doc.html).not.toContain('oncepad-export-img:')
  })
  it('多别名全部替换、零残留', () => {
    const body = `<div><img src="${alias1}"></div><img src="${alias2}"><span>${alias1}</span>`
    const twoImages = intent({
      bodyHtml: body,
      images: [
        { alias: alias1, mime: 'image/png', ext: 'png', bytes: new Uint8Array([1]) },
        { alias: alias2, mime: 'image/gif', ext: 'gif', bytes: new Uint8Array([2]) },
      ],
    })
    const doc = buildExportDocument(twoImages, dataUri)
    expect(doc.html).toContain('data:image/gif;base64,AAEC')
    expect(doc.html.match(/data:image\/png;base64,AAEC/g)?.length).toBe(2)
    expect(doc.html).not.toContain('oncepad-export-img:')
  })
  it('缺别名（html 有别名、清单缺项）→ 抛 ExportError(E_EXPORT_IMG_ALIAS)', () => {
    const ghost = makeAlias(NONCE, 7)
    const bad = intent({ bodyHtml: `<img src="${alias1}"><img src="${ghost}">` })
    expect(() => buildExportDocument(bad, dataUri)).toThrow(ExportError)
    try {
      buildExportDocument(bad, dataUri)
      expect.unreachable()
    } catch (err) {
      expect((err as ExportError).code).toBe('E_EXPORT_IMG_ALIAS')
    }
  })
  it('清单别名出现 0 次 → 抛 ExportError(E_EXPORT_IMG_ALIAS)', () => {
    const unused = intent({ images: [{ alias: alias2, mime: 'image/png', ext: 'png', bytes: new Uint8Array([1]) }] })
    expect(() => buildExportDocument(unused, dataUri)).toThrow(
      expect.objectContaining({ code: 'E_EXPORT_IMG_ALIAS' }),
    )
  })
})

// ---------------------------------------------------------------------------
// 零 <script> 与非法输入
// ---------------------------------------------------------------------------

describe('buildExportDocument 零脚本断言', () => {
  it('正常产物零 <script>（含经 resolveAlias 与变量值路径）', () => {
    const doc = buildExportDocument(intent(), dataUri)
    expect(doc.html).not.toMatch(/<\s*script/i)
    expect(doc.html.toLowerCase()).not.toContain('javascript:')
  })
  it('bodyHtml 混入 <script> → 抛 ExportError(E_EXPORT_BAD_REQUEST)', () => {
    const bad = intent({ bodyHtml: '<p>ok</p><script>alert(1)</script>' })
    expect(() => buildExportDocument(bad, dataUri)).toThrow(
      expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }),
    )
  })
  it('style.css / pageCss 混入 <script> → 抛 E_EXPORT_BAD_REQUEST', () => {
    const badCss = intent({ style: { ...intent().style, css: 'a{}<script>x</script>' } })
    expect(() => buildExportDocument(badCss, dataUri)).toThrow(
      expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }),
    )
    const badPage = intent({ style: { ...intent().style, pageCss: '@page{}<script>' } })
    expect(() => buildExportDocument(badPage, dataUri)).toThrow(
      expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }),
    )
  })
  it('转义后的 &lt;script 文本不误伤（合法内容）', () => {
    const safe = intent({ bodyHtml: `<p>talk about &lt;script&gt; tags</p><img src="${alias1}">` })
    expect(() => buildExportDocument(safe, dataUri)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// @page 仅 PDF（pageCss 非空才嵌入）
// ---------------------------------------------------------------------------

describe('buildExportDocument @page 规则', () => {
  it('pageCss 非空 → 嵌入第三块 <style>', () => {
    const pdf = intent({ style: { ...intent().style, pageCss: buildPrintPageCss(pdfOpts()) } })
    const doc = buildExportDocument(pdf, dataUri)
    expect(doc.html).toContain('@page { size: A4 portrait; margin: 18mm 16mm; }')
    expect(doc.html.match(/<style>/g)?.length).toBe(3)
  })
  it('pageCss 为空（HTML 形态）→ 无 @page', () => {
    const doc = buildExportDocument(intent(), dataUri)
    expect(doc.html).not.toContain('@page')
    expect(doc.html.match(/<style>/g)?.length).toBe(2)
  })
  it('随纸张 / 方向变化（Letter landscape）', () => {
    const pdf = intent({ style: { ...intent().style, pageCss: buildPrintPageCss(pdfOpts({ paper: 'Letter', landscape: true })) } })
    const doc = buildExportDocument(pdf, dataUri)
    expect(doc.html).toContain('size: Letter landscape')
    expect(doc.html).not.toContain('size: A4')
  })
})

// ---------------------------------------------------------------------------
// 变量值防御与字节计数
// ---------------------------------------------------------------------------

describe('buildExportDocument 变量值防御', () => {
  it('含花括号的非法值被丢弃（不逃逸 <style> 上下文）', () => {
    // 纯结构破坏（无 script）：该变量被丢弃，文档结构完好
    const structural = intent({
      style: { ...intent().style, cssVars: { '--ok': '#ffffff', '--bad': 'red}' } },
    })
    const doc = buildExportDocument(structural, dataUri)
    expect(doc.html).toContain('--ok:#ffffff;')
    expect(doc.html).not.toContain('--bad:')
  })
  it('</style><script> 注入（无花括号形态）→ 最终零脚本断言拦截 E_EXPORT_BAD_REQUEST', () => {
    // B-P2-1（终审 R2）：值形态白名单单点复用 theme-snapshot —— 无花括号的
    // 逃逸形态同样不匹配白名单，在入口即被丢弃（不再依赖最终断言兜底）。
    const hostile = intent({
      style: { ...intent().style, cssVars: { '--ok': '#ffffff', '--bad': "red;</style><script>alert(1)</script><style>" } },
    })
    const doc = buildExportDocument(hostile, dataUri)
    expect(doc.html).toContain('--ok:#ffffff;')
    expect(doc.html).not.toContain('--bad:')
    expect(doc.html).not.toContain('</style><script>')
  })
  it('白名单外的全部逃逸形态（含 </style><script>）逐值丢弃，输出零注入片段（B-P2-1）', () => {
    const hostile = intent({
      style: {
        ...intent().style,
        cssVars: {
          '--ok': '#ffffff',
          '--bad-escape': "red;</style><script>alert(1)</script><style>",
          '--bad-brace': 'url(x)}y{',
          '--bad-url': 'url(javascript:alert(2))',
        },
      },
    })
    const doc = buildExportDocument(hostile, dataUri)
    expect(doc.html).toContain('--ok:#ffffff;')
    expect(doc.html).not.toContain('--bad-escape:')
    expect(doc.html).not.toContain('--bad-brace:')
    expect(doc.html).not.toContain('--bad-url:')
    expect(doc.html).not.toContain('</style><script>')
    expect(doc.html).not.toContain('javascript:')
  })
  it('非 `--` 开头的键被丢弃', () => {
    const mixed = intent({ style: { ...intent().style, cssVars: { '--ok': '#fff', evil: '1' } } })
    const doc = buildExportDocument(mixed, dataUri)
    expect(doc.html).toContain('--ok:#fff;')
    expect(doc.html).not.toContain('evil:1')
  })
})

// ---------------------------------------------------------------------------
// style.css 原样保留（D1 防回归锁定：<style> 内 CSS 不得做 HTML 转义）
// ---------------------------------------------------------------------------

describe('buildExportDocument style.css 原样保留', () => {
  it("CSS 进入 <style> 不转义：单引号 format('woff2') / data URI / & 逐字存活", () => {
    const katexFace =
      "@font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,QUJD) format('woff2');font-weight:400}"
    const doc = buildExportDocument(intent({ style: { ...intent().style, css: katexFace } as ExportIntent['style'] }), dataUri)
    expect(doc.html).toContain(`<style>${katexFace}</style>`)
    // HTML 实体转义（escapeHtml 误用于 CSS 会把引号变实体 → src 描述符失效）
    expect(doc.html).not.toContain('&#39;')
    expect(doc.html).not.toContain('&quot;')
    // 根块仍是逐字内插（防止把 css 与 cssVars 的防御路径混淆）
    expect(doc.html).toContain("<style>:root{--export-bg:#ffffff;--export-text:#000000;}</style>")
  })
})

describe('字节计数', () => {
  it('bytes = UTF-8 编码长度（Buffer.byteLength 对齐）', () => {
    const doc = buildExportDocument(intent(), dataUri)
    expect(doc.bytes).toBe(Buffer.byteLength(doc.html, 'utf8'))
  })
  it('中文与 emoji 计入多字节（3 / 4 字节）', () => {
    const cjk = intent({ bodyHtml: `<p>中文😀<img src="${alias1}"></p>` })
    const doc = buildExportDocument(cjk, dataUri)
    expect(doc.bytes).toBe(Buffer.byteLength(doc.html, 'utf8'))
    expect(doc.bytes).toBeGreaterThan(doc.html.length) // 多字节文档 bytes > 字符数
  })
})
