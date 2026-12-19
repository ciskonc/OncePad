// ============================================================================
// components/Lightbox.tsx —— 图片放大查看 overlay（设计书 §9.2 / §4.2 进入懒加载）
//
// ★ M3-d：图片能力的渲染落点。本组件经 useFeatureLazyLoad 的 `image` loader
//   （`() => import('./components/Lightbox')`）预取 chunk；App 用 React.lazy +
//   Suspense 渲染，loader 已预取同一 chunk，不会二次请求。**不进首屏关键 chunk**
//   （红线③ / §4.2 首屏 gzip ≤ 450 KB 门禁）。
//
// 交互（§9.2）：
//   - Esc 关闭（document keydown）；
//   - 点击背景（overlay 自身，非图片 / 非按钮）关闭；
//   - 滚轮缩放：wheel 监听 passive:false + preventDefault，步进 ×1.1，
//     夹在 0.5–4，以图片中心为原点（transform: scale 默认 transform-origin center）；
//   - 打开时焦点移到关闭按钮，卸载时焦点还给打开前的元素（焦点还原）。
//
// 无障碍：role="dialog" + aria-modal="true" + aria-label（alt 优先，空则 i18n）。
// 文案走 i18n（editor.lightboxClose / editor.lightboxImage），无硬编码中文。
// 安全：src 只放进 <img src>，无 dangerouslySetInnerHTML。
// ============================================================================

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { useTranslation } from 'react-i18next'

export interface LightboxProps {
  /** 图片地址（oncepad-img: / http(s): / 相对路径；只进 <img src>） */
  src: string
  /** 替代文本（alt；aria-label 的优先来源） */
  alt: string
  /** 关闭回调（Esc / 背景点击 / 关闭按钮触发） */
  onClose: () => void
}

/** 缩放夹持区间与设计书 §9.2「滚轮缩放」的步进系数 */
const MIN_SCALE = 0.5
const MAX_SCALE = 4
const ZOOM_STEP = 1.1

/**
 * 全屏图片查看 overlay。默认导出（供 App 的 React.lazy 动态 import）。
 */
function Lightbox({ src, alt, onClose }: LightboxProps) {
  const { t } = useTranslation()
  const [scale, setScale] = useState(1)
  const overlayRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  /** 打开前的焦点元素（卸载时还原） */
  const prevFocusRef = useRef<Element | null>(null)

  // 焦点管理：挂载时记录打开前的 activeElement，把焦点移到关闭按钮；
  // 卸载时把焦点还原给打开前的元素（§9.2 焦点还原）。
  useEffect(() => {
    prevFocusRef.current = document.activeElement
    closeBtnRef.current?.focus()
    return () => {
      const prev = prevFocusRef.current
      if (prev instanceof HTMLElement) prev.focus()
    }
  }, [])

  // Esc 关闭（document keydown；监听在 document 上，与焦点位置无关）。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // 滚轮缩放：passive:false 才能 preventDefault 阻止页面滚动；以图片中心为原点
  // （transform: scale 默认以元素中心缩放）。步进 ×1.1，夹在 0.5–4。
  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      setScale((prev) => {
        const next = e.deltaY < 0 ? prev * ZOOM_STEP : prev / ZOOM_STEP
        return Math.min(MAX_SCALE, Math.max(MIN_SCALE, next))
      })
    }
    overlay.addEventListener('wheel', onWheel, { passive: false })
    return () => overlay.removeEventListener('wheel', onWheel)
  }, [])

  // 点击背景关闭：仅当 e.target 是 overlay 自身（空白处）。点图片 / 点按钮时
  // e.target 是对应子元素，不等于 overlay，不会误关。
  const onOverlayClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target === overlayRef.current) onClose()
  }

  return (
    <div
      ref={overlayRef}
      className="lightbox-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={alt || t('editor.lightboxImage')}
      onClick={onOverlayClick}
    >
      <img
        className="lightbox-image"
        src={src}
        alt={alt}
        style={{ transform: `scale(${scale})` }}
      />
      <button
        ref={closeBtnRef}
        type="button"
        className="lightbox-close"
        aria-label={t('editor.lightboxClose')}
        onClick={onClose}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  )
}

export default Lightbox