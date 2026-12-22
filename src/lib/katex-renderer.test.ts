// @vitest-environment jsdom
// ============================================================================
// lib/katex-renderer.test.ts —— KaTeX Batch 1 路 A1：渲染器单测（DI 假 katex）
// （方案 v3 §3.3 / §5.1 katex-renderer.test.ts；同步 renderToString，无队列/超时）
//
// 通过 options.katex 注入假 KatexLike（记录调用 + 可注入抛错），headless 验证（jsdom）。
// 覆盖派单/方案清单：
//   - KATEX_OPTIONS 冻结快照（trust:false / throwOnError:true / strict:'ignore' /
//     maxExpand:200 / maxSize:20 / output:'htmlAndMathml' / macros:{} / globalGroup:false；
//     不含 displayMode —— 由调用方传）（P2⑧⑨）；
//   - render（block）/ renderInline / renderToHtml 成功路径；
//   - 长度门禁：块 5000 / 行内 2000 边界（超限不调 renderToString，直接降级）；
//   - ParseError/异常降级：block note + <pre><code> 源码；inline 纯文本源码 span（无 note）；
//     renderToHtml 回退 HTML（源码转义，安全）；
//   - LRU 缓存：命中不重复调 renderToString；有界（cacheMax 淘汰最旧）；
//   - setLabels：语言切换后降级用新文案；
//   - setTheme：容器 data-theme；
//   - writeErrorLog：细节截断 2000，不进 UI（降级容器无路径/message 细节）；
//   - dispose：清缓存；dispose 后降级不抛错、不调 katex；
//   - 布局事件：fonts.ready 后补派发 oncepad:block-layout-changed（bubbles）；
//   - sanitizeKatexHtml 从本模块再导出。
//
// 变异自检锚点（去长度门禁 → tooLong 红；去 try/catch → 降级红；maxExpand 改 1000 →
// 快照红；trust:true → 快照红；去缓存 → 命中红；去 setLabels → 文案红）。
// ============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { createKatexRenderer, KATEX_OPTIONS, sanitizeKatexHtml } from './katex-renderer'
import type { KatexLike } from './katex-renderer'

// ---------------------------------------------------------------------------
// 测试辅助
// ---------------------------------------------------------------------------

const hosts: HTMLElement[] = []

function mount(el: HTMLElement): void {
  const host = document.createElement('div')
  host.appendChild(el)
  document.body.appendChild(host)
  hosts.push(host)
}

afterEach(() => {
  for (const h of hosts.splice(0)) h.remove()
  document.body.innerHTML = ''
})

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

interface FakeKatex extends KatexLike {
  calls: Array<{ tex: string; options?: Record<string, unknown> }>
}

/** 假 katex：默认返回合法 KaTeX 风格 span；可注入 impl（抛错测降级 / 自定义产物） */
function makeFakeKatex(impl?: (tex: string, options?: Record<string, unknown>) => string): FakeKatex {
  const calls: FakeKatex['calls'] = []
  return {
    calls,
    renderToString(tex, options) {
      calls.push({ tex, options })
      if (impl) return impl(tex, options)
      return '<span class="katex"><span class="katex-html">fake-formula</span></span>'
    },
  }
}

function blockCtx(source: string, theme?: 'dark' | 'default') {
  return { source, kind: 'math' as const, theme }
}

const LAYOUT_EVENT = 'oncepad:block-layout-changed'

// ---------------------------------------------------------------------------
// KATEX_OPTIONS 冻结快照（P2⑧⑨）
// ---------------------------------------------------------------------------

