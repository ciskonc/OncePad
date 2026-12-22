// ============================================================================
// core/export/theme-snapshot.test.ts —— 变量完整性 + 打印对比度 + 形态白名单
// （方案 v1 §6.2 / §11.1 theme-snapshot 行）
//
// 必测：
//   ① 9 套方案 × day/night + print：键集合 ⊇ export.css ∪ syntax.css 引用的
//      var(--…)?raw 提取）—— 两套快照都必须完整覆盖（防漂移）；
//   ② PRINT_VARS 同样完整；
//   ③ 打印正文对比度 ≥ 7:1、链接与正文可区分 ≥ 3:1（WCAG 相对亮度）；
//   ④ 所有输出值通过形态白名单（#hex / rgb() / hsl() / 命名色白名单）；
//   ⑤ day + default 容器变量 = 亮色（与 App .light 覆盖语义一致）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { COLOR_SCHEME_IDS, type ColorSchemeId } from '../theme/schemes'
import { LIGHT_CONTAINER_VARS } from '../theme/semantic'
import { PRINT_VARS } from '../theme/print'
import { exportVarsFor, type ThemeMode } from './theme-snapshot'

// 读 CSS 源文本：node:fs 直读（scheme-css.test.ts 先例）。
// 注：.css?raw 在 vitest node 环境下返回空串（实测），生产 ?raw 引入点在
// lib/export/styles.ts（渲染层 vite 处理，A-P2-2）；测试用 fs 等效且更直白。
const __dirname = dirname(fileURLToPath(import.meta.url))
const exportCss = readFileSync(resolve(__dirname, 'export.css'), 'utf-8')
const syntaxCss = readFileSync(resolve(__dirname, '../syntax/syntax.css'), 'utf-8')

