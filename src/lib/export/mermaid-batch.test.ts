// @vitest-environment jsdom
// ============================================================================
// lib/export/mermaid-batch.test.ts -- offscreen batch rendering contract
// (plan v1 section 11.1 mermaid-batch row + v1.1 supplements)
//
// A fake renderer factory reproduces the real renderer's contract exactly:
// render() returns the container synchronously, async fills dispatch
// LAYOUT_EVENT on the container, and the sync-settled states (cache hit -> svg,
// length gate / queue full -> fallback note) already contain their content
// when render() returns. Locked behaviors:
//   - fence discovery in document order and backfill order;
//   - sync-settled states resolve immediately (< 50 ms, v1.1 mutation anchor
//     "remove the sync-first check");
//   - async LAYOUT_EVENT path replaces <pre> with the svg container;
//   - single degraded diagram keeps the source and later diagrams continue;
//   - cap keeps source blocks with op-export-diagram-capped + diagrams-capped;
//   - factory throw keeps all fences with op-export-diagram-unavailable;
//   - progress callback done/total;
//   - cancel -> dispose called, host removed, original bodyHtml returned;
//   - host is fixed-position offscreen, visible-to-layout (NOT display:none),
//     aria-hidden;
//   - theme value forwarded to the factory options;
//   - no leftover live nodes after completion (no #d* / container residue).
// ============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { renderDiagrams } from './mermaid-batch'
import { LAYOUT_EVENT } from '../mermaid-renderer'
import type { MermaidRenderer, MermaidRenderContext, MermaidRendererOptions, MermaidTheme } from '../mermaid-renderer'
import type { MermaidBatchRendererOptions } from './mermaid-batch'

// ---------------------------------------------------------------------------
// Fake renderer (contract-faithful)
// ---------------------------------------------------------------------------

type FakeMode = 'async' | 'sync-svg' | 'sync-note'

class FakeBatchRenderer implements MermaidRenderer {
  readonly optsSeen: MermaidBatchRendererOptions | null
  disposeCalls = 0
  pending: { el: HTMLElement; source: string }[] = []

  constructor(
    private readonly mode: FakeMode = 'async',
    opts?: MermaidBatchRendererOptions,
  ) {
    this.optsSeen = opts ?? null
  }

  render(ctx: MermaidRenderContext): HTMLElement {
    const el = document.createElement('div')
    el.className = 'cm-live-rendered-mermaid'
    if (this.mode === 'sync-svg') this.writeSvg(el, ctx.source)
    else if (this.mode === 'sync-note') this.writeNote(el, ctx.source)
    else this.pending.push({ el, source: ctx.source })
    return el
  }

  setTheme(_theme: MermaidTheme): void {
    /* not exercised here */
  }

  setLabels(): void {
    /* not exercised here */
  }

  dispose(): void {
    this.disposeCalls++
  }

  writeSvg(el: HTMLElement, source: string): void {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text')
    text.textContent = source
    svg.appendChild(text)
    el.replaceChildren(svg)
    el.dispatchEvent(new CustomEvent(LAYOUT_EVENT, { bubbles: true }))
  }

  writeNote(el: HTMLElement, source: string): void {
    const note = document.createElement('div')
    note.className = 'cm-mermaid-fallback-note'
    note.textContent = 'degraded reason'
    const pre = document.createElement('pre')
    pre.className = 'cm-mermaid-fallback-source'
    const code = document.createElement('code')
    code.textContent = source
    pre.appendChild(code)
    el.replaceChildren(note, pre)
    el.dispatchEvent(new CustomEvent(LAYOUT_EVENT, { bubbles: true }))
  }

  settleAll(mode: 'svg' | 'note'): void {
    for (const p of this.pending.splice(0)) {
      if (mode === 'svg') this.writeSvg(p.el, p.source)
      else this.writeNote(p.el, p.source)
    }
  }
}

function makeFactory(mode: FakeMode, registry: FakeBatchRenderer[] = []) {
  return (opts: MermaidBatchRendererOptions): MermaidRenderer => {
    const fake = new FakeBatchRenderer(mode, opts)
    registry.push(fake)
    return fake
  }
}

function fenceDoc(sources: string[]): string {
  return sources
    .map((s) => `<pre><code class="language-mermaid">${s}</code></pre>`)
    .join('\n')
}

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timeout')
    await new Promise((r) => setTimeout(r, 5))
  }
}

const renderedContainers = (): number =>
  document.body.querySelectorAll('.cm-live-rendered-mermaid').length

afterEach(() => {
  document.body.innerHTML = ''
})

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

