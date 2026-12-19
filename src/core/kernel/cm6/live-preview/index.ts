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
} from './options'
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
