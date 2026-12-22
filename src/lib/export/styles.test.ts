// ============================================================================
// lib/export/styles.test.ts -- buildExportStyles assembly contract
// (plan v1 section 6.2 / section 11.1)
//
// The pure builder is tested with fs-injected stylesheet text (real export.css
// + syntax.css from the repo) because vitest's node transform yields '' for
// css `?raw` (measured; see katex-assets.test.ts header). Locks: concatenation
// order, katex appended only when non-empty, @page only for PDF targets with
// paper/orientation propagation, theme vs print variable snapshots, and the
// variable-completeness invariant: every var(--x) referenced by the two
// stylesheets is covered by BOTH snapshots.
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { buildExportStyles } from './styles'
import { exportVarsFor } from '../../core/export/theme-snapshot'

const here = dirname(fileURLToPath(import.meta.url))
const exportCss = readFileSync(resolve(here, '../../../src/core/export/export.css'), 'utf-8')
const syntaxCss = readFileSync(resolve(here, '../../../src/core/syntax/syntax.css'), 'utf-8')

const KATEX_CSS = '/* inlined katex css marker */ @font-face{font-family:KaTeX_Main;src:url(data:font/woff2;base64,AA) format(\'woff2\')}'

function assetsWith(katexCss: string | null) {
  return { exportCss, syntaxCss, katexCss }
}

/** var(--x) names referenced by non-comment css content */
function referencedVarNames(css: string): string[] {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const names: string[] = []
  const re = /var\((--[a-z0-9-]+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(noComments)) !== null) {
    if (!names.includes(m[1])) names.push(m[1])
  }
  return names
}

describe('buildExportStyles concatenation', () => {
  it('css is exportCss then syntaxCss; katex css is absent when null', () => {
    const { css } = buildExportStyles({ styleMode: 'theme', assets: assetsWith(null) })
    expect(css).toBe(`${exportCss}\n${syntaxCss}`)
    expect(css.startsWith(exportCss)).toBe(true)
    expect(css.endsWith(syntaxCss)).toBe(true)
    expect(css).not.toContain('KaTeX_Main')
  })

  it('katex css is appended only when non-empty', () => {
    const withKatex = buildExportStyles({ styleMode: 'theme', assets: assetsWith(KATEX_CSS) })
    expect(withKatex.css).toBe(`${exportCss}\n${syntaxCss}\n${KATEX_CSS}`)
    const emptyKatex = buildExportStyles({ styleMode: 'theme', assets: assetsWith('') })
    expect(emptyKatex.css).not.toContain('KaTeX_Main')
  })
})

describe('buildExportStyles pageCss (PDF only)', () => {
  it('empty for non-PDF builds even when pdf options exist', () => {
    const htmlTarget = buildExportStyles({
      styleMode: 'theme',
      pdf: undefined,
      assets: assetsWith(null),
    })
    expect(htmlTarget.pageCss).toBe('')
  })

  it('prints the @page rule with paper and orientation', () => {
    const portrait = buildExportStyles({
      styleMode: 'print',
      pdf: { paper: 'A4', landscape: false, headerFooter: true, outline: true },
      assets: assetsWith(null),
    })
    expect(portrait.pageCss).toBe('@page { size: A4 portrait; margin: 18mm 16mm; }')
    const landscape = buildExportStyles({
      styleMode: 'print',
      pdf: { paper: 'Letter', landscape: true, headerFooter: false, outline: false },
      assets: assetsWith(null),
    })
    expect(landscape.pageCss).toBe('@page { size: Letter landscape; margin: 18mm 16mm; }')
  })
})

describe('buildExportStyles variable snapshots', () => {
  it('print mode uses the print palette snapshot', () => {
    const { cssVars } = buildExportStyles({ styleMode: 'print', assets: assetsWith(null) })
    expect(cssVars).toEqual(exportVarsFor('print'))
    expect(Object.keys(cssVars).length).toBeGreaterThan(0)
  })

  it('theme mode uses the scheme snapshot (defaults: default/night)', () => {
    const defaulted = buildExportStyles({ styleMode: 'theme', assets: assetsWith(null) })
    expect(defaulted.cssVars).toEqual(exportVarsFor({ schemeId: 'default', mode: 'night' }))
    const explicit = buildExportStyles({
      styleMode: 'theme',
      schemeId: 'default',
      themeMode: 'day',
      assets: assetsWith(null),
    })
    expect(explicit.cssVars).toEqual(exportVarsFor({ schemeId: 'default', mode: 'day' }))
  })

  it('both snapshots cover every var() referenced by export.css + syntax.css', () => {
    const referenced = [
      ...referencedVarNames(exportCss),
      ...referencedVarNames(syntaxCss),
    ]
    expect(referenced.length).toBeGreaterThan(0)
    for (const vars of [
      buildExportStyles({ styleMode: 'print', assets: assetsWith(null) }).cssVars,
      buildExportStyles({ styleMode: 'theme', assets: assetsWith(null) }).cssVars,
    ]) {
      const keys = Object.keys(vars)
      for (const name of referenced) {
        expect(keys, `missing variable ${name}`).toContain(name)
      }
    }
  })
})
