// ============================================================================
// core/theme/semantic.ts —— UI 语义色层（设计书 §3.3 色值单一数据源 · M1 收尾）
//
// schemes.ts 管「9 套配色方案」的容器/编辑区/标题栏色值；本文件管与之正交的
// 两类色值，使渲染层（App.css / tsx）与主进程不再出现任何颜色字面量：
//   ① UI 语义色（accent / success / danger / warning / pin-color …）：日 / 夜两套；
//   ② 与主题无关的固定效果色（半透明叠加 / 阴影 / 搜索高亮 / 调试面板等）：
//      现状即为单一字面量（.light 块从不覆盖它们），故 day === night，仅 :root 输出一次；
//   ③ 亮色主题（.light）容器基础色：day 容器变量；night 容器变量来自 schemes.ts default。
//
// 硬约束（§3.3）：颜色字面量只允许出现在 core/theme/ 目录内（schemes.ts / 本文件 /
// note-colors.ts）。check-architecture.mjs ② 对 core/theme/ 整体豁免、对其余位置零容忍。
//
// 取值纪律（用户可见配色零变化）：每个变量的 day / night 取值必须与「接入前」App.css
// 在对应上下文下的实际生效值逐一相同——日/夜语义色取自原 :root / .light 块；固定效果色
// 逐字符复制原字面量（含 rgba 空格与 0.30 尾零等格式），不得「顺手」改值。
// ============================================================================

/** 一个语义色变量在日 / 夜两个模式下的取值。day === night 表示与主题无关的固定色。 */
export interface SemanticValue {
  day: string
  night: string
}

