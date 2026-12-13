// ============================================================================
// core/theme/note-colors.ts —— 笔记标签领域色（设计书 §3.3 色值单一数据源 · M1 收尾）
//
// 笔记颜色标记（NoteColor → 十六进制）与标签颜色预设属「领域色」：它们描述数据
// （标签/笔记的 color 字段取值），而非 UI 主题，故不随日/夜或 9 套方案变化，也不
// 进入 CSS 变量层。此前散落在 lib/constants.ts（COLOR_HEX/NOTE_COLORS）与
// components/SettingsPanel.tsx（TAG_COLOR_PRESETS）、App.tsx（createTag 默认色
// 字面量 '#89b4fa'）三处；本文件收敛为唯一数据源，原位置改为 re-export / 引用。
//
// 硬约束（§3.3）：颜色字面量只允许出现在 core/theme/ 目录内（本文件即合法落点）。
// 取值纪律（用户可见配色零变化）：所有色值与迁移前逐字符一致。
// ============================================================================

import type { NoteColor } from '../model'

/** 笔记颜色标记枚举值（顺序即颜色选择器渲染顺序；default 为「无颜色」） */
export const NOTE_COLORS: NoteColor[] = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple']

/** NoteColor → 笔记标签底色。default 为 transparent（无颜色标记，CSS 类 .color-swatch.default 自绘） */
export const COLOR_HEX: Record<NoteColor, string> = {
  default: 'transparent',
  red: '#f38ba8',
  orange: '#fab387',
  yellow: '#f9e2af',
  green: '#a6e3a1',
  blue: '#89b4fa',
  purple: '#cba6f7',
}

/**
 * 标签管理器的预设颜色选项（与 NOTE_COLORS 保持风格，独立 8 色板）。
 * 原 SettingsPanel.tsx 顶部常量，逐项一致迁移。
 */
export const TAG_COLOR_PRESETS: readonly string[] = [
  '#888888', '#ef4444', '#f97316', '#eab308',
  '#22c55e', '#3b82f6', '#a855f7', '#ec4899',
]

/**
 * 新建标签的默认色（App.tsx createTag 原字面量 '#89b4fa'）。
 * 派生自 COLOR_HEX.blue，避免重复字面量；值与迁移前一致。
 */
export const DEFAULT_TAG_COLOR: string = COLOR_HEX.blue