// ============================================================================
// lib/export/mermaid-batch.ts -- offscreen batch mermaid rendering for export
// (plan v1 section 5.2, ten steps; A-P1-5)
//
// Renders every `pre > code.language-mermaid` fence of the export body to a
// live SVG via the injected renderer factory, then backfills the container
// markup over the source block. Key invariants (each locked by
// mermaid-batch.test.ts and listed in the plan mutation table):
//   - fences beyond `maxDiagrams` keep their source block with class
//     `op-export-diagram-capped` and produce a `diagrams-capped` notice;
//   - renderer setup failure keeps every fence with class
//     `op-export-diagram-unavailable` and produces `mermaid-unavailable`;
//   - the offscreen host must NOT be `display:none` (the renderer's
//     isConnected guard requires a laid-out, connected host);
//   - `render()` returns the container synchronously and it MUST be mounted
//     into the host within the same synchronous block (the renderer schedules
//     on a microtask and drops already-disconnected tasks);
//   - the synchronous settled state (cache hit -> svg, length gate / queue
//     full / disposed -> fallback note) is checked BEFORE listening for
//     LAYOUT_EVENT, because render() dispatches that event synchronously in
//     those cases -- waiting for it would stall until the fallback timeout;
//   - async paths race LAYOUT_EVENT against a fallback timeout whose only job
//     is recovering from a lost event (the renderer keeps its own timeout and
//     degradation behavior);
//   - a successful svg or a degraded fallback-note container replaces the
//     source `<pre>`; a container that settled into neither keeps the source;
//   - cancellation disposes the renderer, removes the host and returns the
//     ORIGINAL bodyHtml with cancelled: true.
// ============================================================================

import {
  LAYOUT_EVENT,
  type MermaidRenderer,
  type MermaidRendererLabels,
  type MermaidRendererOptions,
  type MermaidTheme,
} from '../mermaid-renderer'
import { MAX_EXPORT_DIAGRAMS } from '../../core/export/limits'
import type { ExportNotice } from '../../core/export/types'

/** Renderer factory input: everything except loadMermaid, which is injected by the host layer */
export type MermaidBatchRendererOptions = Omit<MermaidRendererOptions, 'loadMermaid'>
export type MermaidBatchRendererFactory = (opts: MermaidBatchRendererOptions) => MermaidRenderer

export interface MermaidBatchInput {
  bodyHtml: string
  theme: MermaidTheme
  maxDiagrams: number
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
  labels?: MermaidRendererLabels
  /** Fallback race timeout for the async event path (default 12000 = renderer default timeout + 2000) */
  eventTimeoutMs?: number
  createRenderer: MermaidBatchRendererFactory
}

export interface MermaidBatchStats {
  diagrams: number
  diagramsDegraded: number
  capped: number
}

export interface MermaidBatchResult {
  bodyHtml: string
  stats: MermaidBatchStats
  notices: ExportNotice[]
  cancelled: boolean
}

const CAPPED_CLASS = 'op-export-diagram-capped'
const UNAVAILABLE_CLASS = 'op-export-diagram-unavailable'
const FALLBACK_NOTE_SELECTOR = '.cm-mermaid-fallback-note'
const FENCE_SELECTOR = 'pre > code.language-mermaid'
const DEFAULT_EVENT_TIMEOUT_MS = 12000
const BATCH_SIZE = 10

function isSvgSettled(el: HTMLElement): boolean {
  return el.querySelector('svg') !== null
}

function isDegraded(el: HTMLElement): boolean {
  return el.querySelector(FALLBACK_NOTE_SELECTOR) !== null
}

/**
 * Wait for the container's LAYOUT_EVENT (bubbles from the renderer's write
 * paths) with a fallback timeout. The sync-settled check happens BEFORE this
 * is ever called, so reaching this point means an async write is pending.
 * An abort signal settles the wait early (the caller re-checks the signal).
 */