describe('renderDiagrams basics', () => {
  it('no fences -> bodyHtml returned unchanged, renderer never created', async () => {
    const fakes: FakeBatchRenderer[] = []
    const html = '<p>no diagrams here</p>'
    const result = await renderDiagrams({ bodyHtml: html, theme: 'default', maxDiagrams: 100, createRenderer: makeFactory('async', fakes) })
    expect(result.cancelled).toBe(false)
    expect(result.bodyHtml).toBe(html)
    expect(result.stats).toEqual({ diagrams: 0, diagramsDegraded: 0, capped: 0 })
    expect(result.notices).toEqual([])
    expect(fakes.length).toBe(0)
    expect(renderedContainers()).toBe(0)
  })

  it('async event path: pre replaced by svg container in document order', async () => {
    const fakes: FakeBatchRenderer[] = []
    const pending = renderDiagrams({
      bodyHtml: fenceDoc(['graph TD;A-->B', 'graph TD;C-->D']),
      theme: 'default',
      maxDiagrams: 100,
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 2)
    fakes[0].settleAll('svg')
    const result = await pending
    expect(result.cancelled).toBe(false)
    expect(result.stats.diagrams).toBe(2)
    expect(result.stats.diagramsDegraded).toBe(0)
    expect(result.notices).toEqual([])
    // Both containers backfilled, original source gone, document order kept.
    expect(result.bodyHtml).toContain('<svg')
    // outerHTML serialization escapes ">" inside text content.
    expect(result.bodyHtml).toContain('graph TD;A--&gt;B')
    expect(result.bodyHtml).toContain('graph TD;C--&gt;D')
    expect(result.bodyHtml.indexOf('graph TD;A--&gt;B')).toBeLessThan(result.bodyHtml.indexOf('graph TD;C--&gt;D'))
    expect(result.bodyHtml).not.toContain('language-mermaid')
    expect(result.bodyHtml).not.toContain('<pre><code class="language-mermaid"')
    // No live residue: host removed together with the mounted containers.
    expect(renderedContainers()).toBe(0)
    expect(fakes[0].disposeCalls).toBe(1)
  })

  it('sync-settled states (cache hit svg / gate note) resolve in under 50 ms', async () => {
    const svgStart = Date.now()
    const svgResult = await renderDiagrams({
      bodyHtml: fenceDoc(['graph TD;A-->B']),
      theme: 'default',
      maxDiagrams: 100,
      eventTimeoutMs: 2000,
      createRenderer: makeFactory('sync-svg'),
    })
    expect(Date.now() - svgStart).toBeLessThan(50)
    expect(svgResult.stats.diagrams).toBe(1)

    const noteStart = Date.now()
    const noteResult = await renderDiagrams({
      bodyHtml: fenceDoc(['too long source']),
      theme: 'default',
      maxDiagrams: 100,
      eventTimeoutMs: 2000,
      createRenderer: makeFactory('sync-note'),
    })
    expect(Date.now() - noteStart).toBeLessThan(50)
    expect(noteResult.stats.diagrams).toBe(0)
    expect(noteResult.stats.diagramsDegraded).toBe(1)
    expect(noteResult.notices).toEqual([{ kind: 'mermaid-degraded', count: 1 }])
  })

  it('single degraded diagram keeps the source; later diagrams continue', async () => {
    const fakes: FakeBatchRenderer[] = []
    const pending = renderDiagrams({
      bodyHtml: fenceDoc(['first', 'second']),
      theme: 'default',
      maxDiagrams: 100,
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 2)
    // Degrade only the first container; settle the second as svg.
    const [first, second] = fakes[0].pending.splice(0)
    fakes[0].writeNote(first.el, first.source)
    fakes[0].writeSvg(second.el, second.source)
    const result = await pending
    expect(result.stats).toEqual({ diagrams: 1, diagramsDegraded: 1, capped: 0 })
    expect(result.notices).toEqual([{ kind: 'mermaid-degraded', count: 1 }])
    // Degraded container embeds the fallback source block with the original code.
    const noteIdx = result.bodyHtml.indexOf('cm-mermaid-fallback-note')
    const svgIdx = result.bodyHtml.indexOf('<svg')
    expect(noteIdx).toBeGreaterThanOrEqual(0)
    expect(svgIdx).toBeGreaterThan(noteIdx)
    expect(result.bodyHtml).toContain('first')
    expect(result.bodyHtml).toContain('second')
  })
})

describe('renderDiagrams cap and failure', () => {
  it('fences beyond maxDiagrams keep their code block with the capped class', async () => {
    const fakes: FakeBatchRenderer[] = []
    const pending = renderDiagrams({
      bodyHtml: fenceDoc(['a', 'b', 'c']),
      theme: 'default',
      maxDiagrams: 1,
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 1)
    fakes[0].settleAll('svg')
    const result = await pending
    expect(result.stats).toEqual({ diagrams: 1, diagramsDegraded: 0, capped: 2 })
    expect(result.notices).toEqual([{ kind: 'diagrams-capped', count: 2 }])
    expect((result.bodyHtml.match(/op-export-diagram-capped/g) ?? []).length).toBe(2)
    expect(result.bodyHtml).toContain('b')
    expect(result.bodyHtml).toContain('c')
  })

  it('factory throw -> every fence kept with the unavailable class + notice', async () => {
    const result = await renderDiagrams({
      bodyHtml: fenceDoc(['a', 'b']),
      theme: 'default',
      maxDiagrams: 100,
      createRenderer: () => {
        throw new Error('mermaid module unavailable')
      },
    })
    expect(result.stats).toEqual({ diagrams: 0, diagramsDegraded: 0, capped: 0 })
    expect(result.notices).toEqual([{ kind: 'mermaid-unavailable', count: 2 }])
    expect((result.bodyHtml.match(/op-export-diagram-unavailable/g) ?? []).length).toBe(2)
    expect(result.bodyHtml).toContain('language-mermaid')
    expect(renderedContainers()).toBe(0)
  })
})

describe('renderDiagrams progress, host and cancellation', () => {
  it('onProgress reports done/total per settled diagram', async () => {
    const fakes: FakeBatchRenderer[] = []
    const progress: [number, number][] = []
    const pending = renderDiagrams({
      bodyHtml: fenceDoc(['a', 'b', 'c']),
      theme: 'default',
      maxDiagrams: 100,
      onProgress: (done, total) => progress.push([done, total]),
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 3)
    fakes[0].settleAll('svg')
    await pending
    expect(progress).toEqual([[1, 3], [2, 3], [3, 3]])
  })

  it('host is offscreen fixed, NOT display:none, aria-hidden', async () => {
    const fakes: FakeBatchRenderer[] = []
    const pending = renderDiagrams({
      bodyHtml: fenceDoc(['a']),
      theme: 'default',
      maxDiagrams: 100,
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 1)
    const host = document.body.querySelector('div[aria-hidden="true"]') as HTMLElement | null
    expect(host).not.toBeNull()
    expect(host?.style.display).not.toBe('none')
    expect(host?.style.position).toBe('fixed')
    expect(Number.parseInt(host?.style.left ?? '0', 10)).toBeLessThan(0)
    expect(host?.getAttribute('aria-hidden')).toBe('true')
    fakes[0].settleAll('svg')
    await pending
  })

  it('abort mid-render -> dispose called, host removed, original html returned', async () => {
    const fakes: FakeBatchRenderer[] = []
    const controller = new AbortController()
    const original = fenceDoc(['a', 'b'])
    const pending = renderDiagrams({
      bodyHtml: original,
      theme: 'default',
      maxDiagrams: 100,
      signal: controller.signal,
      eventTimeoutMs: 5000,
      createRenderer: makeFactory('async', fakes),
    })
    await waitUntil(() => fakes[0]?.pending.length === 2)
    controller.abort()
    const result = await pending
    expect(result.cancelled).toBe(true)
    expect(result.bodyHtml).toBe(original)
    expect(result.stats).toEqual({ diagrams: 0, diagramsDegraded: 0, capped: 0 })
    expect(result.notices).toEqual([])
    expect(fakes[0].disposeCalls).toBe(1)
    expect(renderedContainers()).toBe(0)
    expect(document.body.querySelector('div[aria-hidden="true"]')).toBeNull()
  })

  it('pre-aborted signal -> cancelled without creating a renderer', async () => {
    const fakes: FakeBatchRenderer[] = []
    const controller = new AbortController()
    controller.abort()
    const result = await renderDiagrams({
      bodyHtml: fenceDoc(['a']),
      theme: 'default',
      maxDiagrams: 100,
      signal: controller.signal,
      createRenderer: makeFactory('async', fakes),
    })
    expect(result.cancelled).toBe(true)
    expect(fakes.length).toBe(0)
  })

  it('theme value reaches the factory options (dark and default)', async () => {
    const fakesDark: FakeBatchRenderer[] = []
    await renderDiagrams({
      bodyHtml: fenceDoc(['a']),
      theme: 'dark',
      maxDiagrams: 100,
      createRenderer: makeFactory('sync-svg', fakesDark),
    })
    expect(fakesDark[0].optsSeen?.theme).toBe('dark')
    const fakesDefault: FakeBatchRenderer[] = []
    await renderDiagrams({
      bodyHtml: fenceDoc(['a']),
      theme: 'default',
      maxDiagrams: 100,
      createRenderer: makeFactory('sync-svg', fakesDefault),
    })
    expect(fakesDefault[0].optsSeen?.theme).toBe('default')
  })

  it('labels and capped-batch sizing reach the factory options', async () => {
    const fakes: FakeBatchRenderer[] = []
    await renderDiagrams({
      bodyHtml: fenceDoc(['a']),
      theme: 'default',
      maxDiagrams: 7,
      labels: { failed: 'FAILED' },
      createRenderer: makeFactory('sync-svg', fakes),
    })
    expect(fakes[0].optsSeen?.labels).toEqual({ failed: 'FAILED' })
    expect(fakes[0].optsSeen?.maxPending).toBe(100)
    expect(fakes[0].optsSeen?.cacheMax).toBe(100)
  })
})
