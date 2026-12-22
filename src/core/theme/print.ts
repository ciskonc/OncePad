// ============================================================================
// core/theme/print.ts —— M6 导出打印调色板（方案 v1 §2.2 D-M6-06 / §6.2 / §6.4）
//
// PRINT_VARS = 白底黑字的完整导出变量集：键集合必须覆盖 export.css 与
// syntax.css 引用的全部 var(--…)（变量完整性单测锁定，theme-snapshot.test.ts）。
// 色值字面量只允许出现在 core/theme/（架构门禁②）—— 导出链路上其余文件
// （export.css / document.ts 拼装的 :root 块）只出现变量引用或变量值。
//
// 取值策略：
//   - 语义色层（SEMANTIC_VARS）：取 day 值打底 —— 打印发生在白纸上，亮色系
//     是天然起点（tone / tint 在白底的对比由 M5-3 P0-E 合规值保证）；
//   - 容器变量（schemes VAR_MAP 十键）：白纸化覆盖（白底、深灰阶文字）；
//   - 导出编辑区三色：--export-bg / --export-text / --export-selection
//     （§6.2：白底黑字，正文对比度 ≥ 7:1）；
//   - --print-hf-color：PDF 页眉页脚模板专用灰（§6.4：模板色值来自本表，
//     主进程代码零色值）。
// ============================================================================

import { SEMANTIC_VARS } from './semantic'

/** 容器变量的白纸化覆盖（键集 = schemes.ts VAR_MAP） */
const PRINT_CONTAINER_VARS: Record<string, string> = {
  '--bg-primary': '#ffffff',
  '--bg-secondary': '#f6f6f6',
  '--bg-hover': '#ececec',
  '--bg-active': '#d9d9d9',
  '--border': '#cccccc',
  '--text-primary': '#111111',
  '--text-secondary': '#3d3d3d',
  '--text-muted': '#595959',
  '--scrollbar': '#e0e0e0',
  '--scrollbar-hover': '#cfcfcf',
}

/** 打印专用变量（导出排版与页眉页脚模板消费） */
const PRINT_EXPORT_VARS: Record<string, string> = {
  '--export-bg': '#ffffff',
  '--export-text': '#000000',
  '--export-selection': '#d9d9d9',
  '--print-hf-color': '#888888',
  // 打印链接用深蓝（墨水色）：vs 白底 6.27:1 可读、vs 黑色正文 3.35:1 可区分
  '--accent': '#1a5fb4',
}

/** 白底黑字的完整导出变量集（唯一构建点，键集合由单测锁定） */
export const PRINT_VARS: Record<string, string> = (() => {
  const vars: Record<string, string> = {}
  // ① 语义色层 day 值打底（tone / tint / 固定效果色在白纸上均为亮色系）
  for (const [key, value] of Object.entries(SEMANTIC_VARS)) {
    vars[key] = value.day
  }
  // ② 容器变量白纸化覆盖（深灰阶文字 + 白底）
  Object.assign(vars, PRINT_CONTAINER_VARS)
  // ③ 导出编辑区三色 + 页眉页脚灰
  Object.assign(vars, PRINT_EXPORT_VARS)
  return vars
})()
