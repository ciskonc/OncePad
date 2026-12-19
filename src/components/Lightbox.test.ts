// @vitest-environment jsdom
// ============================================================================
// components/Lightbox.test.ts —— M3-d Lightbox 组件测试（设计书 §9.2 / §4.2）
//
// ★ 扩展名说明：vitest include 仅 `src/**/*.test.ts`（见 vitest.config.ts），
//   `.test.tsx` 不会被收集执行（假绿风险）。故沿用项目惯例（既有测试全部为
//   .test.ts + createElement）：本文件用 .ts + React.createElement 编写，
//   测试内容与行为覆盖与任务契约逐条对应。
//
// 覆盖（任务契约 §3 / §4）：
//   1. 渲染 <img> 且 src / alt 正确；
//   2. Esc → onClose 调一次；
//   3. 点背景（overlay 自身）→ onClose；
//   4. 点图片 → 不调；
//   5. 点关闭按钮 → onClose；
//   6. 滚轮放大 / 缩小并夹在 0.5–4；
//   7. 挂载后焦点在关闭按钮、卸载后焦点还原；
//   8. role="dialog" / aria-modal="true" / aria-label（alt 优先，空则走 i18n）。
//
// i18n：mock react-i18next（t(key) 原样返回 key），使 aria-label 断言可控、
// 不依赖语言包资源加载。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}))

// 放在 vi.mock 之后：vitest 会 hoist vi.mock，但显式顺序更清晰
import Lightbox from './Lightbox'

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
  container?.remove()
  container = null
})

/** 渲染 Lightbox 并返回常用查询句柄 */
function renderLightbox(props: { src?: string; alt?: string; onClose?: () => void } = {}) {
  const onClose = props.onClose ?? vi.fn()
  act(() => {
    root!.render(
      createElement(Lightbox, {
        src: props.src ?? 'oncepad-img://note/n1/a.png',
        alt: props.alt ?? 'a picture',
        onClose,
      }),
    )
  })
  return {
    onClose,
    overlay: container!.querySelector('.lightbox-overlay') as HTMLDivElement,
    img: container!.querySelector('img') as HTMLImageElement,
    closeBtn: container!.querySelector('.lightbox-close') as HTMLButtonElement,
  }
}

/** 从 img 的 style.transform 中解析当前缩放值（无 transform 视为 1） */
function scaleOf(img: HTMLImageElement): number {
  const m = img.style.transform.match(/scale\(([^)]+)\)/)
  return m ? parseFloat(m[1]) : 1
}

function wheel(el: Element, deltaY: number) {
  act(() => {
    el.dispatchEvent(
      new WheelEvent('wheel', { deltaY, cancelable: true, bubbles: true }),
    )
  })
}

describe('Lightbox · 渲染', () => {
  it('渲染 <img> 且 src / alt 正确', () => {
    const { img } = renderLightbox({ src: 'https://x/y.png', alt: 'remote pic' })
    expect(img.getAttribute('src')).toBe('https://x/y.png')
    expect(img.getAttribute('alt')).toBe('remote pic')
  })

  it('role="dialog" / aria-modal="true"；alt 非空时 aria-label = alt', () => {
    const { overlay } = renderLightbox({ alt: 'my image' })
    expect(overlay.getAttribute('role')).toBe('dialog')
    expect(overlay.getAttribute('aria-modal')).toBe('true')
    expect(overlay.getAttribute('aria-label')).toBe('my image')
  })

  it('alt 为空时 aria-label 回退到 i18n 键 editor.lightboxImage（mock 下原样返回）', () => {
    const { overlay } = renderLightbox({ alt: '' })
    expect(overlay.getAttribute('aria-label')).toBe('editor.lightboxImage')
  })

  it('关闭按钮 aria-label 走 i18n 键 editor.lightboxClose', () => {
    const { closeBtn } = renderLightbox()
    expect(closeBtn.getAttribute('aria-label')).toBe('editor.lightboxClose')
  })
})

describe('Lightbox · 关闭交互', () => {
  it('Esc → onClose 调一次', () => {
    const { onClose } = renderLightbox()
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('其他键不关闭', () => {
    const { onClose } = renderLightbox()
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true }),
      )
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('点背景（overlay 自身）→ onClose', () => {
    const { onClose, overlay } = renderLightbox()
    act(() => {
      overlay.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('点图片 → 不关闭', () => {
    const { onClose, img } = renderLightbox()
    act(() => {
      img.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('点关闭按钮 → onClose 调一次', () => {
    const { onClose, closeBtn } = renderLightbox()
    act(() => {
      closeBtn.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Lightbox · 滚轮缩放（夹在 0.5–4，步进 ×1.1）', () => {
  it('初始缩放为 1', () => {
    const { img } = renderLightbox()
    expect(scaleOf(img)).toBe(1)
  })

  it('向上滚（deltaY<0）放大 ×1.1', () => {
    const { img, overlay } = renderLightbox()
    wheel(img, -100)
    expect(scaleOf(img)).toBeCloseTo(1.1, 5)
    // 事件从图片冒泡到 overlay 监听器也生效（同一监听路径）
    wheel(overlay, -100)
    expect(scaleOf(img)).toBeCloseTo(1.21, 5)
  })

  it('向下滚（deltaY>0）缩小 ÷1.1', () => {
    const { img } = renderLightbox()
    wheel(img, 100)
    expect(scaleOf(img)).toBeCloseTo(1 / 1.1, 5)
  })

  it('放大夹在上限 4', () => {
    const { img } = renderLightbox()
    act(() => {
      for (let i = 0; i < 40; i++) {
        img.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true }),
        )
      }
    })
    expect(scaleOf(img)).toBe(4)
  })

  it('缩小夹在下限 0.5', () => {
    const { img } = renderLightbox()
    act(() => {
      for (let i = 0; i < 40; i++) {
        img.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true }),
        )
      }
    })
    expect(scaleOf(img)).toBe(0.5)
  })

  it('滚轮事件被 preventDefault（passive:false 才能阻止页面滚动）', () => {
    const { img } = renderLightbox()
    let prevented: boolean | null = null
    const ev = new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true })
    act(() => {
      img.dispatchEvent(ev)
      prevented = ev.defaultPrevented
    })
    expect(prevented).toBe(true)
  })
})

describe('Lightbox · 焦点管理', () => {
  it('挂载后焦点在关闭按钮；卸载后焦点还原到打开前的元素', () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    act(() => {
      root!.render(
        createElement(Lightbox, {
          src: 'a.png',
          alt: 'a',
          onClose: vi.fn(),
        }),
      )
    })
    const closeBtn = container!.querySelector('.lightbox-close') as HTMLButtonElement
    expect(document.activeElement).toBe(closeBtn)

    // 卸载（手动，避免 afterEach 二次 unmount）
    act(() => {
      root?.unmount()
      root = null
    })
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})