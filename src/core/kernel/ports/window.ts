// ============================================================================
// core/kernel/ports/window.ts —— WindowPort：窗口端口
//
// 能力面覆盖（electron/main.ts 现有 IPC handler 对照，11 个 handler 收敛为 5 个方法）：
//   - 'hide-window' (main.ts:1973)              → control('hide')
//   - 'close-window' (main.ts:1978)             → control('close')
//   - 'force-close-window' (main.ts:2810)       → control('forceClose')
//   - 'minimize-window' (main.ts:2212)          → control('minimize')
//   - 'toggle-maximize-window' (main.ts:2215)   → control('toggleMaximize')
//   - 'is-maximized' (main.ts:2225)             → isMaximized()
//   - 'window:maximize-changed' 事件            → onStateChange（maximized 字段）
//   - 'request-close' 事件 (v1.1.3 Bug M-2)     → onStateChange（requestingClose 字段）
//   - 'load-file-in-window' 事件（双击文件复用窗口）→ onStateChange（loadFileInWindow 字段）
//   - 'set-title-bar-overlay' (main.ts:2230)    → setTitleBarOverlay()（WCO 原生按钮配色，§3.3 色值来自 theme/schemes.ts）
//   - 'set-window-file' (main.ts:2633)          → setAssociatedFile()
// ============================================================================

import type { Disposable } from '../contracts'

/** 窗口控制动作（合并 5 个窗口控制 IPC，避免一 handler 一方法） */
export type WindowAction = 'hide' | 'close' | 'forceClose' | 'minimize' | 'toggleMaximize'

/** WCO（Windows 原生窗口按钮）配色；色值唯一来源 core/theme/schemes.ts（§3.3） */
export interface TitleBarOverlayColors {
  color?: string
  symbolColor?: string
  height?: number
}

/** 窗口状态事件流：最大化变化 / 主进程关闭请求 / 在已有窗口加载文件 */
export interface WindowStateEvent {
  maximized?: boolean
  /** 主进程请求关闭（Alt+F4 / 系统关闭）；渲染层决定确认后调 control('forceClose') */
  requestingClose?: boolean
  /** 双击 .md 文件复用已有窗口时携带的路径 */
  loadFileInWindow?: string
}

export interface WindowPort {
  /** 窗口控制（hide/close/forceClose/minimize/toggleMaximize） */
  control(action: WindowAction): Promise<void>
  isMaximized(): Promise<boolean>
  /** 订阅窗口状态事件（合并 maximize-changed / request-close / load-file-in-window 三个通道） */
  onStateChange(cb: (e: WindowStateEvent) => void): Disposable
  /** 同步 WCO 原生窗口按钮配色（跟随配色方案） */
  setTitleBarOverlay(colors: TitleBarOverlayColors): Promise<boolean>
  /** 设置窗口关联文件（打开/关闭文件时同步主进程状态，null=清除） */
  setAssociatedFile(filePath: string | null): Promise<boolean>
}