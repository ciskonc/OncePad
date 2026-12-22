// @vitest-environment jsdom
// ============================================================================
// components/ExportDialog.test.tsx -- M6 export dialog contract
// (plan v1 sections 8.1-8.4 + section 11.1 ExportDialog row)
//
// jsdom + React act + createRoot (SyntaxPacksPanel.test.ts paradigm). Real
// i18n instance (import '../i18n', zh-CN), assertions cover what the user
// actually sees plus "no bare keys".
//
// Mocked:
//   1. lib/export/plan (createPlanDeps / buildExportPlan / ExportCancelledError)
//      -- the heavy pipeline has its own unit tests; here we lock the dialog
//      state machine, options memory, hints, a11y and error mapping;
//   2. window.electronAPI.export.run (the single IPC invoke).
//
// The dialog renders through createPortal(document.body): queries go to
// document.body, not the host element.
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// -- hoisted mock payload (vi.mock factories are hoisted above imports) ------
const planMocks = vi.hoisted(() => {
  class ExportCancelledError extends Error {
    constructor() {
      super('export cancelled')
      this.name = 'ExportCancelledError'
    }
  }
  return { ExportCancelledError }
})

vi.mock('../lib/export/plan', () => ({
  ExportCancelledError: planMocks.ExportCancelledError,
  createPlanDeps: vi.fn(),
  buildExportPlan: vi.fn(),
}))

import ExportDialog, { type ExportDialogProps } from './ExportDialog'
import { createPlanDeps, buildExportPlan } from '../lib/export/plan'
import { SyntaxPacksErrorBoundary } from './SettingsPanel'
import '../i18n'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MERMAID_LABELS = { failed: 'f', timeout: 't', tooLong: 'l', queueFull: 'q' }

const INTENT = {
  schemaVersion: 1 as const,
  title: 'note',
  lang: 'zh-CN',
  bodyHtml: '<p>x</p>',
  style: { mode: 'print' as const, cssVars: {}, css: '', pageCss: '' },
  images: [],
  notices: [
    { kind: 'render-fallback' as const, count: 2 },
    { kind: 'img-unreadable' as const, count: 1 },
  ],
  stats: { chars: 1, images: 0, diagrams: 0, diagramsDegraded: 0, mathTokens: 0, katex: false },
}

function makeRunResult(over: Record<string, unknown> = {}): unknown {
  return { ok: true, canceled: false, fileName: 'doc.pdf', warnings: [], ...over }
}

function baseProps(over: Partial<ExportDialogProps> = {}): ExportDialogProps {
  return {
    text: '# hello',
    docTitle: 'my-note',
    schemeId: 'default',
    themeMode: 'night',
    imageContext: { docPath: null, noteId: null },
    breaks: true,
    katexRenderer: null,
    syntaxRuntime: { loaded: false, revision: 0, packages: [] },
    mermaidLabels: MERMAID_LABELS,
    lang: 'zh-CN',
    systemFonts: ['Arial'],
    onClose: () => undefined,
    ...over,
  }
}

// ---------------------------------------------------------------------------
// Electron API mock
// ---------------------------------------------------------------------------

function installApi(runImpl: (...args: unknown[]) => Promise<unknown>): { run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(runImpl)
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { export: { run } }
  return { run }
}

// ---------------------------------------------------------------------------
// Render helpers (portal -> query document.body)
// ---------------------------------------------------------------------------

let host: HTMLDivElement
let root: Root | null = null

async function renderDialog(over: Partial<ExportDialogProps> = {}): Promise<void> {
  const props = baseProps(over)
  await act(async () => {
    root = createRoot(host)
    root.render(createElement(ExportDialog, props))
  })
}

async function unmountDialog(): Promise<void> {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
    root = null
  }
}

