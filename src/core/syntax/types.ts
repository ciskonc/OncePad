// ============================================================================
// core/syntax/types.ts —— M5 L0 声明式语法包：数据契约类型（方案 v2.1 §4.1/§4.4）
//
// 纯 ES2020 类型声明：不 import electron/node/platform/ui，无运行时代码。
// 被主进程（syntax-store/syntax-ipc 经 validate.ts）与渲染层共同引用。
// ============================================================================

import type { SyntaxIssue } from './errors'

// --- 块容器（blocks 条目，仅 kind:"container"） ------------------------------

/** tone 仅映射宿主固定主题变量类（§6.5），不接受色值/类名 */
export type ContainerTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export interface ContainerDecl {
  kind: 'container'
  /** 文档标记 :::name；^[a-z][a-z0-9-]{0,23}$，包内唯一，启用包间亦唯一 */
  name: string
  /** 纯文本 ≤120，可省略/空串；文档标题优先；渲染转义 */
  title?: string
  /** 默认 neutral */
  tone?: ContainerTone
  /** 整数 1..3，默认 3；仅可收紧 */
  maxNesting?: number
}

// --- 包级设置（settings 声明；B-P0-3 空默认值强制） --------------------------

/** string：default 省略或必须为 ""；maxLength 可选整数 1..256，缺省 256 */
export interface StringSettingDecl {
  type: 'string'
  default?: ''
  maxLength?: number
}
/** boolean：default 省略或必须为 false */
export interface BooleanSettingDecl {
  type: 'boolean'
  default?: false
}
/** enum：禁止提供 default 字段；options 2..16 个、各 1..64 字符、非空、去重 */
export interface EnumSettingDecl {
  type: 'enum'
  options: string[]
}

export type SettingDecl = StringSettingDecl | BooleanSettingDecl | EnumSettingDecl

// --- 行内规则（inline 条目） -------------------------------------------------

/** v1 唯一动作：openUrl（仅 http/https）；其它 type → E_SYNTAX_UNSUPPORTED_RULE */
export interface OpenUrlAction {
  type: 'openUrl'
  /** 模板字符串 1..512；开头须 http://、https:// 或 {settings.<key>} */
  url: string
}

export type InlineAction = OpenUrlAction

/** 规范化后的行内正则 flags：仅 u 与可选 i（宿主内部追加 g / leadGuard 另加 d） */
export type SyntaxRegexFlags = 'u' | 'iu'

export interface InlineRuleDecl {
  /** 包内唯一；^[a-z][a-z0-9-]{0,23}$；渲染类名 op-syn-inline op-inline-<id> */
  id: string
  /** 字符串 1..512；new RegExp(pattern, flags) 必须合法 */
  pattern: string
  flags: SyntaxRegexFlags
  /** 可选；无 action = 纯装饰 span */
  action?: InlineAction
}

// --- 包源文件（导入/导出/编辑的同一形态） ------------------------------------

export interface SyntaxPackageSource {
  /** 整数且 === 1（SYNTAX_SCHEMA_VERSION） */
  schemaVersion: number
  /** ^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$，≤64；唯一身份 */
  id: string
  /** 纯文本 1..64（可中文）；仅展示 */
  name: string
  /** ^\d+\.\d+\.\d+$，≤20；包作者版本，不参与兼容判断 */
  version: string
  /** 纯文本 ≤280；仅展示 */
  description?: string
  /** 对象 ≤16 项；键 ^[a-zA-Z][a-zA-Z0-9_]{0,23}$ */
  settings?: Record<string, SettingDecl>
  /** 数组 ≤16 个容器；blocks 与 inline 至少一个非空 */
  blocks?: ContainerDecl[]
  /** 数组 ≤16 条规则；blocks 与 inline 至少一个非空 */
  inline?: InlineRuleDecl[]
}

// --- 存储文件（<userData>/syntax-packs.json，§4.4） --------------------------

/** 用户填写的实际值（本机明文存储、不导出、不同步）；string/enum 未填为 ""，boolean 未填为 false */
export type SyntaxSettingValues = Record<string, string | boolean>

