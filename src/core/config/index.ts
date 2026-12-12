// ============================================================================
// core/config/index.ts —— 应用配置 schema + 特性开关表（设计书 §3.1 config/）
//
// M0a：只落 AppConfig 类型的单一引用出口与 features 开关表占位。
// schema 校验器（§3.3「外部输入经 schema 校验」）与特性开关集中管理
// （§3.3「特性开关集中 → core/config/features.ts」）在 M0b 接入 StorePort 时落地。
// ============================================================================

// AppConfig 的单一数据源在 core/model（与 Note 等模型同处），此处再导出供配置域引用。
export type { AppConfig } from '../model'

/**
 * 特性开关表（§7 静默懒加载 / §10 扩展体系的接缝）。
 * M0a 占位：仅声明已规划的特性键，默认值与运行时注入（StorePort）留 M0b+。
 */
export interface FeatureFlags {
  /** mermaid 懒加载（M4） */
  mermaid: boolean
  /** KaTeX 懒加载（M7） */
  katex: boolean
  /** 文件模式 autosave（§15：默认关闭） */
  fileAutosave: boolean
  /** 声明式语法包（M5） */
  syntaxPackages: boolean
}

/** 默认特性开关（全部关闭 = v1 行为基线；M0a 不改变任何运行时行为） */
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  mermaid: false,
  katex: false,
  fileAutosave: false,
  syntaxPackages: false,
}