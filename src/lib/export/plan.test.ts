// @vitest-environment jsdom
// ============================================================================
// lib/export/plan.test.ts -- buildExportPlan orchestration contract
// (plan v1 section 11.1 plan row + v1.1 supplements A-P1-1 / A-P1-4)
//
// All external capabilities are mocked through PlanDeps; the pipeline runs on
// jsdom DOMParser. Locked behaviors:
//   - no packs -> exactly one baseline requestSyntax call, no retry sleeps;
//   - packs + syntax result -> syntax html adopted, notices mapped (4.3 table);
//   - fallback WITH notices -> html adopted + render-fallback, no retry;
//   - fallback + empty notices + packs -> sleep(250) retries up to 8 times;
//     Nth success adopts the syntax result; exhaustion keeps baseline html +
//     render-fallback; abort during the wait throws ExportCancelledError;
//   - superseded + empty notices retries like an in-flight conflict;
//   - data-source-line / data-math-idx stripped; script / on* / javascript:
//     stripped with a render-fallback hygiene notice; surviving script throws;
//   - image dispatch: data: kept, oncepad-img: fetched -> alias + ExportImage,
//     fetch failure -> op-export-img-missing placeholder + img-unreadable,
//     http(s) kept for HTML / dropped for PDF (+ remote-img-dropped);
//   - image cap: MAX_EXPORT_IMAGES kept as aliases, overflow placeholder +
//     img-capped;
//   - stats match reality; abort before/whenever -> no intent;
//   - mermaid theme mapping (print -> default, theme -> mermaidThemeFor);
//   - katex css appended only when the body rendered katex; renderToHtml
//     missing -> math omitted + katex-unavailable.
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildExportPlan, ExportCancelledError } from './plan'
import type { PlanDeps, PlanSyntaxResult, KatexCapability } from './plan'
import { MAX_EXPORT_IMAGES, MAX_EXPORT_DIAGRAMS } from '../../core/export/limits'
import { mermaidThemeFor } from '../../core/theme/schemes'
import { renderMarkdown } from '../../core/markdown/index'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NONCE = '0123456789abcdef'

function syntaxResult(html: string, notices: PlanSyntaxResult['notices'] = []): PlanSyntaxResult {
  return { html, status: 'syntax', notices, superseded: false }
}

function fallbackResult(html: string, notices: PlanSyntaxResult['notices'] = [], superseded = false): PlanSyntaxResult {
  return { html, status: 'fallback', notices, superseded }
}

interface DepsHarness {
  deps: PlanDeps
  requestSyntax: ReturnType<typeof vi.fn>
  hasEnabledPacks: ReturnType<typeof vi.fn>
  sleep: ReturnType<typeof vi.fn>
  fetchImage: ReturnType<typeof vi.fn>
  renderDiagrams: ReturnType<typeof vi.fn>
  buildExportStyles: ReturnType<typeof vi.fn>
  loadKatex: ReturnType<typeof vi.fn>
  randomNonce: ReturnType<typeof vi.fn>
}

function makeDeps(overrides: {
  requestSyntax?: PlanDeps['requestSyntax']
  hasEnabledPacks?: () => boolean
  fetchImage?: PlanDeps['fetchImage']
  renderDiagrams?: PlanDeps['renderDiagrams']
  loadKatex?: PlanDeps['loadKatex']
} = {}): DepsHarness {
  const harness: DepsHarness = {
    deps: {} as PlanDeps,
    requestSyntax: vi.fn(overrides.requestSyntax ?? (async () => syntaxResult('<p>baseline</p>'))),
    hasEnabledPacks: vi.fn(overrides.hasEnabledPacks ?? ((): boolean => false)),
    sleep: vi.fn(async () => undefined),
    fetchImage: vi.fn(overrides.fetchImage ?? (async () => null)),
    renderDiagrams: vi.fn(
      overrides.renderDiagrams ??
        (async (input: { bodyHtml: string }) => ({
          bodyHtml: input.bodyHtml,
          stats: { diagrams: 0, diagramsDegraded: 0, capped: 0 },
          notices: [],
          cancelled: false,
        })),
    ),
    buildExportStyles: vi.fn((input: Parameters<PlanDeps['buildExportStyles']>[0]) => ({
      cssVars: { '--export-bg': '#ffffff' },
      css: `base-css${input.assets.katexCss ?? ''}`,
      pageCss: input.pdf ? '@page { size: A4 portrait; }' : '',
    })),
    loadKatex: vi.fn(
      overrides.loadKatex ?? (async (): Promise<KatexCapability> => ({ renderToHtml: null, css: null, cssOk: false })),
    ),
    randomNonce: vi.fn((): string => NONCE),
    // deps.now is part of the contract surface; not exercised by the plan yet.
  }
  harness.deps = {
    requestSyntax: harness.requestSyntax as unknown as PlanDeps['requestSyntax'],
    hasEnabledPacks: harness.hasEnabledPacks as unknown as PlanDeps['hasEnabledPacks'],
    sleep: harness.sleep as unknown as PlanDeps['sleep'],
    fetchImage: harness.fetchImage as unknown as PlanDeps['fetchImage'],
    renderDiagrams: harness.renderDiagrams as unknown as PlanDeps['renderDiagrams'],
    buildExportStyles: harness.buildExportStyles as unknown as PlanDeps['buildExportStyles'],
    loadKatex: harness.loadKatex as unknown as PlanDeps['loadKatex'],
    randomNonce: harness.randomNonce as unknown as PlanDeps['randomNonce'],
    now: (): number => 0,
    effectiveMime: (image) => `mime:${image.mime}|ext:${image.ext}`,
  }
  return harness
}