export interface SyntaxEntry {
  /** 规范化后的包内容（JSON.stringify(source, null, 2)） */
  source: SyntaxPackageSource
  enabled: boolean
  /** 只存声明过的参数 */
  values: SyntaxSettingValues
  installedAt: string
  updatedAt: string
  /** 单条目非法时的错误码（强制视为停用且不可启用；UI 显示损坏徽标） */
  invalid?: string
}

export interface SyntaxStoreFile {
  schemaVersion: number
  packages: SyntaxEntry[]
}

/** state() 返回的运行态（storeError 为整文件级错误码） */
export interface SyntaxState {
  schemaVersion: number
  packages: SyntaxEntry[]
  storeError?: string
}

// --- 校验结果 ----------------------------------------------------------------

export interface SyntaxValidationResult {
  ok: boolean
  /** 最多 MAX_VALIDATION_ISSUES 条 */
  issues: SyntaxIssue[]
  /**
   * 非阻断警告（席 B P1-3：行内规则终止符起始判定等）；ok=true 时随结果返回，
   * 无警告时省略。警告不影响 ok（不拒绝导入），由 UI 以提示样式展示。
   */
  warnings?: SyntaxIssue[]
  /** ok 时为规范化后的 source */
  source?: SyntaxPackageSource
}

// --- 运行期类型（已校验规则进入运行表；M5-2a/2b 消费） ----------------------

/** 块容器运行规则（启用包合并后，按 id 升序 + 包内声明序） */
export interface RuntimeBlockRule {
  pkgId: string
  name: string
  title: string
  tone: ContainerTone
  maxNesting: number
}

/**
 * 行内运行规则（携带已校验 pattern/flags 与派生标志；运行时零调用 safe-regex）。
 * ruleKey = `${pkgId}/${ruleId}/${patternHash}`；patternHash = fnv1a(pattern+'\0'+flags)。
 * leadGuard 为宿主内部派生（§4.3 N-3），不写入 source、不要求用户声明。
 */
export interface RuntimeInlineRule {
  pkgId: string
  ruleId: string
  pattern: string
  flags: SyntaxRegexFlags
  leadGuard: boolean
  patternHash: string
  ruleKey: string
  action?: InlineAction
}

/** 干跑产物：unique inline 内容 + 每 content 在文档中的出现次数（N-1） */
export interface DryRunContents {
  /** 按首次出现顺序去重的 unique inline 文本 */
  contents: string[]
  /** occurrences[i] = contents[i] 在 rawContents 中出现次数；Σ occurrences = inline token 总数 */
  occurrences: number[]
  /** fnv1a(contents.join('\u0000'))，只覆盖 unique contents（occurrences 不进哈希） */
  contentHash: string
}

/** Worker done 的单 content 命中：[start, len, captures]（核心文本 UTF-16 偏移） */
export type WorkerMatch = [number, number, string[]]
/** Worker done 的 per-content 统计：[contentIndex, count, captureBytes] */
export type WorkerStat = [number, number, number]

/** 文档级预算与运行指标（renderWithSyntaxPacks 返回；N-1 三口径） */
export interface SyntaxBudget {
  /** 加权估算（上界口径）：Σ count_ci × occurrences[ci] */
  estimatedMatches: number
  estimatedCaptureBytes: number
  /** raw 实际累计（约束 IPC 与 Worker 计算，硬上限） */
  rawMatchesUsed: number
  rawCaptureBytesUsed: number
}

export interface SyntaxMetrics {
  estimatedMatches: number
  estimatedCaptureBytes: number
  /** 终渲实际产出装饰 token 数（≤ MAX_DECORATIONS_PER_DOC） */
  actualDecorations: number
  /** 装饰触顶丢弃标记 */
  droppedByDecorationCap: boolean
}

/** 预览提示条 notice（§6.4.5；兄弟节点 role=status，持久直到恢复/重检） */
export interface SyntaxNotice {
  kind: 'rule-fused' | 'rule-worker-error' | 'worker-unavailable' | 'budget-exhausted' | 'doc-too-large' | 'render-fallback'
  pkgId?: string
  ruleId?: string
  reason?: 'timeout' | 'worker-error' | 'rule-error' | 'boot-timeout' | 'consecutive-failures' | 'render-error' | 'budget-time' | 'budget-matches' | 'budget-capture' | 'decoration-cap' | 'text-too-large' | 'other'
}