// ============================================================================
// lib/export/plan.ts -- export plan orchestration (plan v1 sections 5.1-5.5)
//
// buildExportPlan turns note source text into an ExportIntent:
//   body (syntax packs or markdown baseline, with the single-flight retry) ->
//   offscreen mermaid batch -> DOM-level strip of data-source-line /
//   data-math-idx plus a script / event-attribute / javascript: hygiene pass ->
//   image dispatch (data: kept, oncepad-img: fetched into aliased ExportImage
//   entries, http(s) kept for HTML but dropped for PDF, everything else
//   placeholder) -> style assembly (export.css + syntax.css + optional KaTeX
//   css with inlined fonts, print palette or theme snapshot, @page for PDF).
//
// Every external capability is injected through PlanDeps so the whole pipeline
// runs under jsdom with deterministic mocks (plan.test.ts). createPlanDeps is
// the production assembly: a fresh preview-coordinator instance (never the
// App's), lazy katex capability, mermaid batch wiring, fetch-based image
// loading for the `oncepad-img:` protocol.
//
// Cancellation: an aborted signal throws ExportCancelledError (no intent is
// produced); the mermaid batch observes the same signal and reports
// cancelled, which is re-raised here.
//
// Not in this module (contract layer / main process): alias -> bytes
// replacement (images.replaceAliases), single-file size gate, document
// assembly (document.buildExportDocument). The intent's bodyHtml carries alias
// srcs; the main process resolves them.
// ============================================================================

import type {
  ExportImage,
  ExportIntent,
  ExportNotice,
  ExportNoticeKind,
  ExportTargetKind,
  PdfTargetOptions,
} from '../../core/export/types'
import { ExportError, makeAlias, effectiveMime as contractEffectiveMime } from '../../core/export/images'
import { MAX_EXPORT_DIAGRAMS, MAX_EXPORT_IMAGES, MAX_EXPORT_IMAGE_BYTES, checkIntentShape } from '../../core/export/limits'
import type { ExportErrorCode } from '../../core/export/types'
import { countMathTokens } from '../../core/math/scan'
import { mermaidThemeFor, type ColorSchemeId } from '../../core/theme/schemes'
import { extOf } from '../../core/image/mime'
import type { SyntaxNotice } from '../../core/syntax/types'
import type { SyntaxRuntime } from '../../core/syntax/preview-renderer'
import type { KatexLike } from '../katex-renderer'
import type { RenderMarkdownOptions } from '../../core/markdown/engine'
import type { MermaidBatchResult } from './mermaid-batch'
import type { MermaidLike, MermaidRendererLabels, MermaidTheme } from '../mermaid-renderer'
import type { BuildExportStylesInput, ExportStyles } from './styles'
import { loadStyleAssets } from './styles'
import type { ThemeMode } from '../../core/export/theme-snapshot'

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** Style selection: follow the theme (scheme + day/night) or the print palette */
export interface PlanStyleOptions {
  mode: 'theme' | 'print'
  schemeId?: ColorSchemeId
  themeMode?: ThemeMode
}

export type ExportPlanPhase = 'body' | 'diagrams' | 'images' | 'finalize'

export interface PlanOptions {
  targetKind: ExportTargetKind
  style: PlanStyleOptions
  /** PDF target options; pageCss is emitted only when provided */
  pdf?: PdfTargetOptions | undefined
  title: string
  lang: string
  /** markdown-it breaks option (App passes !typoraBlankLine; default true) */
  breaks?: boolean
  /** image src resolution context (docPath), forwarded to rendering */
  imageContext?: RenderMarkdownOptions['imageContext']
  onProgress?: (phase: ExportPlanPhase, done?: number, total?: number) => void
  signal?: AbortSignal
}

/** Normalized syntax result (preview-coordinator PreviewResult shape) */
export interface PlanSyntaxResult {
  html: string
  status: 'syntax' | 'fallback'
  notices: SyntaxNotice[]
  superseded: boolean
}

