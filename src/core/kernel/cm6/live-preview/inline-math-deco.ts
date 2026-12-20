// ============================================================================
// core/kernel/cm6/live-preview/inline-math-deco.ts —— KaTeX Batch 1 路 C：
//   live 模式行内数学（$...$ 与单行 $$...$$）识别与装饰 StateField
//   （方案 v3 §3.3.B；镜像 image-deco.ts 的 StateField 结构）
//
// live 模式下行内数学 token（core/math/scan.ts 规则）整段替换为
// Decoration.replace({ widget: InlineMathWidget })。源码真相始终 = EditorState.doc
// （红线①：只读语法树产装饰，绝不改文档）。
//
// ★ U5 同规则（与 atomic-blocks / image-deco 一致）：光标（主选区 anchor / head
//   任一）落在 token 范围内或紧邻边界（from / to）时**显示源码**（不加 replace），
//   否则整段替换。行内数学是行内节点、**不进 atomicRanges**（光标可自然进入，
//   进入后 U5 自动 reveal 显示源码供编辑）。
//
// ★ 替换前提（方案 §3.3.B，三者缺一不可，否则全部保留源码字面）：
//   1. katex 能力 ready（opts.lazyFeatures.katex.status === 'ready'）；
//   2. 行内渲染器已注入（opts.inlineMathRenderers.math）；
//   3. 未超数量门禁（!opts.mathBudgetExceeded，方案 §1.4.1 安全 P1，all-or-nothing）。
//   loading / planned / unavailable / failed / 超门禁 → 保留源码（与「katex 未加载」
//   表现一致）。
//
// ★ skipRanges（方案 §1.2 规则 B⑥ / §3.3.B）：行内扫描跳过
//   - 代码区间：FencedCode / CodeBlock / InlineCode（ensureTreeForScan 语法树）；
//   - 原子块区间：atomicBlockField.blocks（table/math/diagram —— 避免与原子块双计，
//     独占行 $$ 块由 atomic-blocks 渲染）；
//   - 图片块区间：imageBlockField.images（避免与图片 widget 双计）。
//
// ★ $a*b*c$ 内 Emphasis（方案 §3.3.B「按 image 同型实测，异常则过滤」）：本模块按
//   image-deco 同型实现（replace 装饰，**不**在 LivePreviewPlugin 过滤区间内标记）。
//   CM6 中 replace 装饰整体替换内容为 widget，区间内 Emphasis mark 装饰无文本可标
//   注、不产生视觉效果；该共存行为需 L2 真实 Electron 实测（Batch 3 断言），若实测
//   异常，补丁为在 LivePreviewPlugin.buildFromView 过滤非 revealed 行内数学区间的
//   标记装饰（与 filterOutOfAtomic 同型）—— 已登记交付报告遗留项。
//
// 性能分层（与 image-deco 同构，§4.4）：
//   - 全文档扫描（findInlineMath）只发生在 docChanged / mode 变化；
//   - 选区变化走 rebuildForSelection（复用已扫描 nodes，按新光标重算 revealed）；
//   - 懒加载 / 渲染器 / 门禁选项变化走 rebuildForOptions（复用 nodes，只重建装饰）。
//
// 依赖方向：core/，只 import @codemirror/* 与 core 内部模块（core/math/scan），
//   不 import electron / node:* / platform / ui / katex / lib/katex*（架构门禁①；
//   真实渲染器由 UI 层经 options.inlineMathRenderers 注入）。
// ============================================================================

import {
  StateField,
  RangeSetBuilder,
  type EditorState,
} from '@codemirror/state'
import { EditorView, Decoration, type DecorationSet, WidgetType } from '@codemirror/view'
// 语法树「扫描用」树获取（树完整短路 + 超大文档降超时；与 atomic-blocks / image-deco 同源）
import { ensureTreeForScan } from '../ensure-tree'
import { livePreviewOptionsField, type LivePreviewOptions } from './options'
// ★ skipRanges 来源：原子块区间（atomic-blocks）与图片块区间（image-deco）
import { atomicBlockField } from './atomic-blocks'
import { imageBlockField } from './image-deco'
// ★ 共享扫描规则（live 行内层与预览规则 / 数量门禁同一真源；纯函数零依赖）
import { tryMatchMathAt, type MathSkipRange } from '../../../math/scan'

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------

