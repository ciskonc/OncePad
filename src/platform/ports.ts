// ============================================================================
// platform/ports.ts —— 平台适配层端口入口（设计书 §3.1 platform/）
//
// 端口契约（8 个接口的类型定义）归 core 所有（core/kernel/ports/*.ts），
// 以满足依赖方向 ui → core ← platform（§3.1）：core 不得反向 import platform。
// 本文件是平台侧的统一再导出入口 —— platform/electron/ 的实现 implements
// 这些接口；渲染层经 core/kernel/contracts.ts 的 PlatformPorts 认接口不认 Electron。
//
// 8 个端口（每个端口文件头部注释列出其覆盖的现有 IPC handler 清单）：
//   fs      外部文本文件（read/writeAtomic/watch/pick*）
//   window  窗口控制/状态/WCO/窗口事件
//   os      系统能力（外链/资源管理器/字体/剪贴板/自启/应用信息）
//   store   统一 KV+schema（收敛 30+ 设置类 IPC + 应用内部数据）
//   print   PDF 打印（M6 预留）
//   assets  图片内部图库（M3 预留）
//   clock   时钟/节拍（autosave 防抖、watch 轮询兜底）
//   logger  日志写入/读取/清空
// ============================================================================

export type {
  FileEncoding,
  Eol,
  FileMeta,
  FsReadResult,
  FsWriteResult,
  FsWatchEvent,
  WatchOrigin,
  FsPort,
  WindowAction,
  TitleBarOverlayColors,
  WindowStateEvent,
  WindowPort,
  AppInfo,
  OsPort,
  StorePort,
  PrintToPdfOptions,
  PrintResult,
  PrintPort,
  AssetSaveResult,
  AssetStorePort,
  ClockPort,
  LogLevel,
  LoggerPort,
} from '../core/kernel/ports'

// PlatformPorts 汇总接口的定义点在 core/kernel/contracts.ts（契约中心）。
export type { PlatformPorts } from '../core/kernel/contracts'