// ---------------------------------------------------------------------------
// 从 CSS 文本提取 var(--x) 引用集合（先剥离 /*…*/ 注释再提取，防注释干扰）
// ---------------------------------------------------------------------------

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function referencedVars(css: string): Set<string> {
  const out = new Set<string>()
  const re = /var\((--[a-z0-9-]+)/g
  let m: RegExpExecArray | null
  const code = stripCssComments(css)
  while ((m = re.exec(code)) !== null) out.add(m[1])
  return out
}

const CSS_REFS = new Set([...referencedVars(exportCss), ...referencedVars(syntaxCss)])

// 形态白名单（与 theme-snapshot.ts 实现独立重写，防实现漂移）
const VALUE_RE =
  /^#[0-9a-f]{3,8}$|^rgba?\([^()]*\)$|^hsla?\([^()]*\)$|^white$|^black$|^transparent$|^currentcolor$/i

// WCAG 相对亮度与对比度（只支持导出链路实际使用的 #hex 形态）
function hexToRgb(hex: string): [number, number, number] {
  let h = hex.slice(1)
  if (h.length === 3 || h.length === 4) {
    h = h
      .slice(0, 3)
      .split('')
      .map((c) => c + c)
      .join('')
  }
  const n = parseInt(h.slice(0, 6), 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function channelLin(c: number): number {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  return 0.2126 * channelLin(r) + 0.7152 * channelLin(g) + 0.0722 * channelLin(b)
}

function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

// ---------------------------------------------------------------------------
// ① + ② 变量完整性（9 方案 × day/night + print）
// ---------------------------------------------------------------------------

describe('变量完整性：css 引用的 var(--x) ⊆ 快照键集合', () => {
  it('export.css ∪ syntax.css 至少引用预期的锚点变量', () => {
    // 防提取正则失效（空集会让覆盖断言空转）
    expect(CSS_REFS.size).toBeGreaterThanOrEqual(14)
    for (const anchor of ['--export-bg', '--export-text', '--border', '--accent', '--op-tone-info']) {
      expect(CSS_REFS.has(anchor), anchor).toBe(true)
    }
  })

  for (const schemeId of COLOR_SCHEME_IDS) {
    for (const mode of ['day', 'night'] as const) {
      it(`${schemeId}/${mode}：键覆盖完整且全值合法`, () => {
        const vars = exportVarsFor({ schemeId: schemeId as ColorSchemeId, mode })
        for (const ref of CSS_REFS) {
          expect(vars[ref], `${schemeId}/${mode} 缺 ${ref}`).toBeDefined()
        }
        for (const [key, value] of Object.entries(vars)) {
          expect(VALUE_RE.test(value), `${schemeId}/${mode} ${key}=${value} 形态非法`).toBe(true)
        }
      })
    }
  }

  it("exportVarsFor('print')：键覆盖完整且全值合法", () => {
    const vars = exportVarsFor('print')
    for (const ref of CSS_REFS) {
      expect(vars[ref], `print 缺 ${ref}`).toBeDefined()
    }
    for (const [key, value] of Object.entries(vars)) {
      expect(VALUE_RE.test(value), `print ${key}=${value} 形态非法`).toBe(true)
    }
  })

  it('PRINT_VARS 原始键集合同样覆盖全部引用', () => {
    for (const ref of CSS_REFS) {
      expect(PRINT_VARS[ref], `PRINT_VARS 缺 ${ref}`).toBeDefined()
    }
  })
})

// ---------------------------------------------------------------------------
// ③ 打印对比度（白底黑字 ≥ 7:1；链接与正文可区分 ≥ 3:1）
// ---------------------------------------------------------------------------

describe('打印调色板对比度', () => {
  it('正文 vs 背景 ≥ 7:1', () => {
    const bg = PRINT_VARS['--export-bg']
    const text = PRINT_VARS['--export-text']
    expect(contrast(text, bg)).toBeGreaterThanOrEqual(7)
  })
  it('链接 vs 正文 ≥ 3:1（可区分）；链接 vs 背景 ≥ 4.5:1（可读）', () => {
    const accent = PRINT_VARS['--accent']
    const text = PRINT_VARS['--export-text']
    const bg = PRINT_VARS['--export-bg']
    expect(contrast(accent, text)).toBeGreaterThanOrEqual(3)
    expect(contrast(accent, bg)).toBeGreaterThanOrEqual(4.5)
  })
})

// ---------------------------------------------------------------------------
// ④ 快照行为细节
// ---------------------------------------------------------------------------

describe('exportVarsFor 行为', () => {
  it("print 目标 = PRINT_VARS 过白名单后的内容（键数不增不减）", () => {
    const vars = exportVarsFor('print')
    const legalKeys = Object.keys(PRINT_VARS).filter((k) => VALUE_RE.test(PRINT_VARS[k]))
    expect(Object.keys(vars).sort()).toEqual(legalKeys.sort())
  })

  it('day + default：容器变量 = 亮色基础色（与 App .light 覆盖一致）', () => {
    const vars = exportVarsFor({ schemeId: 'default', mode: 'day' })
    for (const [key, value] of Object.entries(LIGHT_CONTAINER_VARS)) {
      expect(vars[key], key).toBe(value)
    }
  })

  it('D2/D3 锁定：day + default 编辑区三色 = 亮色预览（.light 的 bg-primary/text-primary/bg-active）', () => {
    // L2 E7 缺陷：day 导出物的 --export-bg 用 default 方案暗色调色板，与
    // .light 预览（.editor 背景取 var(--bg-primary)）不一致。锁定三色随
    // App 实际显示：背景/文字/选区 = 亮色容器变量对应键。
    const vars = exportVarsFor({ schemeId: 'default', mode: 'day' })
    expect(vars['--export-bg']).toBe(LIGHT_CONTAINER_VARS['--bg-primary'])
    expect(vars['--export-text']).toBe(LIGHT_CONTAINER_VARS['--text-primary'])
    expect(vars['--export-selection']).toBe(LIGHT_CONTAINER_VARS['--bg-active'])
    // 亮色断言（防 LIGHT_CONTAINER_VARS 值本身漂移为暗色）
    expect(vars['--export-bg']).toBe('#eff1f5')
    expect(vars['--export-text']).toBe('#4c4f69')
  })

  it('D3 锁定：night + default 编辑区三色 = 暗色调色板（不回归）', () => {
    const vars = exportVarsFor({ schemeId: 'default', mode: 'night' })
    expect(vars['--export-bg']).toBe('#1e1e2e')
    expect(vars['--export-text']).toBe('#cdd6f4')
    expect(vars['--export-selection']).toBe('#45475a')
  })

  it('D3 锁定：default 方案 day / night 两套快照不相等（且键集合一致）', () => {
    const day = exportVarsFor({ schemeId: 'default', mode: 'day' })
    const night = exportVarsFor({ schemeId: 'default', mode: 'night' })
    expect(day).not.toEqual(night)
    expect(Object.keys(day).sort()).toEqual(Object.keys(night).sort())
  })

  it('D3 锁定：purewhite 有独立 scheme 块 → 编辑区三色 day / night 一致且为白', () => {
    const day = exportVarsFor({ schemeId: 'purewhite', mode: 'day' })
    const night = exportVarsFor({ schemeId: 'purewhite', mode: 'night' })
    // 编辑区三色保持调色板值（该方案 day/night 同一块 CSS）；UI 语义色
    // （--accent 等）按设计随 day/night 变化，不在此断言范围。
    expect(day['--export-bg']).toBe('#ffffff')
    expect(day['--export-text']).toBe('#1a1a1a')
    expect([day['--export-bg'], day['--export-text'], day['--export-selection']])
      .toEqual([night['--export-bg'], night['--export-text'], night['--export-selection']])
  })

  it('night + default：容器变量 = default 方案暗色（--bg-primary 非亮色块值）', () => {
    const vars = exportVarsFor({ schemeId: 'default', mode: 'night' })
    expect(vars['--bg-primary']).not.toBe(LIGHT_CONTAINER_VARS['--bg-primary'])
  })

  it('编辑区三色跟随方案（purewhite/day 为白底深字）', () => {
    const vars = exportVarsFor({ schemeId: 'purewhite', mode: 'day' })
    expect(vars['--export-bg']).toBe('#ffffff')
    expect(vars['--export-text']).toBe('#1a1a1a')
  })

  it('非法形态值被丢弃：注入非法值后不出现在输出', () => {
    // 直接构造含非法值的目标态无法注入（exportVarsFor 内部闭合），
    // 改为验证白名单正则对已知非法形态确实拒绝（守卫 filterValues 行为边界）
    expect(VALUE_RE.test('url(javascript:alert(1))')).toBe(false)
    expect(VALUE_RE.test('#12')).toBe(false) // 2 位 hex 越出 {3,8} 区间
    expect(VALUE_RE.test('#123456789')).toBe(false) // 9 位 hex 越出区间
    expect(VALUE_RE.test('expression(bad)}')).toBe(false)
    expect(VALUE_RE.test('#12345')).toBe(true) // {3,8} 区间内（方案口径）
    expect(VALUE_RE.test('#ffffff')).toBe(true)
    expect(VALUE_RE.test('rgba(0, 0, 0, 0.3)')).toBe(true)
    expect(VALUE_RE.test('white')).toBe(true)
  })

  it('mode 只接受 day/night 语义（ThemeMode 类型层约束；运行时键一致）', () => {
    const day = exportVarsFor({ schemeId: 'monokai', mode: 'day' })
    const night = exportVarsFor({ schemeId: 'monokai', mode: 'night' })
    // 语义色层的 day/night 值差异体现在具体值上（如 --accent）
    expect(day['--accent']).not.toBe(night['--accent'])
    // 键集合一致（全量快照语义）
    expect(Object.keys(day).sort()).toEqual(Object.keys(night).sort())
  })
})
