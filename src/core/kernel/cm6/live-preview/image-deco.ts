// ============================================================================
// core/kernel/cm6/live-preview/image-deco.ts —— M3-e：live 模式图片节点识别与
//   装饰 StateField（设计书 §4.3 decoration, never transformation / §9.1 图片）
//
// live 模式下 Lezer 的 Image 节点（![alt](url "title")）整段替换为
// Decoration.replace({ widget: ImagePreviewWidget })。源码真相始终 = EditorState.doc
// （红线①：只读语法树产装饰，绝不改文档）。
//
// ★ U5 同规则（与 atomic-blocks.ts 一致）：光标（主选区 anchor / head 任一）落在
//   节点范围内或紧邻边界（from / to）时**显示源码**（不加 replace），否则整段替换。
//   图片是行内节点、**不进 atomicRanges**（与原子块不同）—— 光标可自然进入图片
//   范围，进入后 U5 自动 reveal 显示源码供编辑。
//
// 识别来源（实测，探针 out/probe-image-tree.mjs，@lezer/markdown 1.8.3 + GFM）：
//   - Image 节点覆盖整段 ![...](...)；子节点 = LinkMark('![' / ']' / '(' / ')') /
//     URL（目标）/ LinkTitle（带引号标题）；alt 文本本身**不是**独立子节点，
//     故按 '![' 与 ']' 两个 LinkMark 的位置从原文切片提取。
//
// 性能分层（§4.4，与 atomic-blocks 同构）：
//   - 全文档扫描（findImageNodes）只发生在 docChanged / mode 变化；
//   - 选区变化走 rebuildForSelection（复用已扫描的 images，按新光标重算 revealed）；
//   - 懒加载 / 图片选项变化走 rebuildForOptions（复用 images，只重建装饰）。
//
// 依赖方向：core/，只 import @codemirror/* 与 core 内部模块，
//   不 import electron / node:* / platform / ui（架构门禁①）。
// ============================================================================

import {
  StateField,
  RangeSetBuilder,
  type EditorState,
} from '@codemirror/state'
import { EditorView, Decoration, type DecorationSet } from '@codemirror/view'
// 语法树「强制解析到文档尾」公共工具（与 atomic-blocks / outline 同源，C2 DRY）
// ★ U8：computeImage 的 docChanged 路径改用 ensureTreeForScan（树完整短路 + 超大文档
//   降超时），避免每次按键全文档强制解析；findImageNodes（oracle）保持 ensureFullTree。
import { ensureFullTree, ensureTreeForScan } from '../ensure-tree'
import { livePreviewOptionsField, type LivePreviewOptions } from './options'
import { ImagePreviewWidget } from './image-widget'

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------

/** live 模式下的一个图片节点（Lezer Image 的解析结果） */
export interface ImageNode {
  from: number
  to: number
  /** 图片引用原文（Lezer URL 节点切片；尖括号形态已去首尾 <>，见 stripAngleBrackets） */
  url: string
  /** alt 文本（'![' 与 ']' 之间的原文，已剥轻量行内格式标记，见 stripInlineMarkdown） */
  alt: string
  /** LinkTitle 去引号后的标题（无 title 时 undefined） */
  title?: string
}

// ---------------------------------------------------------------------------
// 识别（纯函数，headless 可单测）
// ---------------------------------------------------------------------------

/** LinkTitle 去首尾成对引号（Lezer 保留引号：`"the title"` → `the title`） */
function stripTitleQuotes(t: string): string {
  if (t.length >= 2) {
    const first = t[0]
    const last = t[t.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return t.slice(1, -1)
    }
  }
  return t
}

