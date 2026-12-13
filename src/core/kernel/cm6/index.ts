// ============================================================================
// core/kernel/cm6/index.ts —— CM6 编辑内核出口（设计书 §3.1 kernel/cm6/）
//
// M0b：源码模式内核。★ M1：live preview 装饰层（live-preview/）、视觉行号
// （visual-line-numbers）、标题 # Backspace 去标记与 Typora 空行（commands）。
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
export {
  oncepadEnter,
  deleteHeadingMarkupBackward,
  exitEmptyListItemOnShiftEnter,
  continueEmptyListItemOnEnter,
  isPlainParagraphAt,
  typoraBlankLineFacet,
  DEFAULT_TYPORA_BLANK_LINE,
  type TyporaBlankLineOptions,
} from './commands'
export {
  sequenceEnterCommand,
  sequenceAcceptTabCommand,
  sequencePreviewExtension,
  SequencePreviewPlugin,
  computeSequenceGhost,
  sequenceOptionsFacet,
  sequenceOptionsField,
  linePrefixResolverFacet,
  type LinePrefixResolver,
  DEFAULT_SEQUENCE_OPTIONS,
  type SequenceOptions,
  type SequenceGhost,
} from './sequence-cm6'
export { headingLevelAtPos, isHeadingNode, headingLevelFromName } from './nodes'
// ★ M1：live preview 装饰层（§4.3）
export * from './live-preview'
// ★ M1：视觉行号（§24.4 前置 3）
export {
  visualLineNumbersGutter,
  computeVisualCounts,
  computeVisualNumbers,
} from './visual-line-numbers'