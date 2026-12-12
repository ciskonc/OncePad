// ============================================================================
// core/kernel/ports/logger.ts —— LoggerPort：日志端口
//
// 能力面覆盖（electron/main.ts 现有 IPC handler 对照）：
//   - 'write-error-log'   (main.ts:2805) → write('error', msg)（渲染层 window.onerror 捕获后发送）
//   - 'write-debug-log'   (main.ts:2825) → write('debug', msg)（返回日志行，供调试面板展示）
//   - 'read-debug-log'    (main.ts:2849) → read()
//   - 'clear-debug-log'   (main.ts:2860) → clear()
//   - 'get-logs-path'     (main.ts:2800) → logsPath()（与 OsPort.logsPath 同值）
// ============================================================================

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LoggerPort {
  /** 写一条日志；debug 级返回写入的行内容（兼容 'write-debug-log' 的返回） */
  write(level: LogLevel, message: string): Promise<string | void>
  /** 读取调试日志全文（调试面板） */
  read(): Promise<string>
  /** 清空调试日志 */
  clear(): Promise<boolean>
  /** 日志目录路径（设置界面显示） */
  logsPath(): string
}