// ============================================================================
// core/theme/schemes.ts —— 配色方案唯一数据源（设计书 §3.1 theme/ / §3.3 硬约束）
//
// §3.3：「色值只允许出现在 core/theme/schemes.ts」—— 审查发现主题原先有 4 个
// 真相源（App.css scheme-* 块、App.tsx SCHEME_WCO_COLORS、constants.ts COLOR_HEX、
// 主进程 WCO 同步），本文件把 9 套方案的色值收敛为单一数据源，并给出四向生成
// 函数（CSS 变量 / CM6 Theme / WCO overlay / mermaid theme）的 M0a 部分。
//
// M0a 范围：只落数据源与生成函数 + 单测验证与 App.css 一致；
// **不立刻改 App.css 的使用方式**（CSS 接入放 M1）。
// 单测（schemes.test.ts）验证 generateSchemeVars 与 App.css 的 html.scheme-* 块一致。
//
// M1 收尾：新增 wcoFallbackFor() —— default 方案（wco=null）时 WCO 原生窗口按钮的
// 日/夜 fallback 配色。取值派生自本文件 default 调色板（night）与 semantic.ts 亮色
// 基础色（day），不引入新字面量；App.tsx 与（后续接线的）electron/main.ts 均改用本
// 函数，消除渲染层/主进程的颜色字面量。wcoColorsFor('default') 仍返回 null（跟随日/夜）。
// ============================================================================

// 注：带 .ts 扩展名 —— scripts/lib/scheme-css.mjs 经 Node 原生类型剥离加载本文件时，
// ESM 解析要求完整扩展名；tsconfig 已启用 allowImportingTsExtensions + noEmit，
// tsc / Vite / vitest 同样接受此写法。
import { LIGHT_CONTAINER_VARS } from './semantic.ts'

/** 9 套配色方案 ID（与 SettingsPanel.tsx COLOR_SCHEMES 一致；default 走 :root 日/夜主题） */
export const COLOR_SCHEME_IDS = [
  'default',
  'purewhite',
  'monokai',
  'dracula',
  'obsidian',
  'zenburn',
  'solarizedDark',
  'solarizedLight',
  'vsdark',
] as const

export type ColorSchemeId = (typeof COLOR_SCHEME_IDS)[number]

/**
 * 单套方案的完整色值。
 * 字段命名与 App.css 的 CSS 变量一一对应（kebab-case ↔ camelCase）。
 */
export interface SchemePalette {
  // --- 容器 CSS 变量（html.scheme-X :is(.editor-container,.panel,.titlebar,.recent-files-palette)）---
  bgPrimary: string
  bgSecondary: string
  bgHover: string
  bgActive: string
  border: string
  textPrimary: string
  textSecondary: string
  textMuted: string
  scrollbar: string
  scrollbarHover: string
  // --- 编辑区（html.scheme-X .editor, .md-preview）---
  editorBg: string
  editorText: string
  editorSelection: string
  // --- 标题栏（html.scheme-X .titlebar）---
  titlebarBg: string
  titlebarBorder: string
  titlebarText: string
  titlebarBtn: string
  // --- WCO 原生窗口按钮配色（App.tsx SCHEME_WCO_COLORS）；null = 跟随日/夜主题（default 方案）---
  wco: { color: string; symbolColor: string } | null
  /** 该方案在 App.css 中是否有独立 html.scheme-X 块（default 无，走 :root） */
  hasCssBlock: boolean
  /** 该方案是否有独立 html.scheme-X .titlebar 块（purewhite/default 无：标题栏跟随容器变量） */
  hasTitlebarBlock: boolean
}