// ---------------------------------------------------------------------------
// ① + ② UI 语义色与固定效果色：CSS 变量名 → { day, night }
// ---------------------------------------------------------------------------
export const SEMANTIC_VARS: Record<string, SemanticValue> = {
  // --- UI 语义色（日 / 夜不同；原 :root 暗色值 = night，原 .light 块值 = day）---
  '--accent': { day: '#6478b4', night: '#89b4fa' },
  '--accent-hover': { day: '#7b8ec4', night: '#74c7ec' },
  '--success': { day: '#40a02b', night: '#a6e3a1' },
  '--danger': { day: '#d20f39', night: '#f38ba8' },
  '--warning': { day: '#df8e1d', night: '#f9e2af' },
  '--pin-color': { day: '#daa520', night: '#c9a96e' },

  // --- 语法包 tone 边条色（M5-3 P0-E；方案 §6.5：syntax.css 只引用本组变量，不直接
  //     引用通用语义色）。取值 = 对应通用语义色，唯 success/warning 的 day 值在保持
  //     色相/饱和度的前提下加深至 WCAG 非文本 ≥3:1（原 #40a02b/#df8e1d 在浅色容器上
  //     实测 2.65/2.15 不达标；合规值由 out/probe/search-optone.mjs 搜索、
  //     optone-contrast.test.ts 锁定不回退）。night 与 info/danger 沿用通用值 =
  //     视觉零变化。已知边界：dayScheme/nightScheme 与日/夜模式正交可选（18 组合全
  //     可达），交叉组合（如 day 语义色 × 深色容器）属既有主题 wider 问题，固定
  //     day/night 值数学上无解，不在本组修复范围（见 M5-IMPLEMENTATION §三 P0-E）。---
  '--op-tone-info': { day: '#6478b4', night: '#89b4fa' },
  '--op-tone-success': { day: '#3b9327', night: '#a6e3a1' },
  '--op-tone-warning': { day: '#b77418', night: '#f9e2af' },
  '--op-tone-danger': { day: '#d20f39', night: '#f38ba8' },

  // --- 固定色：三级文字色（原 .setting-warning 的 var(--text-tertiary, #888) fallback
  //     实际生效值；此前 --text-tertiary 从未定义，现补为正式变量，日/夜同为 #888）---
  '--text-tertiary': { day: '#888', night: '#888' },

  // --- danger 半透明叠加（基色 = danger night #f38ba8 = rgb(243,139,168)）---
  '--danger-tint-1': { day: 'rgba(243, 139, 168, 0.08)', night: 'rgba(243, 139, 168, 0.08)' },
  '--danger-tint-2': { day: 'rgba(243, 139, 168, 0.1)', night: 'rgba(243, 139, 168, 0.1)' },
  '--danger-tint-3': { day: 'rgba(243, 139, 168, 0.15)', night: 'rgba(243, 139, 168, 0.15)' },
  '--danger-tint-4': { day: 'rgba(243, 139, 168, 0.18)', night: 'rgba(243, 139, 168, 0.18)' },
  '--danger-tint-5': { day: 'rgba(243, 139, 168, 0.2)', night: 'rgba(243, 139, 168, 0.2)' },
  '--danger-line-1': { day: 'rgba(243, 139, 168, 0.25)', night: 'rgba(243, 139, 168, 0.25)' },
  '--danger-line-2': { day: 'rgba(243, 139, 168, 0.3)', night: 'rgba(243, 139, 168, 0.3)' },

  // --- success 半透明叠加（基色 = success night #a6e3a1 = rgb(166,227,161)）---
  '--success-tint-1': { day: 'rgba(166, 227, 161, 0.15)', night: 'rgba(166, 227, 161, 0.15)' },

  // --- 笔记到期提示（orange #fab387 = rgb(250,179,135)）---
  '--expiring-tint': { day: 'rgba(250, 179, 135, 0.15)', night: 'rgba(250, 179, 135, 0.15)' },
  '--expiring-text': { day: '#fab387', night: '#fab387' },

  // --- 实验功能徽章（amber：底 rgb(255,193,7)、字 #ffb300、描边 rgb(255,193,7)）---
  '--experimental-tint': { day: 'rgba(255, 193, 7, 0.2)', night: 'rgba(255, 193, 7, 0.2)' },
  '--experimental-text': { day: '#ffb300', night: '#ffb300' },
  '--experimental-line': { day: 'rgba(255, 193, 7, 0.4)', night: 'rgba(255, 193, 7, 0.4)' },

  // --- 搜索 / CM 高亮（CM 内匹配与预览匹配为两种黄，保持现状区分）---
  '--cm-search-match': { day: 'rgba(255, 214, 0, 0.30)', night: 'rgba(255, 214, 0, 0.30)' },
  '--cm-search-current': { day: 'rgba(255, 160, 0, 0.55)', night: 'rgba(255, 160, 0, 0.55)' },
  '--search-preview': { day: 'rgba(255, 235, 59, 0.4)', night: 'rgba(255, 235, 59, 0.4)' },
  '--search-preview-current': { day: 'rgba(255, 152, 0, 0.6)', night: 'rgba(255, 152, 0, 0.6)' },
  '--search-preview-current-ring': { day: 'rgba(255, 152, 0, 0.8)', night: 'rgba(255, 152, 0, 0.8)' },

  // --- accent 半透明叠加（基色 = accent night #89b4fa = rgb(137,180,250)）---
  '--accent-tint-1': { day: 'rgba(137, 180, 250, 0.12)', night: 'rgba(137, 180, 250, 0.12)' },
  '--accent-tint-2': { day: 'rgba(137, 180, 250, 0.15)', night: 'rgba(137, 180, 250, 0.15)' },
  '--accent-tint-3': { day: 'rgba(137, 180, 250, 0.18)', night: 'rgba(137, 180, 250, 0.18)' },
  '--accent-tint-4': { day: 'rgba(137, 180, 250, 0.2)', night: 'rgba(137, 180, 250, 0.2)' },

  // --- CodeMirror 选区背景（独立蓝，区别于 accent）---
  '--cm-selection': { day: 'rgba(80, 120, 200, 0.35)', night: 'rgba(80, 120, 200, 0.35)' },

  // --- 白色表面叠加（暗色主题下的微亮分层；alpha 由浅到深 1→8）---
  '--surface-1': { day: 'rgba(255, 255, 255, 0.02)', night: 'rgba(255, 255, 255, 0.02)' },
  '--surface-2': { day: 'rgba(255, 255, 255, 0.03)', night: 'rgba(255, 255, 255, 0.03)' },
  '--surface-3': { day: 'rgba(255, 255, 255, 0.04)', night: 'rgba(255, 255, 255, 0.04)' },
  '--surface-4': { day: 'rgba(255, 255, 255, 0.05)', night: 'rgba(255, 255, 255, 0.05)' },
  '--surface-5': { day: 'rgba(255, 255, 255, 0.06)', night: 'rgba(255, 255, 255, 0.06)' },
  '--surface-6': { day: 'rgba(255, 255, 255, 0.08)', night: 'rgba(255, 255, 255, 0.08)' },
  '--surface-7': { day: 'rgba(255, 255, 255, 0.15)', night: 'rgba(255, 255, 255, 0.15)' },
  '--surface-8': { day: 'rgba(255, 255, 255, 0.3)', night: 'rgba(255, 255, 255, 0.3)' },

  // --- 黑色阴影 / 遮罩（alpha 由浅到深 1→5）---
  '--shadow-1': { day: 'rgba(0, 0, 0, 0.15)', night: 'rgba(0, 0, 0, 0.15)' },
  '--shadow-2': { day: 'rgba(0, 0, 0, 0.2)', night: 'rgba(0, 0, 0, 0.2)' },
  '--shadow-3': { day: 'rgba(0, 0, 0, 0.3)', night: 'rgba(0, 0, 0, 0.3)' },
  '--shadow-4': { day: 'rgba(0, 0, 0, 0.4)', night: 'rgba(0, 0, 0, 0.4)' },
  '--shadow-5': { day: 'rgba(0, 0, 0, 0.45)', night: 'rgba(0, 0, 0, 0.45)' },

  // --- 纯白：开关滑块底色（原 #ffffff）；强调按钮上的白色文字（原命名色 white）---
  '--switch-knob': { day: '#ffffff', night: '#ffffff' },
  '--text-on-emphasis': { day: 'white', night: 'white' },

  // --- 调试日志面板（固定暗色，不随主题；原字面量 #1e1e2e / #cdd6f4）---
  '--debug-panel-bg': { day: '#1e1e2e', night: '#1e1e2e' },
  '--debug-panel-text': { day: '#cdd6f4', night: '#cdd6f4' },

  // --- 外部变更对话框标题（原字面量 #f9e2af；注意：不可用 var(--warning)，
  //     那会让 day 下变成 #df8e1d，违反零变化）---
  '--external-change-title': { day: '#f9e2af', night: '#f9e2af' },
}