/**
 * ★ Batch 4 路 F1（M3 遗留 §五）：剥 alt 文本中的轻量行内格式标记 ——
 * `**粗体**` / `__粗体__` / `*斜体*` / `_斜体_` / `~~删除线~~` / `` `行内代码` ``。
 * 轻量正则剥离（非完整 CommonMark 解析）：只处理成对标记，不配对的标记原样保留
 * （如单个 `*`）。alt 仅用于 widget 的 alt 属性（无障碍 / 占位显示），剥标记不损
 * 语义；文档真相始终是原文（红线①：装饰绝不改文档）。
 * 顺序：先双标记后单标记，兼容 `**a *b* c**` 嵌套（双剥完再剥内层单标记）。
 */
export function stripInlineMarkdown(s: string): string {
  return s
    .replace(/(\*\*|__)(.+?)\1/g, '$2') // **粗体** / __粗体__
    .replace(/(\*|_)(.+?)\1/g, '$2') // *斜体* / _斜体_
    .replace(/~~(.+?)~~/g, '$1') // ~~删除线~~
    .replace(/`(.+?)`/g, '$1') // `行内代码`
}

/**
 * ★ Batch 4 路 F1（M3 遗留 §五）：URL 尖括号形态去壳。CommonMark 允许
 * `![a](<my pic.png>)`（URL 含空格时用 <> 包裹），Lezer 原样保留首尾 <>
 * （实测：URL 节点切片 = `<my pic.png>`）。仅当首尾均为 <> 时去一层；
 * `<>` 去壳为空串（与 CommonMark 空 URL 语义一致）。
 */
export function stripAngleBrackets(url: string): string {
  if (url.length >= 2 && url.startsWith('<') && url.endsWith('>')) {
    return url.slice(1, -1)
  }
  return url
}

/**
 * ★ U8：遍历给定语法树收集 Image 节点（按文档序）。tree 由调用方传入 ——
 * findImageNodes（oracle / 全量）用 ensureFullTree，computeImage（docChanged）用
 * ensureTreeForScan（树完整短路 + 超大文档降超时）；本函数只负责遍历与字段提取。
 */
function scanImageNodes(state: EditorState, tree: ReturnType<typeof ensureFullTree>): ImageNode[] {
  const doc = state.doc
  const out: ImageNode[] = []
  tree.iterate({
    from: 0,
    to: doc.length,
    enter: (node) => {
      if (node.name !== 'Image') return
      // node.node 是 SyntaxNode（非 Tree）；其 getChildren(type) 需必填 type 参数，
      // 故用 firstChild / nextSibling 遍历全部直接子节点（SyntaxNode 链）
      const tnode = node.node
      let url = ''
      let title: string | undefined
      // Image 的 LinkMark 按文档序恰为 4 个：'![' / ']' / '(' / ')'
      const marks: Array<{ from: number; to: number }> = []
      for (let child = tnode.firstChild; child; child = child.nextSibling) {
        if (child.name === 'URL') {
          // ★ 路 F1：尖括号形态（`<my pic.png>`）去首尾 <>
          url = stripAngleBrackets(doc.sliceString(child.from, child.to))
        } else if (child.name === 'LinkTitle') {
          title = stripTitleQuotes(doc.sliceString(child.from, child.to))
        } else if (child.name === 'LinkMark') {
          marks.push({ from: child.from, to: child.to })
        }
      }
      // alt = '!['（marks[0]）与 ']'（marks[1]）之间的原文；alt 文本非独立子节点，
      // 故按 LinkMark 位置切片（不依赖 alt 文本节点存在）。
      // ★ 路 F1：切片后剥轻量行内格式标记（** ~~ ` 等），widget alt 属性不再带标记
      const altRaw = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : ''
      const alt = stripInlineMarkdown(altRaw)
      out.push({ from: tnode.from, to: tnode.to, url, alt, title })
      return false // 子节点已手动解析，无需再遍历
    },
  })
  return out
}

/**
 * 扫描全文档，识别所有 Image 节点（按文档序）。
 * ★ 与 findAtomicBlocks 同一方法论：ensureFullTree 强制解析到文档尾（有界超时 +
 *   回退 syntaxTree），杜绝 headless / 大文档下树不完整漏检。
 */
