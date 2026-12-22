// ============================================================================
// components/ExportDialog.tsx -- M6 export dialog (plan v1 sections 8.1-8.4)
//
// Read-only props; the component owns no disk IO and its only side effect is
// the single `electronAPI.export.run` invoke. Flow per open:
//   estimate (source scan) -> option form -> rendering (buildExportPlan with
//   progress + abort) -> processing (main process validates again, prints /
//   saves) -> done (file name + merged notices) | error (code copy + retry).
//   Cancellation is silent (ExportCancelledError / canceled result -> idle).
//
// Hard rules honored here: all copy goes through i18n (`t()`), zero color
// literals (CSS variables only), no window.confirm/alert, lazy-loaded from
// App (the export pipeline stays out of the startup chunk).
//
// A11y: role=dialog + aria-modal + aria-labelledby, focus lands on the first
// format radio, Tab is trapped inside, progress region role=status +
// aria-live=polite, result region role=status, errors role=alert, option
// groups use fieldset/legend, every button has a non-empty accessible name.
// ============================================================================

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { estimateExport } from '../core/export/estimate'
import { checkCjkFont } from '../core/export/fonts'
import { countMathTokens } from '../core/math/scan'
import { ExportError } from '../core/export/images'
import { createPlanDeps, buildExportPlan, ExportCancelledError } from '../lib/export/plan'
import type { ExportPlanPhase } from '../lib/export/plan'
import type {
  ExportErrorCode,
  ExportNotice,
  ExportTargetKind,
  PdfTargetOptions,
} from '../core/export/types'
import type { SyntaxRuntime } from '../core/syntax/preview-renderer'
import type { KatexRenderer } from '../lib/katex-renderer'
import type { RenderMarkdownOptions } from '../core/markdown/engine'
import type { ColorSchemeId } from '../core/theme/schemes'
import type { ThemeMode } from '../core/export/theme-snapshot'

/** Mermaid degraded-copy labels (same shape as App's `mermaidLabels` memo) */
export interface ExportMermaidLabels {
  failed: string
  timeout: string
  tooLong: string
  queueFull: string
}

export interface ExportDialogProps {
  /** Note source text (the export input) */
  text: string
  /** Document title without extension; empty -> dialog uses `export.untitled` */
  docTitle: string
  /** Active color scheme id (App `effectiveScheme`) */
  schemeId: string
  /** Active day/night mode mapped from the app theme */
  themeMode: ThemeMode
  /** Image resolution context, forwarded to rendering */
  imageContext: NonNullable<RenderMarkdownOptions['imageContext']>
  /** markdown-it breaks option (App passes !typoraBlankLine) */
  breaks: boolean
  /** App preview KaTeX renderer; null -> export loads its own */
  katexRenderer: KatexRenderer | null
  /** App-owned syntax runtime (single source in App) */
  syntaxRuntime: SyntaxRuntime
  /** Mermaid degraded-copy labels for the export batch renderer */
  mermaidLabels: ExportMermaidLabels
  /** Active i18n language code -> <html lang> of the exported document */
  lang: string
  /** System font families (App state; no extra IPC from here) */
  systemFonts: string[]
  onClose: () => void
}

type ExportPhase = 'idle' | 'rendering' | 'processing' | 'done' | 'error'
type StyleMode = 'theme' | 'print'
type PaperKind = PdfTargetOptions['paper']

interface ExportPrefs {
  format?: ExportTargetKind
  style?: StyleMode
  paper?: PaperKind
  landscape?: boolean
  headerFooter?: boolean
  outline?: boolean
}

const PREFS_KEY = 'oncepad.export.prefs.v1'
const FORMATS: ExportTargetKind[] = ['html-single', 'html-bundle', 'pdf']
const STYLE_MODES: StyleMode[] = ['theme', 'print']
const PAPERS: PaperKind[] = ['A4', 'Letter', 'Legal']

