// ============================================================================
// semantic.test.ts —— 语义色层 / 领域色 / WCO fallback / 生成器接入 的值断言
// （设计书 §3.3 色值单一数据源 · M1 收尾「用户可见配色零变化」的 TS 侧证明）
//
// 本文件断言迁移后的数据源取值与「迁移前」的内联字面量逐一相同：
//   ① semantic.ts：UI 语义色（日/夜取自原 :root / .light 块）、固定效果色（日/夜同值，
//      逐字符复制原字面量）、亮色容器基础色（原 .light 块容器变量）、--text-tertiary；
//   ② note-colors.ts：COLOR_HEX / NOTE_COLORS / TAG_COLOR_PRESETS / DEFAULT_TAG_COLOR
//      与迁移前 constants.ts / SettingsPanel.tsx / App.tsx 的字面量一致；
//   ③ schemes.ts wcoFallbackFor()：日/夜 fallback 与原 App.tsx 内联字面量一致，且
//      wcoColorsFor('default') 仍为 null（既有约束）；
//   ④ 生成器：语义色 / 固定效果色 / .light 块已纳入 scheme-css 生成区。
// 任何一处取值漂移（迁移改色）都会使本文件变红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  SEMANTIC_VARS,
  LIGHT_CONTAINER_VARS,
  semanticVarsFor,
  type SemanticValue,
} from './semantic'
import { COLOR_SCHEMES, COLOR_SCHEME_IDS, wcoColorsFor, wcoFallbackFor } from './schemes'
import { NOTE_COLORS, COLOR_HEX, TAG_COLOR_PRESETS, DEFAULT_TAG_COLOR } from './note-colors'

async function loadGen(): Promise<any> {
  // scripts/lib/scheme-css.mjs 在 tsc include（["src"]）之外，静态 import 会触发 TS
  // 模块解析错误 → 动态 import（URL 变量，tsc 不解析，vite/vitest 正常）
  return await import(new URL('../../../scripts/lib/scheme-css.mjs', import.meta.url).href)
}

describe('① semantic.ts —— UI 语义色（日/夜两套，取自原 :root / .light 块）', () => {
  // 迁移前字面量：night = 原 App.css :root 块，day = 原 App.css .light 块
  const EXPECTED: Record<string, SemanticValue> = {
    '--accent': { day: '#6478b4', night: '#89b4fa' },
    '--accent-hover': { day: '#7b8ec4', night: '#74c7ec' },
    '--success': { day: '#40a02b', night: '#a6e3a1' },
    '--danger': { day: '#d20f39', night: '#f38ba8' },
    '--warning': { day: '#df8e1d', night: '#f9e2af' },
    '--pin-color': { day: '#daa520', night: '#c9a96e' },
  }
  for (const [cssVar, v] of Object.entries(EXPECTED)) {
    it(`${cssVar}：day/night === 原 :root / .light 字面量`, () => {
      expect(SEMANTIC_VARS[cssVar]).toEqual(v)
    })
  }

  it('--text-tertiary 为正式变量且日/夜同为 #888（原 fallback 生效值）', () => {
    expect(SEMANTIC_VARS['--text-tertiary']).toEqual({ day: '#888', night: '#888' })
  })
})

