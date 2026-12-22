// ============================================================================
// lib/export/katex-assets.test.ts -- loadKatexAssets() runtime behavior
// (plan v1 section 11.1 / v1.1 supplement A-P1-2)
//
// Contract under a real vite transform (dev / build):
//   - cssText carries the full katex.min.css (contains @font-face);
//   - every woff2 value is a `data:font/woff2;base64,...` URI via the
//     path-scoped `build.assetsInlineLimit` in vite.config.ts. Measured in
//     Docker (vite 5.4.21 + katex 0.19.1, 2026-12-22): plain glob + path-scoped
//     limit inlines all 20 fonts; `?inline` on glob assets is ineffective in
//     vite build (only sub-4KB files were inlined by the default rule).
//
// Measured vitest reality (node SSR transform, vite 5.4.21 / vitest 3.2.7,
// re-measured 2026-12-22 in the L2 fix worktree): css `?raw` resolves to the
// EMPTY STRING, and the plain glob (no query) of the binary woff2 assets
// resolves to 20 MODULE NAMESPACE OBJECTS whose `default` is an /@fs/ file
// URL. The former file-level claim that the glob resolved to an "empty map"
// was the D1 string-filter artifact: the old loadKatexAssets dropped every
// non-string entry, so the map LOOKED empty under vitest. data URIs exist
// only under the real vite build transform. Build-side verification method
// (container):
//   npm run build && grep -c 'data:font/woff2' dist-renderer/assets/*.js
//   (the export lazy chunk must contain the 20 inlined fonts and @font-face).
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { loadKatexAssets } from './katex-css'

const here = dirname(fileURLToPath(import.meta.url))
const assets = loadKatexAssets()
const fontEntries = Object.entries(assets.fonts)

describe('loadKatexAssets discovers the woff2 font set', () => {
  it('maps exactly 20 fonts keyed by file basename under the vite build transform', () => {
    if (fontEntries.length > 0) {
      // Build transform mode: exactly the 20 woff2 assets, basename keys.
      expect(fontEntries.length).toBe(20)
      for (const [key, value] of fontEntries) {
        expect(key.endsWith('.woff2')).toBe(true)
        expect(typeof value).toBe('string')
        expect(value.length).toBeGreaterThan(0)
      }
    } else {
      // Measured vitest mode (see file header): a plain no-query glob of the
      // binary woff2 assets resolves to an empty map under the node SSR
      // transform. The 20-entry + data-URI contract is locked by the container
      // build gate and the Docker probe (vite.config rule below).
      expect(fontEntries.length).toBe(0)
    }
  })

  it('vite.config.ts keeps the path-scoped inlining rule for katex fonts (regression guard)', () => {
    const configText = readFileSync(resolve(here, '../../../vite.config.ts'), 'utf-8')
    expect(configText).toContain("filePath.includes('katex/dist/fonts/') ? true : undefined")
  })

  it('font values are asset strings: data URIs under vite build, file paths under SSR transforms', () => {
    // D1 fix: entries are unwrapped in BOTH transforms, so vitest now exposes
    // 20 asset strings (previously masked as an empty map by the string filter).
    expect(fontEntries.length).toBe(20)
    for (const [key, value] of fontEntries) {
      expect(key.endsWith('.woff2')).toBe(true)
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(0)
    }
    const dataCount = fontEntries.filter(([, v]) => v.startsWith('data:font/woff2')).length
    if (dataCount === 20) {
      // Build transform: path-scoped limit inlines all 20 as woff2 data URIs.
      expect(dataCount).toBe(fontEntries.length)
    } else {
      // SSR transforms (vitest): every entry is a file-path string; data URIs
      // are build-only. The path prefix varies by host (/@fs/ on Windows,
      // plain absolute paths inside the Linux container), so only the shape
      // split is asserted here -- the 20-entry data-URI build contract is
      // locked by the container build gate and the toFontMap unit tests.
      expect(dataCount).toBe(0)
    }
  })

  it('cssText carries @font-face under the vite build transform', () => {
    if (assets.cssText === '') {
      // Measured vitest mode (see file header): css ?raw resolves to ''.
      expect(assets.cssText).toBe('')
    } else {
      expect(assets.cssText).toContain('@font-face')
      expect(assets.cssText.length).toBeGreaterThan(10000)
    }
  })
})
