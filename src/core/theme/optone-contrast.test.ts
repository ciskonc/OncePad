// ============================================================================
// core/theme/optone-contrast.test.ts —— M5-3 P0-E：语法包 tone 边条对比度回归门禁
//
// 锁定两件事（方案 §6.5 / M5-IMPLEMENTATION §三 P0-E）：
//   ① --op-tone-{info,success,warning,danger} 在**规范组合**下 WCAG 非文本 ≥3:1：
//      day = 浅色容器（default .light / purewhite / solarizedLight，tone 背景按
//      syntax.css 实际取值：success/danger/info 为 tint 混容器、warning 为纯容器）；
//      night = 深色容器（default night + 6 套深色 scheme）。
//      交叉组合（day 语义色 × 深色容器 / night × 浅色容器；dayScheme/nightScheme
//      无浅深限制、18 组合全可达）属既有主题 wider 问题，固定 day/night 值数学上
//      无解，**不在本门禁范围**（见 M5-IMPLEMENTATION 记录）。
//   ② 契约：info/danger 与 night 值 == 对应通用语义色（视觉零变化）；syntax.css
//      的 4 个 tone 边条引用 var(--op-tone-*)（防止改回通用变量绕开门禁）。
//
// 颜色一律从 semantic.ts / schemes.ts 导入（本文件零色值字面量）；WCAG 2.x
// 相对亮度对比度公式与 scripts 探针（out/probe/p0e-full.mjs）同口径。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SEMANTIC_VARS, LIGHT_CONTAINER_VARS } from './semantic'
import { COLOR_SCHEMES, type ColorSchemeId } from './schemes'

// --- WCAG 计算（与探针同口径） ---------------------------------------------

interface Parsed { rgb: [number, number, number]; a: number }

function parseColor (c: string): Parsed {
  const s = c.trim()
  if (s.startsWith('#')) {
    const h = s.slice(1)
    const f = h.length === 3
      ? [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)]
      : [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
    return { rgb: [f[0], f[1], f[2]], a: 1 }
  }
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/.exec(s)
  if (!m) throw new Error('unparsed color: ' + s)
  return { rgb: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : +m[4] }
}

function blend (fg: Parsed, bg: [number, number, number]): [number, number, number] {
  return [
    fg.rgb[0] * fg.a + bg[0] * (1 - fg.a),
    fg.rgb[1] * fg.a + bg[1] * (1 - fg.a),
    fg.rgb[2] * fg.a + bg[2] * (1 - fg.a),
  ]
}