/** live 模式下的一个行内数学 token（core/math/scan.ts 的扫描结果） */
export interface InlineMathNode {
  from: number
  to: number
  /** TeX 源码（不含首尾定界符） */
  tex: string
  /** true = 单行 $$...$$（display）；false = $...$（inline） */
  display: boolean
}

// ---------------------------------------------------------------------------
// skipRanges 收集（代码区间 + 原子块区间 + 图片块区间）
// ---------------------------------------------------------------------------

/**
 * 收集行内扫描的跳过区间（方案 §1.2 规则 B⑥）：
 *   - FencedCode / CodeBlock / InlineCode（语法树，ensureTreeForScan）；
 *   - 原子块（table/math/diagram）区间 —— 独占行 $$ 块由 atomic-blocks 渲染，
 *     行内层跳过避免双计；
 *   - 图片块区间 —— 图片 widget 已处理，行内层跳过。
 */
function collectSkipRanges(state: EditorState): MathSkipRange[] {
  const ranges: MathSkipRange[] = []
  const tree = ensureTreeForScan(state)
  tree.iterate({
    from: 0,
    to: state.doc.length,
    enter: (node) => {
      if (
        node.name === 'FencedCode' ||
        node.name === 'CodeBlock' ||
        node.name === 'InlineCode'
      ) {
        ranges.push({ from: node.from, to: node.to })
        return false // 代码区间子节点无需再遍历
      }
    },
  })
  const atomic = state.field(atomicBlockField)
  for (const b of atomic.blocks) {
    ranges.push({ from: b.from, to: b.to })
  }
  const images = state.field(imageBlockField)
  for (const img of images.images) {
    ranges.push({ from: img.from, to: img.to })
  }
  return ranges
}

// ---------------------------------------------------------------------------
// 识别（纯函数，headless 可单测）
// ---------------------------------------------------------------------------

/**
 * 线性扫描文本，识别所有行内数学 token（调 core/math/scan.ts 的 tryMatchMathAt，
 * 带 skipRanges）。命中后 pos 跳到 end（继续扫描后续 token）；未命中 pos+1。
 */
function scanInlineMath(text: string, skipRanges: MathSkipRange[]): InlineMathNode[] {
  const nodes: InlineMathNode[] = []
  const len = text.length
  let pos = 0
  while (pos < len) {
    const idx = text.indexOf('$', pos)
    if (idx === -1) break
    const m = tryMatchMathAt(text, idx, { skipRanges })
    if (m !== null) {
      nodes.push({ from: idx, to: m.end, tex: m.tex, display: m.display })
      pos = m.end
    } else {
      pos = idx + 1
    }
  }
  return nodes
}

/**
 * 扫描全文档，识别所有行内数学 token（按文档序）。skipRanges 含代码区间 + 原子块
 * 区间 + 图片块区间（避免双计 / 代码误判）。findInlineMath 是 oracle 与 StateField
 * compute 共用的主扫描函数。
 */
export function findInlineMath(state: EditorState): InlineMathNode[] {
  const skipRanges = collectSkipRanges(state)
  return scanInlineMath(state.doc.toString(), skipRanges)
}

// ---------------------------------------------------------------------------
// ★ U5：光标感知的显示决策（纯函数，与 image-deco / atomic-blocks 同规则）
// ---------------------------------------------------------------------------

/** 光标 pos 是否落在 token 范围内或紧邻其边界（U5「紧邻」判定） */
function cursorTouchesMath(b: InlineMathNode, pos: number): boolean {
  return pos >= b.from && pos <= b.to
}

/**
 * 决策（纯函数）：给定 token 列表与主选区 anchor / head，返回应**显示源码**
 * （不加 replace）的 token —— 光标落在其范围内或紧邻首/尾的 token。其余仍整体
 * 替换为 widget。anchor 与 head 任一触碰即算（兼容反向选区）。
 */
export function computeRevealedMath(
  nodes: readonly InlineMathNode[],
  anchor: number,
  head: number,
): InlineMathNode[] {
  if (nodes.length === 0) return []
  return nodes.filter((b) => cursorTouchesMath(b, anchor) || cursorTouchesMath(b, head))
}

