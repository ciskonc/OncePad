// ============================================================================
// core/syntax/errors.ts —— M5 L0 声明式语法包：校验/操作错误码（方案 v2.1 §4.3）
//
// 跨进程错误码沿用 core/model/result-codes.ts 的 ResultCode 风格：E_ 前缀大写。
// 共 34 个 E_SYNTAX_* 码（Issue.code 只允许此集合）。内核只返回码/数值参数，
// 不返回中英文句子（i18n 由渲染层 settings.syntax.* 映射，显式映射表不做拼接）。
//
// 注意：syntax:upsert 校验失败的外层失败信封 code:'E_SYNTAX_VALIDATION' 只表示
// 「见 issues 列表」，不是 Issue.code 的第 35 个错误码（见下方单独导出）。
// ============================================================================

/** 校验/操作错误码（34 个；Issue.code 的唯一合法集合） */
export const SyntaxErrorCode = {
  // 解析/规模（1–4）
  JSON_PARSE: 'E_SYNTAX_JSON_PARSE',
  TOO_LARGE: 'E_SYNTAX_TOO_LARGE',
  TOO_DEEP: 'E_SYNTAX_TOO_DEEP',
  FORBIDDEN_KEY: 'E_SYNTAX_FORBIDDEN_KEY',
  // 结构（5–10）
  SCHEMA_VERSION: 'E_SYNTAX_SCHEMA_VERSION',
  EMPTY_PACK: 'E_SYNTAX_EMPTY_PACK',
  MISSING_FIELD: 'E_SYNTAX_MISSING_FIELD',
  UNKNOWN_FIELD: 'E_SYNTAX_UNKNOWN_FIELD',
  TYPE: 'E_SYNTAX_TYPE',
  RANGE: 'E_SYNTAX_RANGE',
  // 语义（11–20）
  ENUM: 'E_SYNTAX_ENUM',
  INVALID_ID: 'E_SYNTAX_INVALID_ID',
  INVALID_VERSION: 'E_SYNTAX_INVALID_VERSION',
  INVALID_TONE: 'E_SYNTAX_INVALID_TONE',
  NON_EMPTY_DEFAULT: 'E_SYNTAX_NON_EMPTY_DEFAULT',
  DUPLICATE: 'E_SYNTAX_DUPLICATE',
  UNSUPPORTED_RULE: 'E_SYNTAX_UNSUPPORTED_RULE',
  SETTING_REF: 'E_SYNTAX_SETTING_REF',
  TEMPLATE_SYNTAX: 'E_SYNTAX_TEMPLATE_SYNTAX',
  TEMPLATE_SCHEME: 'E_SYNTAX_TEMPLATE_SCHEME',
  // 正则（21–23）
  REGEX_SYNTAX: 'E_SYNTAX_REGEX_SYNTAX',
  REGEX_FLAGS: 'E_SYNTAX_REGEX_FLAGS',
  REGEX_UNSAFE: 'E_SYNTAX_REGEX_UNSAFE',
  // 操作/存储（24–33）
  CONFLICT_ID: 'E_SYNTAX_CONFLICT_ID',
  CONFLICT_NAME: 'E_SYNTAX_CONFLICT_NAME',
  ENABLE_LIMIT: 'E_SYNTAX_ENABLE_LIMIT',
  SETTING_VALUE: 'E_SYNTAX_SETTING_VALUE',
  NOT_FOUND: 'E_SYNTAX_NOT_FOUND',
  STORE_CORRUPT: 'E_SYNTAX_STORE_CORRUPT',
  STORE_TOO_LARGE: 'E_SYNTAX_STORE_TOO_LARGE',
  STORE_VERSION: 'E_SYNTAX_STORE_VERSION',
  STORE_WRITE: 'E_SYNTAX_STORE_WRITE',
  IO: 'E_SYNTAX_IO',
  // 安全（34）
  FORBIDDEN_SENDER: 'E_SYNTAX_FORBIDDEN_SENDER',
} as const

export type SyntaxErrorCodeValue = (typeof SyntaxErrorCode)[keyof typeof SyntaxErrorCode]

/** 全部 34 个码（供测试/门禁断言数量与集合） */
export const SYNTAX_ERROR_CODES: readonly SyntaxErrorCodeValue[] = Object.values(SyntaxErrorCode)

/**
 * syntax:upsert 校验失败的外层失败信封码 —— 仅表示「见 issues 列表」，
 * 不是 Issue.code 的合法取值（Issue.code 只能是 SYNTAX_ERROR_CODES 之一）。
 */
export const E_SYNTAX_VALIDATION = 'E_SYNTAX_VALIDATION'

/** 单个校验问题（结构化；detail 只允许数值/标识，不拼中英文句子） */
export interface SyntaxIssue {
  code: SyntaxErrorCodeValue
  /** JSON 风格路径（如 inline[0].pattern）；可省略 */
  path?: string
  /** 1 基行号（JSON_PARSE 由 V8 position/line-column 换算，N-5） */
  line?: number
  /** 1 基列号 */
  col?: number
  /** 数值/标识（如字符数、非法 flag 字符）；不含中英文句子 */
  detail?: number | string
}