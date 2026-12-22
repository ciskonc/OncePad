// @vitest-environment jsdom
// ============================================================================
// components/InlineNotice.test.tsx —— M7 §3.1 最小页内提示组件
//
// 契约（lead 任务书任务 1 / A-P2-8）：
//   - kind="status" → role="status" + aria-live="polite"（不打断屏幕阅读器）
//   - kind="error"  → role="alert"（即时播报）
//   - kind="confirm" → role="alertdialog" + 确认/取消两按钮 + 挂载焦点落取消
//     （安全方向）+ Escape 触发 onCancel；确认/取消回调各恰好调用一次。
//   - 原生 window.confirm / window.alert 不得出现（本组件即其页内替代）。
//
// 先红后绿：组件实现前本文件所有断言失败（模块不存在）。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { InlineNotice } from './InlineNotice'

type NoticeProps = ComponentProps<typeof InlineNotice>

let host: HTMLDivElement
let root: Root

async function render(over: Partial<NoticeProps> = {}): Promise<void> {
  const base: NoticeProps = { kind: 'status', message: 'NOTICE-MSG' }
  await act(async () => {
    root.render(createElement(InlineNotice, { ...base, ...over }))
  })
}

function click(btn: HTMLButtonElement): void {
  act(() => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('InlineNotice（页内提示，替代原生 alert/confirm）', () => {
  it('(1) kind=status → role=status + aria-live=polite', async () => {
    await render({ kind: 'status' })
    const el = host.querySelector('[role="status"]')
    expect(el).not.toBeNull()
    expect(el!.getAttribute('aria-live')).toBe('polite')
    expect(el!.textContent).toContain('NOTICE-MSG')
  })

  it('(2) kind=error → role=alert', async () => {
    await render({ kind: 'error' })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('(3) kind=confirm → role=alertdialog + 确认/取消按钮回调', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    await render({ kind: 'confirm', confirmLabel: 'OK-LABEL', cancelLabel: 'CANCEL-LABEL', onConfirm, onCancel })
    const dialog = host.querySelector('[role="alertdialog"]')
    expect(dialog).not.toBeNull()
    const buttons = Array.from(dialog!.querySelectorAll('button')) as HTMLButtonElement[]
    expect(buttons).toHaveLength(2)
    expect(buttons[0].textContent).toBe('OK-LABEL')
    expect(buttons[1].textContent).toBe('CANCEL-LABEL')
    click(buttons[0])
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
    click(buttons[1])
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('(4) confirm 挂载焦点落在取消按钮（安全方向），Escape 触发 onCancel', async () => {
    const onCancel = vi.fn()
    await render({ kind: 'confirm', confirmLabel: 'OK', cancelLabel: 'CANCEL', onConfirm: vi.fn(), onCancel })
    const active = document.activeElement as HTMLButtonElement | null
    expect(active).not.toBeNull()
    expect(active!.textContent).toBe('CANCEL')
    act(() => {
      active!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('(5) confirm 无回调时不抛错（onConfirm/onCancel 均可省略）', async () => {
    await render({ kind: 'confirm', confirmLabel: 'OK', cancelLabel: 'CANCEL' })
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()
  })

  // B-P1-2：保存失败类提示必须常驻（无自动消失），带关闭按钮，点击关闭才回调。
  it('(6) kind=error + onClose：有关闭按钮、点击回调；3s 后仍不自动消失', async () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      await act(async () => {
        root.render(createElement(InlineNotice, { kind: 'error', message: 'SAVE-FAILED-REASON', onClose, closeLabel: 'CLOSE-LABEL' }))
      })
      const alert = host.querySelector('[role="alert"]')
      expect(alert).not.toBeNull()
      expect(alert!.textContent).toContain('SAVE-FAILED-REASON')
      const btn = alert!.querySelector('button') as HTMLButtonElement | null
      expect(btn).not.toBeNull()
      expect(btn!.textContent).toBe('CLOSE-LABEL')
      // 3s 后仍在（不自动消失）
      act(() => { vi.advanceTimersByTime(3000) })
      expect(host.querySelector('[role="alert"]')).not.toBeNull()
      // 点击关闭才回调（卸载由调用方负责）
      click(btn!)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('(7) kind=error 不带 onClose：无关闭按钮（纯提示向后兼容）', async () => {
    await render({ kind: 'error' })
    const alert = host.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert!.querySelector('button')).toBeNull()
  })

  // B-P2-1：aria-labelledby 与 aria-describedby 不得绑同一 id。
  it('(8) confirm：aria-labelledby 存在且 aria-describedby 不与其绑同一 id', async () => {
    await render({ kind: 'confirm', confirmLabel: 'OK', cancelLabel: 'CANCEL' })
    const dialog = host.querySelector('[role="alertdialog"]')!
    const lb = dialog.getAttribute('aria-labelledby')
    expect(lb).not.toBeNull()
    const db = dialog.getAttribute('aria-describedby')
    expect(db === null || db !== lb).toBe(true)
  })

  // B-P2-1：卸载（确认/取消/关闭）后焦点还原到挂载前的元素。
  function focusTrigger(): HTMLButtonElement {
    const trigger = document.createElement('button')
    trigger.textContent = 'TRIGGER'
    document.body.appendChild(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    return trigger
  }

  it('(9) confirm 卸载后焦点还原到触发按钮', async () => {
    const trigger = focusTrigger()
    await render({ kind: 'confirm', confirmLabel: 'OK', cancelLabel: 'CANCEL' })
    // 挂起期间焦点移到取消按钮；卸载后还原
    expect(document.activeElement!.textContent).toBe('CANCEL')
    act(() => { root.unmount() })
    expect(document.activeElement).toBe(trigger)
    root = createRoot(host)
    trigger.remove()
  })

  it('(10) error + onClose：关闭后焦点已移到按钮，卸载后还原到触发按钮', async () => {
    const trigger = focusTrigger()
    await render({ kind: 'error', message: 'ERR', onClose: vi.fn(), closeLabel: 'CLOSE' })
    const btn = host.querySelector('[role="alert"] button') as HTMLButtonElement
    btn.focus()
    expect(document.activeElement).toBe(btn) // 点击关闭后焦点停在按钮上
    act(() => { root.unmount() })
    expect(document.activeElement).toBe(trigger)
    root = createRoot(host)
    trigger.remove()
  })

  // B-P2-1：Escape 在挂起期间用 document 级监听（焦点不在条内也能取消）。
  it('(11) confirm：焦点在 body 时 document 级 Escape 触发 onCancel 恰一次', async () => {
    const onCancel = vi.fn()
    await render({ kind: 'confirm', confirmLabel: 'OK', cancelLabel: 'CANCEL', onCancel })
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
