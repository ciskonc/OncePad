// ============================================================================
// core/kernel/cm6/live-preview/options.ts —— live preview 配置（设计书 §4.3 / §6 ⑤）
//
// mode（live / source）经 Compartment 包裹的 facet 驱动：kernel.setMode() →
// compartment.reconfigure → 装饰层即时切换，无需增删扩展（高效，undo 栈不污染）。
//
// ★ 默认 mode='source'：装饰层加载但默认不生效，UI 显式 setMode('live') 才开启
//   （与 M0b 的"源码模式为基线"一致；M1 的 UI 在 code 模式默认切 live）。
//
// 独立成文件避免 preview-model / atomic-blocks / live-preview 之间的循环依赖。
//
// ★ M2-b：静默懒加载能力状态（设计书 §7.1）经本选项注入 —— 能力状态快照与 UI 文案
//   与 mode 同一通道（facet / StateField + Compartment）：core 不 import hooks / ui /
//   i18n，状态由 UI 层（useFeatureLazyLoad 投影）经 kernel.setLazyFeatureStates 注入，
//   文案经 kernel.setLazyLabels 注入；类型在本文件自定义（与 hook 投影同构）。
//
// 依赖方向：core/，只 import @codemirror/state，不 import electron / node:* / platform / ui。
// ============================================================================

import { Facet, StateField } from '@codemirror/state'

// ---------------------------------------------------------------------------
// ★ M2-b：静默懒加载能力状态类型（core 内自定义，不 import hooks/useFeatureLazyLoad）
// ---------------------------------------------------------------------------

/** 懒加载能力 id（与 hooks/useFeatureLazyLoad 的 LazyFeatureId 同构） */
export type LazyFeatureId = 'mermaid' | 'katex' | 'image'

/** 能力状态（loadRegistry 五态 + hook 层投影 idle；语义见 §7.1 / useFeatureLazyLoad） */
export type LazyFeatureStatus =
  | 'idle'
  | 'planned'
  | 'loading'
  | 'ready'
  | 'failed'
  | 'unavailable'

/** 单能力状态快照（failed / unavailable 带简短原因；单行截断由状态机负责） */
export interface LazyFeatureState {
  status: LazyFeatureStatus
  reason?: string
}

/** 三能力状态快照（mermaid / katex / image 必有键；App 侧来自 useFeatureLazyLoad 的 states） */
export type LazyFeatureStates = Record<LazyFeatureId, LazyFeatureState>

/** 懒加载 UI 文案（UI 层 i18n 生成后注入；core 不放任何文案字符串 / 硬编码中文） */
export interface LazyLabels {
  /** loading 占位的一行灰字文案（§7.1「一行灰字 + 加载态」） */
  loading: string
  /** failed 降级的原因前缀文案（与状态机 reason 组合显示；§7.1「源码 + 简短原因」） */
  failed: string
}

/** 原子块类型（与 atomic-blocks.ts 的 AtomicBlockKind 同构；结构类型兼容） */
export type LazyBlockKind = 'table' | 'math' | 'diagram'

/** 块渲染上下文（渲染器入参；结构兼容 AtomicBlock） */
export interface BlockRenderContext {
  /** 块源码（真相，decoration never transformation） */
  source: string
  kind: LazyBlockKind
  /** diagram 的语言标签（fence info，如 "mermaid"） */
  info?: string
}

/** 块渲染器：同步返回 HTMLElement（真实渲染模块 M4/M7 落地后注册；M2 仅注册位） */
export type BlockRenderer = (ctx: BlockRenderContext) => HTMLElement

/** 块渲染器注册表（kind → render；未注册的 kind 即使 ready 也走中性占位） */
export type BlockRendererMap = Partial<Record<LazyBlockKind, BlockRenderer>>

export interface LivePreviewOptions {
  /** live=装饰渲染（所见即所得）；source=纯源码（装饰层停用） */
  mode: 'live' | 'source'
  /** cursor reveal：光标行标记显形（§4.3 / §6 ①，默认开） */
  cursorReveal: boolean
  /**
   * ★ M2-b：懒加载能力状态快照（mermaid / katex / image）。
   * 未注入或某键缺失时该能力按 unavailable 处理 → 原子块中性源码占位（M1 行为）。
   */
  lazyFeatures?: LazyFeatureStates
  /** ★ M2-b：懒加载 UI 文案（未注入时 loading 占位无文案、failed 无原因前缀） */
  lazyLabels?: LazyLabels
  /** ★ M2-b：块渲染器注册表（能力 ready 且对应 kind 已注册才显示渲染内容） */
  lazyRenderers?: BlockRendererMap
}

export const DEFAULT_LIVE_PREVIEW_OPTIONS: LivePreviewOptions = {
  mode: 'source',
  cursorReveal: true,
}

/** 配置 facet（kernel 用 Compartment 包裹，reconfigure 即生效） */
export const livePreviewOptionsFacet = Facet.define<LivePreviewOptions, LivePreviewOptions>({
  combine: (values) => (values.length ? values[values.length - 1] : DEFAULT_LIVE_PREVIEW_OPTIONS),
})

/**
 * 配置 StateField（facet 的 state 投影；ViewPlugin / 命令经 state.field 读取，类型干净）。
 * ★ 读 facet 值用 state.facet(...)（field 只收 StateField）。与 sequenceOptionsField 同模式。
 */
export const livePreviewOptionsField = StateField.define<LivePreviewOptions>({
  create: (state) => state.facet(livePreviewOptionsFacet),
  update: (value, tr) => {
    const next = tr.state.facet(livePreviewOptionsFacet)
    return Object.is(next, value) ? value : next
  },
})