/** revealed 集合是否与旧值相同（按 from/to 逐节点比较；选区变化时的短路复用依据） */
function sameMathRanges(a: readonly InlineMathNode[], b: readonly InlineMathNode[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].from !== b[i].from || a[i].to !== b[i].to) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// InlineMathWidget（渲染器产出包装；eq 比 tex/display/renderer 引用）
// ---------------------------------------------------------------------------

/**
 * 行内数学 widget：toDOM 调注入的 renderInline(tex, display)（真实实现 =
 * lib/katex-renderer.ts 的 renderInline，返回 .cm-live-math-inline span）。
 * renderInline 内部已对失败/超长降级为纯文本源码；toDOM 的 try/catch 为意外抛错
 * 的防御性兜底（回退纯文本源码 span，不弹窗不占块，方案 §3.3.B）。
 * 不夺焦点（ignoreEvent=true，编辑经 source 模式 / 光标 reveal）。
 */
export class InlineMathWidget extends WidgetType {
  constructor(
    private readonly tex: string,
    private readonly display: boolean,
    private readonly renderInline: (tex: string, display: boolean) => HTMLElement,
  ) {
    super()
  }

  eq(other: InlineMathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.display === this.display &&
      // 渲染器引用比较：注入变化（重新注册）→ widget 重建（用新渲染器）
      other.renderInline === this.renderInline
    )
  }

  toDOM(): HTMLElement {
    try {
      return this.renderInline(this.tex, this.display)
    } catch {
      const span = document.createElement('span')
      span.className = 'cm-live-math-inline cm-live-math-inline-fallback'
      span.textContent = this.tex
      return span
    }
  }

  ignoreEvent(): boolean {
    return true
  }
}

// ---------------------------------------------------------------------------
// 装饰构建（替换前提门禁）
// ---------------------------------------------------------------------------

/**
 * 对「非 revealed」的行内数学 token 构建 replace 装饰（widget 替换）。
 * ★ 替换前提（方案 §3.3.B）：katex ready + 行内渲染器已注入 + !mathBudgetExceeded
 *   三者缺一不可；否则返回 Decoration.none（全部保留源码字面）。
 * ★ U5：revealed（光标处显示源码）的 token 跳过 —— 不加 replace，源码原样可见。
 * ★ inclusive: true 与 atomic-blocks / image-deco 一致（替换范围含边界）。
 */
function buildMathDecorations(
  nodes: readonly InlineMathNode[],
  revealed: readonly InlineMathNode[],
  opts: LivePreviewOptions,
): DecorationSet {
  const katexReady = opts.lazyFeatures?.katex?.status === 'ready'
  const renderInline = opts.inlineMathRenderers?.math
  if (!katexReady || !renderInline || opts.mathBudgetExceeded === true) {
    return Decoration.none
  }
  const revealedFrom = new Set(revealed.map((b) => b.from))
  const builder = new RangeSetBuilder<Decoration>()
  for (const b of nodes) {
    if (revealedFrom.has(b.from)) continue
    const widget = new InlineMathWidget(b.tex, b.display, renderInline)
    builder.add(b.from, b.to, Decoration.replace({ widget, inclusive: true }))
  }
  return builder.finish()
}

// ---------------------------------------------------------------------------
// StateField：widget 替换装饰
// ---------------------------------------------------------------------------

export interface InlineMathFieldState {
  mode: 'live' | 'source'
  nodes: InlineMathNode[]
  /** ★ U5：当前显示源码（不加 replace）的 token —— 光标落在其范围内或紧邻边界 */
  revealed: InlineMathNode[]
  /** 行内数学整体替换为 widget 的装饰集（仅非 revealed 且满足替换前提） */
  deco: DecorationSet
  /** 构建 deco 时的选项快照（引用比较；选项变化走 rebuildForOptions） */
  opts: LivePreviewOptions
}

function emptyMathState(mode: 'live' | 'source', opts: LivePreviewOptions): InlineMathFieldState {
  return { mode, nodes: [], revealed: [], deco: Decoration.none, opts }
}

/**
 * 完整重算：扫描文档得 token 列表，useCursor=true 时再按当前光标算 revealed。
 * ★ 性能（§4.4）：全文档扫描**只**发生在这里（docChanged / mode 变化）。
 * useCursor=false 仅用于 create：初始基线全部替换、不依赖光标（避免文档初始光标
 * 恰落在首个 token 上时误 reveal；交互后由 selectionSet/docChanged 接管）。
 */
