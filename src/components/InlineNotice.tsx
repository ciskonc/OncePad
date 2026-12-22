import { useEffect, useId, useRef } from 'react'
// ============================================================================
// components/InlineNotice.tsx —— M7 §3.1 最小页内提示组件（A-P2-8）
//
// 替代渲染层残留的原生 window.alert / window.confirm：
//   - kind="status"：非阻断状态提示（role=status + aria-live=polite）；
//   - kind="error"：即时错误提示（role=alert）；
//   - kind="confirm"：页内确认（role=alertdialog + 确认/取消两按钮 + 挂载焦点
//     落取消（安全方向）+ Escape 取消）。取消 = 调用方不执行任何动作（零写入）。
//
// 样式全部内联且仅引用既有语义 CSS 变量（--bg-secondary / --border / --text-primary /
// --danger / --warning / --op-tone-info；门禁：非 core/theme 零色值字面量，
// 含 fallback 里的 rgba 也不行——App.css 不在本轮白名单，故不新增外部样式类）。
// ============================================================================

export interface InlineNoticeProps {
  /** status=中性状态；error=错误；confirm=页内确认（两按钮） */
  kind: 'status' | 'error' | 'confirm'
  message: string
  /** confirm 型：确认按钮文案 */
  confirmLabel?: string
  /** confirm 型：取消按钮文案 */
  cancelLabel?: string
  /** error 型：提供后渲染常驻错误条的手动关闭按钮（B-P1-2：失败提示不自动消失） */
  onClose?: () => void
  /** error 型：关闭按钮文案 */
  closeLabel?: string
  onConfirm?: () => void
  onCancel?: () => void
}

const BASE_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '10px 12px',
  borderRadius: 8,
  fontSize: 13,
  lineHeight: 1.5,
  border: '1px solid var(--border)',
  background: 'var(--bg-secondary)',
  color: 'var(--text-primary)',
}

const KIND_ACCENT: Record<InlineNoticeProps['kind'], string> = {
  status: 'var(--op-tone-info)',
  error: 'var(--danger)',
  confirm: 'var(--warning)',
}

export function InlineNotice(props: InlineNoticeProps) {
  const { kind, message, confirmLabel, cancelLabel, onClose, closeLabel, onConfirm, onCancel } = props
  const msgId = useId()
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  // B-P2-1: element to restore focus to on unmount (confirm/cancel/close).
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  // Latest cancel callback for the document-level Escape listener below.
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  // B-P2-1: remember the previously focused element, restore it on unmount
  // (only when it still exists in the document and accepts focus).
  useEffect(() => {
    restoreFocusRef.current = (document.activeElement as HTMLElement | null)
  }, [])
  useEffect(() => {
    return () => {
      const el = restoreFocusRef.current
      if (el && document.contains(el) && typeof el.focus === 'function') el.focus()
    }
  }, [])

  // B-P2-1: Escape is handled at document level while the notice is up, so it
  // works even when focus is not inside the notice (removed on unmount).
  useEffect(() => {
    if (kind !== 'confirm') return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancelRef.current?.()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [kind])

  // confirm 型：挂载把焦点放在「取消」（安全方向），Escape = 取消
  useEffect(() => {
    if (kind !== 'confirm') return
    cancelRef.current?.focus()
  }, [kind])

  if (kind === 'confirm') {
    return (
      <div
        role="alertdialog"
        aria-labelledby={msgId}
        style={{ ...BASE_STYLE, borderLeft: `3px solid ${KIND_ACCENT.confirm}` }}
      >
        <div id={msgId}>{message}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          {confirmLabel !== undefined && (
            <button type="button" className="btn-save" onClick={onConfirm}>
              {confirmLabel}
            </button>
          )}
          {cancelLabel !== undefined && (
            <button type="button" className="btn-secondary" ref={cancelRef} onClick={onCancel}>
              {cancelLabel}
            </button>
          )}
        </div>
      </div>
    )
  }

  if (kind === 'error') {
    return (
      <div role="alert" style={{ ...BASE_STYLE, borderLeft: `3px solid ${KIND_ACCENT.error}` }}>
        <div>{message}</div>
        {onClose !== undefined && (
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn-secondary" onClick={onClose}>
              {closeLabel}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div role="status" aria-live="polite" style={{ ...BASE_STYLE, borderLeft: `3px solid ${KIND_ACCENT.status}` }}>
      {message}
    </div>
  )
}
