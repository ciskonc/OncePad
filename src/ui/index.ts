// ============================================================================
// ui/ —— React 渲染层（设计书 §3.1 ui/）
//
// M0a：现有 App.tsx / App.css / components/ / hooks/ / locales/ / i18n.ts /
// main.tsx 暂留 src/src/ 根下原位（迁移策略 = 移动 + 兼容再导出，避免一次性
// 大搬家破坏既有 import）。M0b 起逐步迁入本目录。
//
// 依赖方向（§3.1）：ui → core ← platform。渲染层只认 core/kernel/contracts.ts
// 的 IEditorKernel / PlatformPorts 接口，不直接 import electron。
// ============================================================================

export const UI_LAYER_NOTE =
  'M0a: rendering layer stays at src/src/ root; migration into ui/ happens in M0b.'