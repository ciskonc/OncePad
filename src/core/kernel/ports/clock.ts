// ============================================================================
// core/kernel/ports/clock.ts —— ClockPort：时钟端口
//
// 现状对照：现有代码无时钟类 IPC —— 渲染层直接用 Date.now() / setTimeout。
// 本端口把时间源收进平台层，服务两类场景（接口先行，M0b 起接入）：
//   1. autosave 防抖与文件模式 autosave（§15：2s 防抖，默认关闭）；
//   2. FsPort.watch 的写入快照轮询兜底（main.ts:290-298 的 500ms 盲窗替代）。
// 纯逻辑单测（vitest）可用注入的假时钟，core 不依赖真实计时器。
// ============================================================================

import type { Disposable } from '../contracts'

export interface ClockPort {
  /** 当前时间（毫秒 epoch）；单测可注入确定性实现 */
  now(): number
  /** 周期节拍（替代散落的 setInterval；返回取消句柄） */
  every(intervalMs: number, cb: () => void): Disposable
  /** 一次性延迟（替代散落的 setTimeout；返回取消句柄） */
  delay(ms: number, cb: () => void): Disposable
}