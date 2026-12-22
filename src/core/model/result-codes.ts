// ============================================================================
// core/model/result-codes.ts —— 跨进程结果码（设计书 §3.3 / §14）
//
// ★ M0a 对抗审查 P1-2（架构路）：渲染层与主进程此前靠**中文字面量**耦合 ——
//   App.tsx:1834 `result.error !== '用户取消'` ↔ electron/main.ts:2724 `error: '用户取消'`。
//   任一侧改文案即静默断裂（编译期不报错），是典型的隐性耦合。
//
// 现在改为：**逻辑判断一律用码，展示文案用 detail**。
//   - 主进程返回 { success, error: <码>, detail?: <可读说明> }
//   - 渲染层比较 error === ResultCode.XXX；detail 仅用于展示，不参与判断
//
// 码的取值用稳定的英文标识（E_ 前缀），避免"文案一改，逻辑就断"。
// ============================================================================

/** 跨进程结果码（稳定标识，不随文案变化） */
export const ResultCode = {
  /** 用户取消操作（另存为对话框 / 文件夹选择等） */
  USER_CANCELLED: 'E_USER_CANCELLED',
  /** 当前平台不支持该操作（如 Windows 注册表文件关联） */
  UNSUPPORTED_PLATFORM: 'E_UNSUPPORTED_PLATFORM',
  /** 未知的文件关联分组 id */
  UNKNOWN_FILE_ASSOCIATION_GROUP: 'E_UNKNOWN_FILE_ASSOCIATION_GROUP',
  /** 写入失败 */
  WRITE_FAILED: 'E_WRITE_FAILED',
  /** Target window not found (e.g. save-as without an originating window) — M7 */
  WINDOW_NOT_FOUND: 'E_WINDOW_NOT_FOUND',
  /** Unclassified main-process internal error (replaces leaking String(err)) — M7 */
  INTERNAL_ERROR: 'E_INTERNAL_ERROR',
} as const

export type ResultCodeValue = (typeof ResultCode)[keyof typeof ResultCode]

/** 跨进程返回体的统一形状 */
export interface OperationResult<T = unknown> {
  success: boolean
  /** 失败时的结果码（ResultCode 之一）；成功时为空 */
  error?: ResultCodeValue | string
  /** 失败时的可读说明（仅用于展示，不参与逻辑判断） */
  detail?: string
  /** 成功时的附加数据 */
  data?: T
}
