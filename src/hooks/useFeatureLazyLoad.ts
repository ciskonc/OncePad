// ============================================================================
// hooks/useFeatureLazyLoad.ts —— 静默懒加载入口（设计书 §7.1 / §24.4 前置 9）
//
// ★ M1 ⑥：把 core/feature/detect.ts 的特性探测接到 UI 的静默懒加载链路：
//   文档变化 → kernel.detectFeatures()（CodeMirrorEditor 防抖触发）→ onFeaturesDetected
//   → planFeatureLoads 规划能力 → 动态 import() 对应模块（不弹窗、不打断）。
//
// 诚实边界（M1）：真实渲染模块的落点在后续里程碑 ——
//   mermaid → M4（§8.1）、katex → M7（§8.2）、图片解码 → M3（§9）。
//   M1 接通的是「探测 → 规划 → 动态 import → 状态机」的完整链路与缓存（§7.1
//   「首次使用后缓存模块」），动态 import 的目标是 core/markdown 的懒加载接缝
//   （createMermaidLoader / createKatexLoader 占位，load() 当前 reject → 记 planned）。
//   M4/M7/M3 填充真实实现后，同一链路即生效，无需改动本 hook 结构。
//
// 表格（hasTable）不进懒加载：表格 widget 已由 live preview 装饰层内建渲染（M1 ①）。
// ============================================================================

import { useCallback, useRef, useState } from 'react'
import type { FeatureSet } from '../core/kernel/contracts'

export type LazyFeatureId = 'mermaid' | 'katex' | 'image'
export type LazyFeatureStatus = 'idle' | 'loading' | 'ready' | 'planned'

export type LazyFeatureStatuses = Record<LazyFeatureId, LazyFeatureStatus>

const INITIAL_STATUSES: LazyFeatureStatuses = {
  mermaid: 'idle',
  katex: 'idle',
  image: 'idle',
}

/**
 * 纯函数：FeatureSet → 需要懒加载的能力 id 列表（§7.1 命中规则）。
 * 抽出供单测（变异自检：改探测条件应使对应用例红）。
 */
export function planFeatureLoads(features: FeatureSet): LazyFeatureId[] {
  const loads: LazyFeatureId[] = []
  if (features.hasDiagram) loads.push('mermaid')
  if (features.hasMath) loads.push('katex')
  if (features.hasImage || features.hasLocalAsset) loads.push('image')
  return loads
}

/**
 * 动态加载单个能力（静默；失败/占位 → planned，不弹窗不打断）。
 * M4/M7/M3 落地真实模块后，这里的 loader.load() 即返回 ready。
 */
async function loadLazyFeature(
  id: LazyFeatureId,
  setStatuses: (fn: (prev: LazyFeatureStatuses) => LazyFeatureStatuses) => void,
): Promise<void> {
  setStatuses((s) => ({ ...s, [id]: 'loading' }))
  try {
    const mod = await import('../core/markdown')
    if (id === 'mermaid') {
      await mod.createMermaidLoader().load()
    } else if (id === 'katex') {
      await mod.createKatexLoader().load()
    } else {
      // image：M3 落图片解码器；M1 无独立 loader → 直接记 planned
      setStatuses((s) => ({ ...s, [id]: 'planned' }))
      return
    }
    setStatuses((s) => ({ ...s, [id]: 'ready' }))
  } catch {
    // M1 占位 loader 必然 reject（真实实现留 M4/M7）→ 诚实记 planned（能力已探测、延后）
    setStatuses((s) => ({ ...s, [id]: 'planned' }))
  }
}

/**
 * 静默懒加载 hook（§7.1）。返回 onFeaturesDetected（接 CodeMirrorEditor 的探测回调）
 * 与 statuses（能力状态，供未来 UI 展示加载态 / M4+ 真实渲染判定）。
 */
export function useFeatureLazyLoad(): {
  onFeaturesDetected: (features: FeatureSet) => void
  statuses: LazyFeatureStatuses
} {
  const [statuses, setStatuses] = useState<LazyFeatureStatuses>(INITIAL_STATUSES)
  // §7.1：首次使用后缓存 —— 已规划/已加载的能力不重复触发
  const plannedRef = useRef(new Set<LazyFeatureId>())

  const onFeaturesDetected = useCallback((features: FeatureSet) => {
    const loads = planFeatureLoads(features)
    let changed = false
    for (const id of loads) {
      if (plannedRef.current.has(id)) continue
      plannedRef.current.add(id)
      changed = true
      void loadLazyFeature(id, setStatuses)
    }
    if (changed) {
      // 触发一次状态快照更新（plannedRef 是 ref，不触发渲染；statuses 由 loadLazyFeature 驱动）
    }
  }, [])

  return { onFeaturesDetected, statuses }
}