// ============================================================================
// core/export/port.ts —— M6 导出端口契约（方案 v1 §4.4；D-M6-11：恰 1 个 invoke）
//
// 写法对齐 core/syntax/port.ts（M5 先例）：通道常量 + preload 端口接口，
// preload.ts 与渲染层同源（types.d.ts 的 ElectronAPI.export 派生自这里）。
//
// 纯 ES2020 类型；不 import electron / node:* / platform / ui。
// 注意：本文件不得 re-export 任何含 ?raw / ?inline / glob / DOM 的模块——
// 主进程类型门禁沿 import 链检查（tsconfig.electron lib 仅 ES2020，A-P2-2）。
// ============================================================================

import type { ExportRequest, ExportResult } from './types'

/** preload 暴露的导出端口（window.electronAPI.export） */
export interface ExportPort {
  /** 提交导出意图；主进程完成图片内嵌 / 落盘 / 打印 / 对话框（§4.2） */
  run: (req: ExportRequest) => Promise<ExportResult>
}

/** IPC 通道名常量（1 invoke；preload 与主进程同源，§4.4 表） */
export const EXPORT_CHANNELS = {
  run: 'export:run',
} as const
