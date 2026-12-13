// ============================================================================
// scripts/lib/scheme-css.mjs —— App.css 配色区生成库（设计书 §3.3 / §24.4 前置 7）
//
// 色值单一数据源 = src/core/theme/schemes.ts（9 套方案调色板）+ semantic.ts（UI 语义色 /
// 固定效果色 / 亮色容器基础色）。本库从它们生成 App.css 的配色区：
//   - default 方案 :root 块 = 夜间容器变量（schemes.ts default 调色板）+ UI 语义色与
//     固定效果色（semantic.ts 的 night 值；固定效果色日/夜同值，仅此处定义一次）；
//   - default 亮色 .light 块 = 日间容器变量（semantic.ts 亮色基础色）+ 日/夜不同的语义色
//     （semantic.ts 的 day 值）；
//   - 8 套 hasCssBlock 方案的容器变量块 / 编辑区块 / 标题栏块（purewhite 无
//     标题栏块，跟随容器变量；default 无任何独立 scheme 块）。
//
// 生成区以 REGION_BEGIN / REGION_END 标记包裹，写回 src/App.css。
// gen-scheme-css.mjs 负责写入；check-architecture.mjs 负责校验「App.css 生成区
// === 生成函数输出」，防止手写漂移（漂移即门禁 FAIL，强制回到 schemes.ts 修改）。
//
// 运行要求：Node ≥ 23.6（直接 import .ts，依赖 Node 原生类型剥离；schemes.ts
// 无 enum/namespace/装饰器等需要转换的语法）。开发环境 Node 24。
//
// 注：schemes.ts 所在包未声明 "type": "module"（不宜声明 —— 主进程工具链依赖
// CJS），node 原生剥离导入 .ts 时会打 MODULE_TYPELESS_PACKAGE_JSON 性能警告。
// 静态 import 提升早于任何可执行代码，故警告抑制必须在本模块体最前、并以
// 动态 import 引入 schemes.ts（本模块是所有消费方 import 链中最早执行代码处）。
process.removeAllListeners('warning')
process.on('warning', (w) => {
  if (w.code !== 'MODULE_TYPELESS_PACKAGE_JSON') console.warn(w.message)
})

const {
  COLOR_SCHEME_IDS,
  COLOR_SCHEMES,
  generateSchemeVars,
  generateEditorCss,
  generateTitlebarCss,
} = await import('../../src/core/theme/schemes.ts')
// M1 收尾：语义色层（UI 语义色 + 固定效果色 + 亮色容器基础色）与 schemes.ts 同源加载。
// semantic.ts 无外部依赖；schemes.ts 亦 import 本文件（wcoFallbackFor 派生日间 WCO fallback）。
const {
  LIGHT_CONTAINER_VARS,
  semanticVarsFor,
} = await import('../../src/core/theme/semantic.ts')

export const REGION_BEGIN =
  '/* >>> scheme-css:generated-begin —— 本区域由 scripts/gen-scheme-css.mjs 从 core/theme/schemes.ts 生成，请勿手改（npm run check:arch 校验一致性；重新生成：node scripts/gen-scheme-css.mjs） */'
export const REGION_END = '/* <<< scheme-css:generated-end <<< */'

/** 容器变量块选择器（与历史手写块一致，schemes.test.ts 的解析正则依赖此形态） */
const CONTAINER_SELECTOR = (id) =>
  `html.scheme-${id} :is(.editor-container, .panel, .titlebar, .recent-files-palette)`

/**
 * 生成完整配色区文本（标记之间，不含标记本身）。
 * 顺序：default :root（夜间容器变量 + UI 语义色 + 固定效果色）→ default .light
 * （日间容器变量 + 日/夜不同的语义色）→ 8 套方案（容器变量 → 编辑区 → 标题栏）。
 * 各块选择器互不重叠，顺序不影响层叠结果。
 */
export function generateSchemeCssRegion() {
  const lines = []
  // ---- default：:root 夜间容器变量 + UI 语义色 + 固定效果色 ----
  lines.push(`/* --- default：:root 夜间容器变量 + UI 语义色 + 固定效果色（亮色覆盖见下方 .light 块） --- */`)
  lines.push(`:root {`)
  for (const [cssVar, value] of Object.entries(generateSchemeVars('default'))) {
    lines.push(`  ${cssVar}: ${value};`)
  }
  for (const [cssVar, value] of Object.entries(semanticVarsFor('night'))) {
    lines.push(`  ${cssVar}: ${value};`)
  }
  lines.push(`}`)
  lines.push('')
  // ---- default 亮色主题：.light 日间容器变量 + 日/夜不同的语义色 ----
  // 固定效果色日/夜同值，已在 :root 定义，.light 继承之，无需重复输出。
  lines.push(`/* --- default 亮色主题：.light 日间容器变量 + UI 语义色（固定效果色日/夜同值，:root 已定义） --- */`)
  lines.push(`.light {`)
  for (const [cssVar, value] of Object.entries(LIGHT_CONTAINER_VARS)) {
    lines.push(`  ${cssVar}: ${value};`)
  }
  for (const [cssVar, value] of Object.entries(semanticVarsFor('day'))) {
    lines.push(`  ${cssVar}: ${value};`)
  }
  lines.push(`}`)
  lines.push('')
  // ---- 8 套方案块（容器变量 → 编辑区 → 标题栏）----
  for (const id of COLOR_SCHEME_IDS) {
    const p = COLOR_SCHEMES[id]
    if (id === 'default' || !p.hasCssBlock) continue
    lines.push(`/* --- ${id} --- */`)
    // 容器变量块
    lines.push(`${CONTAINER_SELECTOR(id)} {`)
    for (const [cssVar, value] of Object.entries(generateSchemeVars(id))) {
      lines.push(`  ${cssVar}: ${value};`)
    }
    lines.push(`}`)
    // 编辑区块（.editor / .md-preview + ::selection）
    lines.push(generateEditorCss(id))
    // 标题栏块（purewhite / default 无：跟随容器变量）
    if (p.hasTitlebarBlock) lines.push(generateTitlebarCss(id))
    lines.push('')
  }
  // 去掉末尾空行，统一以单个换行收尾
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n') + '\n'
}

/**
 * 从 App.css 文本中取出标记区内容（不含标记行；行尾统一为 \n）。
 * 返回 null 表示标记不存在。
 */
export function extractRegion(cssText) {
  const re = new RegExp(
    `${escapeRe(REGION_BEGIN)}\\r?\\n([\\s\\S]*?)\\r?\\n${escapeRe(REGION_END)}`,
  )
  const m = re.exec(cssText)
  return m ? m[1].replace(/\r\n/g, '\n') : null
}

/** 把新生成区写回 App.css 文本（标记必须存在，否则抛错；行尾跟随文件主导换行符）。 */
export function replaceRegion(cssText, region) {
  const re = new RegExp(
    `(${escapeRe(REGION_BEGIN)}\\r?\\n)[\\s\\S]*?(\\r?\\n${escapeRe(REGION_END)})`,
  )
  if (!re.test(cssText)) {
    throw new Error('App.css 中未找到 scheme-css 生成区标记')
  }
  const eol = cssText.includes('\r\n') ? '\r\n' : '\n'
  const body = region.replace(/\n$/, '').replace(/\r?\n/g, eol)
  return cssText.replace(re, `$1${body}$2`)
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}