// ============================================================================
// core/syntax/port.ts —— M5 L0 语法包 preload/渲染层端口契约（方案 v2.1 §5.2）
//
// 8 个 preload 方法（7 invoke + 1 send）的类型契约，preload.ts 与渲染层同源
// （types.d.ts 的 ElectronAPI.syntax 派生自这里）。返回形状严格对齐方案 §5.2 表。
//
// 纯 ES2020 类型；不 import electron/node/platform/ui。
// ============================================================================

import type { SyntaxIssue } from './errors'
import type { SyntaxEntry, SyntaxStoreFile } from './types'

/**
 * 白名单诊断事件（渲染层 analyzer/preview-renderer 经 syntax:report 上报；主进程
 * syntax-log 格式化落盘）。定义在 IPC 契约层（port）而非 analyzer，避免 port →
 * analyzer 依赖——analyzer 为渲染层模块（含 DOM Worker / `?raw`），不应被主进程
 * 类型检查传递拉入（tsconfig.electron lib 仅 ES2020、无 vite/client）。
 */
export interface SyntaxDiagEvent {
  kind: 'rule-fused' | 'rule-worker-error' | 'worker-unavailable' | 'budget-exhausted' | 'doc-too-large' | 'render-fallback'
  pkgId?: string
  ruleId?: string
  reason?: 'timeout' | 'worker-error' | 'rule-error' | 'boot-timeout' | 'consecutive-failures' | 'render-error' | 'budget-time' | 'budget-matches' | 'budget-capture' | 'decoration-cap' | 'text-too-large' | 'other'
  elapsedMs?: number
  textLength?: number
}

/** 通用操作结果（update/remove 等无返回值通道） */
export interface SyntaxOpOk {
  ok: true
}
export interface SyntaxOpErr {
  ok: false
  code: string
  detail?: string
}
export type SyntaxOpResult = SyntaxOpOk | SyntaxOpErr

/** state() 返回 */
export interface SyntaxStateOk {
  ok: true
  state: SyntaxStoreFile
  storeError?: string
}
export type SyntaxStateResult = SyntaxStateOk | SyntaxOpErr

/** upsert() 返回（校验失败外层信封 E_SYNTAX_VALIDATION + issues） */
export interface SyntaxUpsertOk {
  ok: true
  id: string
}
export interface SyntaxUpsertValidationErr {
  ok: false
  code: 'E_SYNTAX_VALIDATION'
  issues: SyntaxIssue[]
}
export type SyntaxUpsertResult = SyntaxUpsertOk | SyntaxUpsertValidationErr | SyntaxOpErr

/** update(id, patch) 入参（至少一项；enabled 与 values 可同时给出则一次原子写） */
export interface SyntaxUpdatePatch {
  enabled?: boolean
  values?: Record<string, string | boolean>
}

/** reset() 返回（backupCreated 不含路径，仅布尔） */
export interface SyntaxResetOk {
  ok: true
  backupCreated: boolean
}
export type SyntaxResetResult = SyntaxResetOk | SyntaxOpErr

/** importDialog() 返回（主进程自选自读，不把路径交渲染层） */
export interface SyntaxImportOk {
  ok: true
  canceled: false
  text: string
  fileName: string
}
export interface SyntaxImportCanceled {
  ok: true
  canceled: true
}
export type SyntaxImportResult = SyntaxImportOk | SyntaxImportCanceled | SyntaxOpErr

/** exportDialog(id) 返回（导出只含 source，不含 values/enabled/时间戳，U10） */
export interface SyntaxExportOk {
  ok: true
  canceled: false
  fileName: string
}
export interface SyntaxExportCanceled {
  ok: true
  canceled: true
}
export type SyntaxExportResult = SyntaxExportOk | SyntaxExportCanceled | SyntaxOpErr

/** preload 暴露的 syntax 端口（window.electronAPI.syntax） */
export interface SyntaxPort {
  state: () => Promise<SyntaxStateResult>
  upsert: (source: unknown, replace?: boolean) => Promise<SyntaxUpsertResult>
  update: (id: string, patch: SyntaxUpdatePatch) => Promise<SyntaxOpResult>
  remove: (id: string) => Promise<SyntaxOpResult>
  reset: () => Promise<SyntaxResetResult>
  importDialog: () => Promise<SyntaxImportResult>
  exportDialog: (id: string) => Promise<SyntaxExportResult>
  /** 单向诊断上报（send，无返回）；白名单结构化，主进程 syntax-log 格式化 */
  report: (event: SyntaxDiagEvent) => void
}

/** IPC 通道名常量（7 invoke + 1 send；preload 与主进程同源） */
export const SYNTAX_CHANNELS = {
  state: 'syntax:state',
  upsert: 'syntax:upsert',
  update: 'syntax:update',
  remove: 'syntax:delete',
  reset: 'syntax:reset',
  import: 'syntax:import',
  export: 'syntax:export',
  report: 'syntax:report',
} as const