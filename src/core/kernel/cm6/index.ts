// ============================================================================
// core/kernel/cm6/index.ts —— CM6 编辑内核出口（设计书 §3.1 kernel/cm6/）
//
// M0b：源码模式内核。live 装饰层（M1）在此目录后续追加。
// ============================================================================

export { CM6EditorKernel, createCM6Kernel, buildBaseExtensions } from './kernel'
export {
  findMatches,
  createSearchSession,
  nextIndexByAnchor,
  prevIndexByAnchor,
  buildSearchRegExp,
} from './search'
export type { SearchableDoc } from './search'
export { extractOutline } from './outline'
export { oncepadEnter } from './commands'
export {
  sequenceEnterCommand,
  sequenceAcceptTabCommand,
  sequencePreviewExtension,
  SequencePreviewPlugin,
  computeSequenceGhost,
  sequenceOptionsFacet,
  sequenceOptionsField,
  DEFAULT_SEQUENCE_OPTIONS,
  type SequenceOptions,
  type SequenceGhost,
} from './sequence-cm6'
export { headingLevelAtPos, isHeadingNode, headingLevelFromName } from './nodes'