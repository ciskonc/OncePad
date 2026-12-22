// ============================================================================
// core/export/theme-snapshot.ts —— 导出变量快照（方案 v1 §6.2 变量快照行）
//
// exportVarsFor(target) 产出 :root 变量快照（Record<string,string>），由渲染层
// plan 写入 intent.style.cssVars，document.ts 拼装为 <style>:root{…}</style>。
// 导出文档是独立 HTML，没有 App.css 的 :root 基础层 —— 因此与预览不同：
//   - 语义色层全量输出（mode 对应值），不走 semanticVarsFor 的「day 只输出
//     day≠night 键」瘦身逻辑（固定效果色 day===night，离线快照必须带上）；
//   - day 模式 + default 方案时容器变量用 LIGHT_CONTAINER_VARS 覆盖（与 App
//     的 .light 覆盖语义一致，否则 day 导出会落回暗色 :root）。
//
// 值形态白名单（§6.2）：仅允许 #hex / rgb() / hsl() / 命名色白名单，不匹配的
// 值直接丢弃 —— 防止上游数据把非法值注入 <style>（深度防御，配合 document.ts
// 的花括号防御）。
//
// 纯函数；零 DOM；变量完整性单测见 theme-snapshot.test.ts。
// ============================================================================

import { COLOR_SCHEMES, generateSchemeVars, type ColorSchemeId } from '../theme/schemes'
import { LIGHT_CONTAINER_VARS, SEMANTIC_VARS } from '../theme/semantic'
import { PRINT_VARS } from '../theme/print'

export type ThemeMode = 'day' | 'night'

/** 主题快照目标：跟随主题（方案 + 日夜）或打印调色板 */
export interface ThemeSnapshotTarget {
  schemeId: ColorSchemeId
  mode: ThemeMode
}

/**
 * 值形态白名单：#hex(3–8) / rgb() / rgba() / hsl() / hsla() / 命名色白名单。
 * 透明与 currentcolor 是关键字非色值（M1 收尾决策）；命名色收敛到导出链路
 * 实际用到的集合（SEMANTIC_VARS 只含 white）。
 */
// B-P2-1（终审 R2）：导出复用（document.buildRootVarsCss 消费同一正则，
// 单点真源，避免两份白名单漂移）。
export const VALUE_WHITELIST_RE =
  /^#[0-9a-f]{3,8}$|^rgba?\([^()]*\)$|^hsla?\([^()]*\)$|^white$|^black$|^transparent$|^currentcolor$/i

/** 语义色层全量快照（mode 对应值；与 semanticVarsFor 的差异见文件头注释） */
function fullSemanticVars(mode: ThemeMode): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(SEMANTIC_VARS)) {
    out[key] = mode === 'day' ? value.day : value.night
  }
  return out
}

/** 值形态白名单过滤：不匹配的键直接丢弃（§6.2「否则丢弃」） */
function filterValues(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(vars)) {
    if (VALUE_WHITELIST_RE.test(value)) out[key] = value
  }
  return out
}

/**
 * 导出变量快照：
 *   - 'print' → PRINT_VARS（白底黑字，值同样过形态白名单）；
 *   - { schemeId, mode } → 全量语义色 + 方案容器变量 + 编辑区三色
 *     （--export-bg / --export-text / --export-selection = 方案 editorBg /
 *     editorText / editorSelection，§6.2）。
 */
export function exportVarsFor(target: ThemeSnapshotTarget | 'print'): Record<string, string> {
  if (target === 'print') return filterValues(PRINT_VARS)
  const scheme = COLOR_SCHEMES[target.schemeId]
  const vars: Record<string, string> = {
    ...fullSemanticVars(target.mode),
    ...generateSchemeVars(target.schemeId),
  }
  // day 模式 + default 方案（hasCssBlock === false，走 App :root + .light）：
  // App 的 .editor/.md-preview 背景/文字取 var(--bg-primary)/var(--text-primary)，
  // .light 块将其覆盖为亮色基础色 —— 导出物必须反映**实际显示**（L2 E7，D3）：
  // 容器变量与编辑区三色都取亮色基础色；选区取 --bg-active（与 night 下
  // scheme.editorSelection === bgActive 的既有映射一致）。
  if (target.mode === 'day' && target.schemeId === 'default') {
    Object.assign(vars, LIGHT_CONTAINER_VARS)
    vars['--export-bg'] = LIGHT_CONTAINER_VARS['--bg-primary']
    vars['--export-text'] = LIGHT_CONTAINER_VARS['--text-primary']
    vars['--export-selection'] = LIGHT_CONTAINER_VARS['--bg-active']
  } else {
    // 其余组合（night + default / 任意模式的独立 scheme）：编辑区三色 =
    // 方案调色板（night+default 预览的 :root 值即调色板，一致）。
    vars['--export-bg'] = scheme.editorBg
    vars['--export-text'] = scheme.editorText
    vars['--export-selection'] = scheme.editorSelection
  }
  return filterValues(vars)
}
