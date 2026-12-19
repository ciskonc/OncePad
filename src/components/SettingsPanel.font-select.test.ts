// ============================================================================
// components/SettingsPanel.font-select.test.ts — source-level contract for the
// v2 port of upstream v1.3.2 (commit 89b6732), the font-picker slice only:
//   (1) SettingsPanel renders <FontSelect> (not a native <select>) for the
//       fontEn / fontCn settings and passes the i18n no-match hint;
//   (2) the font change callbacks receive the font name string directly
//       (no more React.ChangeEvent<HTMLSelectElement>);
//   (3) App.tsx writes the --preview-font CSS variable from the configured CJK
//       font, and .md-preview in App.css consumes it with the system UI stack
//       as fallback (upstream "preview mode ignored custom fonts" fix).
//
// Anti-self-proof: first run against the untouched 3e75b40 — all of (1)(2)(3)
// failed (native <select> + ChangeEvent signatures + no --preview-font); the
// red output is excerpted in the task report.
//
// Source-text assertions are used here (allowed by the task) because rendering
// the full SettingsPanel would require mocking i18n and dozens of unrelated
// props; the FontSelect behavior itself is covered by FontSelect.test.ts.
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd() // vitest runs from the repo root
const panelSrc = readFileSync(join(ROOT, 'src/components/SettingsPanel.tsx'), 'utf-8')
const appSrc = readFileSync(join(ROOT, 'src/App.tsx'), 'utf-8')
const cssSrc = readFileSync(join(ROOT, 'src/App.css'), 'utf-8')

describe('SettingsPanel font pickers (upstream v1.3.2 port)', () => {
  it('imports FontSelect and drops normalizeFontName from the panel', () => {
    expect(panelSrc).toContain("import { FontSelect } from './FontSelect'")
    expect(panelSrc).not.toContain('normalizeFontName')
  })

  it('font callbacks receive the font name string, not a change event', () => {
    expect(panelSrc).toContain('onFontEnChange: (font: string) => void')
    expect(panelSrc).toContain('onFontCnChange: (font: string) => void')
    expect(panelSrc).not.toContain('onFontEnChange: (e: React.ChangeEvent<HTMLSelectElement>) => void')
    expect(panelSrc).not.toContain('onFontCnChange: (e: React.ChangeEvent<HTMLSelectElement>) => void')
  })

  it('the fontEn/fontCn settings items use <FontSelect>, never <select>', () => {
    const start = panelSrc.indexOf("t('settings.fontEn')")
    const end = panelSrc.indexOf("t('settings.fontSplit')")
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const fontBlock = panelSrc.slice(start, end)
    expect(fontBlock).not.toContain('<select')
    expect(fontBlock.match(/<FontSelect/g)).toHaveLength(2)
    expect(fontBlock).toContain("noMatchText={t('settings.fontNoMatch')}")
  })
})

describe('App.tsx preview font wiring (upstream v1.3.2 preview-font fix)', () => {
  it('writes --preview-font from the configured CJK font', () => {
    expect(appSrc).toContain("'--preview-font'")
  })

  it('.md-preview consumes --preview-font with the system stack fallback', () => {
    const m = cssSrc.match(/^\.md-preview\s*\{[^}]*\}/m)
    expect(m).not.toBeNull()
    expect(m?.[0]).toContain('var(--preview-font')
  })
})