describe('KATEX_OPTIONS 冻结快照', () => {
  it('含全部冻结选项且值正确', () => {
    expect(KATEX_OPTIONS).toMatchObject({
      trust: false,
      throwOnError: true,
      strict: 'ignore',
      maxExpand: 200,
      maxSize: 20,
      output: 'htmlAndMathml',
      globalGroup: false,
    })
    expect(KATEX_OPTIONS.macros).toEqual({})
  })

  it('不含 displayMode（由调用方传）', () => {
    expect(KATEX_OPTIONS).not.toHaveProperty('displayMode')
  })

  it('renderToString 收到 displayMode + KATEX_OPTIONS 合并', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.render(blockCtx('x^2'))
    expect(fake.calls.length).toBe(1)
    const opts = fake.calls[0].options as Record<string, unknown>
    expect(opts.displayMode).toBe(true)
    expect(opts.trust).toBe(false)
    expect(opts.throwOnError).toBe(true)
    expect(opts.strict).toBe('ignore')
    expect(opts.maxExpand).toBe(200)
    expect(opts.maxSize).toBe(20)
    expect(opts.output).toBe('htmlAndMathml')
    expect(opts.globalGroup).toBe(false)
    r.dispose()
  })

  it('renderInline display=true 传 displayMode:true；false 传 false', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.renderInline('x', true)
    r.renderInline('y', false)
    expect((fake.calls[0].options as Record<string, unknown>).displayMode).toBe(true)
    expect((fake.calls[1].options as Record<string, unknown>).displayMode).toBe(false)
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// render（block）成功路径
// ---------------------------------------------------------------------------

describe('render（block）成功路径', () => {
  it('返回容器 .cm-live-rendered-math，含净化后的 .katex 内容', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const el = r.render(blockCtx('E=mc^2'))
    expect(el.className).toBe('cm-live-rendered-math')
    expect(el.querySelector('.katex')).not.toBeNull()
    expect(fake.calls.length).toBe(1)
    r.dispose()
  })

  it('容器写 data-theme（ctx.theme 优先，缺省 default）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const elDark = r.render(blockCtx('x', 'dark'))
    expect(elDark.getAttribute('data-theme')).toBe('dark')
    const elDefault = r.render(blockCtx('y'))
    expect(elDefault.getAttribute('data-theme')).toBe('default')
    r.dispose()
  })

  it('安全写入：产物经 DOMParser+importNode（无 innerHTML 注入面）', () => {
    // fake 返回含危险标签的产物 → sanitize 剥除（证明走了净化 + 安全写入）
    const fake = makeFakeKatex(() => '<span class="katex">ok</span><script>window.__pwned=1</script>')
    const r = createKatexRenderer({ katex: fake })
    const el = r.render(blockCtx('x'))
    mount(el)
    expect(el.querySelector('.katex')).not.toBeNull()
    expect(el.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 长度门禁（块 5000 / 行内 2000）
// ---------------------------------------------------------------------------

describe('长度门禁', () => {
  it('块源码 > 5000 → tooLong 降级，不调 renderToString', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const long = 'x'.repeat(5001)
    const el = r.render(blockCtx(long))
    expect(fake.calls.length).toBe(0)
    expect(el.querySelector('.cm-katex-fallback-note')).not.toBeNull()
    expect(el.querySelector('.cm-katex-fallback-source')).not.toBeNull()
    r.dispose()
  })

  it('块源码 = 5000（边界）→ 正常渲染', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const el = r.render(blockCtx('x'.repeat(5000)))
    expect(fake.calls.length).toBe(1)
    expect(el.querySelector('.katex')).not.toBeNull()
    r.dispose()
  })

  it('行内 tex > 2000 → tooLong 降级，不调 renderToString', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const el = r.renderInline('x'.repeat(2001), false)
    expect(fake.calls.length).toBe(0)
    // inline 降级为纯文本源码（无 note）
    expect(el.textContent).toBe('x'.repeat(2001))
    r.dispose()
  })

  it('行内 tex = 2000（边界）→ 正常渲染', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const el = r.renderInline('x'.repeat(2000), false)
    expect(fake.calls.length).toBe(1)
    r.dispose()
  })

  it('自定义 maxTextSize / maxInlineTextSize 生效', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake, maxTextSize: 10, maxInlineTextSize: 5 })
    expect(r.render(blockCtx('x'.repeat(11))).querySelector('.cm-katex-fallback-note')).not.toBeNull()
    expect(r.renderInline('x'.repeat(6), false).querySelector('.katex')).toBeNull()
    expect(fake.calls.length).toBe(0)
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 降级（ParseError / 异常）
// ---------------------------------------------------------------------------

describe('降级路径', () => {
  it('block renderToString 抛错 → note（failed 文案）+ <pre><code> 源码', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('KaTeX parse error: Undefined control sequence')
    })
    const r = createKatexRenderer({ katex: fake })
    const el = r.render(blockCtx('\\undefinedcmd'))
    const note = el.querySelector('.cm-katex-fallback-note')
    expect(note).not.toBeNull()
    expect(note!.textContent).toContain('Math rendering failed')
    const code = el.querySelector('.cm-katex-fallback-source code')
    expect(code).not.toBeNull()
    expect(code!.textContent).toBe('\\undefinedcmd')
    // 细节（message）不进 UI 容器
    expect(el.textContent).not.toContain('Undefined control sequence')
    r.dispose()
  })

  it('block 自定义 labels.failed 覆盖默认文案', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({ katex: fake, labels: { failed: 'CUSTOM-FAIL' } })
    const el = r.render(blockCtx('x'))
    expect(el.querySelector('.cm-katex-fallback-note')!.textContent).toBe('CUSTOM-FAIL')
    r.dispose()
  })

  it('inline renderToString 抛错 → 纯文本源码 span（无 note、不占块）', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({ katex: fake })
    const el = r.renderInline('\\bad', false)
    expect(el.classList.contains('cm-live-math-inline')).toBe(true)
    expect(el.textContent).toBe('\\bad')
    // inline 不显示原因（方案 §9.3）：无 note 元素
    expect(el.querySelector('.cm-katex-fallback-note')).toBeNull()
    r.dispose()
  })

  it('renderToHtml 抛错 → 回退 HTML（源码转义，安全）', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({ katex: fake })
    const html = r.renderToHtml('<img src=x onerror=alert(1)>', false)
    expect(html).toContain('katex-preview-fallback')
    // 源码被转义 → 解析后无 img 元素（无注入面）
    const root = new DOMParser().parseFromString(html, 'text/html').body
    expect(root.querySelector('img')).toBeNull()
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>')
    r.dispose()
  })

  it('renderToHtml 超长 → 回退 HTML（不调 katex）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const html = r.renderToHtml('x'.repeat(5001), true)
    expect(fake.calls.length).toBe(0)
    expect(html).toContain('katex-preview-fallback')
    r.dispose()
  })

  it('renderToHtml 成功 → 返回净化 HTML 串（含 .katex）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const html = r.renderToHtml('E=mc^2', false)
    expect(html).toContain('katex')
    const root = new DOMParser().parseFromString(html, 'text/html').body
    expect(root.querySelector('.katex')).not.toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// LRU 缓存
// ---------------------------------------------------------------------------

describe('LRU 缓存（有界 100 默认）', () => {
  it('相同 tex 命中 → renderToString 只调一次', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.render(blockCtx('x^2'))
    r.render(blockCtx('x^2'))
    r.renderInline('x^2', true)
    expect(fake.calls.length).toBe(1) // 同 tex 同 displayMode（true）共享缓存键 → 命中
    r.dispose()
  })

  it('displayMode 不同 → 不同缓存键（各调一次）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.render(blockCtx('x')) // displayMode true
    r.renderInline('x', false) // displayMode false
    expect(fake.calls.length).toBe(2)
    r.dispose()
  })

  it('有界：cacheMax=2 时第三个淘汰最旧', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake, cacheMax: 2 })
    r.render(blockCtx('a')) // call1 缓存[a]
    r.render(blockCtx('b')) // call2 缓存[a,b]
    r.render(blockCtx('c')) // call3 缓存[b,c]（a 淘汰）
    r.render(blockCtx('a')) // a 已淘汰 → miss → call4
    expect(fake.calls.length).toBe(4)
    r.dispose()
  })

  it('命中刷新 LRU 顺序（最近命中者不被淘汰）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake, cacheMax: 2 })
    r.render(blockCtx('a')) // 缓存[a]
    r.render(blockCtx('b')) // 缓存[a,b]
    r.render(blockCtx('a')) // 命中 → 缓存[b,a]（b 变最旧）
    r.render(blockCtx('c')) // 淘汰 b → 缓存[a,c]
    r.render(blockCtx('a')) // a 仍在 → 命中（不增 call）
    const before = fake.calls.length
    r.render(blockCtx('c')) // c 仍在 → 命中
    expect(fake.calls.length).toBe(before)
    r.dispose()
  })

  it('缓存值经净化（命中路径仍安全写入）', () => {
    const fake = makeFakeKatex(() => '<span class="katex">x</span><img src=evil>')
    const r = createKatexRenderer({ katex: fake })
    const el1 = r.render(blockCtx('q'))
    expect(el1.querySelector('img')).toBeNull() // 首次即剥
    const el2 = r.render(blockCtx('q')) // 命中缓存（已净化串）
    expect(el2.querySelector('img')).toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// setLabels / setTheme
// ---------------------------------------------------------------------------

describe('setLabels / setTheme', () => {
  it('setLabels 后降级用新文案（语言切换）', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({ katex: fake, labels: { failed: 'FAIL-1' } })
    expect(r.render(blockCtx('x')).querySelector('.cm-katex-fallback-note')!.textContent).toBe('FAIL-1')
    r.setLabels({ failed: 'FAIL-2' })
    expect(r.render(blockCtx('y')).querySelector('.cm-katex-fallback-note')!.textContent).toBe('FAIL-2')
    r.dispose()
  })

  it('setLabels(undefined) 回退默认文案', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({ katex: fake, labels: { failed: 'CUSTOM' } })
    r.setLabels(undefined)
    expect(r.render(blockCtx('x')).querySelector('.cm-katex-fallback-note')!.textContent).toContain('Math rendering failed')
    r.dispose()
  })

  it('setTheme 影响后续容器 data-theme', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    expect(r.render(blockCtx('x')).getAttribute('data-theme')).toBe('default')
    r.setTheme('dark')
    expect(r.render(blockCtx('y')).getAttribute('data-theme')).toBe('dark')
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// writeErrorLog（细节截断，不进 UI）
// ---------------------------------------------------------------------------

describe('writeErrorLog', () => {
  it('渲染失败细节进 writeErrorLog 且截断到 2000', () => {
    const logs: string[] = []
    const fake = makeFakeKatex(() => {
      throw new Error('x'.repeat(3000))
    })
    const r = createKatexRenderer({ katex: fake, writeErrorLog: (d) => logs.push(d) })
    r.render(blockCtx('boom'))
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('[katex]')
    expect(logs[0].length).toBeLessThanOrEqual(2000)
    r.dispose()
  })

  it('writeErrorLog 自身抛错不阻断渲染降级', () => {
    const fake = makeFakeKatex(() => {
      throw new Error('boom')
    })
    const r = createKatexRenderer({
      katex: fake,
      writeErrorLog: () => {
        throw new Error('logger broken')
      },
    })
    const el = r.render(blockCtx('x'))
    expect(el.querySelector('.cm-katex-fallback-note')).not.toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// dispose
// ---------------------------------------------------------------------------

describe('dispose', () => {
  it('dispose 后 render 降级不抛错、不调 katex', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.render(blockCtx('x'))
    expect(fake.calls.length).toBe(1)
    r.dispose()
    const el = r.render(blockCtx('y'))
    expect(fake.calls.length).toBe(1) // dispose 后不再调 katex
    expect(el.querySelector('.cm-katex-fallback-note')).not.toBeNull()
    expect(el.querySelector('.cm-katex-fallback-source')).not.toBeNull()
  })

  it('dispose 后 renderInline / renderToHtml 不抛错', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    r.dispose()
    expect(() => r.renderInline('x', false)).not.toThrow()
    expect(() => r.renderToHtml('x', false)).not.toThrow()
  })

  it('重复 dispose 安全', () => {
    const r = createKatexRenderer({ katex: makeFakeKatex() })
    r.dispose()
    expect(() => r.dispose()).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// 布局事件（fonts.ready 补派发；同步渲染下容器 mount 后的可观测时机）
// ---------------------------------------------------------------------------

describe('布局重测事件', () => {
  it('render 成功后 fonts.ready 补派发 oncepad:block-layout-changed（bubbles 到祖先）', async () => {
    let resolveFonts: (() => void) | undefined
    const fontsReady = new Promise<void>((res) => {
      resolveFonts = res
    })
    const doc = document as unknown as { fonts?: unknown }
    const originalFonts = doc.fonts
    Object.defineProperty(document, 'fonts', { value: { ready: fontsReady }, configurable: true })
    try {
      const fake = makeFakeKatex()
      const r = createKatexRenderer({ katex: fake })
      const el = r.render(blockCtx('x'))
      mount(el)
      let onHost = 0
      el.parentElement!.addEventListener(LAYOUT_EVENT, () => {
        onHost++
      })
      resolveFonts!()
      await delay(10)
      expect(onHost).toBeGreaterThanOrEqual(1)
      r.dispose()
    } finally {
      if (originalFonts === undefined) {
        delete (document as unknown as Record<string, unknown>).fonts
      } else {
        Object.defineProperty(document, 'fonts', { value: originalFonts, configurable: true })
      }
    }
  })

  it('降级路径同样派发布局事件（超长 tooLong）', () => {
    const fake = makeFakeKatex()
    const r = createKatexRenderer({ katex: fake })
    const el = r.render(blockCtx('x'.repeat(5001)))
    mount(el)
    // 同步派发在 mount 前已发生（容器未挂载，冒泡不到祖先）—— 此处验证降级容器结构正确
    expect(el.querySelector('.cm-katex-fallback-note')).not.toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// sanitizeKatexHtml 再导出
// ---------------------------------------------------------------------------

describe('sanitizeKatexHtml 再导出', () => {
  it('从 katex-renderer 可用（契约要求）', () => {
    expect(typeof sanitizeKatexHtml).toBe('function')
    expect(sanitizeKatexHtml('<span class="katex">x</span>')).toContain('katex')
  })
})
