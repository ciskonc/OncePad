// ============================================================================
// components/runtime-status.ts —— M7 任务 5：getRuntimeStatus 返回值规整
//
// §10.1 冻结形状：{ platform, shortcutRegistrationFailed, shortcutAccelerator,
// supportsLoginItem, fileAssociationSupported }。
// 打开设置页时 App 调 getRuntimeStatus()；调用失败 / 形状异常一律按
// 「全 false / 不支持」处理，不得崩（lead 任务书任务 5）。
// platform 为空串表示「未知」——loginItem 禁用态判定用
// platform === 'linux' && !supportsLoginItem，未知平台不会误禁用。
// ============================================================================

export interface RuntimeStatus {
  platform: string
  shortcutRegistrationFailed: boolean
  shortcutAccelerator: string
  supportsLoginItem: boolean
  fileAssociationSupported: boolean
  /** B-P2-3: true = getRuntimeStatus failed even after one retry (unknown state) */
  unavailable?: boolean
}

/** 保守默认值：全 false / 不支持；platform 空串 = 未知 */
export const FALLBACK_RUNTIME_STATUS: RuntimeStatus = {
  platform: '',
  shortcutRegistrationFailed: false,
  shortcutAccelerator: '',
  supportsLoginItem: false,
  fileAssociationSupported: false,
}

/** B-P2-3: unknown state after fetch + retry both failed; settings must show
 * the "runtime status unavailable" notice and keep manual controls visible. */
export const UNKNOWN_RUNTIME_STATUS: RuntimeStatus = {
  ...FALLBACK_RUNTIME_STATUS,
  unavailable: true,
}

/**
 * B-P2-3: fetch with exactly one retry; when both attempts fail return the
 * unknown state instead of silently pretending every capability is absent.
 */
export async function fetchRuntimeStatus (fetch: () => Promise<unknown>): Promise<RuntimeStatus> {
  try {
    return toRuntimeStatus(await fetch())
  } catch {
    try {
      return toRuntimeStatus(await fetch())
    } catch {
      return UNKNOWN_RUNTIME_STATUS
    }
  }
}

/** Linux 开机自启禁用态判定（D-M7-11）：仅 Linux 明确不支持时禁用 */
export function isLoginItemUnsupported(status: RuntimeStatus): boolean {
  return status.platform === 'linux' && !status.supportsLoginItem
}

/** 把 IPC 返回值规整为 RuntimeStatus；任何异常形状逐字段回落，绝不抛出 */
export function toRuntimeStatus(raw: unknown): RuntimeStatus {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return FALLBACK_RUNTIME_STATUS
  }
  try {
    const src = raw as Record<string, unknown>
    return {
      platform: typeof src.platform === 'string' ? src.platform : FALLBACK_RUNTIME_STATUS.platform,
      shortcutRegistrationFailed: src.shortcutRegistrationFailed === true,
      shortcutAccelerator: typeof src.shortcutAccelerator === 'string' ? src.shortcutAccelerator : FALLBACK_RUNTIME_STATUS.shortcutAccelerator,
      supportsLoginItem: src.supportsLoginItem === true,
      fileAssociationSupported: src.fileAssociationSupported === true,
    }
  } catch {
    return FALLBACK_RUNTIME_STATUS
  }
}
