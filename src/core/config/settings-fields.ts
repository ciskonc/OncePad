// ============================================================================
// core/config/settings-fields.ts —— 设置项（settings item）的单一真相源。
//
// ★ M1 收尾（设置类通道合并，设计书 §3.2 / §3.4）：
//   合并前 28 个设置类 IPC 通道（get-config + 27 个 set-*）的名字与类型在
//   preload / types / 渲染层三处各写一遍，容易漂移。本文件把「设置项」模型
//   收敛为唯一来源：
//     - SettingsKey        全部可写设置项键（29 个；M2-c 加 autoLoadHeavy）；
//     - SettingsValue<K>   各设置项的值类型 —— 单字段项直接从统一模型
//                          AppConfig 派生（AppConfig[K]），不在别处重写；
//     - SettingsResult<K>  各设置项的返回类型（与旧 handler 一致）；
//     - SettingsPort       渲染层读写端口契约（preload 桥 / types.d.ts 复用）。
//   渲染层 SettingsPort 与 preload 实现均派生自本文件，消除多处各写一遍。
//
//   设置项分两类：
//     - 单字段项（24 个）：键名即 AppConfig 字段（WritableConfigField），一次
//       写一个字段，与旧 set-* 单字段通道一一对应；
//     - 复合项（5 个）：一次调用原子写多个 AppConfig 字段 / 嵌套子键
//       （localShortcut / indent / autoLaunch / seqAcceptMode / navbarButton），
//       保持旧通道的「单次写盘 + 单次副作用」语义，不拆成多次写。
//
// 纯类型 + 常量模块：无 node:*、无 electron、无 IO（core 平台无关，§3.1）。
// ============================================================================

import type { AppConfig } from './index'

/**
 * 24 个单字段设置项：键名直接取自统一模型 AppConfig（与旧 set-* 单字段通道
 * 一一对应）。这是「设置项名字与类型从统一模型派生」的落点 —— 值类型由
 * SettingsValue 经 AppConfig[K] 派生，不在别处重复声明。
 */
export type WritableConfigField =
  | 'shortcut'
  | 'alwaysOnTop'
  | 'closeLastWindowBehavior'
  | 'fontEn'
  | 'fontCn'
  | 'fontSize'
  | 'fontSplit'
  | 'uiScale'
  | 'language'
  | 'draftTtlDays'
  | 'blurToHide'
  | 'copyOnHide'
  | 'autoLoadHeavy'
  | 'showSystemWindow'
  | 'showLineNumbers'
  | 'lineNumberMode'
  | 'typoraBlankLine'
  | 'editorLineHeight'
  | 'editorPadding'
  | 'showMinimap'
  | 'enableSequenceSuggestion'
  | 'linkClickBehavior'
  | 'showDebugTab'
  | 'defaultWorkspaceId'

/**
 * 5 个复合设置项：一次调用原子写多个 AppConfig 字段 / 嵌套子键。保留旧通道
 * 的原子写 + 单次副作用语义（拆成多次字段写会改变写盘次数与副作用次数）。
 */
export type CompositeSettingsKey =
  | 'localShortcut' // -> newShortcut / copyShortcut / recentFilesShortcut
  | 'indent' // -> indentType / indentSize
  | 'autoLaunch' // -> autoLaunch / autoLaunchHidden
  | 'seqAcceptMode' // -> seqAcceptOnTab / seqAcceptOnEnter
  | 'navbarButton' // -> navbarButtons.<key>

/** 全部可写设置项（29 个）= 24 单字段 + 5 复合。 */
export type SettingsKey = WritableConfigField | CompositeSettingsKey

/**
 * 设置项的值类型。单字段项从统一模型 AppConfig 派生（AppConfig[K]）；复合项
 * 为其参数对象（与旧 handler 的多参数语义对应）。
 */
