// ============================================================================
// core/kernel/cm6/live-preview/index.ts —— live preview 装饰层出口（设计书 §4.3 / §16 M1）
//
// M1 主目标：把 CM6 从"纯源码模式"升级为"Typora 式所见即所得"。
//   decoration, never transformation —— 源码唯一真相（红线①）。
// ============================================================================

export {
  collectMarkDecos,
  sortDecoSpecs,
  cursorLineRange,
  type MarkDecoSpec,
  type MarkAction,
  type LivePreviewOpts,
  type DocRange,
} from './preview-model'
export {
  livePreviewOptionsFacet,
  livePreviewOptionsField,
  DEFAULT_LIVE_PREVIEW_OPTIONS,
  type LivePreviewOptions,
  // ★ M2-b：懒加载能力状态类型（core 内自定义；UI 层经 kernel.setLazy* 注入）
  type LazyFeatureId,
  type LazyFeatureStatus,
  type LazyFeatureState,
  type LazyFeatureStates,
  type LazyLabels,
  type LazyBlockKind,
  type BlockRenderContext,
  type BlockRenderer,
  type BlockRendererMap,
  // ★ M4-c：块级主题类型（mermaid 'dark' | 'default'；UI 层经 kernel.setBlockTheme 注入）
  type BlockTheme,
  // ★ M3-e：图片点击回调类型 + 解析上下文 re-export（options 直接 import type
  //   core/image/resolve 的 ImageContext，单一来源；UI 层经本出口统一引用）
  type ImageOpener,
  type ImageContext,
  // ★ KaTeX Batch 1 路 C：行内数学渲染器类型（UI 层经 kernel.setInlineMathRenderer 注入）
  type InlineMathRenderer,
  type InlineMathRenderers,
} from './options'
export {
  // ★ M3-e：live 模式内联图片 widget（Image 节点 → Decoration.replace）
  ImagePreviewWidget,
} from './image-widget'
export {
  // ★ M3-e：图片节点识别 + 装饰 StateField（U5 同规则；不进 atomicRanges）
  imageBlockField,
  findImageNodes,
  computeRevealedImages,
  type ImageNode,
  type ImageFieldState,
} from './image-deco'
export {
  // ★ KaTeX Batch 1 路 C：行内数学识别 + 装饰 StateField（U5 同规则；不进 atomicRanges；
  //   替换前提 = katex ready + 行内渲染器注入 + !mathBudgetExceeded）
  inlineMathField,
  findInlineMath,
  computeRevealedMath,
  InlineMathWidget,
  type InlineMathNode,
  type InlineMathFieldState,
} from './inline-math-deco'
export {
  findAtomicBlocks,
  computeRevealedBlocks,
  atomicBlockField,
  type AtomicBlock,
  type AtomicBlockKind,
  type AtomicFieldState,
} from './atomic-blocks'
export {
  parsePipeTable,
  TablePreviewWidget,
  SourcePlaceholderWidget,
  // ★ M2-b：loading 占位 + 真实渲染块包装（三态显示）
  LoadingPlaceholderWidget,
  RenderedBlockWidget,
  type ParsedTable,
} from './widgets'
export {
  LivePreviewPlugin,
  livePreviewExtension,
  buildDecoSet,
} from './live-preview'
