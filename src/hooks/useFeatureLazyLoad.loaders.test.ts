// @vitest-environment jsdom
// ============================================================================
// hooks/useFeatureLazyLoad.loaders.test.ts —— M3-d hook `loaders` 选项测试
// （设计书 §7.1 / 方案 §1.4 契约）
//
// 契约：`useFeatureLazyLoad({ autoLoad?, loaders? })`，
//   loaders?: Partial<Record<LazyFeatureId, () => Promise<unknown>>>，
//   在状态机实例上 register；缺省不注册（M2 行为不变，见既有
//   useFeatureLazyLoad.test.ts —— 本文件不改它，只新增覆盖）。
//
// 覆盖（任务契约 §4）：
//   1. 注册 image loader → 探测图片特征 → loading → loader resolve → ready；
//   2. loader 只调一次（并发去重 + ready 缓存）；
//   3. loader reject → failed 且带简短 reason；显式 load('image') 可重试成功；
//   4. 未注册 loader 的能力仍 unavailable（M2 语义不受 loaders 影响）；
//   5. autoLoad:false → planned；显式 load 后才加载。
//
// 驱动方式与既有 useFeatureLazyLoad.test.ts 相同：jsdom + React act + 最小 stub。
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
  options?: { autoLoad?: boolean; loaders?: Loaders }
  onRender: (api: FeatureLazyLoadApi) => void
}) {
  const api = useFeatureLazyLoad(props.options ?? {})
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

function setup(options?: { autoLoad?: boolean; loaders?: Loaders }) {
  const apiRef: { current: FeatureLazyLoadApi | null } = { current: null }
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
  return { api: () => apiRef.current! }
}

/** flush 微任务队列（ensure 的 then 回调 → 状态机终态） */
async function flush() {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('useFeatureLazyLoad · 注册 image loader（autoLoad=true）', () => {
  it('探测图片特征 → loading → loader resolve → ready，loader 调用一次', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    // startLoad 同步置 loading，loader 已被调用
    expect(api().states.image.status).toBe('loading')
    expect(imageLoader).toHaveBeenCalledTimes(1)

    await flush()
    expect(api().states.image.status).toBe('ready')
  })

  it('并发去重：loading 中显式 load 共享 in-flight，loader 仍只调一次', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    // loading 进行中再次显式 load → ensure 命中 in-flight，不再调用 loader
    act(() => {
      api().load('image')
    })
    await flush()
    expect(imageLoader).toHaveBeenCalledTimes(1)
    expect(api().states.image.status).toBe('ready')
  })

  it('ready 缓存：就绪后再次 load 命中缓存，不再调用 loader', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    await flush()
    expect(api().states.image.status).toBe('ready')

    act(() => {
      api().load('image')
    })
    await flush()
    expect(imageLoader).toHaveBeenCalledTimes(1)
    expect(api().states.image.status).toBe('ready')
  })
})

describe('useFeatureLazyLoad · loader 失败与重试', () => {
  it('loader reject → failed 且带简短 reason；显式 load 重试成功后 ready', async () => {
    let firstCall = true
    const imageLoader = vi.fn(() => {
      if (firstCall) {
        firstCall = false
        return Promise.reject(new Error('chunk load boom'))
      }
      return Promise.resolve('image-module')
    })
    const { api } = setup({ loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    await flush()
    expect(api().states.image.status).toBe('failed')
    expect(api().states.image.reason).toContain('chunk load boom')

    // 显式重试（failed 允许再次调用 loader）
    act(() => {
      api().load('image')
    })
    await flush()
    expect(api().states.image.status).toBe('ready')
    expect(imageLoader).toHaveBeenCalledTimes(2)
  })
})

describe('useFeatureLazyLoad · 未注册 loader 的能力不受影响', () => {
  it('只注册 image 时，mermaid/katex 探测后仍 unavailable（非 failed）', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasDiagram: true, hasMath: true }))
    })
    await flush()
    expect(api().states.mermaid.status).toBe('unavailable')
    expect(api().states.katex.status).toBe('unavailable')
    expect(api().states.mermaid.status).not.toBe('failed')
    expect(typeof api().states.mermaid.reason).toBe('string')
    // image 未被探测命中，保持 idle，loader 未被调用
    expect(api().states.image.status).toBe('idle')
    expect(imageLoader).not.toHaveBeenCalled()
  })

  it('缺省 loaders（不传）→ 三能力探测后仍 unavailable（M2 行为不变）', async () => {
    const { api } = setup()
    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true, hasDiagram: true, hasMath: true }))
    })
    await flush()
    expect(api().states.image.status).toBe('unavailable')
    expect(api().states.mermaid.status).toBe('unavailable')
    expect(api().states.katex.status).toBe('unavailable')
  })
})

describe('useFeatureLazyLoad · autoLoad=false 注册 loaders 时只规划', () => {
  it('探测后 planned 且不调 loader；显式 load 后 loading → ready', async () => {
    const imageLoader = vi.fn(() => Promise.resolve('image-module'))
    const { api } = setup({ autoLoad: false, loaders: { image: imageLoader } })

    act(() => {
      api().onFeaturesDetected(FEATURES({ hasImage: true }))
    })
    expect(api().states.image.status).toBe('planned')
    expect(imageLoader).not.toHaveBeenCalled()

    act(() => {
      api().load('image')
    })
    expect(api().states.image.status).toBe('loading')
    await flush()
    expect(api().states.image.status).toBe('ready')
    expect(imageLoader).toHaveBeenCalledTimes(1)
  })
})