export type SettingsValue<K extends SettingsKey> = K extends CompositeSettingsKey
  ? K extends 'localShortcut'
    ? { name: 'new' | 'copy' | 'recentFiles'; shortcut: string }
    : K extends 'indent'
      ? { indentType: string; indentSize: number }
      : K extends 'autoLaunch'
        ? { enabled: boolean; hidden: boolean }
        : K extends 'seqAcceptMode'
          ? { mode: 'tab' | 'enter'; enabled: boolean }
          : { key: string; enabled: boolean }
  : AppConfig[Extract<K, WritableConfigField>]

/**
 * 设置项的返回类型（与旧 handler 的返回形状一致）：indent 在旧实现中无返回
 * 值（undefined），其余均返回 boolean。
 */
export type SettingsResult<K extends SettingsKey> = K extends 'indent' ? void : boolean

/** 渲染层设置读写端口（preload 桥契约；types.d.ts 的 ElectronAPI 复用）。 */
export interface SettingsPort {
  /** 读取全量归一配置（取代旧 get-config；启动时单次批量读取）。 */
  get(): Promise<AppConfig>
  /** 写入单个设置项（取代旧 27 个 set-* 通道；内部按 key 分发执行器）。 */
  set<K extends SettingsKey>(key: K, value: SettingsValue<K>): Promise<SettingsResult<K>>
}

/**
 * 运行时真相源：全部 29 个设置项键（与 SettingsKey 一一对应）。供测试与
 * 文档对照使用；新增设置项必须同时更新本数组与 SettingsKey。
 */
export const SETTINGS_KEYS: readonly SettingsKey[] = [
  // 24 个单字段项
  'shortcut', 'alwaysOnTop', 'closeLastWindowBehavior',
  'fontEn', 'fontCn', 'fontSize', 'fontSplit', 'uiScale', 'language',
  'draftTtlDays', 'blurToHide', 'copyOnHide', 'autoLoadHeavy', 'showSystemWindow', 'showLineNumbers',
  'lineNumberMode', 'typoraBlankLine', 'editorLineHeight', 'editorPadding',
  'showMinimap', 'enableSequenceSuggestion', 'linkClickBehavior',
  'showDebugTab', 'defaultWorkspaceId',
  // 5 个复合项
  'localShortcut', 'indent', 'autoLaunch', 'seqAcceptMode', 'navbarButton',
]

/**
 * 设置项 -> 其覆盖的 AppConfig 字段（运行时对照表，供测试 / 文档使用）。
 * 类型从统一模型派生（readonly (keyof AppConfig)[]）。
 */
export const SETTINGS_ITEM_FIELDS = {
  // 单字段项
  shortcut: ['shortcut'],
  alwaysOnTop: ['alwaysOnTop'],
  closeLastWindowBehavior: ['closeLastWindowBehavior'],
  fontEn: ['fontEn'],
  fontCn: ['fontCn'],
  fontSize: ['fontSize'],
  fontSplit: ['fontSplit'],
  uiScale: ['uiScale'],
  language: ['language'],
  draftTtlDays: ['draftTtlDays'],
  blurToHide: ['blurToHide'],
  copyOnHide: ['copyOnHide'],
  autoLoadHeavy: ['autoLoadHeavy'],
  showSystemWindow: ['showSystemWindow'],
  showLineNumbers: ['showLineNumbers'],
  lineNumberMode: ['lineNumberMode'],
  typoraBlankLine: ['typoraBlankLine'],
  editorLineHeight: ['editorLineHeight'],
  editorPadding: ['editorPadding'],
  showMinimap: ['showMinimap'],
  enableSequenceSuggestion: ['enableSequenceSuggestion'],
  linkClickBehavior: ['linkClickBehavior'],
  showDebugTab: ['showDebugTab'],
  defaultWorkspaceId: ['defaultWorkspaceId'],
  // 复合项
  localShortcut: ['newShortcut', 'copyShortcut', 'recentFilesShortcut'],
  indent: ['indentType', 'indentSize'],
  autoLaunch: ['autoLaunch', 'autoLaunchHidden'],
  seqAcceptMode: ['seqAcceptOnTab', 'seqAcceptOnEnter'],
  navbarButton: ['navbarButtons'],
} as const satisfies { readonly [K in SettingsKey]: readonly (keyof AppConfig)[] }