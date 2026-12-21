// ============================================================================
// core/syntax/index.ts —— M5 L0 声明式语法包统一入口（方案 v2.1 §5.1）
//
// M5-1 起导出真实模块，替换 M0a 占位（旧 SyntaxPackage 接口与
// registerSyntaxPackage no-op 无任何调用方，已移除）。纯 ES2020 re-export，
// 主进程（syntax-store/syntax-ipc 经 validate/regex-scan）与渲染层共用。
// 渲染期模块（blocks-plugin/compiler/preview-renderer/analyzer/inline-plugin）
// 在 M5-2 落地后按需补充导出（懒 chunk 入口直接 import 具体文件，不经此聚合）。
// ============================================================================

export * from './types'
export * from './limits'
export * from './errors'
export * from './validate'
export * from './regex-scan'
export * from './rules-order'