function computeMath(
  state: EditorState,
  mode: 'live' | 'source',
  useCursor: boolean,
): InlineMathFieldState {
  const opts = state.field(livePreviewOptionsField)
  if (mode === 'source') return emptyMathState('source', opts)
  const nodes = findInlineMath(state)
  if (nodes.length === 0) return emptyMathState('live', opts)
  const revealed = useCursor
    ? computeRevealedMath(nodes, state.selection.main.anchor, state.selection.main.head)
    : []
  const deco = buildMathDecorations(nodes, revealed, opts)
  return { mode, nodes, revealed, deco, opts }
}

/**
 * ★ U5 轻量重建：仅选区变化时调用 —— 复用已扫描的 nodes（**不重新扫描**），按新
 * 光标重算 revealed / deco。revealed 集合未变时整体复用旧值。
 */
function rebuildForSelection(
  value: InlineMathFieldState,
  state: EditorState,
): InlineMathFieldState {
  if (value.mode === 'source' || value.nodes.length === 0) return value
  const sel = state.selection.main
  const revealed = computeRevealedMath(value.nodes, sel.anchor, sel.head)
  if (sameMathRanges(revealed, value.revealed)) return value
  const deco = buildMathDecorations(value.nodes, revealed, value.opts)
  return { mode: 'live', nodes: value.nodes, revealed, deco, opts: value.opts }
}

/**
 * 轻量重建：懒加载状态 / 行内渲染器 / 数量门禁选项变化时调用 —— 复用已扫描的
 * nodes（**不重新扫描**），按新选项重建装饰（替换前提 / widget 渲染器引用更新）。
 * 保持「全文档扫描只发生在 docChanged / mode 变化」的分层。
 */
function rebuildForOptions(
  value: InlineMathFieldState,
  state: EditorState,
): InlineMathFieldState {
  const opts = state.field(livePreviewOptionsField)
  if (value.mode === 'source' || value.nodes.length === 0) {
    return { ...value, opts }
  }
  const deco = buildMathDecorations(value.nodes, value.revealed, opts)
  return { mode: 'live', nodes: value.nodes, revealed: value.revealed, deco, opts }
}

/**
 * 行内数学装饰 StateField（路 C）。provide：EditorView.decorations（widget 替换）。
 * ★ 不进 atomicRanges（行内数学是行内节点，光标可自然进入 → U5 reveal 显示源码）。
 *
 * 重算时机（与 atomicBlockField / imageBlockField 同一分层，§4.4）：
 *   - mode 变化 / docChanged：computeMath 完整重算（含全文档扫描）；
 *   - 选项变化（懒加载状态 / 行内渲染器 / 数量门禁）：rebuildForOptions 轻量重建；
 *   - 仅 selectionSet：rebuildForSelection 轻量重建（复用 nodes，不扫描）；
 *   - 其余事务（视口/焦点/几何等）：原值复用。
 * create 为初始基线（useCursor=false，全部替换）。
 *
 * ★ 扩展顺序契约：本 field 必须排在 atomicBlockField / imageBlockField 之后
 *   （collectSkipRanges 经 state.field 读取二者结果）—— 见 live-preview.ts。
 */
export const inlineMathField = StateField.define<InlineMathFieldState>({
  create: (state) => computeMath(state, state.field(livePreviewOptionsField).mode, false),
  update: (value, tr) => {
    const nextOpts = tr.state.field(livePreviewOptionsField)
    if (nextOpts.mode !== value.mode) return computeMath(tr.state, nextOpts.mode, true)
    if (tr.docChanged) return computeMath(tr.state, nextOpts.mode, true)
    // 选项变化（懒加载 / 行内渲染器 / 门禁）→ 复用 nodes 只重建装饰
    if (!Object.is(nextOpts, value.opts)) return rebuildForOptions(value, tr.state)
    // ★ Transaction 上没有 selectionSet 属性；选区是否变化用 startState 比较。
    if (!tr.startState.selection.eq(tr.state.selection)) return rebuildForSelection(value, tr.state)
    return value
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
})