const baseOpts = {
  targetKind: 'html-single' as const,
  style: { mode: 'theme' as const, schemeId: 'default' as const, themeMode: 'night' as const },
  title: 'note',
  lang: 'zh-CN',
}

// ---------------------------------------------------------------------------
// Body pipeline
// ---------------------------------------------------------------------------

describe('body pipeline', () => {
  it('no packs: single baseline call, zero retry sleeps, notices empty', async () => {
    const h = makeDeps({ hasEnabledPacks: () => false })
    const intent = await buildExportPlan('# t', h.deps, baseOpts)
    expect(intent.bodyHtml).toBe('<p>baseline</p>')
    expect(h.requestSyntax).toHaveBeenCalledTimes(1)
    expect(h.sleep).not.toHaveBeenCalled()
    expect(intent.notices).toEqual([])
  })

  it('packs enabled: syntax html adopted and notices mapped per section 4.3', async () => {
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () =>
        syntaxResult('<p class="op-container">packed</p>', [
          { kind: 'rule-fused', pkgId: 'p1', ruleId: 'r1', reason: 'timeout' },
          { kind: 'rule-worker-error', pkgId: 'p2', ruleId: 'r2', reason: 'worker-error' },
          { kind: 'worker-unavailable' },
          { kind: 'budget-exhausted', reason: 'budget-matches' },
          { kind: 'doc-too-large' },
          { kind: 'render-fallback' },
        ]),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).toContain('op-container')
    expect(h.sleep).not.toHaveBeenCalled()
    const byKind = (k: string) => intent.notices.filter((n) => n.kind === k)
    expect(byKind('syntax-rule-degraded').length).toBe(2)
    expect(byKind('syntax-rule-degraded')[0]).toMatchObject({ pkgId: 'p1', ruleId: 'r1', reason: 'timeout', count: 1 })
    expect(byKind('syntax-rule-degraded')[1]).toMatchObject({ pkgId: 'p2', ruleId: 'r2', reason: 'worker-error' })
    expect(byKind('render-fallback').length).toBe(1)
    expect(byKind('render-fallback')[0].count).toBe(2) // worker-unavailable + render-fallback merged
    expect(byKind('syntax-budget')[0]).toMatchObject({ reason: 'budget-matches' })
    expect(byKind('large-document').length).toBe(1)
  })

  it('fallback with notices: html adopted + no retry', async () => {
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () => fallbackResult('<p>fb</p>', [{ kind: 'worker-unavailable' }]),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).toBe('<p>fb</p>')
    expect(h.requestSyntax).toHaveBeenCalledTimes(1)
    expect(h.sleep).not.toHaveBeenCalled()
    expect(intent.notices).toEqual([{ kind: 'render-fallback', count: 1 }])
  })

  it('fallback + empty notices + packs: retries, Nth success adopts syntax result', async () => {
    let calls = 0
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () => {
        calls++
        return calls < 3 ? fallbackResult('<p>fb</p>') : syntaxResult('<p>packed-ok</p>')
      },
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(calls).toBe(3)
    expect(h.sleep).toHaveBeenCalledTimes(2)
    expect(h.sleep.mock.calls[0][0]).toBe(250)
    expect(intent.bodyHtml).toBe('<p>packed-ok</p>')
    expect(intent.notices).toEqual([])
  })

  it('fallback + empty notices + packs: exhaustion keeps baseline + render-fallback', async () => {
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () => fallbackResult('<p>fb</p>'),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(h.requestSyntax).toHaveBeenCalledTimes(9) // 1 initial + 8 retries
    expect(h.sleep).toHaveBeenCalledTimes(8)
    expect(intent.bodyHtml).toBe('<p>fb</p>')
    expect(intent.notices).toEqual([{ kind: 'render-fallback', count: 1 }])
  })

  it('fallback + empty notices without packs: no retry at all', async () => {
    const h = makeDeps({
      hasEnabledPacks: () => false,
      requestSyntax: async () => fallbackResult('<p>fb</p>'),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(h.requestSyntax).toHaveBeenCalledTimes(1)
    expect(h.sleep).not.toHaveBeenCalled()
    expect(intent.notices).toEqual([]) // no packs -> baseline is the intended path
    expect(intent.bodyHtml).toBe('<p>fb</p>')
  })

  it('superseded + empty notices + packs: treated as an in-flight conflict and retried', async () => {
    let calls = 0
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () => {
        calls++
        return calls === 1
          ? { html: '', status: 'fallback' as const, notices: [], superseded: true }
          : syntaxResult('<p>ok</p>')
      },
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(calls).toBe(2)
    expect(intent.bodyHtml).toBe('<p>ok</p>')
  })

  it('abort during the retry wait throws ExportCancelledError (no intent)', async () => {
    const controller = new AbortController()
    const h = makeDeps({
      hasEnabledPacks: () => true,
      requestSyntax: async () => fallbackResult('<p>fb</p>'),
    })
    h.sleep.mockImplementation(async () => {
      controller.abort()
    })
    await expect(
      buildExportPlan('t', h.deps, { ...baseOpts, signal: controller.signal }),
    ).rejects.toThrow(ExportCancelledError)
    expect(h.buildExportStyles).not.toHaveBeenCalled()
  })

  it('renderOpts: breaks/imageContext/math forwarded, math omitted when katex unavailable', async () => {
    const mathText = '$$E=mc^2$$'
    const imageContext = { docPath: 'C:/docs/a.md', noteId: null }
    const h = makeDeps({ hasEnabledPacks: () => false })
    await buildExportPlan(mathText, h.deps, { ...baseOpts, imageContext, breaks: false })
    const call = h.requestSyntax.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(call[0]).toBe(mathText)
    expect(call[1].breaks).toBe(false)
    expect(call[1].imageContext).toEqual(imageContext)
    // loadKatex default mock has renderToHtml null -> math omitted + notice.
    expect(call[1].math).toBeUndefined()
    expect(h.loadKatex).toHaveBeenCalledTimes(1)
    expect(h.loadKatex.mock.calls.length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Strip and hygiene
// ---------------------------------------------------------------------------

describe('strip and hygiene', () => {
  it('data-source-line and data-math-idx are stripped', async () => {
    const h = makeDeps({
      requestSyntax: async () =>
        syntaxResult('<p data-source-line="1">a</p><span class="katex" data-math-idx="0">x</span>'),
      loadKatex: async () => ({ renderToHtml: null, css: null, cssOk: false }),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).not.toContain('data-source-line')
    expect(intent.bodyHtml).not.toContain('data-math-idx')
    expect(intent.bodyHtml).toContain('class="katex"')
  })

  it('script / event attributes / javascript: / data:text/html stripped with hygiene notice', async () => {
    const dirty =
      '<p onclick="x()">a</p><script>alert(1)</script><a href="javascript:alert(2)">l</a>' +
      '<a href="data:text/html;base64,AA">d</a>'
    const h = makeDeps({ requestSyntax: async () => syntaxResult(dirty) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).not.toContain('<script')
    expect(intent.bodyHtml).not.toContain('onclick')
    expect(intent.bodyHtml).not.toContain('javascript:')
    expect(intent.bodyHtml).not.toContain('data:text/html')
    const fallbackNotice = intent.notices.find((n) => n.kind === 'render-fallback')
    expect(fallbackNotice?.count).toBe(4) // 1 script + onclick + javascript: + data:text/html
  })

  it('tab/newline-obfuscated javascript: and data:text/html values are stripped too (B-P2-2)', async () => {
    const dirty =
      '<a href="jav\tascript:alert(3)">t1</a>' +
      '<a href="java\nscript:alert(4)">t2</a>' +
      '<a href=" data:\ttext/html;base64,AA">t3</a>'
    const h = makeDeps({ requestSyntax: async () => syntaxResult(dirty) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).not.toContain('jav\tascript:')
    expect(intent.bodyHtml).not.toContain('java\nscript:')
    expect(intent.bodyHtml).not.toContain('data:\ttext/html')
    expect(intent.bodyHtml).not.toContain('href')
    const fallbackNotice = intent.notices.find((n) => n.kind === 'render-fallback')
    expect(fallbackNotice?.count).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// Image dispatch
// ---------------------------------------------------------------------------

describe('image dispatch', () => {
  const OK_FETCH: PlanDeps['fetchImage'] = async (src) =>
    src.includes('bad') ? null : { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }

  it('data: image passes through untouched', async () => {
    const html = '<img src="data:image/png;base64,AAA" alt="inline">'
    const h = makeDeps({ requestSyntax: async () => syntaxResult(html) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).toContain('data:image/png;base64,AAA')
    expect(intent.images).toEqual([])
    expect(intent.stats.images).toBe(1)
    expect(intent.notices).toEqual([])
  })

  it('oncepad-img: fetched -> alias src + ExportImage with effective mime', async () => {
    const html = '<img src="oncepad-img://doc/C:/pics/foo.png" alt="p">'
    const h = makeDeps({ fetchImage: OK_FETCH, requestSyntax: async () => syntaxResult(html) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.images.length).toBe(1)
    expect(intent.images[0].alias).toBe(`oncepad-export-img://${NONCE}/1`)
    expect(intent.images[0].bytes).toEqual(new Uint8Array([1, 2, 3]))
    expect(intent.images[0].ext).toBe('png')
    expect(intent.images[0].mime).toBe('mime:image/png|ext:png')
    expect(intent.bodyHtml).toContain(intent.images[0].alias)
    expect(intent.bodyHtml).not.toContain('oncepad-img://')
    expect(intent.notices).toEqual([])
  })

  it('fetch failure -> op-export-img-missing placeholder with alt text', async () => {
    const html = '<img src="oncepad-img://doc/x/bad.png" alt="photo"><img src="oncepad-img://doc/y/bad2.png" alt="">'
    const h = makeDeps({ fetchImage: OK_FETCH, requestSyntax: async () => syntaxResult(html) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.images).toEqual([])
    expect(intent.bodyHtml).toContain('<span class="op-export-img-missing">photo</span>')
    expect(intent.bodyHtml).toContain('<span class="op-export-img-missing"></span>')
    expect(intent.bodyHtml).not.toContain('<img')
    expect(intent.notices).toEqual([{ kind: 'img-unreadable', count: 2 }])
  })

  it('http(s) images: kept for HTML targets, dropped for PDF', async () => {
    const html = '<img src="https://example.com/a.png" alt="r">'
    const htmlTarget = makeDeps({ requestSyntax: async () => syntaxResult(html) })
    const intentHtml = await buildExportPlan('t', htmlTarget.deps, baseOpts)
    expect(intentHtml.bodyHtml).toContain('https://example.com/a.png')
    expect(intentHtml.notices).toEqual([])

    const pdfTarget = makeDeps({ requestSyntax: async () => syntaxResult(html) })
    const intentPdf = await buildExportPlan('t', pdfTarget.deps, {
      ...baseOpts,
      targetKind: 'pdf',
      pdf: { paper: 'A4', landscape: false, headerFooter: true, outline: true },
    })
    expect(intentPdf.bodyHtml).toContain('op-export-img-missing')
    expect(intentPdf.bodyHtml).toContain('r')
    expect(intentPdf.notices).toEqual([{ kind: 'remote-img-dropped', count: 1 }])
  })

  it('other schemes (blob:) are placeholders with img-unreadable', async () => {
    const h = makeDeps({ requestSyntax: async () => syntaxResult('<img src="blob:xyz" alt="">') })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.bodyHtml).toContain('op-export-img-missing')
    expect(intent.notices).toEqual([{ kind: 'img-unreadable', count: 1 }])
  })

  it('images beyond MAX_EXPORT_IMAGES become placeholders with img-capped', async () => {
    const imgs = Array.from({ length: MAX_EXPORT_IMAGES + 1 }, (_, i) => `<img src="oncepad-img://doc/n${i}.png" alt="">`).join('')
    const h = makeDeps({ fetchImage: OK_FETCH, requestSyntax: async () => syntaxResult(imgs) })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.images.length).toBe(MAX_EXPORT_IMAGES)
    expect((intent.bodyHtml.match(/op-export-img-missing/g) ?? []).length).toBe(1)
    expect(intent.notices).toEqual([{ kind: 'img-capped', count: 1 }])
    expect(h.fetchImage).toHaveBeenCalledTimes(MAX_EXPORT_IMAGES)
  })
})

// ---------------------------------------------------------------------------
// Mermaid, styles, stats, cancellation
// ---------------------------------------------------------------------------

describe('mermaid wiring', () => {
  it('print style forces the default mermaid theme; theme mode uses mermaidThemeFor', async () => {
    const printDeps = makeDeps({ hasEnabledPacks: () => false })
    await buildExportPlan('t', printDeps.deps, { ...baseOpts, style: { mode: 'print' } })
    expect((printDeps.renderDiagrams.mock.calls[0][0] as { theme: string }).theme).toBe('default')
    expect((printDeps.renderDiagrams.mock.calls[0][0] as { maxDiagrams: number }).maxDiagrams).toBe(MAX_EXPORT_DIAGRAMS)

    const themeDeps = makeDeps({ hasEnabledPacks: () => false })
    await buildExportPlan('t', themeDeps.deps, baseOpts)
    expect((themeDeps.renderDiagrams.mock.calls[0][0] as { theme: string }).theme).toBe(
      mermaidThemeFor('default'),
    )
  })

  it('cancelled batch re-raised as ExportCancelledError', async () => {
    const controller = new AbortController()
    const h = makeDeps({
      renderDiagrams: async () => ({
        bodyHtml: '<p>x</p>',
        stats: { diagrams: 0, diagramsDegraded: 0, capped: 0 },
        notices: [],
        cancelled: true,
      }),
    })
    await expect(
      buildExportPlan('t', h.deps, { ...baseOpts, signal: controller.signal }),
    ).rejects.toThrow(ExportCancelledError)
  })
})

describe('styles and stats', () => {
  it('katex css appended only when the body rendered katex; stats.katex tracks it', async () => {
    const katexHtml = '<span class="katex">E=mc^2</span>'
    const withKatex = makeDeps({
      requestSyntax: async () => syntaxResult(katexHtml),
      loadKatex: async () => ({ renderToHtml: null, css: 'KATEX_CSS', cssOk: true }),
    })
    const intent = await buildExportPlan('plain', withKatex.deps, baseOpts)
    expect(intent.style.css).toContain('KATEX_CSS')
    expect(intent.stats.katex).toBe(true)
    expect(withKatex.loadKatex).toHaveBeenCalledTimes(1)

    const withoutKatex = makeDeps({ requestSyntax: async () => syntaxResult('<p>plain</p>') })
    const plain = await buildExportPlan('plain', withoutKatex.deps, baseOpts)
    expect(plain.style.css).not.toContain('KATEX_CSS')
    expect(plain.stats.katex).toBe(false)
    expect(withoutKatex.loadKatex).not.toHaveBeenCalled()
  })

  it('katex css unavailable (null) -> notice, css stays base', async () => {
    const h = makeDeps({
      requestSyntax: async () => syntaxResult('<span class="katex">x</span>'),
      loadKatex: async () => ({ renderToHtml: null, css: null, cssOk: false }),
    })
    const intent = await buildExportPlan('t', h.deps, baseOpts)
    expect(intent.style.css).not.toContain('KATEX_CSS')
    expect(intent.stats.katex).toBe(false)
    expect(intent.notices).toEqual([{ kind: 'katex-unavailable', count: 1 }])
  })

  it('style mode and pdf options reach buildExportStyles; pageCss only via pdf', async () => {
    const h = makeDeps()
    const pdfOpts = { paper: 'Letter' as const, landscape: true, headerFooter: false, outline: true }
    await buildExportPlan('t', h.deps, { ...baseOpts, targetKind: 'pdf', pdf: pdfOpts })
    const input = h.buildExportStyles.mock.calls[0][0] as { styleMode: string; pdf?: unknown }
    expect(input.styleMode).toBe('theme')
    expect(input.pdf).toEqual(pdfOpts)

    const htmlDeps = makeDeps()
    await buildExportPlan('t', htmlDeps.deps, baseOpts)
    expect((htmlDeps.buildExportStyles.mock.calls[0][0] as { pdf?: unknown }).pdf).toBeUndefined()
  })

  it('stats reflect the real pipeline (chars/images/diagrams/mathTokens)', async () => {
    const text = '$$a+b$$\n\n![i](oncepad-img://doc/n.png)'
    const h = makeDeps({
      requestSyntax: async (source) => syntaxResult(renderMarkdown(source)),
      fetchImage: OK_FETCHSTYLE,
      renderDiagrams: async (input) => ({
        bodyHtml: input.bodyHtml,
        stats: { diagrams: 2, diagramsDegraded: 1, capped: 0 },
        notices: [],
        cancelled: false,
      }),
    })
    const intent = await buildExportPlan(text, h.deps, baseOpts)
    expect(intent.stats.chars).toBe(text.length)
    expect(intent.stats.images).toBe(1)
    expect(intent.stats.diagrams).toBe(2)
    expect(intent.stats.diagramsDegraded).toBe(1)
    expect(intent.stats.mathTokens).toBeGreaterThan(0)
    expect(intent.schemaVersion).toBe(1)
    expect(intent.title).toBe('note')
    expect(intent.lang).toBe('zh-CN')
    expect(intent.style.mode).toBe('theme')
  })

  it('abort before start throws ExportCancelledError without touching deps', async () => {
    const controller = new AbortController()
    controller.abort()
    const h = makeDeps({ hasEnabledPacks: () => true })
    await expect(
      buildExportPlan('t', h.deps, { ...baseOpts, signal: controller.signal }),
    ).rejects.toThrow(ExportCancelledError)
    expect(h.requestSyntax).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// createPlanDeps production assembly (mermaid labels passthrough)
// ---------------------------------------------------------------------------

// createPlanDeps lazy-imports these modules; replaced wholesale so the test
// never loads the real coordinator / batch / renderer / css pipelines.
vi.mock('../../core/syntax/preview-coordinator', () => ({
  createPreviewCoordinator: vi.fn(() => ({
    request: async () => ({ html: '<p>coord</p>', status: 'syntax', notices: [], superseded: false }),
    cancel: () => undefined,
  })),
  hasEnabledPacks: vi.fn(() => false),
}))
vi.mock('./mermaid-batch', () => ({
  renderDiagrams: vi.fn(async (input: { bodyHtml: string }) => ({
    bodyHtml: input.bodyHtml,
    stats: { diagrams: 0, diagramsDegraded: 0, capped: 0 },
    notices: [],
    cancelled: false,
  })),
}))
vi.mock('../mermaid-renderer', () => ({
  createMermaidRenderer: vi.fn(() => {
    throw new Error('renderer factory must stay lazy in this test')
  }),
}))
// NOTE: './styles' is deliberately NOT mocked -- plan.ts statically imports
// loadStyleAssets from it for the real pipeline; createPlanDeps only keeps an
// unused dynamic reference, so the real module stays load-safe here.

import { createPlanDeps } from './plan'
import { renderDiagrams as mockedBatchRenderDiagrams } from './mermaid-batch'

describe('createPlanDeps production assembly', () => {
  const RUNTIME = { loaded: true, revision: 0, packages: [] } as unknown as Parameters<typeof createPlanDeps>[0]['runtime']

  beforeEach(() => {
    ;(mockedBatchRenderDiagrams as ReturnType<typeof vi.fn>).mockClear()
  })

  it('mermaidLabels option reaches the batch input (renderer default copy must never leak)', async () => {
    const labels = { failed: 'F', timeout: 'T', tooLong: 'L', queueFull: 'Q' }
    const deps = await createPlanDeps({ runtime: RUNTIME, mermaidLabels: labels })
    await deps.renderDiagrams({ bodyHtml: '<p>x</p>', theme: 'default', maxDiagrams: 5 })
    expect(mockedBatchRenderDiagrams).toHaveBeenCalledTimes(1)
    const input = (mockedBatchRenderDiagrams as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      labels?: typeof labels
    }
    expect(input.labels).toEqual(labels)
  })

  it('omitted mermaidLabels stay undefined (no accidental default copy)', async () => {
    const deps = await createPlanDeps({ runtime: RUNTIME, renderToHtml: null })
    await deps.renderDiagrams({ bodyHtml: '<p>x</p>', theme: 'default', maxDiagrams: 5 })
    const input = (mockedBatchRenderDiagrams as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      labels?: unknown
    }
    expect(input.labels).toBeUndefined()
  })
})

function OK_FETCHSTYLE(src: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  return Promise.resolve(src.includes('bad') ? null : { bytes: new Uint8Array([9]), mime: 'image/png' })
}
