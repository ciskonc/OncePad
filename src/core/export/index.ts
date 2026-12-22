// ============================================================================
// core/export/index.ts —— 契约层统一出口（方案 v1 §4.1；A-P2-2）
//
// 只 re-export 纯模块（types / port / limits / images / theme-snapshot /
// estimate / fonts / document）。**不得** re-export 任何含 ?raw / ?inline /
// import.meta.glob / DOM 的模块 —— 主进程类型门禁沿 import 链检查
// （tsconfig.electron lib 仅 ES2020、无 DOM / vite-client）。
// export.css 的 ?raw 引入点在渲染层 lib/export/styles.ts（后续任务）。
// ============================================================================

export * from './types'
export * from './port'
export * from './limits'
export * from './images'
export * from './theme-snapshot'
export * from './estimate'
export * from './fonts'
export * from './document'
