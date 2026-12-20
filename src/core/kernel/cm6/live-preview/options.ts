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
//   文案经 kernel.setLazyLabels 注入；★ M2 修复 P2-1：LazyFeature* 类型以本文件为
//   **唯一来源**（hooks/useFeatureLazyLoad 经 import type 引用并 re-export，不再手工
//   维护同构副本 —— 消除与 M1 AppConfig/SettingsConfig 同型的双定义漂移风险）。
//
// 依赖方向：core/，只 import @codemirror/state，不 import electron / node:* / platform / ui。
// ============================================================================

import { Facet, StateField } from '@codemirror/state'
// ★ M3-e：图片解析上下文直接引用 core/image/resolve.ts 的 ImageContext（单一来源，
//   不另定义同构副本 —— 与 M2-b P2-1 消除类型双定义漂移的同款思路）。
//   依赖方向：core/kernel/cm6/live-preview → core/image，同在 core/ 内，合法。
import type { ImageContext } from '../../../image/resolve'

// ★ M3-e：re-export ImageContext，供 UI 层（CodeMirrorEditor / EditorArea / App）
//   经 live-preview 出口统一引用（避免各自深路径 import resolve.ts）。
export type { ImageContext }

// ---------------------------------------------------------------------------
// ★ M2-b：静默懒加载能力状态类型 —— **唯一来源**（M2 修复 P2-1 类型双定义）
//
// hooks/useFeatureLazyLoad.ts 经 `import type` 引用本处定义并 `export type` 再导出
// （保持既有导入方 `from './useFeatureLazyLoad'` 不受影响），不再手工维护同构副本。
// 依赖方向：hooks → core 合法；core 不 import hooks / ui / i18n。
// ---------------------------------------------------------------------------

/** 懒加载能力 id */
export type LazyFeatureId = 'mermaid' | 'katex' | 'image'

/**
 * 能力状态（loadRegistry 五态 + hook 层投影 idle）。
 * 各态语义（供 UI「原子块三态显示」消费）：
 *   idle         未探测到该特征（状态机无条目）—— 无需渲染该能力块
 *   planned      已探测/已规划，等待加载（autoLoad=false 时等显式 load）
 *   loading      加载中 —— UI 显示轻量占位（一行灰字 + 加载态，§7.1）
 *   ready        加载完成 —— UI 替换为真实内容
 *   failed       加载失败（已注册 loader 的真实错误）—— UI 显示源码 + 简短原因
 *   unavailable  本构建未提供该能力（未注册 loader；M2 阶段三能力皆如此）——
 *                UI 可显示源码 + 「本构建未提供」提示，**不应**显示为加载失败
 * 除 idle（hook 层投影）外，与状态机五态一一对应。
 */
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
  /** failed / unavailable：简短原因（来自状态机，单行、截断、无堆栈）；供 UI 降级显示 */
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

/**
 * ★ M4-c：块级主题（mermaid 主题口径 'dark' | 'default'）。
 * core 只出现这两个字面量（不含配色语义 / 方案 id —— 方案 id → 主题的映射由
 * UI 层 core/theme/schemes.ts 的 mermaidThemeFor() 完成，check:arch 安全）。
 * 与 lib/mermaid-renderer.ts 的 MermaidTheme 结构兼容（同字面量联合）。
 */
export type BlockTheme = 'dark' | 'default'

/** 块渲染上下文（渲染器入参；结构兼容 AtomicBlock） */
export interface BlockRenderContext {
  /** 块源码（真相，decoration never transformation） */
  source: string
  kind: LazyBlockKind
  /** diagram 的语言标签（fence info，如 "mermaid"） */
  info?: string
  /**
   * ★ M4-c：当前块级主题（经 LivePreviewOptions.blockTheme 注入；未注入为 undefined，
   * 渲染器可用自身缺省主题）。主题变化时 RenderedBlockWidget.eq 判定不等 → widget
   * 重建 → 渲染器收到新 ctx.theme（渲染器闭包自身不捕获主题）。
   */
  theme?: BlockTheme
}

/** 块渲染器：同步返回 HTMLElement（真实渲染模块 M4/M7 落地后注册；M2 仅注册位） */
export type BlockRenderer = (ctx: BlockRenderContext) => HTMLElement

/** 块渲染器注册表（kind → render；未注册的 kind 即使 ready 也走中性占位） */
export type BlockRendererMap = Partial<Record<LazyBlockKind, BlockRenderer>>

/**
 * ★ M3-e：图片点击回调（UI 层注入；core 不含任何 UI / lightbox 逻辑）。
 * 入参：resolved src（经 resolveImageSrc 解析后的最终加载形态）+ 图片 alt 文本。
 * 未注入时 widget 仍渲染，点击不做任何事（与 imageContext 缺省语义一致）。
 */
export type ImageOpener = (src: string, alt: string) => void

/**
 * ★ KaTeX Batch 1 路 C：行内数学渲染器（UI 层注入；core 不含 KaTeX 依赖与文案）。
 * 入参：TeX 源码（不含首尾定界符）+ display 形态（单行 $$...$$ 为 true）。
 * 同步返回 HTMLElement（live 行内层 inline-math-deco 的 InlineMathWidget 调用；
 * 真实实现 = lib/katex-renderer.ts 的 renderInline，经 kernel.setInlineMathRenderer
 * 注入）。**独立字段**（方案 §3.3.B 建议）—— 避免与块级 BlockRenderer /
 * BlockRenderContext 混型（块渲染收 ctx 对象，行内渲染收 tex+display）。
 */
export type InlineMathRenderer = (tex: string, display: boolean) => HTMLElement

/** 行内渲染器注册表（math；未注册时行内数学保留源码字面） */
export interface InlineMathRenderers {
  math?: InlineMathRenderer
}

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
  /**
   * ★ M4-c：块级主题（UI 层经 kernel.setBlockTheme 注入；mermaid 渲染器经
   * BlockRenderContext.theme 消费）。未注入时 ctx.theme 为 undefined（渲染器用
   * 自身缺省主题），既有行为不变。
   */
  blockTheme?: BlockTheme
  /**
   * ★ M3-e：图片解析上下文（与 core/image/resolve.ts 的 ImageContext 同型，直接
   *   import type）。live 模式图片 widget 用它经 resolveImageSrc 解析 src。
   *   未注入时 widget 仍渲染（按空 context 解析：相对路径原样、远程 / 内部 URI 透传）。
   */
  imageContext?: ImageContext
  /** ★ M3-e：图片点击回调（未注入时点击不做任何事；见 ImageOpener） */
  imageOpener?: ImageOpener
  /**
   * ★ KaTeX Batch 1 路 C：行内数学渲染器注册表（UI 层经 kernel.setInlineMathRenderer
   * 注入）。仅当 katex 能力 ready 且 math 渲染器已注入且 !mathBudgetExceeded 时，
   * 行内层才把 $...$ / 单行 $$...$$ 替换为渲染 widget；否则保留源码字面。
   */
  inlineMathRenderers?: InlineMathRenderers
  /**
   * ★ KaTeX Batch 1 路 C / 方案 §1.4.1（安全 P1）：单文档公式数量门禁超限标志
   * （UI 层经 kernel.setMathBudgetExceeded 注入；App 以 countMathTokens(text) >
   * MAX_MATH_TOKENS 计算）。true → 行内层与原子块 math 分支一律不渲染（全部字面/
   * 源码占位，all-or-nothing）。未注入（undefined）视为未超限。
   */
  mathBudgetExceeded?: boolean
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