export function findImageNodes(state: EditorState): ImageNode[] {
  return scanImageNodes(state, ensureFullTree(state))
}

// ---------------------------------------------------------------------------
// ★ U5：光标感知的显示决策（纯函数，headless 可单测；与 atomic-blocks 同规则）
// ---------------------------------------------------------------------------

/**
 * 光标 pos 是否落在图片节点 b 的范围内或紧邻其边界（U5 的「紧邻」判定）。
 * 紧邻 = 光标恰在节点首字符前（pos === from）或节点尾字符后（pos === to）。
 */
function cursorTouchesImage(b: ImageNode, pos: number): boolean {
  return pos >= b.from && pos <= b.to
}

/**
 * 决策（纯函数）：给定图片节点列表与主选区 anchor / head，返回应**显示源码**
 * （不加 replace 装饰）的节点 —— 即光标落在节点内或紧邻节点首/尾的节点。
 * 其余节点仍整体替换为 widget。anchor 与 head 任一触碰即算（兼容反向选区）。
 */
export function computeRevealedImages(
  images: readonly ImageNode[],
  anchor: number,
  head: number,
): ImageNode[] {
  if (images.length === 0) return []
  return images.filter((b) => cursorTouchesImage(b, anchor) || cursorTouchesImage(b, head))
}

/** revealed 集合是否与旧值相同（按 from/to 逐节点比较；选区变化时的短路复用依据） */
function sameImageRanges(a: readonly ImageNode[], b: readonly ImageNode[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].from !== b[i].from || a[i].to !== b[i].to) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// StateField：widget 替换装饰
// ---------------------------------------------------------------------------

export interface ImageFieldState {
  mode: 'live' | 'source'
  images: ImageNode[]
  /** ★ U5：当前显示源码（不加 replace）的图片节点 —— 光标落在其范围内或紧邻边界 */
  revealed: ImageNode[]
  /** 图片整体替换为 widget 的装饰集（仅非 revealed 节点） */
  deco: DecorationSet
  /**
   * 构建 deco 时的选项快照（引用比较）。imageContext / imageOpener / 懒加载选项
   * 变化时走 rebuildForOptions：复用 images 只重建装饰，**绝不重新扫描全文档**。
   */
  opts: LivePreviewOptions
}

/**
 * 对「非 revealed」的图片节点构建 replace 装饰（widget 替换）。
 * ★ U5：revealed（光标处显示源码）的节点跳过 —— 不加 replace，源码原样可见。
 * ★ inclusive: true 与 atomic-blocks 一致（替换范围含边界，光标行为可预期）。
 */
function buildImageDecorations(
  images: readonly ImageNode[],
  revealed: readonly ImageNode[],
  opts: LivePreviewOptions,
): DecorationSet {
  const revealedFrom = new Set(revealed.map((b) => b.from))
  const builder = new RangeSetBuilder<Decoration>()
  for (const b of images) {
    if (revealedFrom.has(b.from)) continue
    const widget = new ImagePreviewWidget(b.url, b.alt, b.title, opts.imageContext, opts.imageOpener)
    builder.add(b.from, b.to, Decoration.replace({ widget, inclusive: true }))
  }
  return builder.finish()
}

function emptyImageState(mode: 'live' | 'source', opts: LivePreviewOptions): ImageFieldState {
  return { mode, images: [], revealed: [], deco: Decoration.none, opts }
}

/**
 * 完整重算：扫描文档得图片列表，useCursor=true 时再按当前光标算 revealed。
 * ★ 性能（§4.4）：全文档扫描**只**发生在这里（docChanged / mode 变化）。
 *
 * ★ U8：树获取改用 ensureTreeForScan（树完整短路 + 超大文档 >100KB 降每事务超时），
 * 避免每次按键全文档强制解析（M2 #7）；Image 节点遍历保持 O(nodes)（实测便宜，
 * 200KB 树完整亚毫秒级；块级 mapPos 复用的正确性风险大于收益，权衡见提交报告）。
 *
 * useCursor=false 仅用于 create：初始基线全部替换、不依赖光标（避免文档初始光标
 * 恰落在首个图片上时把首图误 reveal；交互后由 selectionSet/docChanged 接管）。
 */
