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
//   ★ M2 设计纠正：hook **不注册任何 loader**（真实 loader 经 options.loaders 由
//   App 注入、register 注册），故 M2 探测到特征后三个能力均为 **unavailable**
//   （「本构建未提供该能力」），而非 failed（「加载失败」）——避免 UI 把「未提供」
//   误显示为「功能坏了」。M4/M7/M3 经 register 注入真实 loader 后，同一链路即生效，
//   无需改动本结构。（M0a 占位 createMermaidLoader / createKatexLoader 已于
//   2026-12-21 清理：hook 从未调用它们，真实入口在 App 的 LAZY_LOADERS。）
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
// ★ M2 修复（P2-1 类型双定义）：LazyFeature* 类型的唯一来源 =
// core/kernel/cm6/live-preview/options.ts（hooks → core 方向合法）。本文件仅
// import type 并经 export type 再导出，保持既有导入方（from './useFeatureLazyLoad'）
// 不受影响；不再手工维护同构副本（消除与 M1 AppConfig/SettingsConfig 双定义同型的
// 漂移风险）。各状态语义见 core 定义处注释。
import type {
  LazyFeatureId,
  LazyFeatureStatus,
  LazyFeatureState,
  LazyFeatureStates,
} from '../core/kernel/cm6/live-preview'

export type {
  LazyFeatureId,
  LazyFeatureStatus,
  LazyFeatureState,
  LazyFeatureStates,
}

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
  /**
   * ★ M3-d：各能力的真实 loader（契约 §1.4 / 方案 m3-plan §1.4）。在状态机实例上
   * register：创建实例时注册初始 loaders；loaders 引用变化时用 effect 重新注册
   * （register 幂等覆盖，无副作用）。**缺省不注册** —— 不传 loaders 时三能力探测后
   * 仍为 unavailable（M2 行为不变）。image 的 loader 由 App 接线：
   * `() => import('./components/Lightbox')`（M4/M7 的 mermaid/katex 同经此注入）。
   */
  loaders?: Partial<Record<LazyFeatureId, () => Promise<unknown>>>
}

export interface FeatureLazyLoadApi {
  /** 接 CodeMirrorEditor 的探测回调（签名保持 M1 不变，App.tsx 依赖） */
  onFeaturesDetected: (features: FeatureSet) => void
  /**
   * 显式加载某能力：autoLoad=false 的手动加载入口；failed / unavailable 后的
   * 显式重试也走这里（状态机允许两者再次调用 loader，M4/M7 注入真实 loader 后
   * 即可由 unavailable 转 loading）。不受自动路径去重限制。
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

  // 状态机实例（惰性创建一次）。★ M2 设计纠正：不注册任何 loader —— 真实渲染
  // 模块（mermaid M4 / katex M7 / 图片解码 M3）落地时才经 register 注入（M0a 占位
  // createMermaidLoader / createKatexLoader 已于 2026-12-21 清理，hook 从未调用）。
  // 因此三个能力探测到特征后 ensure → unavailable（本构建未提供），而非 failed。
  const registryRef = useRef<FeatureLoadRegistry | null>(null)
  if (registryRef.current === null) {
    registryRef.current = createFeatureLoadRegistry()
  }

  // ★ M3-d：loaders 注册（契约 §1.4）。register 幂等覆盖、无副作用：
  //   - 创建实例时同步注册初始 loaders（与实例创建同一次渲染完成）；
  //   - loaders 引用变化时用 effect 重新注册（M4/M7 注入 mermaid/katex 同此路径）。
  //   缺省不传 loaders → applyLoaders 直接 return → 三能力探测后仍 unavailable
  //   （M2 行为不变；既有 useFeatureLazyLoad.test.ts 只读且必须仍绿）。
  const applyLoaders = useCallback(
    (next: UseFeatureLazyLoadOptions['loaders']) => {
      const registry = registryRef.current
      if (!registry || !next) return
      for (const id of Object.keys(next) as LazyFeatureId[]) {
        const loader = next[id]
        if (loader) registry.register(id, loader)
      }
    },
    [],
  )
  // 创建时注册（渲染期同步；与上方 registryRef 惰性创建同型，register 幂等）
  applyLoaders(options.loaders)
  // 引用变化时重新注册
  useEffect(() => {
    applyLoaders(options.loaders)
  }, [options.loaders, applyLoaders])

  // 自动路径去重：同一能力只自动触发一次（failed/unavailable 不自动重试，避免
  // 300ms 防抖探测风暴；显式 load 不受此限）。保持 M1 plannedRef 语义。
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
    // ensure 不 reject（成功/失败经 EnsureOutcome 返回），无需 catch；
    // 失败分支的 outcome.status 区分 failed（真实加载错误）与 unavailable（未注册）
    void registry.ensure(id).then((outcome) => {
      if (!mountedRef.current) return
      setStates((prev) => ({
        ...prev,
        [id]: outcome.ok
          ? { status: 'ready' }
          : { status: outcome.status, reason: outcome.reason },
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
      // 显式加载/重试：不检查 triggeredRef（failed/unavailable 允许再次调用 loader）
      startLoad(id)
    },
    [startLoad],
  )

  // ★ M2 竞态修复（Batch 1 路 A / 方案 §四 #1）：autoLoad 变 true 的补加载 effect。
  //   场景：autoLoad=false（配置未就绪门态 / 用户关闭自动加载）时探测到的特征只
  //   规划（planned）。当 autoLoad 由 false 变 true（配置加载完成且自动加载开 / 用户
  //   手动打开）时，需要把这些 planned 能力补 startLoad，否则用户打开自动加载后，
  //   既有已探测特征永远不会被加载。
  //   边界（方案 §四 #1）：
  //   - 只处理 planned；不自动重试 failed/unavailable（避免探测风暴、尊重失败语义；
  //     显式 load() 重试不受此限）；
  //   - 不取消 in-flight 加载（不动 loading 态；autoLoad true→false 时本 effect 直接
  //     return，进行中的加载照常完成）。
  const prevAutoLoadRef = useRef(autoLoad)
  useEffect(() => {
    const prev = prevAutoLoadRef.current
    prevAutoLoadRef.current = autoLoad
    // 仅在 false→true 跳变时触发；初始即 true 或无变化不重复触发
    // （初始 true 时探测走 onFeaturesDetected 的 autoLoad 分支，无需补加载）
    if (!autoLoad || prev) return
    for (const id of Object.keys(states) as LazyFeatureId[]) {
      if (states[id].status === 'planned') {
        startLoad(id)
      }
    }
  }, [autoLoad, states, startLoad])

  return { onFeaturesDetected, load, states }
}