const FORMATS_WITH_PDF_DESC: Record<ExportTargetKind, string> = {
  'html-single': 'formatHtmlSingleDesc',
  'html-bundle': 'formatHtmlBundleDesc',
  pdf: 'formatPdfDesc',
}

/** Read persisted prefs defensively; unknown shapes fall back field by field */
function loadPrefs(): ExportPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return {}
    const v: unknown = JSON.parse(raw)
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return {}
    const o = v as Record<string, unknown>
    const pick = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
      list.includes(value as T) ? (value as T) : undefined
    const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)
    return {
      format: pick(FORMATS, o.format),
      style: pick(STYLE_MODES, o.style),
      paper: pick(PAPERS, o.paper),
      landscape: bool(o.landscape),
      headerFooter: bool(o.headerFooter),
      outline: bool(o.outline),
    }
  } catch {
    return {}
  }
}

// Inline style objects reuse the theme's CSS variables (SyntaxPacksPanel
// paradigm); no color literals.
const S = {
  backdrop: {
    position: 'fixed' as const,
    inset: 0,
    background: 'var(--shadow-3)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
  dialog: {
    background: 'var(--bg-primary)',
    border: '1px solid var(--border)',
    borderRadius: 6,
    padding: 16,
    maxWidth: 560,
    width: '90%',
    maxHeight: '85vh',
    overflowY: 'auto' as const,
    color: 'var(--text-primary)',
  },
  title: { margin: '0 0 8px 0' },
  group: {
    border: '1px solid var(--border)',
    borderRadius: 4,
    padding: '8px 12px',
    margin: '8px 0 0 0',
    minWidth: 0,
  },
  legend: { padding: '0 4px' },
  optionRow: { display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: 6 },
  optionText: { display: 'flex', flexDirection: 'column' as const },
  desc: { color: 'var(--text-muted)', fontSize: 12, marginTop: 2 },
  note: {
    border: '1px solid var(--border)',
    borderRadius: 4,
    padding: '6px 10px',
    marginTop: 8,
    fontSize: 12,
    color: 'var(--text-secondary)',
  },
  region: { marginTop: 8, fontSize: 12, color: 'var(--text-secondary)' },
  actions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 },
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

export default function ExportDialog(props: ExportDialogProps) {
  const { t } = useTranslation()
  const {
    text,
    docTitle,
    schemeId,
    themeMode,
    imageContext,
    breaks,
    katexRenderer,
    syntaxRuntime,
    mermaidLabels,
    lang,
    systemFonts,
    onClose,
  } = props

  const saved = useMemo(loadPrefs, [])
  const [phase, setPhase] = useState<ExportPhase>('idle')
  const [format, setFormat] = useState<ExportTargetKind>(saved.format ?? 'pdf')
  const [styleMode, setStyleMode] = useState<StyleMode>(saved.style ?? 'print')
  const [paper, setPaper] = useState<PaperKind>(saved.paper ?? 'A4')
  const [landscape, setLandscape] = useState<boolean>(saved.landscape ?? false)
  const [headerFooter, setHeaderFooter] = useState<boolean>(saved.headerFooter ?? false)
  const [outline, setOutline] = useState<boolean>(saved.outline ?? true)
  const [progress, setProgress] = useState<{ phase: ExportPlanPhase; done?: number; total?: number } | null>(null)
  const [result, setResult] = useState<{ fileName: string; notices: ExportNotice[] } | null>(null)
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [errCode, setErrCode] = useState<ExportErrorCode | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const firstRadioRef = useRef<HTMLInputElement | null>(null)

  // ---- persisted prefs (write-through on every change) ----
  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ format, style: styleMode, paper, landscape, headerFooter, outline }),
      )
    } catch {
      // storage unavailable: prefs simply do not persist
    }
  }, [format, styleMode, paper, landscape, headerFooter, outline])

  // ---- source scale estimate (plan v1 section 5.6) ----
  const estimate = useMemo(() => {
    const chars = text.length
    const diagrams = (text.match(/^[ \t]{0,3}```mermaid/gm) ?? []).length
    const images = (text.match(/!\[[^\]]*\]\([^)]+\)/g) ?? []).length
    // B-P2-5 (final review R2): raw HTML <img> tags with remote srcs count too
    // (gi flag covers <IMG SRC=...>); data: / relative srcs never match.
    const remoteImages =
      (text.match(/!\[[^\]]*\]\(\s*(?:https?:\/\/)[^)]+\)/g) ?? []).length +
      (text.match(/<img[^>]+src\s*=\s*["']?https?:/gi) ?? []).length
    const mathTokens = countMathTokens(text)
    return { chars, diagrams, images, remoteImages, mathTokens, size: estimateExport({ chars, images, diagrams }) }
  }, [text])
  const cjkMissing = useMemo(() => !checkCjkFont(text, systemFonts), [text, systemFonts])
  const tooLarge = estimate.size.level === 'too-large'
  const busy = phase === 'rendering' || phase === 'processing'
  const showCjkHint = format === 'pdf' && cjkMissing
  const noticeCount = (result?.notices ?? []).reduce((n, item) => n + item.count, 0)

  // ---- focus first format radio on open ----
  useEffect(() => {
    firstRadioRef.current?.focus()
    return () => {
      // unmount mid-rendering: stop the pipeline best-effort
      abortRef.current?.abort()
    }
  }, [])

  // ---- export flow ----
  const startExport = useCallback(() => {
    if (phase !== 'idle' && phase !== 'error') return
    const controller = new AbortController()
    abortRef.current = controller
    setErrCode(null)
    setResult(null)
    setNoticesOpen(false)
    setProgress(null)
    setPhase('rendering')
    void (async () => {
      try {
        const title = docTitle.trim() !== '' ? docTitle : t('export.untitled')
        const deps = await createPlanDeps({
          runtime: syntaxRuntime,
          renderToHtml: katexRenderer ? (tex: string, display: boolean) => katexRenderer.renderToHtml(tex, display) : null,
          mermaidLabels,
        })
        if (controller.signal.aborted) throw new ExportCancelledError()
        const pdf: PdfTargetOptions = { paper, landscape, headerFooter, outline }
        const intent = await buildExportPlan(text, deps, {
          targetKind: format,
          style: { mode: styleMode, schemeId: schemeId as ColorSchemeId, themeMode },
          pdf: format === 'pdf' ? pdf : undefined,
          title,
          lang,
          breaks,
          imageContext,
          onProgress: (p, done, total) => {
            if (!controller.signal.aborted) setProgress({ phase: p, done, total })
          },
          signal: controller.signal,
        })
        if (controller.signal.aborted) throw new ExportCancelledError()
        setPhase('processing')
        const port = window.electronAPI?.export
        if (!port) throw new ExportError('E_EXPORT_IO', 'export port unavailable')
        const res = await port.run({
          intent,
          target: format === 'pdf' ? { kind: format, pdf } : { kind: format },
          suggestedName: title,
        })
        if (res.ok && res.canceled) {
          setPhase('idle') // save dialog canceled: silent, no notice
        } else if (res.ok) {
          setResult({ fileName: res.fileName, notices: intent.notices })
          setPhase('done')
        } else {
          setErrCode(res.code)
          setPhase('error')
        }
      } catch (e) {
        if (e instanceof ExportCancelledError || controller.signal.aborted) {
          setPhase('idle') // canceled: silent, no notice
        } else {
          setErrCode(e instanceof ExportError ? e.code : 'E_EXPORT_IO')
          setPhase('error')
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null
      }
    })()
  }, [phase, docTitle, t, syntaxRuntime, katexRenderer, mermaidLabels, paper, landscape, headerFooter, outline, text, format, styleMode, schemeId, themeMode, lang, breaks, imageContext])

  const cancelExport = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const retryExport = useCallback(() => {
    setErrCode(null)
    setPhase('idle')
  }, [])

  // ---- Escape per state machine (section 8.2) ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (phase === 'rendering') {
        e.preventDefault()
        cancelExport()
      } else if (phase === 'idle' || phase === 'done' || phase === 'error') {
        e.preventDefault()
        onClose()
      }
      // processing: not cancellable, Escape is a no-op
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [phase, cancelExport, onClose])

  // ---- Tab trap inside the dialog ----
  const trapTab = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const root = dialogRef.current
    if (!root) return
    const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    if (focusables.length === 0) return
    const first = focusables[0] as HTMLElement
    const last = focusables[focusables.length - 1] as HTMLElement
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === root)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  const progressText =
    phase === 'rendering'
      ? progress !== null && progress.phase === 'diagrams' && typeof progress.total === 'number' && progress.total > 0
        ? t('export.statusDiagrams', { done: progress.done ?? 0, total: progress.total })
        : t('export.statusRendering')
      : t('export.statusProcessing')

  return createPortal(
    <div style={S.backdrop}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        style={S.dialog}
        onKeyDown={trapTab}
      >
        <h2 id="export-dialog-title" className="settings-label" style={S.title}>
          {t('export.title')}
        </h2>

        {/* format group (default PDF per prefs) */}
        <fieldset style={S.group} data-export-group="format">
          <legend className="settings-label" style={S.legend}>{t('export.format')}</legend>
          {FORMATS.map((f) => (
            <label key={f} style={S.optionRow}>
              <input
                ref={f === 'html-single' ? firstRadioRef : undefined}
                type="radio"
                name="export-format"
                value={f}
                checked={format === f}
                disabled={busy}
                onChange={() => setFormat(f)}
              />
              <span style={S.optionText}>
                <span>{t(`export.format${f === 'html-single' ? 'HtmlSingle' : f === 'html-bundle' ? 'HtmlBundle' : 'Pdf'}`)}</span>
                <span style={S.desc}>{t(`export.${FORMATS_WITH_PDF_DESC[f]}`)}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {/* style group (default print palette) */}
        <fieldset style={S.group} data-export-group="style">
          <legend className="settings-label" style={S.legend}>{t('export.style')}</legend>
          {STYLE_MODES.map((m) => (
            <label key={m} style={S.optionRow}>
              <input
                type="radio"
                name="export-style"
                value={m}
                checked={styleMode === m}
                disabled={busy}
                onChange={() => setStyleMode(m)}
              />
              <span>{t(m === 'theme' ? 'export.styleTheme' : 'export.stylePrint')}</span>
            </label>
          ))}
        </fieldset>

        {/* PDF options */}
        {format === 'pdf' && (
          <fieldset style={S.group} data-export-group="pdf">
            <legend className="settings-label" style={S.legend}>{t('export.pdfPaper')}</legend>
            <label style={S.optionRow}>
              <select
                data-export="paper"
                value={paper}
                disabled={busy}
                onChange={(e) => setPaper(e.target.value as PaperKind)}
                aria-label={t('export.pdfPaper')}
              >
                {PAPERS.map((p) => (
                  <option key={p} value={p}>{t(`export.paper${p}`)}</option>
                ))}
              </select>
            </label>
            <div style={S.optionRow} role="radiogroup" aria-labelledby="export-orientation-label">
              <span id="export-orientation-label">{t('export.orientation')}</span>
              <label>
                <input
                  type="radio"
                  name="export-orientation"
                  value="portrait"
                  checked={!landscape}
                  disabled={busy}
                  onChange={() => setLandscape(false)}
                />{' '}
                {t('export.portrait')}
              </label>
              <label>
                <input
                  type="radio"
                  name="export-orientation"
                  value="landscape"
                  checked={landscape}
                  disabled={busy}
                  onChange={() => setLandscape(true)}
                />{' '}
                {t('export.landscape')}
              </label>
            </div>
            <label style={S.optionRow}>
              <input
                type="checkbox"
                data-export="header-footer"
                checked={headerFooter}
                disabled={busy}
                onChange={(e) => setHeaderFooter(e.target.checked)}
              />
              <span style={S.optionText}>
                <span>{t('export.headerFooter')}</span>
                <span style={S.desc}>{t('export.headerFooterDesc')}</span>
              </span>
            </label>
            <label style={S.optionRow}>
              <input
                type="checkbox"
                data-export="outline"
                checked={outline}
                disabled={busy}
                onChange={(e) => setOutline(e.target.checked)}
              />
              <span style={S.optionText}>
                <span>{t('export.outline')}</span>
                <span style={S.desc}>{t('export.outlineDesc')}</span>
              </span>
            </label>
          </fieldset>
        )}

        {/* idle: estimate and conditional hints */}
        {phase === 'idle' && (
          <>
            {estimate.size.level === 'large' && (
              <div style={S.note} role="note">
                {t('export.estimateLarge', { chars: estimate.chars })}
              </div>
            )}
            {tooLarge && (
              <div style={S.note} role="note">
                {t('export.estimateTooLarge')}
              </div>
            )}
            {estimate.diagrams > 0 && (
              <div style={S.note} role="note">
                {t('export.estimateDiagrams', { n: estimate.diagrams })}
              </div>
            )}
            {estimate.remoteImages > 0 && (
              <div style={S.note} role="note">
                {t('export.remoteImagesNote', { n: estimate.remoteImages })}
              </div>
            )}
            {showCjkHint && (
              <div style={S.note} role="note">
                {t('export.fontMissingCjk')}
              </div>
            )}
          </>
        )}

        {/* progress region (rendering / processing) */}
        {busy && (
          <div style={S.region} role="status" aria-live="polite" aria-label={t('export.a11y.progressLabel')} className="export-progress">
            {progressText}
          </div>
        )}

        {/* result region (done) */}
        {phase === 'done' && result !== null && (
          <div style={S.region} role="status" className="export-result" data-export="done-region">
            <div>{t('export.success', { name: result.fileName })}</div>
            {noticeCount > 0 && (
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  aria-expanded={noticesOpen}
                  onClick={() => setNoticesOpen((v) => !v)}
                  style={{ marginTop: 6 }}
                >
                  {t('export.noticesSummary', { n: noticeCount })}
                </button>
                {noticesOpen && (
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {result.notices.map((n, i) => (
                      // A-P2-2: same kind can repeat (dedup is kind+pkgId+ruleId+reason),
                      // so the key must cover the whole identity; index is the fallback.
                      <li key={`${n.kind}|${n.pkgId ?? ''}|${n.ruleId ?? ''}|${n.reason ?? ''}|${i}`}>
                        {t(`export.notice.${n.kind}`, { count: n.count })}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        )}

        {/* error region */}
        {phase === 'error' && errCode !== null && (
          <div style={S.region} role="alert" className="export-error" data-export="error-region">
            {t(`export.err.${errCode}`)}
          </div>
        )}

        {/* actions */}
        <div style={S.actions}>
          {phase === 'idle' && (
            <button
              type="button"
              className="btn-secondary"
              data-export="confirm"
              disabled={tooLarge}
              onClick={startExport}
            >
              {t('export.btnExport')}
            </button>
          )}
          {(phase === 'idle' || phase === 'rendering' || phase === 'processing') && (
            <button
              type="button"
              className="btn-secondary"
              data-export="cancel"
              disabled={phase === 'processing'}
              onClick={phase === 'rendering' ? cancelExport : onClose}
            >
              {t('export.btnCancel')}
            </button>
          )}
          {phase === 'error' && (
            <button type="button" className="btn-secondary" data-export="retry" onClick={retryExport}>
              {t('export.btnRetry')}
            </button>
          )}
          {(phase === 'done' || phase === 'error') && (
            <button type="button" className="btn-secondary" data-export="close" onClick={onClose}>
              {t('export.btnClose')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
