// ============================================================================
// lib/export/styles.ts -- export stylesheet assembly (plan v1 section 6.2)
//
// Single ?raw import site for the export stylesheet chain (A-P2-2): export.css
// (typography, zero color literals, var(--x) only) + syntax.css (op-* rules)
// are concatenated, optionally followed by the inlined KaTeX css from
// katex-css.buildKatexCss. The :root variable snapshot comes from the contract
// layer (theme-snapshot.exportVarsFor): `theme` mode takes scheme + day/night,
// `print` mode takes the print palette. `pageCss` carries the `@page` rule and
// is non-empty for PDF targets only (document.buildPrintPageCss).
//
// Measured runtime note (vite 5.4.21 / vitest 3.2.7, 2026-12-22): under vitest
// css `?raw` resolves to '' (SSR transform does not inline assets). Tests
// inject fs-read css text into the pure buildExportStyles; loadStyleAssets is
// locked against the measured vitest reality and verified on the build side in
// the container (export chunk contains the export.css body).
// ============================================================================

import exportCssText from '../../core/export/export.css?raw'
import syntaxCssText from '../../core/syntax/syntax.css?raw'
import { exportVarsFor, type ThemeMode } from '../../core/export/theme-snapshot'
import { buildPrintPageCss } from '../../core/export/document'
import type { PdfTargetOptions } from '../../core/export/types'
import type { ColorSchemeId } from '../../core/theme/schemes'

/** Raw stylesheet assets consumed by buildExportStyles via loadStyleAssets() */
export interface ExportStyleAssets {
  exportCss: string
  syntaxCss: string
}

/** Load the two ?raw stylesheets at the single sanctioned import site. */
export function loadStyleAssets(): ExportStyleAssets {
  return { exportCss: exportCssText, syntaxCss: syntaxCssText }
}

export interface BuildExportStylesInput {
  styleMode: 'theme' | 'print'
  schemeId?: ColorSchemeId
  themeMode?: ThemeMode
  pdf?: PdfTargetOptions | undefined
  assets: {
    exportCss: string
    syntaxCss: string
    katexCss: string | null
  }
}

export interface ExportStyles {
  cssVars: Record<string, string>
  css: string
  pageCss: string
}

/**
 * Assemble the export stylesheet triple (pure function):
 *   - cssVars: exportVarsFor('print') in print mode, else the scheme snapshot
 *     (schemeId defaults to 'default', themeMode to 'night');
 *   - css: exportCss + syntaxCss (+ katexCss appended when non-empty);
 *   - pageCss: buildPrintPageCss(pdf) for PDF targets, '' otherwise.
 */
export function buildExportStyles(input: BuildExportStylesInput): ExportStyles {
  const cssVars =
    input.styleMode === 'print'
      ? exportVarsFor('print')
      : exportVarsFor({ schemeId: input.schemeId ?? 'default', mode: input.themeMode ?? 'night' })

  const parts = [input.assets.exportCss, input.assets.syntaxCss]
  if (input.assets.katexCss !== null && input.assets.katexCss !== '') {
    parts.push(input.assets.katexCss)
  }

  return {
    cssVars,
    css: parts.join('\n'),
    pageCss: input.pdf ? buildPrintPageCss(input.pdf) : '',
  }
}