// 色值唯一来源 —— 以下字面量是全项目色值的合法落点（§3.3 门禁白名单）。
export const COLOR_SCHEMES: Record<ColorSchemeId, SchemePalette> = {
  // default：无独立 scheme 块，色值取自 App.css :root（暗色 catppuccin）。
  // 编辑区/标题栏无独立定义，取 :root 变量值；selection 取 --bg-active（推断值，M1 接入时复核）。
  default: {
    bgPrimary: '#1e1e2e', bgSecondary: '#181825', bgHover: '#313244', bgActive: '#45475a',
    border: '#313244', textPrimary: '#cdd6f4', textSecondary: '#a6adc8', textMuted: '#585b70',
    scrollbar: '#313244', scrollbarHover: '#45475a',
    editorBg: '#1e1e2e', editorText: '#cdd6f4', editorSelection: '#45475a',
    titlebarBg: '#181825', titlebarBorder: '#313244', titlebarText: '#cdd6f4', titlebarBtn: '#a6adc8',
    wco: null,
    hasCssBlock: false,
    hasTitlebarBlock: false,
  },
  purewhite: {
    bgPrimary: '#ffffff', bgSecondary: '#f5f5f5', bgHover: '#ebebeb', bgActive: '#d9d9d9',
    border: '#e0e0e0', textPrimary: '#1a1a1a', textSecondary: '#444444', textMuted: '#8a8a8a',
    scrollbar: '#e0e0e0', scrollbarHover: '#d0d0d0',
    editorBg: '#ffffff', editorText: '#1a1a1a', editorSelection: '#bcd5ff',
    // purewhite 无独立 titlebar 块：跟随容器变量（M1 接入时以生成结果为准）
    titlebarBg: '#f5f5f5', titlebarBorder: '#e0e0e0', titlebarText: '#1a1a1a', titlebarBtn: '#444444',
    wco: { color: '#ffffff', symbolColor: '#1a1a1a' },
    hasCssBlock: true,
    hasTitlebarBlock: false,
  },
  monokai: {
    bgPrimary: '#272822', bgSecondary: '#1e1f1c', bgHover: '#3e3d32', bgActive: '#49483e',
    border: '#3a3a35', textPrimary: '#f8f8f2', textSecondary: '#b8b8ad', textMuted: '#7f7f75',
    scrollbar: '#3a3a35', scrollbarHover: '#49483e',
    editorBg: '#272822', editorText: '#f8f8f2', editorSelection: '#49483e',
    titlebarBg: '#1e1f1c', titlebarBorder: '#31322d', titlebarText: '#b8b8ad', titlebarBtn: '#c9c9bf',
    wco: { color: '#1e1f1c', symbolColor: '#f8f8f2' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  dracula: {
    bgPrimary: '#282a36', bgSecondary: '#21222c', bgHover: '#44475a', bgActive: '#4b4e63',
    border: '#3b3d52', textPrimary: '#f8f8f2', textSecondary: '#b8b8c8', textMuted: '#7c7f96',
    scrollbar: '#3b3d52', scrollbarHover: '#44475a',
    editorBg: '#282a36', editorText: '#f8f8f2', editorSelection: '#44475a',
    titlebarBg: '#21222c', titlebarBorder: '#343546', titlebarText: '#b8b8c8', titlebarBtn: '#c9c9dd',
    wco: { color: '#21222c', symbolColor: '#f8f8f2' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  obsidian: {
    bgPrimary: '#282b2e', bgSecondary: '#222628', bgHover: '#3a3f43', bgActive: '#474d51',
    border: '#35393c', textPrimary: '#e0e2e4', textSecondary: '#a8acb0', textMuted: '#767b7e',
    scrollbar: '#35393c', scrollbarHover: '#474d51',
    editorBg: '#282b2e', editorText: '#e0e2e4', editorSelection: '#3d4145',
    titlebarBg: '#222628', titlebarBorder: '#35393c', titlebarText: '#a8acb0', titlebarBtn: '#b9bdc1',
    wco: { color: '#222628', symbolColor: '#e0e2e4' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  zenburn: {
    bgPrimary: '#3f3f3f', bgSecondary: '#383834', bgHover: '#4f4f4a', bgActive: '#5a5a54',
    border: '#4a4a44', textPrimary: '#dcdccc', textSecondary: '#b0b09a', textMuted: '#808071',
    scrollbar: '#4a4a44', scrollbarHover: '#5a5a54',
    editorBg: '#3f3f3f', editorText: '#dcdccc', editorSelection: '#494949',
    titlebarBg: '#383834', titlebarBorder: '#4a4a44', titlebarText: '#b0b09a', titlebarBtn: '#c2c2ac',
    wco: { color: '#383834', symbolColor: '#dcdccc' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  solarizedDark: {
    bgPrimary: '#002b36', bgSecondary: '#01323d', bgHover: '#073642', bgActive: '#0a4653',
    border: '#0a4552', textPrimary: '#93a1a1', textSecondary: '#7d9298', textMuted: '#4f6a72',
    scrollbar: '#0a4552', scrollbarHover: '#0a4653',
    editorBg: '#002b36', editorText: '#93a1a1', editorSelection: '#274642',
    titlebarBg: '#01323d', titlebarBorder: '#0a4552', titlebarText: '#7d9298', titlebarBtn: '#93a1a1',
    wco: { color: '#01323d', symbolColor: '#93a1a1' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  solarizedLight: {
    bgPrimary: '#fdf6e3', bgSecondary: '#eee8d5', bgHover: '#e4dcc3', bgActive: '#d9cfb8',
    border: '#d9cfb8', textPrimary: '#586e75', textSecondary: '#657b83', textMuted: '#93a1a1',
    scrollbar: '#d9cfb8', scrollbarHover: '#d9cfb8',
    editorBg: '#fdf6e3', editorText: '#586e75', editorSelection: '#eee8d5',
    titlebarBg: '#eee8d5', titlebarBorder: '#d9cfb8', titlebarText: '#657b83', titlebarBtn: '#586e75',
    wco: { color: '#eee8d5', symbolColor: '#586e75' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
  vsdark: {
    bgPrimary: '#1e1e1e', bgSecondary: '#181818', bgHover: '#2d2d2d', bgActive: '#373737',
    border: '#2d2d2d', textPrimary: '#d4d4d4', textSecondary: '#a8a8a8', textMuted: '#6e6e6e',
    scrollbar: '#2d2d2d', scrollbarHover: '#373737',
    editorBg: '#1e1e1e', editorText: '#d4d4d4', editorSelection: '#264f78',
    titlebarBg: '#181818', titlebarBorder: '#2d2d2d', titlebarText: '#a8a8a8', titlebarBtn: '#c5c5c5',
    wco: { color: '#181818', symbolColor: '#d4d4d4' },
    hasCssBlock: true,
    hasTitlebarBlock: true,
  },
}

/** 容器 CSS 变量名 ↔ palette 字段映射（生成函数的唯一映射表） */
const VAR_MAP: Record<string, keyof SchemePalette> = {
  '--bg-primary': 'bgPrimary',
  '--bg-secondary': 'bgSecondary',
  '--bg-hover': 'bgHover',
  '--bg-active': 'bgActive',
  '--border': 'border',
  '--text-primary': 'textPrimary',
  '--text-secondary': 'textSecondary',
  '--text-muted': 'textMuted',
  '--scrollbar': 'scrollbar',
  '--scrollbar-hover': 'scrollbarHover',
}

/**
 * 生成某方案的容器 CSS 变量集合（§3.3 四向生成之一：CSS 变量）。
 * M1 接入 App.css 时用它替换手写的 html.scheme-* 变量块。
 */
export function generateSchemeVars(id: ColorSchemeId): Record<string, string> {
  const p = COLOR_SCHEMES[id]
  const out: Record<string, string> = {}
  for (const [cssVar, field] of Object.entries(VAR_MAP)) {
    out[cssVar] = p[field] as string
  }
  return out
}

/** 生成编辑区规则文本（html.scheme-X .editor, .md-preview { background; color } + ::selection） */
export function generateEditorCss(id: ColorSchemeId): string {
  const p = COLOR_SCHEMES[id]
  return [
    `html.scheme-${id} .editor,`,
    `html.scheme-${id} .md-preview {`,
    `  background: ${p.editorBg};`,
    `  color: ${p.editorText};`,
    `}`,
    `html.scheme-${id} .editor::selection { background: ${p.editorSelection}; }`,
  ].join('\n')
}

/** 生成标题栏规则文本（background / border-bottom-color / text / btn） */
export function generateTitlebarCss(id: ColorSchemeId): string {
  const p = COLOR_SCHEMES[id]
  return [
    `html.scheme-${id} .titlebar { background: ${p.titlebarBg}; border-bottom-color: ${p.titlebarBorder}; }`,
    `html.scheme-${id} .titlebar-text { color: ${p.titlebarText}; }`,
    `html.scheme-${id} .titlebar .btn { color: ${p.titlebarBtn}; }`,
  ].join('\n')
}

/** 生成 WCO 原生按钮配色（§3.3 四向生成之一：WCO overlay）；default 返回 null（跟随日/夜主题） */
export function wcoColorsFor(id: ColorSchemeId): { color: string; symbolColor: string } | null {
  return COLOR_SCHEMES[id].wco
}

/** mermaid theme 映射（§8.1「主题」行：由本文件统一给出 'dark' | 'default'） */
export function mermaidThemeFor(id: ColorSchemeId): 'dark' | 'default' {
  // 亮色方案 → mermaid 'default'，其余（深色，含 default 暗色主题）→ mermaid 'dark'
  const lightSchemes: ReadonlySet<ColorSchemeId> = new Set(['purewhite', 'solarizedLight'])
  return lightSchemes.has(id) ? 'default' : 'dark'
}

/**
 * default 方案（wcoColorsFor 返回 null）时，WCO 原生窗口按钮的日/夜 fallback 配色。
 * §3.3 四向生成的 WCO 向之「主题 fallback」分支：
 *   - night：取 default 调色板的 bgSecondary（底）/ textPrimary（符号）；
 *   - day  ：取 semantic.ts 亮色基础色的 --bg-secondary / --text-primary。
 * 取值与迁移前 App.tsx / electron/main.ts 的内联字面量逐一一致（零变化）。
 * 后续接线点：electron/main.ts 的 titleBarOverlay 与 create-tag 默认色改读本函数/领域色。
 */
export function wcoFallbackFor(mode: 'day' | 'night'): { color: string; symbolColor: string } {
  if (mode === 'night') {
    const p = COLOR_SCHEMES.default
    return { color: p.bgSecondary, symbolColor: p.textPrimary }
  }
  return {
    color: LIGHT_CONTAINER_VARS['--bg-secondary'],
    symbolColor: LIGHT_CONTAINER_VARS['--text-primary'],
  }
}