describe('① semantic.ts —— 固定效果色（日/夜同值，逐字符复制原字面量）', () => {
  // 抽样覆盖各色系（完整清单见 semantic.ts；此处验证「日/夜同值」结构与代表值）
  const SPOT = {
    '--danger-tint-3': 'rgba(243, 139, 168, 0.15)',
    '--danger-line-2': 'rgba(243, 139, 168, 0.3)',
    '--success-tint-1': 'rgba(166, 227, 161, 0.15)',
    '--expiring-tint': 'rgba(250, 179, 135, 0.15)',
    '--expiring-text': '#fab387',
    '--experimental-tint': 'rgba(255, 193, 7, 0.2)',
    '--experimental-text': '#ffb300',
    '--cm-search-match': 'rgba(255, 214, 0, 0.30)',
    '--search-preview-current-ring': 'rgba(255, 152, 0, 0.8)',
    '--accent-tint-4': 'rgba(137, 180, 250, 0.2)',
    '--cm-selection': 'rgba(80, 120, 200, 0.35)',
    '--surface-3': 'rgba(255, 255, 255, 0.04)',
    '--surface-8': 'rgba(255, 255, 255, 0.3)',
    '--shadow-3': 'rgba(0, 0, 0, 0.3)',
    '--shadow-5': 'rgba(0, 0, 0, 0.45)',
    '--switch-knob': '#ffffff',
    '--text-on-emphasis': 'white',
    '--debug-panel-bg': '#1e1e2e',
    '--debug-panel-text': '#cdd6f4',
    '--external-change-title': '#f9e2af',
  } as const
  for (const [cssVar, lit] of Object.entries(SPOT)) {
    it(`${cssVar} === ${lit}（日/夜同值）`, () => {
      expect(SEMANTIC_VARS[cssVar]).toEqual({ day: lit, night: lit })
    })
  }

  it('所有「效果色」变量 day === night（固定色不应随主题漂移）', () => {
    // UI 语义色除外——它们日/夜不同：accent/success/danger/warning/pin-color，
    // 以及 M5-3 P0-E 新增的语法包 tone 边条色 --op-tone-*（同属日/夜语义色，
    // success/warning 的 day 值为 WCAG 合规加深，night 与通用语义色一致）。
    const dayNight = new Set([
      '--accent', '--accent-hover', '--success', '--danger', '--warning', '--pin-color',
      '--op-tone-info', '--op-tone-success', '--op-tone-warning', '--op-tone-danger',
    ])
    for (const [cssVar, v] of Object.entries(SEMANTIC_VARS)) {
      if (dayNight.has(cssVar)) continue
      expect(v.day, `${cssVar} day===night`).toBe(v.night)
    }
  })
})

describe('① semantic.ts —— 亮色容器基础色（原 .light 块容器变量）', () => {
  const EXPECTED_LIGHT = {
    '--bg-primary': '#eff1f5',
    '--bg-secondary': '#e6e9ef',
    '--bg-hover': '#ccd0da',
    '--bg-active': '#bcc0cc',
    '--border': '#ccd0da',
    '--text-primary': '#4c4f69',
    '--text-secondary': '#5c5f77',
    '--text-muted': '#9ca0b0',
    '--scrollbar': '#ccd0da',
    '--scrollbar-hover': '#bcc0cc',
  }
  it('LIGHT_CONTAINER_VARS === 原 .light 块容器变量逐项', () => {
    expect(LIGHT_CONTAINER_VARS).toEqual(EXPECTED_LIGHT)
  })

  it('semanticVarsFor：night 含全部变量；day 仅含日/夜不同者（固定效果色不重复）', () => {
    const night = semanticVarsFor('night')
    const day = semanticVarsFor('day')
    expect(Object.keys(night).sort()).toEqual(Object.keys(SEMANTIC_VARS).sort())
    // day 子集 = 日/夜不同的变量（6 个 UI 语义色）
    const dayDiff = Object.entries(SEMANTIC_VARS).filter(([, v]) => v.day !== v.night).map(([k]) => k)
    expect(Object.keys(day).sort()).toEqual(dayDiff.sort())
    expect(day).not.toHaveProperty('--danger-tint-3') // 固定效果色不在 day 子集
    expect(night).toHaveProperty('--danger-tint-3')   // 但 night 子集含它（:root 输出）
  })
})