function relLum (rgb: [number, number, number]): number {
  const c = rgb.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

function contrast (c1: [number, number, number], c2: [number, number, number]): number {
  const l1 = relLum(c1), l2 = relLum(c2)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

// --- 模型：规范组合的容器背景与 tone 背景（与 App.css 生成区解析一致） -----

/** tone → 背景 tint 变量（syntax.css 实际取值；warning/neutral 无 tint） */
const TONE_TINT: Record<string, string | null> = {
  info: '--accent-tint-1',
  success: '--success-tint-1',
  warning: null,
  danger: '--danger-tint-1',
}
const TONE_VAR: Record<string, string> = {
  info: '--op-tone-info',
  success: '--op-tone-success',
  warning: '--op-tone-warning',
  danger: '--op-tone-danger',
}
const TONES = ['info', 'success', 'warning', 'danger'] as const

/** 容器背景（--bg-secondary）：非 default scheme 的 CSS 块优先于 .light/:root */
function containerBg (id: ColorSchemeId, mode: 'day' | 'night'): string {
  const p = COLOR_SCHEMES[id]
  if (p.hasCssBlock) return p.bgSecondary
  return mode === 'day' ? LIGHT_CONTAINER_VARS['--bg-secondary'] : p.bgSecondary
}

/** tone 实际背景 = tint（day===night）混容器背景 */
function toneBg (id: ColorSchemeId, mode: 'day' | 'night', tone: string): [number, number, number] {
  const bgRgb = parseColor(containerBg(id, mode)).rgb
  const tintVar = TONE_TINT[tone]
  if (!tintVar) return bgRgb
  return blend(parseColor(SEMANTIC_VARS[tintVar][mode]), bgRgb)
}

// 浅色/深色判定（与探针 p0e-full.mjs 同阈值；无中间地带）
const LIGHT_LUM = 0.5
const DARK_LUM = 0.18

function canonicalDaySchemes (): ColorSchemeId[] {
  return (Object.keys(COLOR_SCHEMES) as ColorSchemeId[])
    .filter((id) => relLum(parseColor(containerBg(id, 'day')).rgb) > LIGHT_LUM)
}
function canonicalNightSchemes (): ColorSchemeId[] {
  return (Object.keys(COLOR_SCHEMES) as ColorSchemeId[])
    .filter((id) => relLum(parseColor(containerBg(id, 'night')).rgb) < DARK_LUM)
}

// ---------------------------------------------------------------------------

describe('P0-E · --op-tone-* 规范组合边条对比度 ≥3:1（WCAG 1.4.11 非文本）', () => {
  it('day 规范组合：浅色容器（default .light / purewhite / solarizedLight）全 tone 达标', () => {
    const daySchemes = canonicalDaySchemes()
    // 防空集/漏集：default（无块→.light）+ purewhite + solarizedLight 必须都在
    expect(daySchemes).toContain('default')
    expect(daySchemes).toContain('purewhite')
    expect(daySchemes).toContain('solarizedLight')
    const fails: string[] = []
    for (const id of daySchemes) {
      for (const tone of TONES) {
        const accent = parseColor(SEMANTIC_VARS[TONE_VAR[tone]].day).rgb
        const c = contrast(accent, toneBg(id, 'day', tone))
        if (c < 3.0) fails.push(`${id}/${tone}: ${c.toFixed(2)}`)
      }
    }
    expect(fails).toEqual([])
  })

  it('night 规范组合：深色容器（default night + 6 套深色 scheme）全 tone 达标', () => {
    const nightSchemes = canonicalNightSchemes()
    expect(nightSchemes).toContain('default')
    expect(nightSchemes.length).toBeGreaterThanOrEqual(7)
    const fails: string[] = []
    for (const id of nightSchemes) {
      for (const tone of TONES) {
        const accent = parseColor(SEMANTIC_VARS[TONE_VAR[tone]].night).rgb
        const c = contrast(accent, toneBg(id, 'night', tone))
        if (c < 3.0) fails.push(`${id}/${tone}: ${c.toFixed(2)}`)
      }
    }
    expect(fails).toEqual([])
  })

  it('day 合规值相对原语义色仅加深（success/warning day 亮度下降；info/danger 相同）', () => {
    // 修复仅允许「保持色相加深」：新值亮度 < 原值亮度（success/warning day），
    // info/danger day 与原语义色完全一致（视觉零变化契约的另一面）。
    expect(relLum(parseColor(SEMANTIC_VARS['--op-tone-success'].day).rgb))
      .toBeLessThan(relLum(parseColor(SEMANTIC_VARS['--success'].day).rgb))
    expect(relLum(parseColor(SEMANTIC_VARS['--op-tone-warning'].day).rgb))
      .toBeLessThan(relLum(parseColor(SEMANTIC_VARS['--warning'].day).rgb))
  })
})

describe('P0-E · 契约：--op-tone-* 与通用语义色的关系', () => {
  it('4 个变量 day/night 成对存在', () => {
    for (const tone of TONES) {
      const v = SEMANTIC_VARS[TONE_VAR[tone]]
      expect(v, TONE_VAR[tone]).toBeTruthy()
      expect(typeof v.day).toBe('string')
      expect(typeof v.night).toBe('string')
    }
  })

  it('info/danger 全模式、success/warning 的 night == 对应通用语义色（视觉零变化）', () => {
    expect(SEMANTIC_VARS['--op-tone-info']).toEqual(SEMANTIC_VARS['--accent'])
    expect(SEMANTIC_VARS['--op-tone-danger']).toEqual(SEMANTIC_VARS['--danger'])
    expect(SEMANTIC_VARS['--op-tone-success'].night).toBe(SEMANTIC_VARS['--success'].night)
    expect(SEMANTIC_VARS['--op-tone-warning'].night).toBe(SEMANTIC_VARS['--warning'].night)
  })

  it('syntax.css 的 4 个 tone 边条引用 var(--op-tone-*)（不得改回通用语义色）', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const css = readFileSync(join(here, '..', 'syntax', 'syntax.css'), 'utf-8')
    for (const tone of TONES) {
      expect(css).toContain(`border-left-color: var(${TONE_VAR[tone]});`)
    }
    // 反向：tone 边条不得再直接引用通用语义色（neutral 的 --border 除外）
    expect(css).not.toMatch(/\.op-tone-(?:info|success|warning|danger)\s*\{[^}]*border-left-color:\s*var\(--(?:accent|success|warning|danger)\)/)
  })

  it('App.css 生成区含 --op-tone-* 的 day/night 值（gen-scheme-css 已重生成）', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const appCss = readFileSync(join(here, '..', '..', 'App.css'), 'utf-8')
    for (const tone of TONES) {
      expect(appCss).toContain(`--op-tone-${tone}: ${SEMANTIC_VARS[TONE_VAR[tone]].night};`)
      // day 值出现在 .light 块（day!==night 才输出；4 个变量 day/night 均不同）
      expect(appCss).toContain(`--op-tone-${tone}: ${SEMANTIC_VARS[TONE_VAR[tone]].day};`)
    }
  })
})