/** renderDiagrams input without createRenderer (injected by the factory) */
export interface PlanRenderDiagramsInput {
  bodyHtml: string
  theme: MermaidTheme
  maxDiagrams: number
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

/** Lazy KaTeX capability: null render -> math left literal; css null -> no katex css */
export interface KatexCapability {
  renderToHtml: ((tex: string, display: boolean) => string) | null
  css: string | null
  /** false = at least one font missing from the map (css still usable, notice) */
  cssOk: boolean
}

export interface PlanDeps {
  /** Request one body render from a PRIVATE coordinator instance */
  requestSyntax: (text: string, renderOpts: RenderMarkdownOptions) => Promise<PlanSyntaxResult>
  hasEnabledPacks: () => boolean
  sleep: (ms: number) => Promise<void>
  fetchImage: (src: string) => Promise<{ bytes: Uint8Array; mime: string } | null>
  renderDiagrams: (input: PlanRenderDiagramsInput) => Promise<MermaidBatchResult>
  buildExportStyles: (input: BuildExportStylesInput) => ExportStyles
  loadKatex: () => Promise<KatexCapability>
  randomNonce: () => string
  now: () => number
  effectiveMime: (image: { mime: string; ext: string }) => string
}

/** Thrown when the signal aborts mid-plan; callers map it to a silent cancel */
export class ExportCancelledError extends Error {
  constructor() {
    super('export cancelled')
    this.name = 'ExportCancelledError'
  }
}

const MAX_SINGLEFLIGHT_RETRIES = 8
const SINGLEFLIGHT_RETRY_DELAY_MS = 250
const IMG_MISSING_CLASS = 'op-export-img-missing'

// ---------------------------------------------------------------------------
// Notice plumbing (merge same kind + pkgId + ruleId + reason, plan v1 section 4.3)
// ---------------------------------------------------------------------------

interface NoticeExtra {
  pkgId?: string
  ruleId?: string
  reason?: string
}

function pushNotice(list: ExportNotice[], kind: ExportNoticeKind, count: number, extra?: NoticeExtra): void {
  const existing = list.find(
    (n) =>
      n.kind === kind &&
      n.pkgId === extra?.pkgId &&
      n.ruleId === extra?.ruleId &&
      n.reason === extra?.reason,
  )
  if (existing) existing.count += count
  else list.push({ kind, count, ...extra })
}

/** SyntaxNotice -> ExportNotice mapping (plan v1 section 4.3 table, A-P1-4) */
function mapSyntaxNotice(list: ExportNotice[], notice: SyntaxNotice): void {
  switch (notice.kind) {
    case 'rule-fused':
    case 'rule-worker-error':
      pushNotice(list, 'syntax-rule-degraded', 1, {
        pkgId: notice.pkgId,
        ruleId: notice.ruleId,
        reason: notice.reason,
      })
      break
    case 'worker-unavailable':
      pushNotice(list, 'render-fallback', 1)
      break
    case 'budget-exhausted':
      pushNotice(list, 'syntax-budget', 1, { reason: notice.reason })
      break
    case 'doc-too-large':
      pushNotice(list, 'large-document', 1)
      break
    case 'render-fallback':
      pushNotice(list, 'render-fallback', 1)
      break
  }
}

// ---------------------------------------------------------------------------
// buildExportPlan
// ---------------------------------------------------------------------------

/**
 * Orchestrate one export intent (plan v1 sections 5.1-5.5). Throws
 * ExportCancelledError when the signal aborts (including a cancelled mermaid
 * batch) and ExportError when the final zero-script assertion or the intent
 * shape check fails.
 */
export async function buildExportPlan(text: string, deps: PlanDeps, opts: PlanOptions): Promise<ExportIntent> {
  const signal = opts.signal
  const ensureLive = (): void => {
    if (signal?.aborted) throw new ExportCancelledError()
  }
  const notices: ExportNotice[] = []
  ensureLive()
  opts.onProgress?.('body')

  // KaTeX is loaded lazily, at most once, only when the source carries math
  // or the rendered body carries katex output.
  const mathTokens = countMathTokens(text)
  let katex: KatexCapability | null = null
  const ensureKatex = async (): Promise<KatexCapability> => {
    if (katex === null) katex = await deps.loadKatex()
    return katex
  }

  // --- section 5.1 step 2: math render for the syntax/markdown pipeline ---
  let mathRender: ((tex: string, display: boolean) => string) | undefined
  if (mathTokens > 0) {
    const capability = await ensureKatex()
    if (capability.renderToHtml !== null) {
      mathRender = capability.renderToHtml
    } else {
      pushNotice(notices, 'katex-unavailable', 1)
    }
  }

  const renderOpts: RenderMarkdownOptions = {
    breaks: opts.breaks ?? true,
    ...(opts.imageContext !== undefined ? { imageContext: opts.imageContext } : {}),
    ...(mathRender !== undefined ? { math: { render: mathRender } } : {}),
  }

  // --- section 5.1 step 0: single-flight retry on analyzer in-flight conflicts ---
  const packsEnabled = deps.hasEnabledPacks()
  let body = await deps.requestSyntax(text, renderOpts)
  let retries = 0
  while (
    packsEnabled &&
    retries < MAX_SINGLEFLIGHT_RETRIES &&
    body.notices.length === 0 &&
    (body.status === 'fallback' || body.superseded)
  ) {
    ensureLive()
    await deps.sleep(SINGLEFLIGHT_RETRY_DELAY_MS)
    ensureLive()
    body = await deps.requestSyntax(text, renderOpts)
    retries++
  }
  if (packsEnabled && body.status === 'fallback' && body.notices.length === 0) {
    pushNotice(notices, 'render-fallback', 1)
  }
  if (body.html === '') {
    // Only reachable via a cancel race (private coordinator, no competitor);
    // treat as cancellation rather than exporting an empty body.
    throw new ExportCancelledError()
  }
  for (const notice of body.notices) mapSyntaxNotice(notices, notice)

  let bodyHtml = body.html
  ensureLive()

  // --- section 5.2: offscreen mermaid batch ---
  opts.onProgress?.('diagrams')
  const mermaidTheme: MermaidTheme =
    opts.style.mode === 'print'
      ? 'default'
      : mermaidThemeFor((opts.style.schemeId ?? 'default') as ColorSchemeId)
  const batch = await deps.renderDiagrams({
    bodyHtml,
    theme: mermaidTheme,
    maxDiagrams: MAX_EXPORT_DIAGRAMS,
    onProgress: (done, total) => opts.onProgress?.('diagrams', done, total),
    signal,
  })
  if (batch.cancelled) throw new ExportCancelledError()
  bodyHtml = batch.bodyHtml
  for (const notice of batch.notices) pushNotice(notices, notice.kind, notice.count)
  ensureLive()

  // --- section 5.5: DOM-level strip + zero-script hygiene ---
  const doc = new DOMParser().parseFromString(bodyHtml, 'text/html')
  let hygieneHits = 0
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    script.remove()
    hygieneHits++
  }
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    el.removeAttribute('data-source-line')
    el.removeAttribute('data-math-idx')
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      // B-P2-2 (final review R2): strip tabs / CR / LF before the prefix test --
      // "jav\tascript:" and "java\nscript:" are browsers-equal to "javascript:"
      // but slip past a plain startsWith check.
      const value = attr.value.replace(/[\t\r\n]/g, '').trim().toLowerCase()
      if (name.startsWith('on') || value.startsWith('javascript:') || value.startsWith('data:text/html')) {
        el.removeAttribute(attr.name)
        hygieneHits++
      }
    }
  }
  if (hygieneHits > 0) pushNotice(notices, 'render-fallback', hygieneHits)
  bodyHtml = doc.body.innerHTML
  // Post-strip assertion: a surviving script tag is a contract breach (main
  // process re-asserts on the final document; here we refuse the intent).
  if (/<\s*script/i.test(bodyHtml)) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'script tag survived export sanitization')
  }
  ensureLive()

  // --- section 5.3: image dispatch ---
  opts.onProgress?.('images')
  const nonce = deps.randomNonce()
  const images: ExportImage[] = []
  const imgElements = Array.from(doc.querySelectorAll('img'))
  let unreadableCount = 0
  let cappedImgCount = 0
  let remoteDroppedCount = 0
  for (const img of imgElements) {
    const src = img.getAttribute('src') ?? ''
    let placeholder = false
    if (src.startsWith('data:') || src.startsWith('oncepad-export-img:')) {
      // Inline payloads travel as-is; our own aliases never occur upstream.
      placeholder = false
    } else if (src.startsWith('oncepad-img://')) {
      if (images.length >= MAX_EXPORT_IMAGES) {
        cappedImgCount++
        placeholder = true
      } else {
        ensureLive()
        const fetched = await deps.fetchImage(src)
        const oversize = fetched !== null && fetched.bytes.length > MAX_EXPORT_IMAGE_BYTES
        if (fetched === null || oversize) {
          unreadableCount++
          placeholder = true
        } else {
          const pathForExt = src.replace(/[?#].*$/, '')
          const ext = extOf(pathForExt)
          const alias = makeAlias(nonce, images.length + 1)
          images.push({
            alias,
            mime: deps.effectiveMime({ mime: fetched.mime, ext }),
            ext,
            bytes: fetched.bytes,
          })
          img.setAttribute('src', alias)
        }
      }
    } else if (src.startsWith('http://') || src.startsWith('https://')) {
      // Remote images stay in HTML exports; PDF must be fully offline.
      if (opts.targetKind === 'pdf') {
        remoteDroppedCount++
        placeholder = true
      }
    } else {
      // blob: / file: / relative / empty -- unreadable in the export doc.
      unreadableCount++
      placeholder = true
    }
    if (placeholder) {
      const span = doc.createElement('span')
      span.className = IMG_MISSING_CLASS
      span.textContent = img.getAttribute('alt') ?? ''
      img.replaceWith(span)
    }
  }
  if (unreadableCount > 0) pushNotice(notices, 'img-unreadable', unreadableCount)
  if (cappedImgCount > 0) pushNotice(notices, 'img-capped', cappedImgCount)
  if (remoteDroppedCount > 0) pushNotice(notices, 'remote-img-dropped', remoteDroppedCount)
  bodyHtml = doc.body.innerHTML
  ensureLive()

  // --- section 6.2: styles (katex css only when the body rendered math) ---
  opts.onProgress?.('finalize')
  const styleAssets = loadStyleAssets()
  let katexCss: string | null = null
  if (bodyHtml.includes('class="katex"')) {
    const capability = await ensureKatex()
    if (capability.css !== null) {
      katexCss = capability.css
      if (!capability.cssOk) pushNotice(notices, 'katex-unavailable', 1)
    } else {
      pushNotice(notices, 'katex-unavailable', 1)
    }
  }
  const styles = deps.buildExportStyles({
    styleMode: opts.style.mode,
    schemeId: opts.style.schemeId,
    themeMode: opts.style.themeMode,
    pdf: opts.pdf,
    assets: { exportCss: styleAssets.exportCss, syntaxCss: styleAssets.syntaxCss, katexCss },
  })

  const intent: ExportIntent = {
    schemaVersion: 1,
    title: opts.title,
    lang: opts.lang,
    bodyHtml,
    style: {
      mode: opts.style.mode,
      cssVars: styles.cssVars,
      css: styles.css,
      pageCss: styles.pageCss,
    },
    images,
    notices,
    stats: {
      chars: text.length,
      images: imgElements.length,
      diagrams: batch.stats.diagrams,
      diagramsDegraded: batch.stats.diagramsDegraded,
      mathTokens,
      katex: katexCss !== null,
    },
  }

  // Final self-check against the contract shape (main process re-validates).
  const shapeCode: ExportErrorCode | null = checkIntentShape(intent)
  if (shapeCode !== null) throw new ExportError(shapeCode, 'intent shape check failed')

  ensureLive()
  return intent
}

// ---------------------------------------------------------------------------
// Production assembly (lazy imports keep export out of the startup chunk)
// ---------------------------------------------------------------------------

export interface PlanDepsOptions {
  /** App-owned syntax runtime (one `syntax:state` result) */
  runtime: SyntaxRuntime
  /** App preview renderer's renderToHtml, when already loaded; null = try fresh load */
  renderToHtml?: ((tex: string, display: boolean) => string) | null
  /**
   * Mermaid degraded-copy labels (App i18n `mermaidLabels` forwarded by the
   * export dialog). The renderer's built-in fallback copy is Chinese, so the
   * export path must always forward the active locale's labels -- degraded
   * blocks land in the exported document verbatim.
   */
  mermaidLabels?: MermaidRendererLabels
}

async function buildKatexCapability(
  appRenderToHtml: ((tex: string, display: boolean) => string) | null,
): Promise<KatexCapability> {
  let renderToHtml = appRenderToHtml
  if (renderToHtml === null) {
    try {
      const [rendererMod, katexMod] = await Promise.all([import('../katex-renderer'), import('katex')])
      const katex = (katexMod.default ?? katexMod) as unknown as KatexLike
      const renderer = rendererMod.createKatexRenderer({ katex })
      renderToHtml = (tex: string, display: boolean) => renderer.renderToHtml(tex, display)
    } catch {
      renderToHtml = null
    }
  }
  let css: string | null = null
  let cssOk = false
  try {
    const { buildKatexCss, loadKatexAssets } = await import('./katex-css')
    const assets = loadKatexAssets()
    if (assets.cssText.length > 0) {
      const built = buildKatexCss(assets.cssText, assets.fonts)
      css = built.css
      cssOk = built.ok
    }
  } catch {
    css = null
    cssOk = false
  }
  return { renderToHtml, css, cssOk }
}

async function fetchImage(src: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const res = await fetch(src)
    if (!res.ok) return null
    const buffer = await res.arrayBuffer()
    const rawType = res.headers.get('content-type') ?? ''
    return { bytes: new Uint8Array(buffer), mime: rawType.split(';')[0].trim().toLowerCase() }
  } catch {
    return null
  }
}