const q = (sel: string): Element | null => document.body.querySelector(sel)
const qq = (sel: string): Element[] => Array.from(document.body.querySelectorAll(sel))
const btn = (sel: string): HTMLButtonElement | null => document.body.querySelector<HTMLButtonElement>(sel)
async function click(sel: string): Promise<void> {
  const el = btn(sel)
  expect(el, `missing clickable element: ${sel}`).toBeTruthy()
  await act(async () => {
    el!.click()
  })
}
function keyEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  localStorage.clear()
  vi.mocked(createPlanDeps).mockReset()
  vi.mocked(buildExportPlan).mockReset()
  vi.mocked(createPlanDeps).mockResolvedValue({} as Awaited<ReturnType<typeof createPlanDeps>>)
})

afterEach(async () => {
  await unmountDialog()
  document.body.innerHTML = ''
  delete (window as unknown as { electronAPI?: unknown }).electronAPI
  localStorage.clear()
})

// ---------------------------------------------------------------------------
// Structure, defaults, a11y
// ---------------------------------------------------------------------------

describe('structure and defaults', () => {
  it('renders role=dialog + aria-modal + aria-labelledby with zh-CN copy', async () => {
    await renderDialog()
    const dlg = q('[role="dialog"][aria-modal="true"]')
    expect(dlg).toBeTruthy()
    expect(dlg!.getAttribute('aria-labelledby')).toBe('export-dialog-title')
    expect(document.getElementById('export-dialog-title')!.textContent).toBe('导出文档')
  })

  it('default format is PDF, default style is print; PDF options visible', async () => {
    await renderDialog()
    const pdf = q('input[name="export-format"][value="pdf"]') as HTMLInputElement
    const single = q('input[name="export-format"][value="html-single"]') as HTMLInputElement
    const print = q('input[name="export-style"][value="print"]') as HTMLInputElement
    expect(pdf.checked).toBe(true)
    expect(single.checked).toBe(false)
    expect(print.checked).toBe(true)
    // PDF-only options render; outline defaults on, header/footer defaults off
    expect((q('select[data-export="paper"]') as HTMLSelectElement).value).toBe('A4')
    expect((q('input[name="export-orientation"][value="portrait"]') as HTMLInputElement).checked).toBe(true)
    expect((q('input[data-export="outline"]') as HTMLInputElement).checked).toBe(true)
    expect((q('input[data-export="header-footer"]') as HTMLInputElement).checked).toBe(false)
    // switch to html-single: pdf fieldset disappears
    await click('input[name="export-format"][value="html-single"]')
    expect(q('select[data-export="paper"]')).toBeNull()
  })

  it('focus lands on the first format radio on open', async () => {
    await renderDialog()
    expect(document.activeElement).toBe(q('input[name="export-format"][value="html-single"]'))
  })

  it('button accessible names use zh-CN copy (no bare keys anywhere)', async () => {
    await renderDialog()
    expect(btn('[data-export="confirm"]')!.textContent).toBe('导出')
    expect(btn('[data-export="cancel"]')!.textContent).toBe('取消')
    expect(document.body.textContent).not.toMatch(/export\.[a-zA-Z]/)
  })
})

// ---------------------------------------------------------------------------
// Prefs memory (localStorage oncepad.export.prefs.v1)
// ---------------------------------------------------------------------------

