// ============================================================================
// lib/export/katex-css.ts -- KaTeX stylesheet inlining for offline export
// (plan v1 section 5.4 / A-P1-2)
//
// The exported document is a standalone HTML file with CSP `font-src data:`:
// every `@font-face` src must become a single `url(<data URI>) format('woff2')`
// reference, dropping the `fonts/*.woff` / `*.ttf` fallbacks that would 404
// offline. The raw css text and the woff2 assets are loaded by Vite:
//   - `?raw` keeps katex.min.css as a string;
//   - `import.meta.glob('/node_modules/katex/dist/fonts/*.woff2', ...)` with
//     `exhaustive: true` is REQUIRED: Vite ignores node_modules globs otherwise
//     (measured: without the flag the map is empty). Font data URIs come from
//     the path-scoped `build.assetsInlineLimit` rule in vite.config.ts --
//     measured in Docker (vite 5.4.21 + katex 0.19.1, 2026-12-22): `?inline`
//     on glob assets has NO effect in vite build (only sub-4KB files were
//     inlined by the default rule), while the plain glob + path-scoped limit
//     inlines all 20 fonts as `data:font/woff2;base64,...`.
//
// Measured runtime note (vite 5.4.21 / vitest 3.2.7, 2026-12-22): under vitest
// the SSR transform returns '' for css `?raw` and /@fs/ file URLs for the
// glob -- data URIs are only produced by the real vite transform used in
// dev/build. katex-assets.test.ts locks the measured vitest reality, the
// vite.config regression guard, and the build contract (grep
// `data:font/woff2` in the built export chunk).
//
// Measured glob VALUE shapes (L2 defect D1 root cause, 2026-12-22):
//   - vite build: each glob entry is a MODULE NAMESPACE OBJECT
//     `Object.freeze(Object.defineProperty({ __proto__: null, default: <data
//     URI> }, ...))` -- NOT a string. The former `typeof value === 'string'`
//     filter silently dropped all 20 entries, so every @font-face kept its
//     relative `fonts/*.woff2` src and failed to load offline (FontFace
//     status `error`; E7 evidence: 20 @font-face, 0 data URIs in the export).
//     toFontMap() unwraps both shapes; unit-tested without a vite transform.
//   - vitest / node SSR transform: entries are plain strings.
// ============================================================================

import katexCssText from 'katex/dist/katex.min.css?raw'

const fontModules = import.meta.glob<unknown>('/node_modules/katex/dist/fonts/*.woff2', {
  eager: true,
  exhaustive: true,
}) as Record<string, unknown>

/** Assets needed by buildKatexCss: raw katex.min.css + filename -> data URI map */
export interface KatexAssets {
  cssText: string
  fonts: Record<string, string>
}

/**
 * Normalize one glob entry to its asset string: vite build wraps the data URI
 * in a module namespace object (`default` export), vitest/SSR hands over the
 * string directly. Anything else (no string payload) yields undefined.
 */
function globEntryValue(entry: unknown): string | undefined {
  if (typeof entry === 'string') return entry
  if (entry !== null && typeof entry === 'object') {
    const mod = entry as { default?: unknown }
    if (typeof mod.default === 'string') return mod.default
  }
  return undefined
}

/**
 * Extract the basename -> data URI map from glob modules. Pure function so the
 * measured build-shape behavior is unit-testable without a vite transform
 * (see the file header for both measured shapes).
 */
export function toFontMap(modules: Record<string, unknown>): Record<string, string> {
  const fonts: Record<string, string> = {}
  for (const key of Object.keys(modules)) {
    const value = globEntryValue(modules[key])
    if (typeof value === 'string' && value.length > 0) {
      fonts[key.slice(key.lastIndexOf('/') + 1)] = value
    }
  }
  return fonts
}

/**
 * Load KaTeX css/asset inputs for buildKatexCss. Font map keys are basenames
 * (e.g. `KaTeX_Main-Regular.woff2`) exactly as referenced by buildKatexCss.
 */
export function loadKatexAssets(): KatexAssets {
  return { cssText: katexCssText, fonts: toFontMap(fontModules) }
}

/** buildKatexCss result: rewritten css, overall success, missing font names */
export interface KatexCssResult {
  css: string
  /** false when at least one @font-face referenced a font absent from fontMap */
  ok: boolean
  /** missing font file basenames, deduplicated in first-seen order */
  missingFonts: string[]
}

const FONT_FACE_RE = /@font-face\s*\{[^}]*\}/g
const SRC_DECL_RE = /src\s*:\s*([^;}]*)(;?)/
const WOFF2_URL_RE = /url\(\s*["']?([^)"']+\.woff2)["']?\s*\)/i

function basename(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return idx >= 0 ? p.slice(idx + 1) : p
}

/**
 * Rewrite every `@font-face` src declaration to `url(<data URI>) format('woff2')`
 * (pure function, plan v1 section 5.4):
 *   - key = basename of the referenced woff2 file;
 *   - a font missing from fontMap keeps its ORIGINAL src declaration untouched,
 *     records the basename in missingFonts and flips ok to false (caller maps
 *     this to the non-blocking `katex-unavailable` export notice);
 *   - blocks without a woff2 reference are kept verbatim.
 */
export function buildKatexCss(cssText: string, fontMap: Record<string, string>): KatexCssResult {
  const missingFonts: string[] = []
  let ok = true
  const css = cssText.replace(FONT_FACE_RE, (block: string): string => {
    const srcMatch = block.match(SRC_DECL_RE)
    if (!srcMatch) return block
    const woff2Match = srcMatch[1].match(WOFF2_URL_RE)
    if (!woff2Match) return block
    const fileName = basename(woff2Match[1])
    const dataUri = fontMap[fileName]
    if (typeof dataUri !== 'string' || dataUri.length === 0) {
      if (!missingFonts.includes(fileName)) missingFonts.push(fileName)
      ok = false
      return block
    }
    return block.replace(SRC_DECL_RE, () => `src: url(${dataUri}) format('woff2');`)
  })
  return { css, ok, missingFonts }
}
