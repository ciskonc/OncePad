// 默认快捷键（与 main.ts 保持同步）
// v1.1.0：唤出窗口改为 Alt+Q（单手可触），新建/复制默认为空（用户按需配置）
export const DEFAULT_TOGGLE_SHORTCUT = 'Alt+Q'
export const DEFAULT_NEW_SHORTCUT = ''
export const DEFAULT_COPY_SHORTCUT = ''

// 笔记颜色配置（NOTE_COLORS / COLOR_HEX）属领域色，已迁至 core/theme/note-colors.ts
// （§3.3：颜色字面量只允许出现在 core/theme/ 目录内）。此处 re-export 保持既有
// `import { NOTE_COLORS, COLOR_HEX } from './lib/constants'` 路径兼容。
export { NOTE_COLORS, COLOR_HEX } from '../core/theme/note-colors'