function computeImage(
  state: EditorState,
  mode: 'live' | 'source',
  useCursor: boolean,
): ImageFieldState {
  const opts = state.field(livePreviewOptionsField)
  if (mode === 'source') return emptyImageState('source', opts)
  const images = scanImageNodes(state, ensureTreeForScan(state))
  if (images.length === 0) return emptyImageState('live', opts)
  const revealed = useCursor
    ? computeRevealedImages(images, state.selection.main.anchor, state.selection.main.head)
    : []
  const deco = buildImageDecorations(images, revealed, opts)
  return { mode, images, revealed, deco, opts }
}

/**
 * ★ U5 轻量重建：仅选区变化时调用 —— 复用已扫描的 images（**不重新扫描**），按新
 * 光标重算 revealed / deco。revealed 集合未变时整体复用旧值（光标在同一节点内移动
 * 零重建成本）。
 */
function rebuildForSelection(value: ImageFieldState, state: EditorState): ImageFieldState {
  if (value.mode === 'source' || value.images.length === 0) return value
  const sel = state.selection.main
  const revealed = computeRevealedImages(value.images, sel.anchor, sel.head)
  if (sameImageRanges(revealed, value.revealed)) return value
  const deco = buildImageDecorations(value.images, revealed, value.opts)
  return { mode: 'live', images: value.images, revealed, deco, opts: value.opts }
}

/**
 * 轻量重建：imageContext / imageOpener / 懒加载选项变化时调用 —— 复用已扫描的
 * images（**不重新扫描**），按新选项重建装饰（widget 持有新 ctx / opener 引用）。
 * 保持「全文档扫描只发生在 docChanged / mode 变化」的分层。
 */
function rebuildForOptions(value: ImageFieldState, state: EditorState): ImageFieldState {
  const opts = state.field(livePreviewOptionsField)
  // source 模式或无图片：装饰恒为空，仅刷新选项快照
  if (value.mode === 'source' || value.images.length === 0) {
    return { ...value, opts }
  }
  const deco = buildImageDecorations(value.images, value.revealed, opts)
  return { mode: 'live', images: value.images, revealed: value.revealed, deco, opts }
}

/**
 * 图片装饰 StateField（M3-e）。provide：EditorView.decorations（widget 替换）。
 * ★ 不进 atomicRanges（图片是行内节点，光标可自然进入 → U5 reveal 显示源码）。
 *
 * 重算时机（★ 与 atomicBlockField 同一分层，§4.4）：
 *   - mode 变化 / docChanged：computeImage 完整重算（含全文档扫描）；
 *   - 选项变化（imageContext / imageOpener / 懒加载）：rebuildForOptions 轻量重建；
 *   - 仅 selectionSet：rebuildForSelection 轻量重建（复用 images，不扫描）；
 *   - 其余事务（视口/焦点/几何等）：原值复用。
 * create 为初始基线（useCursor=false，全部替换）。
 */
export const imageBlockField = StateField.define<ImageFieldState>({
  create: (state) => computeImage(state, state.field(livePreviewOptionsField).mode, false),
  update: (value, tr) => {
    const nextOpts = tr.state.field(livePreviewOptionsField)
    if (nextOpts.mode !== value.mode) return computeImage(tr.state, nextOpts.mode, true)
    if (tr.docChanged) return computeImage(tr.state, nextOpts.mode, true)
    // 选项变化（imageContext / imageOpener / 懒加载）→ 复用 images 只重建装饰
    if (!Object.is(nextOpts, value.opts)) return rebuildForOptions(value, tr.state)
    // ★ Transaction 上没有 selectionSet 属性；选区是否变化用 startState 比较。
    if (!tr.startState.selection.eq(tr.state.selection)) return rebuildForSelection(value, tr.state)
    return value
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
})