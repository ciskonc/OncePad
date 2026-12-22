// ============================================================================
// lib/export/katex-css.test.ts -- buildKatexCss font inlining contract
// (plan v1 section 11.1 katex-css row / v1.1 supplement A-P1-2)
//
// Uses the REAL katex.min.css from node_modules (node:fs) so the fixture can
// never drift from the shipped stylesheet, plus a synthetic fontMap of data
// URIs. Locks: all 20 @font-face blocks rewritten to a single woff2 data URI,
// zero `fonts/` residue, zero woff/ttf fallbacks, missing font -> original
// declaration kept + ok:false + missingFonts entry.
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { buildKatexCss, toFontMap } from './katex-css'

const here = dirname(fileURLToPath(import.meta.url))
const katexCssPath = resolve(here, '../../../node_modules/katex/dist/katex.min.css')
const realCss = readFileSync(katexCssPath, 'utf-8')

/** Extract every referenced woff2 basename from the css itself (self-adapting) */
function referencedWoff2Names(css: string): string[] {
  const names: string[] = []
  const re = /url\(\s*["']?([^)"']+\.woff2)["']?\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(css)) !== null) {
    const p = m[1]
    names.push(p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1))
  }
  return names
}

const allNames = referencedWoff2Names(realCss)

function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let idx = haystack.indexOf(needle)
  while (idx >= 0) {
    count++
    idx = haystack.indexOf(needle, idx + needle.length)
  }
  return count
}

function fakeFontMap(names: readonly string[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const name of names) map[name] = `data:font/woff2;base64,${name}`
  return map
}

describe('buildKatexCss rewrites @font-face src to woff2 data URIs', () => {
  it('all 20 font faces become single data-URI woff2 sources', () => {
    expect(allNames.length).toBe(20)
    const { css, ok, missingFonts } = buildKatexCss(realCss, fakeFontMap(allNames))
    expect(ok).toBe(true)
    expect(missingFonts).toEqual([])
    expect(countOccurrences(css, '@font-face')).toBe(20)
    expect(countOccurrences(css, 'url(data:font/woff2;base64,')).toBe(20)
    expect(countOccurrences(css, "format('woff2')")).toBe(20)
    expect(css).not.toContain('fonts/')
    expect(css).not.toContain('.ttf')
    expect(css).not.toContain('format("woff")')
    expect(css).not.toContain('.woff)')
  })

  it('keeps non-font-face content verbatim', () => {
    const { css } = buildKatexCss(realCss, fakeFontMap(allNames))
    const originalTail = realCss.slice(realCss.indexOf('@font-face'))
    // Everything before the first @font-face block must survive untouched.
    expect(css.startsWith(realCss.slice(0, realCss.indexOf('@font-face')))).toBe(true)
    expect(css.length).toBeGreaterThan(0)
    expect(originalTail.length).toBeGreaterThan(0)
    // Font family declarations survive the src rewrite.
    expect(css).toContain('font-family:KaTeX_Main')
  })

  it('missing font keeps the original declaration and reports ok:false', () => {
    const missing = allNames[0]
    const partial = fakeFontMap(allNames.filter((n) => n !== missing))
    const { css, ok, missingFonts } = buildKatexCss(realCss, partial)
    expect(ok).toBe(false)
    expect(missingFonts).toEqual([missing])
    // The untouched declaration still references the relative font path.
    expect(css).toContain(`url(fonts/${missing})`)
    // The other 19 are still inlined.
    expect(countOccurrences(css, 'url(data:font/woff2;base64,')).toBe(19)
  })

  it('missing-font entries are deduplicated', () => {
    const missing = allNames[0]
    const partial = fakeFontMap(allNames.filter((n) => n !== missing))
    // Run twice on the same input shape to simulate repeated references.
    const doubled = realCss + '\n' + realCss
    const { missingFonts } = buildKatexCss(doubled, partial)
    expect(missingFonts.filter((n) => n === missing).length).toBe(1)
  })

  it('blocks without a woff2 reference stay verbatim and keep ok:true', () => {
    const synthetic = '@font-face{font-family:X;src:url(fonts/X.woff) format("woff")}\n.katex{display:block}'
    const { css, ok, missingFonts } = buildKatexCss(synthetic, {})
    expect(ok).toBe(true)
    expect(missingFonts).toEqual([])
    expect(css).toBe(synthetic)
  })
})

// ---------------------------------------------------------------------------
// D1 regression lock: vite build wraps every glob asset in a MODULE NAMESPACE
// OBJECT (`default` export), not a string. The former string-only filter
// dropped all 20 fonts, kept relative `fonts/*.woff2` srcs in the export and
// made KaTeX fonts fail offline (L2 E2/E3/E7: FontFace status `error`).
// Measured shapes are documented in katex-css.ts; these tests lock both.
// ---------------------------------------------------------------------------

describe('toFontMap unwraps both measured vite glob entry shapes', () => {
  const PATH = '/node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2'
  const NAME = 'KaTeX_Main-Regular.woff2'

  /** Exact production vite build shape (measured in the built export chunk). */
  function buildShape(defaultExport: unknown): unknown {
    return Object.freeze(
      Object.defineProperty({ __proto__: null, default: defaultExport }, Symbol.toStringTag, { value: 'Module' }),
    )
  }

  it('vite build shape: module namespace object unwraps to its default data URI', () => {
    const map = toFontMap({ [PATH]: buildShape('data:font/woff2;base64,AAA') })
    expect(map[NAME]).toBe('data:font/woff2;base64,AAA')
  })

  it('vitest/SSR shape: plain string entries pass through verbatim', () => {
    const map = toFontMap({ [PATH]: 'data:font/woff2;base64,BBB' })
    expect(map[NAME]).toBe('data:font/woff2;base64,BBB')
  })

  it('entries without a string payload are dropped, never poison the map', () => {
    const map = toFontMap({ [PATH]: buildShape(123), [PATH + '.x']: null })
    expect(Object.keys(map)).toEqual([])
  })

  it('END-TO-END D1 lock: build-shape font map inlines all 20 faces, zero fonts/ residue', () => {
    const shape: Record<string, unknown> = {}
    for (const name of allNames) {
      shape[`/node_modules/katex/dist/fonts/${name}`] = buildShape(`data:font/woff2;base64,${name}`)
    }
    const { css, ok } = buildKatexCss(realCss, toFontMap(shape))
    expect(ok).toBe(true)
    expect(countOccurrences(css, 'url(data:font/woff2;base64,')).toBe(20)
    expect(countOccurrences(css, "format('woff2')")).toBe(20)
    expect(css).not.toContain('fonts/')
    expect(css).not.toContain('.woff)')
    expect(css).not.toContain('.ttf')
  })
})
