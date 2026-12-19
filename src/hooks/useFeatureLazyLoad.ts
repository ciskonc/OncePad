// ============================================================================
// hooks/useFeatureLazyLoad.ts —— 静默懒加载入口（设计书 §7.1 / §24.4 前置 9）
//
// ★ M2-a：把 M1 的「探测 → 规划 → 动态 import」接缝升级为**加载状态机**接线：
//   文档变化 → kernel.detectFeatures()（CodeMirrorEditor 防抖触发）→ onFeaturesDetected
//   → planFeatureLoads 规划能力 → core/feature/loadRegistry 状态机 ensure()
//   （并发去重 / ready 缓存 / failed 简短原因 / 显式重试）。
//
// 诚实边界：真实渲染模块的落点在后续里程碑 ——
//   mermaid → M4（§8.1）、katex → M7（§8.2）、图片解码 → M3（§9）。
//   M2-a 注册的仍是占位 loader（createMermaidLoader / createKatexLoader 当前
//   reject）→ 状态机诚实呈现为 failed + 简短原因；M4/M7/M3 填充真实实现后，
//   同一链路即生效，无需改动本 hook 结构。
//
// §7.3：用户可见的只有「设置里可关自动加载（autoLoad=false）、手动加载某个
//   能力（load(feature)）」。autoLoad=false 时探测到特征只规划（planned）。
//
// 表格（hasTable）不进懒加载：表格 widget 已由 live preview 装饰层内建渲染（M1 ①）。
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeatureSet } from '../core/kernel/contracts'
import {
  createFeatureLoadRegistry,
  type FeatureLoadRegistry,
} from '../core/feature/loadRegistry'

export type LazyFeatureId = 'mermaid' | 'katex' | 'image'

/**
 * hook 层状态投影（供 UI「原子块三态显示」消费）：
 *   idle     未探测到该特征（状态机无条目）—— 无需渲染该能力块
 *   planned  已探测/已规划，等待加载（autoLoad=false 时等显式 load）
 *   loading  加载中 —— UI 显示轻量占位（一行灰字 + 加载态，§7.1）
 *   ready    加载完成 —— UI 替换为真实内容
 *   failed   加载失败 —— UI 显示源码 + 简短原因（reason，§7.1 失败降级）
 * 除 idle（hook 层投影）外，与状态机四态一一对应。
 */
export type LazyFeatureStatus = 'idle' | 'planned' | 'loading' | 'ready' | 'failed'

export interface LazyFeatureState {
  status: LazyFeatureStatus
  /** 仅 failed：简短原因（来自状态机，单行、截断、无堆栈）；供 UI 降级显示 */
  reason?: string
}

export type LazyFeatureStates = Record<LazyFeatureId, LazyFeatureState>

const INITIAL_STATES: LazyFeatureStates = {
  mermaid: { status: 'idle' },
  katex: { status: 'idle' },
  image: { status: 'idle' },
}

/**
 * 纯函数：FeatureSet → 需要懒加载的能力 id 列表（§7.1 命中规则）。
 * 抽出供单测（kernel-m1.test.ts 只读依赖；变异自检：改探测条件应使对应用例红）。
 */
export function planFeatureLoads(features: FeatureSet): LazyFeatureId[] {
  const loads: LazyFeatureId[] = []
  if (features.hasDiagram) loads.push('mermaid')
  if (features.hasMath) loads.push('katex')
  if (features.hasImage || features.hasLocalAsset) loads.push('image')
  return loads
}

export interface UseFeatureLazyLoadOptions {
  /**
   * 默认 true：探测到特征即静默加载（§7.1）。
   * false：只规划（planned），等待显式 load(feature)（§7.3 手动加载）。
   */
  autoLoad?: boolean
}

export interface FeatureLazyLoadApi {
  /** 接 CodeMirrorEditor 的探测回调（签名保持 M1 不变，App.tsx 依赖） */
  onFeaturesDetected: (features: FeatureSet) => void
  /**
   * 显式加载某能力：autoLoad=false 的手动加载入口；failed 后的显式重试也走这里
   * （状态机允许 failed 再次调用 loader）。不受自动路径去重限制。
   */
  load: (feature: LazyFeatureId) => void
  /** 每个能力的状态投影（mermaid/katex/image 必有键），供 UI 消费 */
  states: LazyFeatureStates
}

/**
 * 静默懒加载 hook（§7.1）。状态机实例为 hook 级：App 顶层窗口不销毁（§7.1
 * 前提），故 ready 缓存跨文档打开持续生效；卸载后进行中的加载完成不再 setState。
 */
export function useFeatureLazyLoad(options: UseFeatureLazyLoadOptions = {}): FeatureLazyLoadApi {
  const autoLoad = options.autoLoad ?? true
  const [states, setStates] = useState<LazyFeatureStates>(INITIAL_STATES)

  // 状态机实例（惰性创建一次）。loader 经 register 注入 —— 状态机自身不 import
  // 任何真实模块；此处动态 import core/markdown 的占位 loader（M4/M7 替换实现）。
  const registryRef = useRef<FeatureLoadRegistry | null>(null)
  if (registryRef.current === null) {
    const registry = createFeatureLoadRegistry()
    registry.register('mermaid', async () => {
      const mod = await import('../core/markdown')
      return mod.createMermaidLoader().load()
    })
    registry.register('katex', async () => {
      const mod = await import('../core/markdown')
      return mod.createKatexLoader().load()
    })
    // image：图片解码器 M3 落地（§9）；M2 不注册 → ensure 时 failed（no loader）
    registryRef.current = registry
  }

  // 自动路径去重：同一能力只自动触发一次（failed 不自动重试，避免 300ms 防抖
  // 探测风暴；显式 load 不受此限）。保持 M1 plannedRef 语义。
  const triggeredRef = useRef(new Set<LazyFeatureId>())
  // 卸载门控：进行中的加载完成后不再 setState（不泄漏）
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const startLoad = useCallback((id: LazyFeatureId) => {
    const registry = registryRef.current
    if (!registry) return
    setStates((prev) => ({ ...prev, [id]: { status: 'loading' } }))
    // ensure 不 reject（成功/失败经 EnsureOutcome 返回），无需 catch
    void registry.ensure(id).then((outcome) => {
      if (!mountedRef.current) return
      setStates((prev) => ({
        ...prev,
        [id]: outcome.ok
          ? { status: 'ready' }
          : { status: 'failed', reason: outcome.reason },
      }))
    })
  }, [])

  const onFeaturesDetected = useCallback(
    (features: FeatureSet) => {
      const registry = registryRef.current
      if (!registry) return
      const loads = planFeatureLoads(features)
      for (const id of loads) {
        if (triggeredRef.current.has(id)) continue
        triggeredRef.current.add(id)
        if (autoLoad) {
          startLoad(id)
        } else {
          // §7.3：autoLoad 关闭 → 只规划，等用户显式 load
          registry.plan(id)
          setStates((prev) => ({ ...prev, [id]: { status: 'planned' } }))
        }
      }
    },
    [autoLoad, startLoad],
  )

  const load = useCallback(
    (id: LazyFeatureId) => {
      // 显式加载/重试：不检查 triggeredRef（failed 允许再次调用 loader）
      startLoad(id)
    },
    [startLoad],
  )

  return { onFeaturesDetected, load, states }
}