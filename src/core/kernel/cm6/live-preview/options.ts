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
// 依赖方向：core/，只 import @codemirror/state，不 import electron / node:* / platform / ui。
// ============================================================================

import { Facet, StateField } from '@codemirror/state'

export interface LivePreviewOptions {
  /** live=装饰渲染（所见即所得）；source=纯源码（装饰层停用） */
  mode: 'live' | 'source'
  /** cursor reveal：光标行标记显形（§4.3 / §6 ①，默认开） */
  cursorReveal: boolean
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