function randomHexNonce(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/**
 * Production PlanDeps (plan v1 section 5.1): a fresh preview-coordinator
 * instance (never shared with the App preview), lazy katex capability with
 * font-inlined css, mermaid batch over the real renderer + dynamic mermaid
 * import, protocol fetch for images. All heavy modules load lazily so the
 * export path stays out of the startup chunk.
 */
export async function createPlanDeps(options: PlanDepsOptions): Promise<PlanDeps> {
  const { createPreviewCoordinator, hasEnabledPacks } = await import(
    '../../core/syntax/preview-coordinator'
  )
  const coordinator = createPreviewCoordinator()
  const runtime = options.runtime

  const requestSyntax: PlanDeps['requestSyntax'] = async (text, renderOpts) => {
    const result = await coordinator.request(text, renderOpts, runtime)
    return {
      html: result.html,
      status: result.status,
      notices: result.notices,
      superseded: result.superseded,
    }
  }

  let katexCapability: Promise<KatexCapability> | null = null
  const loadKatex = (): Promise<KatexCapability> => {
    if (katexCapability === null) {
      katexCapability = buildKatexCapability(options.renderToHtml ?? null)
    }
    return katexCapability
  }

  const mermaidBatchMod = await import('./mermaid-batch')
  const mermaidRendererMod = await import('../mermaid-renderer')
  const renderDiagrams: PlanDeps['renderDiagrams'] = (input) =>
    mermaidBatchMod.renderDiagrams({
      ...input,
      labels: options.mermaidLabels,
      createRenderer: (batchOpts) =>
        mermaidRendererMod.createMermaidRenderer({
          ...batchOpts,
          loadMermaid: async () => {
            const mod = await import('mermaid')
            return ((mod as { default?: unknown }).default ?? mod) as unknown as MermaidLike
          },
        }),
    })

  const stylesMod = await import('./styles')

  return {
    requestSyntax,
    hasEnabledPacks: () => hasEnabledPacks(runtime),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetchImage,
    renderDiagrams,
    buildExportStyles: (input) => stylesMod.buildExportStyles(input),
    loadKatex,
    randomNonce: randomHexNonce,
    now: () => Date.now(),
    effectiveMime: contractEffectiveMime,
  }
}
