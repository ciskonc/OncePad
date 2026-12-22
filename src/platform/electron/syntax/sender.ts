// ============================================================================
// platform/electron/syntax/sender.ts —— M5 L0 syntax IPC sender 鉴权（方案 §5.2.1）
//
// 纯函数（不直接 import electron，fromWebContents 注入以便单测）：
//   1. event.sender 非空，BrowserWindow.fromWebContents(sender) 得 win 且
//      windows.has(win.id)（真实多窗口 Map，destroy 即 delete）；
//   2. event.senderFrame 非空且 === event.sender.mainFrame（仅顶层主帧；iframe/子帧拒绝）。
// 不通过：invoke 返回 E_SYNTAX_FORBIDDEN_SENDER，send 直接忽略；仅记
// [syntax] kind=sender-rejected channel=<常量>（不记 URL/路径）。
//
// platform/ 允许 import electron；此处为保持纯函数可测性改为注入 fromWebContents。
// ============================================================================

export interface TrustedWindow {
  id: number
}

/** BrowserWindow.fromWebContents 的注入形式（生产传 (wc) => BrowserWindow.fromWebContents(wc)） */
export type FromWebContents = (sender: unknown) => TrustedWindow | null

/** 鉴权所需的最小 event 形状（IpcMainInvokeEvent / IpcMainEvent 的结构子集） */
export interface SyntaxSenderEvent {
  sender: unknown
  senderFrame: unknown
}

export function isTrustedSyntaxSender (
  event: SyntaxSenderEvent | null | undefined,
  // 结构化窗口集合（main.ts 传 Map<number, BrowserWindow>；只用 has(id)）
  windows: { has(id: number): boolean },
  fromWebContents: FromWebContents,
): boolean {
  if (!event || !event.sender) return false
  const win = fromWebContents(event.sender)
  if (!win) return false
  if (!windows.has(win.id)) return false
  const frame = event.senderFrame
  if (!frame) return false
  // 仅顶层主帧：senderFrame 必须等于 sender.mainFrame
  const mainFrame = (event.sender as { mainFrame?: unknown } | null | undefined)?.mainFrame
  if (frame !== mainFrame) return false
  return true
}

/**
 * M6 导出 IPC 的 sender 鉴权别名（§4.4：与 syntax 同口径——属主窗口 + 主帧）。
 * 同一引用：接线层用同一 windows Map 与 fromWebContents 注入。
 */
export const isTrustedOwnerSender = isTrustedSyntaxSender