// ---------------------------------------------------------------------------
// ③ 亮色主题（.light）容器基础色 —— day 容器变量。
//    night 容器变量由 schemes.ts 的 default 调色板经 generateSchemeVars('default') 给出。
//    取值 = 原 App.css 手写 .light 块的容器变量，逐项一致。
// ---------------------------------------------------------------------------
export const LIGHT_CONTAINER_VARS: Record<string, string> = {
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

/** 容器变量名集合（与 schemes.ts VAR_MAP 同口径，供生成器/测试校验） */
export const CONTAINER_VAR_NAMES = Object.keys(LIGHT_CONTAINER_VARS)

/**
 * 取某模式下需要输出到 :root / .light 的语义变量子集。
 * - mode='night'：全部变量的 night 值（固定效果色也在此输出，因 .light 不覆盖它们）。
 * - mode='day'  ：仅 day !== night 的变量的 day 值（固定效果色日/夜同值，:root 已定义，
 *                 .light 无需重复；重复输出亦无害，但保持块精简）。
 */
export function semanticVarsFor(mode: 'day' | 'night'): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [cssVar, v] of Object.entries(SEMANTIC_VARS)) {
    if (mode === 'night') out[cssVar] = v.night
    else if (v.day !== v.night) out[cssVar] = v.day
  }
  return out
}