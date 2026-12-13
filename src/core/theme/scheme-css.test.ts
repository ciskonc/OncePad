// ============================================================================
// scheme-css.test.ts —— App.css 配色区生成库 + 单一数据源一致性
// （设计书 §3.3 色值单一数据源 / §24.4 前置 7；M1 门禁加固）
//
// 验证三件事：
//   ① generateSchemeCssRegion() 的结构：8 套 hasCssBlock 方案的容器块/编辑块、
//      7 套 hasTitlebarBlock 方案的标题栏块；default 无独立块；purewhite 无标题栏块。
//   ② 生成文本中的变量值 === generateSchemeVars(id)（生成不漂移）。
//   ③ 仓库 src/App.css 的标记区 === generateSchemeCssRegion()（npm test 级一致性：
//      有人手改 App.css 配色区或改 schemes.ts 不跑 gen 脚本，本文件即红）。
//
// 注：scripts/lib/scheme-css.mjs 在 tsc include（["src"]）之外，静态 import 会
// 触发 TS 模块解析错误 → 用动态 import（URL 变量，tsc 不解析，vite/vitest 正常）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { COLOR_SCHEME_IDS, COLOR_SCHEMES, generateSchemeVars } from './schemes'

const __dirname = dirname(fileURLToPath(import.meta.url))

async function loadLib(): Promise<any> {
  return await import(new URL('../../../scripts/lib/scheme-css.mjs', import.meta.url).href)
}

describe('generateSchemeCssRegion 结构（§3.3 四向生成的 CSS 变量向）', () => {
  it('8 套 hasCssBlock 方案都有容器块与编辑块；default 无任何独立块', async () => {
    const region = (await loadLib()).generateSchemeCssRegion() as string
    for (const id of COLOR_SCHEME_IDS) {
      const p = COLOR_SCHEMES[id]
      if (id === 'default') {
        expect(region).not.toContain('html.scheme-default')
        continue
      }
      expect(p.hasCssBlock, `${id} hasCssBlock`).toBe(true)
      expect(region).toContain(
        `html.scheme-${id} :is(.editor-container, .panel, .titlebar, .recent-files-palette) {`,
      )
      expect(region).toContain(`html.scheme-${id} .editor,`)
      expect(region).toContain(`html.scheme-${id} .md-preview {`)
      expect(region).toContain(`html.scheme-${id} .editor::selection {`)
    }
  })

  it('标题栏块只给 hasTitlebarBlock 的方案（purewhite/default 无：跟随容器变量）', async () => {
    const region = (await loadLib()).generateSchemeCssRegion() as string
    for (const id of COLOR_SCHEME_IDS) {
      const p = COLOR_SCHEMES[id]
      if (p.hasTitlebarBlock) {
        expect(region, `${id} titlebar`).toContain(`html.scheme-${id} .titlebar {`)
        expect(region).toContain(`html.scheme-${id} .titlebar-text {`)
        expect(region).toContain(`html.scheme-${id} .titlebar .btn {`)
      } else {
        expect(region, `${id} 不应有 titlebar 块`).not.toContain(`html.scheme-${id} .titlebar {`)
      }
    }
  })

  it('default 的 :root 容器变量块 === generateSchemeVars("default")', async () => {
    const region = (await loadLib()).generateSchemeCssRegion() as string
    const m = /(^|\n):root\s*\{([^}]*)\}/.exec(region)
    expect(m, '生成区应有 default :root 块').toBeTruthy()
    const body = m![2]
    for (const [cssVar, value] of Object.entries(generateSchemeVars('default'))) {
      expect(body, `default ${cssVar}`).toContain(`${cssVar}: ${value};`)
    }
  })
})

describe('生成文本变量值不漂移（=== generateSchemeVars）', () => {
  for (const id of COLOR_SCHEME_IDS) {
    it(`${id}：容器块变量逐项 === generateSchemeVars`, async () => {
      if (!COLOR_SCHEMES[id].hasCssBlock) return // default 走 :root（上一 describe 已验）
      const region = (await loadLib()).generateSchemeCssRegion() as string
      const blockRe = new RegExp(
        `html\\.scheme-${id}\\s+:is\\(\\.editor-container[^)]*\\)\\s*\\{([^}]*)\\}`,
      )
      const m = blockRe.exec(region)
      expect(m, `${id} 容器块缺失`).toBeTruthy()
      const body = m![1]
      for (const [cssVar, value] of Object.entries(generateSchemeVars(id))) {
        expect(body, `${id} ${cssVar}`).toContain(`${cssVar}: ${value};`)
      }
    })
  }
})

describe('仓库 src/App.css 标记区与 schemes.ts 同步（npm test 级一致性）', () => {
  it('App.css 存在 scheme-css 标记区', async () => {
    const lib = await loadLib()
    const appCss = readFileSync(resolve(__dirname, '../../App.css'), 'utf-8')
    expect(appCss).toContain(lib.REGION_BEGIN)
    expect(appCss).toContain(lib.REGION_END)
    expect(lib.extractRegion(appCss)).not.toBeNull()
  })

  it('App.css 标记区 === generateSchemeCssRegion()（手改配色区或改 schemes.ts 不跑 gen 即红）', async () => {
    const lib = await loadLib()
    const appCss = readFileSync(resolve(__dirname, '../../App.css'), 'utf-8')
    const extracted = lib.extractRegion(appCss)
    expect(extracted).toBe(lib.generateSchemeCssRegion().replace(/\n$/, ''))
  })
})