describe('prefs memory', () => {
  it('reopens with the last selected format and toggles', async () => {
    await renderDialog()
    // toggle PDF options while they are mounted, then switch format away
    await click('input[data-export="header-footer"]')
    await click('input[name="export-orientation"][value="landscape"]')
    await click('input[name="export-format"][value="html-bundle"]')
    await unmountDialog()

    const savedPrefs = JSON.parse(localStorage.getItem('oncepad.export.prefs.v1') ?? '{}') as Record<string, unknown>
    expect(savedPrefs.format).toBe('html-bundle')
    expect(savedPrefs).toMatchObject({ paper: 'A4', landscape: true, headerFooter: true, outline: true })

    const api = installApi(async () => makeRunResult())
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog()
    expect((q('input[name="export-format"][value="html-bundle"]') as HTMLInputElement).checked).toBe(true)
    // format html-bundle -> pdf fieldset hidden
    expect(q('select[data-export="paper"]')).toBeNull()

    await click('[data-export="confirm"]')
    await act(async () => {})
    expect(api.run).toHaveBeenCalledTimes(1)
    const req = api.run.mock.calls[0][0] as { target: { kind: string; pdf?: unknown } }
    expect(req.target.kind).toBe('html-bundle')
    expect(req.target.pdf).toBeUndefined()
  })

  it('corrupted prefs fall back to defaults', async () => {
    localStorage.setItem('oncepad.export.prefs.v1', '{not json')
    await renderDialog()
    expect((q('input[name="export-format"][value="pdf"]') as HTMLInputElement).checked).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Estimate hints (section 8.1 / E9)
// ---------------------------------------------------------------------------

describe('estimate hints', () => {
  it('too-large disables export and shows the refusal copy', async () => {
    await renderDialog({ text: 'a'.repeat(2_000_001) })
    expect(btn('[data-export="confirm"]')!.disabled).toBe(true)
    expect(document.body.textContent).toContain('文档过大，请拆分后再导出')
  })

  it('large shows the continue hint with the char count', async () => {
    await renderDialog({ text: 'a'.repeat(200_001) })
    expect(btn('[data-export="confirm"]')!.disabled).toBe(false)
    expect(document.body.textContent).toContain('文档较大（200001 字符），导出可能需要一些时间')
  })

  it('diagram count hint appears for mermaid fences', async () => {
    await renderDialog({ text: '```mermaid\ngraph TD\nA-->B\n```\n\n```mermaid\ngraph TD\nC-->D\n```' })
    expect(document.body.textContent).toContain('包含 2 张 Mermaid 图表，导出时将逐张渲染')
  })

  it('CJK hint only when PDF + CJK text + no CJK font detected', async () => {
    await renderDialog({ text: '中文正文', systemFonts: ['Arial'] })
    expect(document.body.textContent).toContain('未检测到中文字体，PDF 中的中文可能显示为方块')
    await click('input[name="export-format"][value="html-single"]')
    expect(document.body.textContent).not.toContain('未检测到中文字体')
  })

  it('CJK hint suppressed when a CJK font is present', async () => {
    await renderDialog({ text: '中文正文', systemFonts: ['Arial', 'Microsoft YaHei'] })
    expect(document.body.textContent).not.toContain('未检测到中文字体')
  })

  it('remote images note counts http(s) markdown images', async () => {
    await renderDialog({ text: '![a](https://example.com/a.png) ![b](http://example.com/b.png) ![c](x.png)' })
    expect(document.body.textContent).toContain('有 2 张远程图片')
  })

  it('remote images note counts HTML <img> tags with remote srcs too (B-P2-5)', async () => {
    await renderDialog({
      text:
        '<img src="https://example.com/a.png">\n' +
        "<IMG SRC = 'http://example.com/b.png'>\n" +
        '![md](https://example.com/c.png)\n' +
        '<img src="data:image/png;base64,AAEC">',
    })
    expect(document.body.textContent).toContain('有 3 张远程图片')
  })
})

// ---------------------------------------------------------------------------
// State machine (section 8.2)
// ---------------------------------------------------------------------------

describe('state machine', () => {
  function hangUntilAbort(): void {
    vi.mocked(buildExportPlan).mockImplementation(async (_text, _deps, opts) => {
      opts.onProgress?.('body')
      opts.onProgress?.('diagrams', 1, 2)
      await new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('abort never happened')), 2_000)
        opts.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new planMocks.ExportCancelledError())
        })
      })
      throw new Error('unreachable')
    })
  }

  it('rendering shows progress, cancel aborts silently back to idle', async () => {
    installApi(async () => makeRunResult())
    hangUntilAbort()
    await renderDialog()
    await click('[data-export="confirm"]')
    expect(q('.export-progress')).toBeTruthy()
    expect(document.body.textContent).toContain('正在渲染图表 1/2')
    expect(q('[role="alert"]')).toBeNull()
    await click('[data-export="cancel"]')
    expect(q('.export-progress')).toBeNull()
    expect(q('[role="alert"]')).toBeNull()
    expect(q('[data-export="confirm"]')).toBeTruthy() // back to idle
  })

  it('Escape during rendering cancels instead of closing', async () => {
    const onClose = vi.fn()
    installApi(async () => makeRunResult())
    hangUntilAbort()
    await renderDialog({ onClose })
    await click('[data-export="confirm"]')
    await act(async () => {
      keyEscape()
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(q('.export-progress')).toBeNull()
  })

  it('processing cancel is disabled while the main process works', async () => {
    installApi(() => new Promise(() => undefined)) // run() hangs
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog()
    await click('[data-export="confirm"]')
    expect(q('.export-progress')).toBeTruthy()
    expect(document.body.textContent).toContain('正在处理与保存')
    expect(btn('[data-export="cancel"]')!.disabled).toBe(true)
    // Escape is a no-op while processing
    await act(async () => {
      keyEscape()
    })
    expect(q('.export-progress')).toBeTruthy()
  })

  it('done shows the file name and the expandable notices summary', async () => {
    installApi(async () => makeRunResult({ fileName: 'my-note.html' }))
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog()
    await click('[data-export="confirm"]')
    expect(q('.export-result')).toBeTruthy()
    expect(document.body.textContent).toContain('已导出 my-note.html')
    expect(document.body.textContent).toContain('有 3 项按原样处理')
    await click('.export-result button')
    expect(document.body.textContent).toContain('增强渲染暂不可用，相关内容按原文导出')
    expect(document.body.textContent).toContain('1 张本地图片不可读，已用占位符导出')
    expect(document.body.textContent).not.toMatch(/export\.notice\./)
  })

  it('error maps the code to zh-CN copy; retry returns to idle', async () => {
    installApi(async () => ({ ok: false, code: 'E_EXPORT_BUSY' }))
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog()
    await click('[data-export="confirm"]')
    const alert = q('[role="alert"]')
    expect(alert).toBeTruthy()
    expect(alert!.textContent).toBe('已有导出任务进行中，请稍后再试')
    expect(document.body.textContent).not.toMatch(/export\.err\./)
    await click('[data-export="retry"]')
    expect(q('[role="alert"]')).toBeNull()
    expect(q('[data-export="confirm"]')).toBeTruthy()
  })

  it('retry path: enabled retry button, back to idle, second export invokes run again', async () => {
    // Full retry chain locked after the Windows acceptance report (error state
    // -> retry -> idle -> confirm again -> run invoked a second time).
    let calls = 0
    const api = installApi(async () => {
      calls += 1
      return calls === 1 ? { ok: false, code: 'E_EXPORT_BUSY' } : makeRunResult()
    })
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog()
    await click('[data-export="confirm"]')
    expect(q('[role="alert"]')).toBeTruthy()
    const retry = btn('[data-export="retry"]')
    expect(retry).toBeTruthy()
    expect(retry!.disabled).toBe(false) // retry stays clickable in the error state
    await click('[data-export="retry"]')
    expect(q('[role="alert"]')).toBeNull()
    const confirm = btn('[data-export="confirm"]')
    expect(confirm).toBeTruthy()
    expect(confirm!.disabled).toBe(false) // idle form is actionable again
    await click('[data-export="confirm"]')
    await act(async () => {})
    expect(api.run).toHaveBeenCalledTimes(2) // the pipeline ran a second time
    expect(q('.export-result')).toBeTruthy() // second round reached done
  })

  it('non-ExportError throws surface as E_EXPORT_IO', async () => {
    vi.mocked(createPlanDeps).mockRejectedValue(new Error('lazy chunk gone'))
    installApi(async () => makeRunResult())
    await renderDialog()
    await click('[data-export="confirm"]')
    expect(q('[role="alert"]')!.textContent).toBe('写入文件失败，请重试或更换保存位置')
  })

  it('Escape closes in idle', async () => {
    const onClose = vi.fn()
    await renderDialog({ onClose })
    await act(async () => {
      keyEscape()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('empty docTitle falls back to the untitled copy for the intent title', async () => {
    installApi(async () => makeRunResult())
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog({ docTitle: '' })
    await click('[data-export="confirm"]')
    expect(vi.mocked(buildExportPlan).mock.calls[0][2].title).toBe('无标题')
    const req = (window as unknown as { electronAPI: { export: { run: ReturnType<typeof vi.fn> } } }).electronAPI.export.run
    expect((req.mock.calls[0][0] as { suggestedName: string }).suggestedName).toBe('无标题')
  })

  it('plan receives mermaid labels and the active language', async () => {
    installApi(async () => makeRunResult())
    vi.mocked(buildExportPlan).mockResolvedValue(INTENT as never)
    await renderDialog({ lang: 'en' })
    await click('[data-export="confirm"]')
    expect(vi.mocked(createPlanDeps).mock.calls[0][0].mermaidLabels).toEqual(MERMAID_LABELS)
    expect(vi.mocked(buildExportPlan).mock.calls[0][2].lang).toBe('en')
  })

  it('Tab wraps inside the dialog', async () => {
    await renderDialog()
    const last = qq('[role="dialog"] button, [role="dialog"] input, [role="dialog"] select').filter(
      (el): el is HTMLElement => (el as HTMLElement).tabIndex >= 0,
    )
    const lastEl = last[last.length - 1] as HTMLElement
    await act(async () => {
      lastEl.focus()
      lastEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    expect(document.activeElement).toBe(q('input[name="export-format"][value="html-single"]'))
  })
})

// ---------------------------------------------------------------------------
// Lazy-load error boundary (section 8.1: chunk failure must not crash the app)
// ---------------------------------------------------------------------------

describe('lazy chunk failure boundary', () => {
  it('boundary fallback shows the errLoad copy and a close button', async () => {
    const onClose = vi.fn()
    function Boom(): never {
      throw new Error('chunk load failed')
    }
    await act(async () => {
      root = createRoot(host)
      root.render(
        createElement(SyntaxPacksErrorBoundary, {
          fallback: createElement(
            'div',
            null,
            createElement('div', null, '导出对话框加载失败'),
            createElement('button', { onClick: onClose }, '关闭'),
          ),
          children: createElement(Boom),
        }),
      )
    })
    expect(document.body.textContent).toContain('导出对话框加载失败')
    await act(async () => {
      ;(btn('button') as HTMLButtonElement).click()
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Notices list keys (final-review R1 A-P2-2: same kind can repeat after the
// kind+pkgId+ruleId+reason dedup, so the React key must include more than kind)
// ---------------------------------------------------------------------------

describe('notices list keys (A-P2-2)', () => {
  it('two notices with the same kind but different pkgId both render, no duplicate-key warning', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      installApi(async () => makeRunResult())
      const intent = {
        ...INTENT,
        notices: [
          { kind: 'img-unreadable', count: 1, pkgId: 'pkg-a' },
          { kind: 'img-unreadable', count: 1, pkgId: 'pkg-b' },
        ],
      }
      vi.mocked(buildExportPlan).mockResolvedValue(intent as never)
      await renderDialog()
      await click('[data-export="confirm"]')
      await click('.export-result button')
      const items = qq('.export-result li')
      expect(items.length).toBe(2)
      for (const li of items) {
        expect(li.textContent).toContain('1 张本地图片不可读，已用占位符导出')
      }
      // React duplicate-key warnings surface through console.error
      const dupKey = consoleError.mock.calls.filter((args) =>
        args.some((a) => String(a).includes('same key')),
      )
      expect(dupKey).toHaveLength(0)
    } finally {
      consoleError.mockRestore()
    }
  })
})