describe('② note-colors.ts —— 领域色与迁移前字面量一致', () => {
  it('NOTE_COLORS 顺序与枚举一致', () => {
    expect(NOTE_COLORS).toEqual(['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple'])
  })
  it('COLOR_HEX === 原 lib/constants.ts 字面量', () => {
    expect(COLOR_HEX).toEqual({
      default: 'transparent',
      red: '#f38ba8',
      orange: '#fab387',
      yellow: '#f9e2af',
      green: '#a6e3a1',
      blue: '#89b4fa',
      purple: '#cba6f7',
    })
  })
  it('TAG_COLOR_PRESETS === 原 SettingsPanel.tsx 字面量', () => {
    expect([...TAG_COLOR_PRESETS]).toEqual([
      '#888888', '#ef4444', '#f97316', '#eab308',
      '#22c55e', '#3b82f6', '#a855f7', '#ec4899',
    ])
  })
  it('DEFAULT_TAG_COLOR === 原 App.tsx createTag 字面量 #89b4fa（派生自 COLOR_HEX.blue）', () => {
    expect(DEFAULT_TAG_COLOR).toBe('#89b4fa')
    expect(DEFAULT_TAG_COLOR).toBe(COLOR_HEX.blue)
  })
})

describe('③ schemes.ts —— WCO fallback 与原 App.tsx 内联字面量一致', () => {
  it('wcoFallbackFor("night") === 原 dark 分支 { #181825, #cdd6f4 }', () => {
    expect(wcoFallbackFor('night')).toEqual({ color: '#181825', symbolColor: '#cdd6f4' })
  })
  it('wcoFallbackFor("day") === 原 light 分支 { #e6e9ef, #4c4f69 }', () => {
    expect(wcoFallbackFor('day')).toEqual({ color: '#e6e9ef', symbolColor: '#4c4f69' })
  })
  it('night fallback 派生自 default 调色板（非新字面量）', () => {
    const p = COLOR_SCHEMES.default
    expect(wcoFallbackFor('night').color).toBe(p.bgSecondary)
    expect(wcoFallbackFor('night').symbolColor).toBe(p.textPrimary)
  })
  it('wcoColorsFor("default") 仍为 null（跟随日/夜主题，既有约束不变）', () => {
    expect(wcoColorsFor('default')).toBeNull()
    for (const id of COLOR_SCHEME_IDS) {
      if (id === 'default') continue
      expect(wcoColorsFor(id), `${id} wco`).not.toBeNull()
    }
  })
})

describe('④ 生成器 —— 语义色 / 固定效果色 / .light 块纳入 scheme-css 生成区', () => {
  it('生成区含 .light 块，且其容器变量 === LIGHT_CONTAINER_VARS', async () => {
    const region = (await loadGen()).generateSchemeCssRegion() as string
    const m = /(^|\n)\.light\s*\{([^}]*)\}/.exec(region)
    expect(m, '生成区应有 .light 块').toBeTruthy()
    const body = m![2]
    for (const [cssVar, value] of Object.entries(LIGHT_CONTAINER_VARS)) {
      expect(body, `.light ${cssVar}`).toContain(`${cssVar}: ${value};`)
    }
  })

  it('生成区 :root 块含语义色 night 值与固定效果色', async () => {
    const region = (await loadGen()).generateSchemeCssRegion() as string
    const m = /(^|\n):root\s*\{([^}]*)\}/.exec(region)
    expect(m, '生成区应有 :root 块').toBeTruthy()
    const body = m![2]
    // UI 语义色 night
    expect(body).toContain('--accent: #89b4fa;')
    expect(body).toContain('--danger: #f38ba8;')
    // 固定效果色（night 值）
    expect(body).toContain('--danger-tint-3: rgba(243, 139, 168, 0.15);')
    expect(body).toContain('--shadow-3: rgba(0, 0, 0, 0.3);')
    expect(body).toContain('--text-tertiary: #888;')
  })

  it('.light 块只输出日/夜不同的语义色 day 值（固定效果色不重复）', async () => {
    const region = (await loadGen()).generateSchemeCssRegion() as string
    const m = /(^|\n)\.light\s*\{([^}]*)\}/.exec(region)
    const body = m![2]
    expect(body).toContain('--accent: #6478b4;') // day 语义色
    expect(body).not.toContain('--danger-tint-3') // 固定效果色不在 .light
  })
})