// ============================================================================
// core/syntax/limits.ts —— M5 L0 声明式语法包：宿主强制常量（方案 v2.1 §4.2）
//
// 全部宿主固定、包/用户不可配置（用户 U4）。初值由 M5-0 Batch 0 校准，
// 只能收紧（回填见 src/docs/M5-IMPLEMENTATION.md）。
//
// 纯 ES2020：不 import electron/node/platform/ui，不用 TextEncoder/DOM 类型
// （tsconfig.electron.json lib 仅 ES2020，主进程直接引用本文件）。
// ============================================================================

/** 包 schema 版本（必填整数 === 1）与宿主 API 版本 */
export const SYNTAX_SCHEMA_VERSION = 1
export const SYNTAX_API_VERSION = 1

// --- 规模上限（字节 / 条目） -------------------------------------------------
/** 导入包文本上限（UTF-8 字节）；超 → E_SYNTAX_TOO_LARGE */
export const MAX_PACKAGE_BYTES = 262144 // 256 KiB
/** 存储文件上限（UTF-8 字节）；超 → E_SYNTAX_STORE_TOO_LARGE（只读不覆盖） */
export const MAX_STORE_BYTES = 1048576 // 1 MiB
/** 存储包数上限；超 → E_SYNTAX_ENABLE_LIMIT（所有上限类拒绝统一用该码） */
export const MAX_PACKAGES = 32
/** 每包块容器上限 */
export const MAX_BLOCKS_PER_PACKAGE = 16
/** 每包行内规则上限 */
export const MAX_INLINE_PER_PACKAGE = 16
/** 全部启用包块容器总数上限（syntax:update 内原子判定）；超 → E_SYNTAX_ENABLE_LIMIT */
export const MAX_ENABLED_BLOCKS = 64
/** 全部启用包行内规则总数上限；超 → E_SYNTAX_ENABLE_LIMIT */
export const MAX_ENABLED_INLINE_RULES = 64

// --- JSON 解析预扫（JSON.parse 成功后的迭代遍历） ----------------------------
/** JSON 最大深度；超 → E_SYNTAX_TOO_DEEP（JSON.parse 抛 RangeError 亦归一此码，N-5） */
export const MAX_JSON_DEPTH = 16
/** JSON 最大节点数；超 → E_SYNTAX_TOO_DEEP */
export const MAX_JSON_NODES = 20000
/** 单次校验最多返回的问题条数 */
export const MAX_VALIDATION_ISSUES = 20

// --- schema 字段长度 / 数量 --------------------------------------------------
export const MAX_ID_LENGTH = 64
export const MAX_NAME_LENGTH = 64
export const MAX_VERSION_LENGTH = 20
export const MAX_DESCRIPTION_LENGTH = 280
export const MAX_SETTINGS_PER_PACKAGE = 16
/** settings 键：^[a-zA-Z][a-zA-Z0-9_]{0,23}$（1+23=24 字符） */
export const MAX_SETTING_KEY_LENGTH = 24
/** 容器 name / 行内规则 id：^[a-z][a-z0-9-]{0,23}$（1+23=24 字符） */
export const MAX_BLOCK_NAME_LENGTH = 24
export const MAX_INLINE_ID_LENGTH = 24
export const MAX_CONTAINER_TITLE_LENGTH = 120
/** maxNesting 合法区间 1..3（宿主强制包级上限 3） */
export const MIN_NESTING = 1
export const MAX_NESTING = 3
/** settings.enum options：2..16 个、各 1..64 字符、非空、去重 */
export const MIN_ENUM_OPTIONS = 2
export const MAX_ENUM_OPTIONS = 16
export const MAX_ENUM_OPTION_LENGTH = 64
/** settings.string maxLength 可选整数 1..256，缺省 256 */
export const MIN_SETTING_MAXLENGTH = 1
export const MAX_SETTING_MAXLENGTH = 256

// --- 正则 / 捕获 / URL -------------------------------------------------------
/** pattern 字符串 1..512 字符 */
export const MAX_PATTERN_LENGTH = 512
/** 仅返回位置捕获 $1..$9；更长截断 */
export const MAX_CAPTURE_GROUPS = 9
/** 单个捕获截断长度（字符） */
export const MAX_CAPTURE_LENGTH = 512
/** 展开后的 action.url 长度上限 */
export const MAX_URL_LENGTH = 2048
/** action.url 模板字符串 1..512 字符 */
export const MAX_URL_TEMPLATE_LENGTH = 512

// --- 运行期预算（ReDoS 防护；N-1 三口径） ------------------------------------
/** 每 inline token 每规则上限（主线程与 Worker 同值同序） */
export const MAX_MATCHES_PER_TOKEN = 200
/** 每规则每文档总匹配上限（Worker 执行/返回上限，按 unique content 原始命中计） */
export const MAX_MATCHES_PER_RULE_DOC = 2000
/**
 * 文档级匹配预算（N-1）：宿主对每规则结果做 occurrences 加权估算
 * effMatches += Σ count_ci × occurrences[ci]（估算/上界口径）；同时保留 raw
 * 累计硬上限（raw 匹配 ≤ 此值）约束 Worker 返回总量。耗尽后剩余规则跳过 + 一条提示。
 */
export const MAX_MATCHES_PER_DOC = 8000
/**
 * 文档级捕获字节预算（N-1）：effCaptureBytes += Σ bytes_ci × occurrences[ci]
 * （上界估算）；raw 累计捕获字节硬上限同为此值（Worker TextEncoder 计量）。
 */
export const MAX_CAPTURE_BYTES_PER_DOC = 262144 // 256 KiB
/**
 * N-1 主线程硬上限：终渲期间实际产出的装饰 token 总数（op_inline_span 与
 * op_inline_link 同计，每规则/跨规则共享一个文档计数）；达到后剩余匹配一律不
 * 装饰、按原文纯文本显示。保证 DOM 节点数 ≤ 此值，不受去重与出现次数影响。
 */
export const MAX_DECORATIONS_PER_DOC = 8000
/** 单规则墙钟看门狗（自 postMessage(run) 起到收到该 jobId 的 done/rule-error） */
export const RULE_TIMEOUT_MS = 20
/** 单文档行内分析总墙钟预算（含 Worker 首次创建/重建 boot 与 warmup） */
export const RULE_BUDGET_PER_DOC_MS = 200
/** Worker 就绪（ready）等待上限；分析期间实际等待 = min(此值, 剩余文档预算) */
export const WORKER_BOOT_TIMEOUT_MS = 1500
/** 连续创建/boot 失败或致命错误达到后本会话 inline 整体不可用 */
export const WORKER_MAX_CONSECUTIVE_FAILURES = 3
/** 文档超此字符数 → 跳过 inline 分析（块容器仍生效）+ 一条提示（N-4：不干跑） */
export const MAX_ANALYZE_CHARS = 262144 // 256 Ki 字符
/** 「重新检测」同 ruleKey 冷却 */
export const RETRY_COOLDOWN_MS = 30000
/** 同 ruleKey 每会话最多手动重检次数（只计用户触发的「重新检测」） */
export const RETRY_MAX_ATTEMPTS_PER_RULE = 3
/** 行内分析超过此毫秒才显示不播报的 loading 提示（§6.4.5） */
export const LOADING_NOTICE_DELAY_MS = 120