function waitForLayout(el: HTMLElement, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => finish(), timeoutMs)
    const onLayout = (): void => finish()
    const onAbort = (): void => finish()
    function finish(): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      el.removeEventListener(LAYOUT_EVENT, onLayout)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    el.addEventListener(LAYOUT_EVENT, onLayout, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Batch-render mermaid fences of bodyHtml (plan v1 section 5.2). Pure with
 * respect to its inputs except for the transient offscreen host attached to
 * document.body, which is always removed before returning.
 */
export async function renderDiagrams(input: MermaidBatchInput): Promise<MermaidBatchResult> {
  const zeroStats = (): MermaidBatchStats => ({ diagrams: 0, diagramsDegraded: 0, capped: 0 })
  const cancelledResult = (): MermaidBatchResult => ({
    bodyHtml: input.bodyHtml,
    stats: zeroStats(),
    notices: [],
    cancelled: true,
  })
  const aborted = (): boolean => input.signal?.aborted === true

  if (aborted()) return cancelledResult()

  const doc = new DOMParser().parseFromString(input.bodyHtml, 'text/html')
  const fences = Array.from(doc.querySelectorAll<HTMLElement>(FENCE_SELECTOR))
  if (fences.length === 0) {
    return { bodyHtml: input.bodyHtml, stats: zeroStats(), notices: [], cancelled: false }
  }

  // Step 2: fences beyond the cap keep their source block (never rendered).
  const maxDiagrams = Math.max(0, Math.floor(input.maxDiagrams))
  const cappedCount = Math.max(0, fences.length - maxDiagrams)
  const cappedNotice: ExportNotice[] =
    cappedCount > 0 ? [{ kind: 'diagrams-capped', count: cappedCount }] : []
  if (cappedCount > 0) {
    for (const code of fences.slice(maxDiagrams)) {
      code.parentElement?.classList.add(CAPPED_CLASS)
    }
  }

  const active = fences
    .slice(0, maxDiagrams)
    .map((code) => ({ pre: code.parentElement, source: code.textContent ?? '' }))
    .filter((item): item is { pre: HTMLElement; source: string } => item.pre !== null)

  if (active.length === 0) {
    return {
      bodyHtml: doc.body.innerHTML,
      stats: { diagrams: 0, diagramsDegraded: 0, capped: cappedCount },
      notices: cappedNotice,
      cancelled: false,
    }
  }

  // Step 3 (setup half): a factory throw keeps every fence as source.
  let renderer: MermaidRenderer
  try {
    renderer = input.createRenderer({
      theme: input.theme,
      labels: input.labels,
      maxPending: MAX_EXPORT_DIAGRAMS,
      cacheMax: MAX_EXPORT_DIAGRAMS,
    })
  } catch {
    for (const item of active) item.pre.classList.add(UNAVAILABLE_CLASS)
    return {
      bodyHtml: doc.body.innerHTML,
      stats: { diagrams: 0, diagramsDegraded: 0, capped: cappedCount },
      notices: [...cappedNotice, { kind: 'mermaid-unavailable', count: active.length }],
      cancelled: false,
    }
  }

  // Step 5: offscreen host -- fixed position far off-viewport, invisible but
  // NOT display:none (layout measurement and isConnected both stay valid).
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position: fixed; left: -100000px; top: 0; width: 1200px; opacity: 0; pointer-events: none;'
  document.body.appendChild(host)

  const eventTimeoutMs = input.eventTimeoutMs ?? DEFAULT_EVENT_TIMEOUT_MS
  const stats: MermaidBatchStats = { diagrams: 0, diagramsDegraded: 0, capped: cappedCount }
  const degraded: ExportNotice = { kind: 'mermaid-degraded', count: 0 }
  let done = 0

  try {
    // Step 6: batches of <= 10; mount synchronously, wait for the settled
    // state, then backfill the container over the source <pre>.
    for (let start = 0; start < active.length; start += BATCH_SIZE) {
      if (aborted()) return cancelledResult()
      const batch = active.slice(start, start + BATCH_SIZE)
      const mounted = batch.map((item) => {
        const el = renderer.render({ source: item.source, kind: 'diagram', info: 'mermaid' })
        host.appendChild(el) // same synchronous block as render()
        return { item, el }
      })
      await Promise.all(
        mounted.map(async ({ item, el }) => {
          if (!isSvgSettled(el) && !isDegraded(el)) {
            await waitForLayout(el, eventTimeoutMs, input.signal)
          }
          if (isSvgSettled(el)) {
            stats.diagrams++
          } else {
            // Degraded fallback note, or a lost event (neither marker):
            // either way the source block survives and counts as degraded.
            stats.diagramsDegraded++
            degraded.count++
          }
          if (isSvgSettled(el) || isDegraded(el)) {
            item.pre.outerHTML = el.outerHTML
          }
          done++
          input.onProgress?.(done, active.length)
        }),
      )
    }
  } finally {
    // Steps 8-9 (terminal half): dispose and remove the host on every path.
    renderer.dispose()
    host.remove()
  }

  if (aborted()) return cancelledResult()

  const notices: ExportNotice[] = [...cappedNotice]
  if (degraded.count > 0) notices.push(degraded)
  return { bodyHtml: doc.body.innerHTML, stats, notices, cancelled: false }
}
