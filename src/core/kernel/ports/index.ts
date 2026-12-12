// ============================================================================
// core/kernel/ports/index.ts —— 8 个端口契约的汇总出口
//
// 契约归 core 所有（依赖方向 ui → core ← platform，§3.1）：
// platform 层的实现 implements 这些接口；platform/ports.ts 提供平台侧再导出。
// 每个端口文件头部注释列出了它覆盖的现有 IPC handler 清单（82 个能力面对照）。
// ============================================================================

export type { FileEncoding, Eol, FileMeta, FsReadResult, FsWriteResult, FsWatchEvent, FsPort, WatchOrigin } from './fs'
export type { WindowAction, TitleBarOverlayColors, WindowStateEvent, WindowPort } from './window'
export type { AppInfo, OsPort } from './os'
export type { StorePort } from './store'
export type { PrintToPdfOptions, PrintResult, PrintPort } from './print'
export type { AssetSaveResult, AssetStorePort } from './assets'
export type { ClockPort } from './clock'
export type { LogLevel, LoggerPort } from './logger'

// 注：PlatformPorts 汇总接口的唯一定义点在 core/kernel/contracts.ts（契约中心），
// 此处只出口 8 个端口类型，避免双真相源。