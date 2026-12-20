// @vitest-environment jsdom
// ============================================================================
// hooks/useFeatureLazyLoad.autoLoadGate.test.ts —— M2 autoLoadHeavy 异步竞态修复
// 测试（方案 plan-all-20261220-v2 §四 #1 / Batch 1 路 A；先红后绿 + 变异自检）
//
// 竞态背景（M2 遗留 #1，P0）：
//   autoLoadHeavy 配置是异步读取的（App 首帧默认 true，settings.get() 返回后才
//   取配置值）。修复前：配置返回前若已探测到特征，hook 按首帧 autoLoad=true 直接
//   startLoad —— 用户配置为关时也会误加载重内容；且配置返回 false 时特征只
//   planned，之后用户打开开关（autoLoad false→true）无人补加载。
//
// 修复分工（方案 §四 #1）：
//   - App 侧「配置已加载」门：配置未返回前传给 hook 的 autoLoad 为 false
//     （autoLoadHeavy && configLoaded）；本文件在 hook 层以 autoLoad=false
//     等价模拟该门态（用例 1）。
//   - hook 侧 effect：autoLoad 由 false 变 true 时，把 planned 能力 startLoad(id)
//     （不自动重试 failed/unavailable；不取消 in-flight）。
//
// 覆盖（方案 §四 #1 测试四项 + unavailable 补充）：
//   1. 配置未就绪（autoLoad=false）：探测 → planned，不调 loader；
//   2. false→true：planned 被补加载（loader 调用一次 → loading → ready）；
//   3. true→false：不打断——in-flight 正常完成到终态，loader 不重复调用；
//   4. failed：autoLoad false→true 不自动重试（loader 调用次数不变）；
//   5. unavailable：之后注册 loader，autoLoad false→true 也不自动重试。
//
// 驱动方式与既有 useFeatureLazyLoad.test.ts / .loaders.test.ts 相同：
// jsdom + React act + 最小 stub。既有测试文件只读不动，本文件为新增覆盖。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  useFeatureLazyLoad,
  type FeatureLazyLoadApi,
  type LazyFeatureId,
} from './useFeatureLazyLoad'
import type { FeatureSet } from '../core/kernel/contracts'

type Loaders = Partial<Record<LazyFeatureId, () => Promise<unknown>>>
interface Options {
  autoLoad?: boolean
  loaders?: Loaders
}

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
  options: Options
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

/**
 * 渲染并返回 { api, renderWith }：renderWith 以新 options 重渲染同一组件树，
 * 模拟 App 侧 autoLoadHeavy / configLoaded 变化传入 hook 的 autoLoad prop。
 */
function setup(initial: Options) {
  const apiRef: { current: FeatureLazyLoadApi | null } = { current: null }
  const renderWith = (options: Options) => {
    act(() => {
      root!.render(
        createElement(Harness, {
          options,
          onRender: (a) => {
            apiRef.current = a
          },
        }),
      )
    })
  }
  renderWith(initial)
  return { api: () => apiRef.current!, renderWith }
}

/** flush 微任务队列（ensure 的 then 回调 → 状态机终态） */
async function flush() {
  await act(async () => {
    await Promise.resolve()
  })
}

/** 手动控制 resolve/reject 的 deferred（验证 in-flight 不被打断） */
function deferred() {
  let resolve!: (value: unknown) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useFeatureLazyLoad · autoLoadHeavy 竞态修复（配置门 + planned 补加载）', () => {
  it('用例1 配置未就绪（autoLoad=false 门态）：探测 → planned，不调 loader', () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ autoLoad: false, loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    // App 侧门：配置未返回前 autoLoad 传 false → 只规划，不触发 loader
    expect(api().states.image.status).toBe('planned')
    expect(imageLoader).not.toHaveBeenCalled()
  })

  it('用例2 autoLoad false→true：planned 能力被补加载（loader 调用一次 → ready）', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api, renderWith } = setup({ autoLoad: false, loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    expect(api().states.image.status).toBe('planned')
    expect(imageLoader).not.toHaveBeenCalled()

    // 门打开（配置已加载且 autoLoadHeavy=true）或用户手动打开自动加载
    renderWith({ autoLoad: true, loaders: { image: imageLoader } })
    // 补加载 effect：planned → startLoad → loader 被调用、状态进入 loading
    expect(imageLoader).toHaveBeenCalledTimes(1)
    expect(api().states.image.status).toBe('loading')

    await flush()
    expect(api().states.image.status).toBe('ready')
    expect(imageLoader).toHaveBeenCalledTimes(1)
  })

  it('用例3 autoLoad true→false：不打断 in-flight（正常完成到 ready，loader 不重复调用）', async () => {
    const d = deferred()
    const imageLoader = vi.fn(() => d.promise)
    const { api, renderWith } = setup({ autoLoad: true, loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    expect(imageLoader).toHaveBeenCalledTimes(1)
    expect(api().states.image.status).toBe('loading')

    // 门关闭（autoLoad true→false）：不得取消 / 重启 in-flight 加载
    renderWith({ autoLoad: false, loaders: { image: imageLoader } })
    expect(imageLoader).toHaveBeenCalledTimes(1)

    // in-flight 的加载照常完成 → 终态 ready（未被打断）
    d.resolve('image-module')
    await flush()
    expect(api().states.image.status).toBe('ready')
    expect(imageLoader).toHaveBeenCalledTimes(1)
  })

  it('用例4 failed：autoLoad false→true 不自动重试（loader 调用次数不变）', async () => {
    const imageLoader = vi.fn(() => Promise.reject(new Error('chunk load boom')))
    const { api, renderWith } = setup({ autoLoad: true, loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    await flush()
    expect(api().states.image.status).toBe('failed')
    expect(imageLoader).toHaveBeenCalledTimes(1)

    // false→true 跳变：failed 不在补加载范围（只处理 planned），不得自动重试
    renderWith({ autoLoad: false, loaders: { image: imageLoader } })
    renderWith({ autoLoad: true, loaders: { image: imageLoader } })
    await flush()
    expect(imageLoader).toHaveBeenCalledTimes(1)
    expect(api().states.image.status).toBe('failed')
  })

  it('用例5 unavailable：之后注册 loader，autoLoad false→true 也不自动重试', async () => {
    const mermaidLoader = vi.fn(() => Promise.resolve('mermaid-module'))
    // 阶段 1：未注册 mermaid loader → 探测 → unavailable
    const { api, renderWith } = setup({ autoLoad: true })
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true }))
    })
    await flush()
    expect(api().states.mermaid.status).toBe('unavailable')

    // 阶段 2：注册 mermaid loader 并制造 false→true 跳变：
    // unavailable 不在补加载范围（只处理 planned），不得自动重试
    renderWith({ autoLoad: false, loaders: { mermaid: mermaidLoader } })
    renderWith({ autoLoad: true, loaders: { mermaid: mermaidLoader } })
    await flush()
    expect(mermaidLoader).not.toHaveBeenCalled()
    expect(api().states.mermaid.status).toBe('unavailable')
  })
})