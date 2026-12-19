// @vitest-environment jsdom
// ============================================================================
// hooks/useFeatureLazyLoad.test.ts —— M2-a 静默懒加载「接线层」测试（§7.1）
//
// ★ M2-a 设计纠正（48b2018 追加）：hook **不注册任何 loader** —— 真实渲染模块
//   （mermaid M4 / katex M7 / 图片解码 M3）落地时才经 register 注入；占位
//   createMermaidLoader / createKatexLoader 保持原样（core/markdown 不改），
//   hook 不调用它们。因此 M2 探测到特征后，三个能力 ensure → **unavailable**
//   （「本构建未提供该能力」），而非 failed（「加载失败」）。本文件不再 mock
//   core/markdown（hook 已不动态 import 它）。
//
// 驱动方式参照 useSearchReplace.wiring.test.ts：jsdom + React act + 最小 stub，
// 不依赖真实 CM6 / DOM 编辑器。
//
// 覆盖：初始 idle；autoLoad=true 探测 → 三能力 unavailable（非 failed）+ 原因；
// autoLoad=false 探测 → planned；显式 load（M2 无 loader）→ unavailable；
// 重复探测幂等；卸载后进行中的加载完成不再更新状态。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useFeatureLazyLoad, type FeatureLazyLoadApi } from './useFeatureLazyLoad'
import type { FeatureSet } from '../core/kernel/contracts'

const FEATURES = (over: Partial<FeatureSet> = {}): FeatureSet => ({
  hasImage: false,
  hasDiagram: false,
  hasMath: false,
  hasTable: false,
  hasPluginSyntax: false,
  hasLocalAsset: false,
  ...over,
})

function Harness(props: {
  options?: { autoLoad?: boolean }
  onRender: (api: FeatureLazyLoadApi) => void
}) {
  const api = useFeatureLazyLoad(props.options)
  useEffect(() => {
    props.onRender(api)
  })
  return null
}

let root: Root | null = null
let container: HTMLDivElement | null = null
/** 每次渲染的 api 快照（用于断言渲染次数 / 卸载后不再更新） */
let renders: FeatureLazyLoadApi[] = []

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  renders = []
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
  container?.remove()
  container = null
})

function setup(options?: { autoLoad?: boolean }) {
  const apiRef: { current: FeatureLazyLoadApi | null } = { current: null }
  act(() => {
    root!.render(
      createElement(Harness, {
        options,
        onRender: (a) => {
          apiRef.current = a
          renders.push(a)
        },
      }),
    )
  })
  return { api: () => apiRef.current! }
}

/** flush 微任务队列（ensure 的 then 回调 → 状态机终态） */
async function flush() {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('useFeatureLazyLoad · 初始状态', () => {
  it('三能力初始均为 idle，无 reason', () => {
    const { api } = setup()
    expect(api().states).toEqual({
      mermaid: { status: 'idle' },
      katex: { status: 'idle' },
      image: { status: 'idle' },
    })
  })
})

describe('useFeatureLazyLoad · M2 未注册 loader（autoLoad=true）', () => {
  it('探测特征后三能力为 unavailable（非 failed）并带简短原因', async () => {
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true, hasMath: true, hasImage: true }))
    })
    await flush()
    // ★ 设计纠正：「本构建未提供该能力」（unavailable）≠「加载失败」（failed）
    expect(api().states.mermaid.status).toBe('unavailable')
    expect(api().states.katex.status).toBe('unavailable')
    expect(api().states.image.status).toBe('unavailable')
    expect(api().states.mermaid.status).not.toBe('failed')
    expect(typeof api().states.mermaid.reason).toBe('string')
    expect(api().states.mermaid.reason?.length).toBeGreaterThan(0)
  })

  it('探测前状态为 idle（不提前触发）', () => {
    const { api } = setup()
    expect(api().states.mermaid.status).toBe('idle')
    expect(api().states.katex.status).toBe('idle')
    expect(api().states.image.status).toBe('idle')
  })

  it('重复探测幂等：仍为 unavailable', async () => {
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    await flush()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    await flush()
    expect(api().states.mermaid.status).toBe('unavailable')
  })
})

describe('useFeatureLazyLoad · autoLoad=false 只规划', () => {
  it('探测后三能力为 planned（等待手动加载），不进入 unavailable/failed', () => {
    const { api } = setup({ autoLoad: false })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true, hasMath: true, hasImage: true }))
    })
    expect(api().states.mermaid.status).toBe('planned')
    expect(api().states.katex.status).toBe('planned')
    expect(api().states.image.status).toBe('planned')
  })

  it('显式 load（M2 无 loader）→ unavailable', async () => {
    const { api } = setup({ autoLoad: false })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    expect(api().states.mermaid.status).toBe('planned')
    act(() => {
      api().load('mermaid')
    })
    await flush()
    expect(api().states.mermaid.status).toBe('unavailable')
  })
})

describe('useFeatureLazyLoad · 卸载后不泄漏', () => {
  // 诚实边界（变异自检记录在案）：React 18 对**已卸载**组件的 setState 是静默
  // no-op（官方移除了 React 17 的 "unmounted component" 警告），故「卸载后不再
  // setState」这一属性无法被黑盒测试直接观测——移除 mountedRef 门控的变异在本
  // 用例下仍全绿。本测试的契约是「卸载后进行中的加载完成：不抛错、渲染次数不增、
  // 无 console.error」，用于防范真正的泄漏（如未清理的副作用持续触发更新）；
  // mountedRef 门控本身的有效性另经代码审查与状态机层测试佐证。
  it('卸载后进行中的加载完成：不抛错、不产生 console.error、渲染次数不增', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    // M2 下 ensure 同步返回 unavailable，但 then 回调的 setState 仍是微任务——
    // 卸载门控作用于同一段代码路径
    const rendersBefore = renders.length

    // 卸载组件（then 回调尚未执行）
    act(() => {
      root?.unmount()
      root = null
    })

    // 卸载后让挂起的 then 回调执行（若泄漏 setState 会暴露）
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(errSpy).not.toHaveBeenCalled()
    // 卸载后不应再有渲染（状态更新被 mounted 门控拦截）
    expect(renders.length).toBe(rendersBefore)
    errSpy.mockRestore()
  })
})