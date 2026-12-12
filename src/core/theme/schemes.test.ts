// ============================================================================
// core/theme/schemes.test.ts —— 配色方案单一数据源一致性（设计书 §3.3 / §16 M0a）
//
// 验证 generateSchemeVars 生成的 CSS 变量集合与现有 App.css 的 html.scheme-*
// 容器变量块**逐项一致**（§16 M0a：「写单测验证生成的变量集合与现有 App.css
// 的 html.scheme-* 块一致」）。这是把色值收敛到 schemes.ts 的安全网：
// M1 用生成结果替换 App.css 手写块时，本测试保证语义不漂移。
//
// 注：default 方案在 App.css 中无独立 html.scheme-default 块（走 :root），
// 故不参与逐块比对，仅校验其变量集合完整性。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import {
  COLOR_SCHEMES,
  COLOR_SCHEME_IDS,
  generateSchemeVars,
  mermaidThemeFor,
  wcoColorsFor,
  type ColorSchemeId,
} from './schemes'

const __dirname = dirname(fileURLToPath(import.meta.url))
// App.css 位于 src/src/App.css；本文件在 src/src/core/theme/ → 上两级
const appCss = readFileSync(resolve(__dirname, '../../App.css'), 'utf-8')

/** 解析 App.css 中 `html.scheme-X :is(.editor-container, ...) { ... }` 容器变量块 */
function parseSchemeVarBlocks(css: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {}
  const blockRe = /html\.scheme-(\w+)\s+:is\(\.editor-container[^)]*\)\s*\{([^}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = blockRe.exec(css)) !== null) {
    const id = m[1]
    const body = m[2]
    const vars: Record<string, string> = {}
    const varRe = /(--[\w-]+)\s*:\s*([^;]+);/g
    let v: RegExpExecArray | null
    while ((v = varRe.exec(body)) !== null) {
      vars[v[1]] = v[2].trim()
    }
    result[id] = vars
  }
  return result
}

const cssBlocks = parseSchemeVarBlocks(appCss)

const CONTAINER_VARS = [
  '--bg-primary',
  '--bg-secondary',
  '--bg-hover',
  '--bg-active',
  '--border',
  '--text-primary',
  '--text-secondary',
  '--text-muted',
  '--scrollbar',
  '--scrollbar-hover',
]

describe('schemes.ts ↔ App.css 容器变量块一致性', () => {
  it('App.css 中解析出 8 个 html.scheme-* 容器变量块（default 无独立块）', () => {
    const ids = Object.keys(cssBlocks).sort()
    expect(ids).toEqual(
      ['dracula', 'monokai', 'obsidian', 'purewhite', 'solarizedDark', 'solarizedLight', 'vsdark', 'zenburn'].sort(),
    )
  })

  for (const id of COLOR_SCHEME_IDS) {
    it(`${id}：generateSchemeVars 与 App.css 块逐项一致`, () => {
      const palette = COLOR_SCHEMES[id]
      const generated = generateSchemeVars(id)

      // 完整性：10 个容器变量都在
      for (const v of CONTAINER_VARS) {
        expect(generated[v], `missing ${v} for ${id}`).toBeTruthy()
      }

      if (palette.hasCssBlock) {
        const fromCss = cssBlocks[id]
        expect(fromCss, `App.css has no block for ${id}`).toBeTruthy()
        for (const v of CONTAINER_VARS) {
          expect(generated[v], `${id} ${v}`).toBe(fromCss[v])
        }
      }
    })
  }

  it('hasCssBlock=false 的方案（default）确实不在 App.css 块中', () => {
    const noBlock = COLOR_SCHEME_IDS.filter((id) => !COLOR_SCHEMES[id].hasCssBlock)
    expect(noBlock).toEqual(['default'])
    expect(cssBlocks['default']).toBeUndefined()
  })
})

describe('四向生成函数（M0a 落 CSS 变量 / WCO / mermaid 三向；CM6 Theme 留 M0b）', () => {
  it('每套方案都生成完整的 10 个 CSS 变量', () => {
    for (const id of COLOR_SCHEME_IDS) {
      const vars = generateSchemeVars(id)
      expect(Object.keys(vars).sort()).toEqual([...CONTAINER_VARS].sort())
    }
  })

  it('WCO 配色：有 wco 的方案返回非空，default 返回 null（跟随日/夜主题）', () => {
    expect(wcoColorsFor('default')).toBeNull()
    for (const id of COLOR_SCHEME_IDS) {
      if (id === 'default') continue
      const wco = wcoColorsFor(id)
      expect(wco).not.toBeNull()
      expect(wco!.color).toMatch(/^#[0-9a-f]{6}$/i)
      expect(wco!.symbolColor).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('mermaid theme：亮色方案 → default，深色方案 → dark', () => {
    expect(mermaidThemeFor('purewhite')).toBe('default')
    expect(mermaidThemeFor('solarizedLight')).toBe('default')
    expect(mermaidThemeFor('monokai')).toBe('dark')
    expect(mermaidThemeFor('vsdark')).toBe('dark')
    expect(mermaidThemeFor('default')).toBe('dark') // default 是暗色 catppuccin
  })
})

describe('色值格式（§3.3 单一数据源的门禁基础）', () => {
  it('所有 palette 色值均为合法十六进制色值', () => {
    const hex = /^#[0-9a-f]{6}$/i
    for (const id of COLOR_SCHEME_IDS) {
      const p = COLOR_SCHEMES[id]
      const fields: Array<keyof typeof p> = [
        'bgPrimary', 'bgSecondary', 'bgHover', 'bgActive', 'border',
        'textPrimary', 'textSecondary', 'textMuted', 'scrollbar', 'scrollbarHover',
        'editorBg', 'editorText', 'editorSelection',
        'titlebarBg', 'titlebarBorder', 'titlebarText', 'titlebarBtn',
      ]
      for (const f of fields) {
        expect(p[f], `${id}.${f}`).toMatch(hex)
      }
    }
  })
})

// 类型层面保证 ColorSchemeId 与 COLOR_SCHEME_IDS 同步（编译期检查）
const _typeCheck: ColorSchemeId[] = [...COLOR_SCHEME_IDS]
void _typeCheck