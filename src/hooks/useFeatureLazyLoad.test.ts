// @vitest-environment jsdom
// ============================================================================
// hooks/useFeatureLazyLoad.test.ts —— M2-a 静默懒加载「接线层」测试（§7.1）
//
// 驱动方式参照 useSearchReplace.wiring.test.ts：jsdom + React act + 最小 stub，
// 不依赖真实 CM6 / DOM 编辑器。loader 通过 vi.mock('../core/markdown') 注入
// 可控的 mermaid/katex 占位 loader（真实渲染模块 M4/M7 才落地）。
//
// 覆盖：探测后自动 loading → ready/failed；autoLoad=false 只规划不加载、
// 显式 load 后才加载；失败后显式重试；重复探测去重；image 无 loader → failed；
// 组件卸载后进行中的加载完成不再更新状态。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useFeatureLazyLoad, type FeatureLazyLoadApi } from './useFeatureLazyLoad'
import type { FeatureSet } from '../core/kernel/contracts'

// vi.hoisted：mock 工厂先于模块体执行，被引用的 spy 必须先建立
const mocks = vi.hoisted(() => ({
  mermaidLoad: vi.fn(),
  katexLoad: vi.fn(),
}))

// hook 内部 `await import('../core/markdown')` 会拿到这里的 stub loader
vi.mock('../core/markdown', () => ({
  createMermaidLoader: () => ({ load: mocks.mermaidLoad, isLoaded: () => false }),
  createKatexLoader: () => ({ load: mocks.katexLoad, isLoaded: () => false }),
}))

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
  mocks.mermaidLoad.mockReset()
  mocks.katexLoad.mockReset()
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
  container?.remove()
  container = null
  vi.useRealTimers()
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

/** flush 微任务队列（进行中的 promise → 状态机终态） */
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

describe('useFeatureLazyLoad · 默认 autoLoad 自动加载', () => {
  it('探测 hasDiagram → mermaid 立即 loading，占位 reject 后 failed + 原因', async () => {
    mocks.mermaidLoad.mockRejectedValue(new Error('[oncepad] mermaid lazy-load is reserved for M4'))
    const { api } = setup()

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    // 探测后同步进入 loading（占位 loader 尚未 settle）
    expect(api().states.mermaid.status).toBe('loading')

    await flush()
    expect(api().states.mermaid.status).toBe('failed')
    // loader 在异步 loader 内（动态 import 解析后）才被调用 → flush 后断言计数
    expect(mocks.mermaidLoad).toHaveBeenCalledTimes(1)
    expect(api().states.mermaid.reason).toContain('M4')
    // 失败只留简短原因，不泄漏堆栈对象
    expect(typeof api().states.mermaid.reason).toBe('string')
  })

  it('loader 成功 → ready（无 reason）', async () => {
    mocks.mermaidLoad.mockResolvedValue({ rendered: true })
    const { api } = setup()

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    expect(api().states.mermaid.status).toBe('loading')

    await flush()
    expect(api().states.mermaid.status).toBe('ready')
    expect(api().states.mermaid.reason).toBeUndefined()
  })

  it('hasMath → katex 走同一链路', async () => {
    mocks.katexLoad.mockResolvedValue({})
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasMath: true }))
    })
    await flush()
    expect(api().states.katex.status).toBe('ready')
    expect(mocks.katexLoad).toHaveBeenCalledTimes(1)
  })

  it('image 未注册 loader → failed 并给出原因（M3 才落地）', async () => {
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    await flush()
    expect(api().states.image.status).toBe('failed')
    expect(api().states.image.reason?.toLowerCase()).toContain('image')
  })

  it('重复探测同一特征不重复触发 loader', async () => {
    mocks.mermaidLoad.mockResolvedValue({})
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    await flush()
    expect(mocks.mermaidLoad).toHaveBeenCalledTimes(1)
    expect(api().states.mermaid.status).toBe('ready')
  })
})

describe('useFeatureLazyLoad · autoLoad=false 只规划不加载', () => {
  it('探测后进入 planned，不调用 loader', () => {
    const { api } = setup({ autoLoad: false })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    expect(mocks.mermaidLoad).not.toHaveBeenCalled()
    expect(api().states.mermaid.status).toBe('planned')
  })

  it('显式 load 后才加载：planned → loading → ready', async () => {
    mocks.mermaidLoad.mockResolvedValue({})
    const { api } = setup({ autoLoad: false })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    expect(api().states.mermaid.status).toBe('planned')

    act(() => {
      api().load('mermaid')
    })
    expect(api().states.mermaid.status).toBe('loading')

    await flush()
    expect(api().states.mermaid.status).toBe('ready')
    // loader 在异步 loader 内（动态 import 解析后）才被调用 → flush 后断言计数
    expect(mocks.mermaidLoad).toHaveBeenCalledTimes(1)
  })
})

describe('useFeatureLazyLoad · 失败后显式重试', () => {
  it('自动加载 failed 后，显式 load（loader 改成功）→ ready，loader 共调用 2 次', async () => {
    mocks.mermaidLoad.mockRejectedValue(new Error('reserved for M4'))
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    await flush()
    expect(api().states.mermaid.status).toBe('failed')

    // 模拟 M4 落地：loader 改为成功；用户显式重试
    mocks.mermaidLoad.mockResolvedValue({})
    act(() => {
      api().load('mermaid')
    })
    expect(api().states.mermaid.status).toBe('loading')
    await flush()
    expect(api().states.mermaid.status).toBe('ready')
    expect(mocks.mermaidLoad).toHaveBeenCalledTimes(2)
  })
})

describe('useFeatureLazyLoad · 卸载后不泄漏', () => {
  // 诚实边界（变异自检记录在案）：React 18 对**已卸载**组件的 setState 是静默
  // no-op（官方移除了 React 17 的 "unmounted component" 警告），故「卸载后不再
  // setState」这一属性无法被黑盒测试直接观测——移除 mountedRef 门控的变异（MUTATION-4）
  // 在本用例下仍全绿。本测试的契约是「卸载后进行中的加载完成：不抛错、渲染次数不增、
  // 无 console.error」，用于防范真正的泄漏（如未清理的副作用持续触发更新）；
  // mountedRef 门控本身的有效性另经代码审查与状态机层测试佐证。
  it('卸载后进行中的加载完成：不抛错、不产生 console.error、渲染次数不增', async () => {
    let resolveLoad: (v: unknown) => void = () => {}
    mocks.mermaidLoad.mockReturnValue(
      new Promise((res) => {
        resolveLoad = res
      }),
    )
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    expect(api().states.mermaid.status).toBe('loading')
    const rendersBefore = renders.length

    // 卸载组件（加载仍 in-flight）
    act(() => {
      root?.unmount()
      root = null
    })

    // 卸载后让进行中的加载完成（在 act 外触发，若泄漏 setState 会暴露）
    resolveLoad({})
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