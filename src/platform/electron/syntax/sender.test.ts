// ============================================================================
// platform/electron/syntax/sender.test.ts —— M5-3 sender 鉴权（方案 §9.1）
//
// 非属主窗口 / fromWebContents null / 子帧 / senderFrame null 四种均拒绝；
// 合法主窗口主帧放行。fromWebContents 注入以便单测（不依赖真实 electron）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { isTrustedOwnerSender, isTrustedSyntaxSender, type TrustedWindow, type FromWebContents } from './sender'

// 假窗口集合
const win1: TrustedWindow = { id: 1 }
const win2: TrustedWindow = { id: 2 }
const windows = new Map<number, TrustedWindow>([[1, win1], [2, win2]])

// 假 sender/mainFrame/frame 标识（用对象引用相等模拟）
const senderA = { name: 'senderA', mainFrame: null as unknown }
const frameA = { name: 'frameA' }
senderA.mainFrame = frameA
const subFrameA = { name: 'subFrameA' } // 子帧（≠ mainFrame）
const senderB = { name: 'senderB', mainFrame: null as unknown }
senderB.mainFrame = { name: 'frameB' }

function fwc (mapping: Record<string, TrustedWindow | null>): FromWebContents {
  return (sender) => {
    const name = (sender as { name?: string })?.name
    return name && name in mapping ? mapping[name] : null
  }
}

describe('isTrustedSyntaxSender', () => {
  it('isTrustedOwnerSender 与 isTrustedSyntaxSender 同引用（export 域复用同口径）', () => {
    expect(isTrustedOwnerSender).toBe(isTrustedSyntaxSender)
  })

  it('合法：属主窗口 + 主帧 → true', () => {
    const f = fwc({ senderA: win1 })
    expect(isTrustedSyntaxSender({ sender: senderA, senderFrame: frameA }, windows, f)).toBe(true)
  })

  it('sender 为 null/undefined → false', () => {
    const f = fwc({})
    expect(isTrustedSyntaxSender(null, windows, f)).toBe(false)
    expect(isTrustedSyntaxSender(undefined, windows, f)).toBe(false)
    expect(isTrustedSyntaxSender({ sender: null, senderFrame: frameA }, windows, f)).toBe(false)
  })

  it('fromWebContents 返回 null → false', () => {
    const f = fwc({ senderA: null }) // senderA 不在映射或映射为 null
    expect(isTrustedSyntaxSender({ sender: senderA, senderFrame: frameA }, windows, f)).toBe(false)
  })

  it('窗口不在 windows（非属主）→ false', () => {
    const win9: TrustedWindow = { id: 9 }
    const f = fwc({ senderA: win9 }) // fromWebContents 返回 win9，但 windows 无 9
    expect(isTrustedSyntaxSender({ sender: senderA, senderFrame: frameA }, windows, f)).toBe(false)
  })

  it('senderFrame 为 null → false', () => {
    const f = fwc({ senderA: win1 })
    expect(isTrustedSyntaxSender({ sender: senderA, senderFrame: null }, windows, f)).toBe(false)
  })

  it('senderFrame ≠ mainFrame（子帧）→ false', () => {
    const f = fwc({ senderA: win1 })
    expect(isTrustedSyntaxSender({ sender: senderA, senderFrame: subFrameA }, windows, f)).toBe(false)
  })

  it('另一窗口的合法主帧 → true（windows 含 2）', () => {
    const f = fwc({ senderB: win2 })
    expect(isTrustedSyntaxSender({ sender: senderB, senderFrame: senderB.mainFrame }, windows, f)).toBe(true)
  })
})
