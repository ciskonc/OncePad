// ============================================================================
// core/kernel/cm6/live-preview/live-preview.ts —— 标记装饰 ViewPlugin（设计书 §4.3）
//
// ★ 渲染方式 = decoration, never transformation（红线①）：本插件只读语法树产出
//   Decoration，绝不改文档。源码真相始终 = EditorState.doc。
//
// 职责：
//   - 块级标记隐藏（#/-/>/fence）+ 行内标记格式化（**/~~/`/[]()）→ preview-model 产规格；
//   - cursor reveal：光标行标记显形（§4.3 / §6 ①）；
//   - ★ 性能（§4.4）：只遍历 view.visibleRanges（视口），大文档不全量重算；
//     Lezer 树增量解析 + 装饰按视口重建。
//   - ★ IME 守卫（§4.4 坑表第 1 条）：view.composing 期间跳过装饰重建，延后到
//     compositionend（避免中文输入法光标跳位，Obsidian 早期 bug 的同源对策）。
//   - 原子块（表格/数学/Mermaid）范围内的标记装饰过滤掉（那些块已被 atomicBlockField
//     整体替换为 widget，内部标记不可见，无需再装饰）。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import { RangeSetBuilder, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import {
  collectMarkDecos,
  sortDecoSpecs,
  cursorLineRange,
  hiddenMarkRangesOf,
  normalizeSelectionToContent,
  type MarkDecoSpec,
} from './preview-model'
import { livePreviewOptionsField } from './options'
import { atomicBlockField, type AtomicBlock } from './atomic-blocks'
// ★ M3-e：图片节点装饰 StateField（live 模式 Image 节点 → 图片 widget）
import { imageBlockField } from './image-deco'
// ★ KaTeX Batch 1 路 C：行内数学装饰 StateField（live 模式 $...$ / 单行 $$...$$ → 数学 widget）
import { inlineMathField } from './inline-math-deco'

// ---------------------------------------------------------------------------
// 规格 → DecorationSet
// ---------------------------------------------------------------------------

/**
 * 把装饰规格转成 CM6 DecorationSet。
 * - style → Decoration.mark（class 走 CSS 变量，色值单一数据源在 schemes.ts）；
 * - line → Decoration.line（整行 class；审查修复：标题层级 cm-live-h1..h6）。
 *   ★ CM6 的 LineDecoration 是 point 装饰，**range 必须零长度**（to != from 抛
 *   RangeError）：加在行首位置 line.from，该行 DOM 获得 class（官方语义
 *   "add DOM attributes to the line starting at the given position"）。spec 的
 *   [from, to] 保留整行语义供排序/过滤，此处只取 from。
 * - hide 且未 revealed → Decoration.replace({})（本体隐藏）；
 * - hide 且 revealed → 跳过（cursor reveal 显形，保持源码原样可见）。
 * 规格先按 (from, to) 升序排序，满足 RangeSetBuilder 的 from/startSide 有序要求
 * （line spec 零长度 to=from，同 from 时必排在 hide/style 之前 → addInner 合法）。
 */
export function buildDecoSet(specs: MarkDecoSpec[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  for (const s of sortDecoSpecs(specs)) {
    if (s.action === 'style') {
      builder.add(s.from, s.to, Decoration.mark({ class: s.cls }))
    } else if (s.action === 'line') {
      builder.add(s.from, s.from, Decoration.line({ class: s.cls }))
    } else if (s.action === 'hide' && !s.revealed) {
      builder.add(s.from, s.to, Decoration.replace({}))
    }
  }
  return builder.finish()
}

/**
 * 过滤掉完全落在「被整体替换为 widget 的原子块」内的标记规格（那些块整体是
 * widget，内部标记不可见，无需再装饰）。
 * ★ U5：光标处显示源码的块（revealed）**不排除** —— 其内部标记按普通规则处理
 * （源码可见，标记装饰照常）。
 */
function filterOutOfAtomic(
  specs: MarkDecoSpec[],
  blocks: readonly AtomicBlock[],
  revealed: readonly AtomicBlock[],
): MarkDecoSpec[] {
  if (blocks.length === 0) return specs
  const revealedFrom = new Set(revealed.map((b) => b.from))
  return specs.filter(
    (s) => !blocks.some((b) => !revealedFrom.has(b.from) && s.from >= b.from && s.to <= b.to),
  )
}

// ---------------------------------------------------------------------------
// ViewPlugin
// ---------------------------------------------------------------------------

export class LivePreviewPlugin {
  // deco 为 public：ViewPlugin 的 decorations 回调（v) => v.deco）需访问
  deco: DecorationSet = Decoration.none
  /** composing 期间累积的重建请求（compositionend 后追上） */
  private pendingRebuild = false
  /**
   * U6：当前被隐藏（hide 且未 reveal）的标记区间，每轮 buildFromView 后刷新。
   * 与 replace 装饰同源（同一份 filtered specs），供选区归一化精确消费。
   */
  private hiddenRanges: ReadonlyArray<{ from: number; to: number }> = []
  /**
   * U6 防循环/去重守卫：选区纠正事务经微任务异步落地（CM6 禁止在 ViewPlugin.update
   * 内同步 dispatch，否则抛 "update is in progress"）。本标志确保同一时刻只调度
   * 一个纠正微任务，避免多次 selectionSet 排队重复事务。
   */
  private selectionFixScheduled = false

  constructor(view: EditorView) {
    this.deco = this.buildFromView(view)
  }

  update(u: ViewUpdate): void {
    const opts = u.state.field(livePreviewOptionsField)
    const startOpts = u.startState.field(livePreviewOptionsField)
    const optsChanged = opts.mode !== startOpts.mode || opts.cursorReveal !== startOpts.cursorReveal

    // source 模式：停用装饰（clear），并清除待重建标记与 U6 隐藏区间
    if (opts.mode === 'source') {
      this.deco = Decoration.none
      this.pendingRebuild = false
      this.hiddenRanges = []
      return
    }

    // ★ IME 守卫：composition 期间不重建装饰（防光标跳位），只记待重建
    //   （ViewUpdate.view 是只读 EditorView，composing 反映输入法状态）
    //   ★ U6：选区纠正同样在此整体跳过 —— composing 期间不 dispatch 任何事务，
    //     避免干扰 IME（compositionend 后由 pendingRebuild 追上重建）
    if (u.view.composing) {
      if (u.docChanged) this.pendingRebuild = true
      return
    }

    if (
      u.docChanged ||
      u.selectionSet ||
      u.viewportChanged ||
      u.focusChanged ||
      optsChanged ||
      this.pendingRebuild
    ) {
      this.deco = this.buildFromView(u.view)
      this.pendingRebuild = false
    }

    // ★ U6 选区跨标记边界归一化：选区变化后，若端点落在被隐藏标记内部，
    //   一次事务纠正（selectionSet 时 buildFromView 已先刷新 hiddenRanges）
    if (u.selectionSet) {
      this.correctSelectionIfNeeded(u.view)
    }
  }

  private buildFromView(view: EditorView): DecorationSet {
    const state = view.state
    const opts = state.field(livePreviewOptionsField)
    if (opts.mode === 'source') {
      this.hiddenRanges = []
      return Decoration.none
    }

    const cursor = cursorLineRange(state)
    // ★ 只遍历视口（visibleRanges）—— §4.4 大文档性能对策
    const specs = collectMarkDecos(
      state,
      {
        cursorReveal: opts.cursorReveal,
        cursorLineFrom: cursor.from,
        cursorLineTo: cursor.to,
        // 失焦时光标不可见 → 全部按隐藏处理（"光标离开即收起"）
        hasCursor: view.hasFocus,
      },
      view.visibleRanges,
    )
    const atomic = state.field(atomicBlockField)
    const filtered = filterOutOfAtomic(specs, atomic.blocks, atomic.revealed)
    // ★ U6：与 replace 装饰同源的隐藏区间（同一份 filtered specs），供选区归一化
    this.hiddenRanges = hiddenMarkRangesOf(filtered)
    return buildDecoSet(filtered)
  }

  /**
   * U6 选区跨标记边界归一化（设计书 §4.4）：选区变化后，若主选区端点落在被
   * 隐藏标记内部，派发**一次**事务把端点贴到内容侧边界（纯函数见
   * preview-model.normalizeSelectionToContent）。
   *
   * ★ 异步落地：CM6 禁止在 ViewPlugin.update 内同步 dispatch（抛 "Calls to
   *   EditorView.update are not allowed while an update is in progress"），故纠正
   *   事务经微任务（Promise.resolve().then）在 update 完成后派发。
   *
   * 防循环 / 去重（双保险）：
   * 1. selectionFixScheduled 守卫 —— 同一时刻只调度一个纠正微任务，多次
   *    selectionSet 不排队重复事务；
   * 2. 归一化幂等 —— 微任务落地时以**最新**选区重新归一化，normalized === 当前
   *    选区即直接返回不派发（纠正事务触发的 update 亦因此不会再次调度）。
   * IME 守卫：update 入口 composing 期间整体跳过；微任务落地前再查一次
   * view.composing（调度窗口内进入输入法组合态则放弃本次，compositionend 后
   * 由后续选区变化追上）。
   * 只纠正主选区（selection.main）；编辑器未开启多光标（M1 U14 已登记）。
   */
  private correctSelectionIfNeeded(view: EditorView): void {
    if (this.hiddenRanges.length === 0) return
    if (this.selectionFixScheduled) return

    const sel = view.state.selection.main
    const normalized = normalizeSelectionToContent(this.hiddenRanges, {
      anchor: sel.anchor,
      head: sel.head,
    })
    if (normalized.anchor === sel.anchor && normalized.head === sel.head) return

    this.selectionFixScheduled = true
    Promise.resolve().then(() => {
      this.selectionFixScheduled = false
      // view 可能在微任务等待期间被销毁（dom 脱离文档）；IME 组合态亦跳过
      if (view.composing || !view.dom.isConnected) return
      // 落地时以最新选区重新归一化（调度窗口内选区可能已被其他事务改变）
      const cur = view.state.selection.main
      const fix = normalizeSelectionToContent(this.hiddenRanges, {
        anchor: cur.anchor,
        head: cur.head,
      })
      if (fix.anchor === cur.anchor && fix.head === cur.head) return
      try {
        view.dispatch({
          selection: { anchor: fix.anchor, head: fix.head },
        })
      } catch {
        // 兜底：dispatch 异常（如 view 恰好在此刻销毁）静默忽略；
        // selectionFixScheduled 已复位，下次选区变化会重新触发纠正
      }
    })
  }
}

/**
 * live preview 装饰层扩展（标记装饰 ViewPlugin + 原子块 StateField + 图片 StateField
 * + 行内数学 StateField + 配置 field）。
 * ★ 顺序契约：livePreviewOptionsField 必须在最前（atomicBlockField / imageBlockField /
 *   inlineMathField / ViewPlugin 经 state.field 读取它）。kernel 另用 Compartment 包裹
 *   livePreviewOptionsFacet 注入初值，setMode 时 reconfigure（无需增删本扩展，undo 栈不污染）。
 * ★ M3-e：imageBlockField 与 atomicBlockField 并列（同经 provide 挂 EditorView.decorations，
 *   各自独立 DecorationSet，互不干扰）；不改既有 ViewPlugin / atomicBlockField 的行为。
 * ★ KaTeX Batch 1 路 C：inlineMathField 必须排在 atomicBlockField / imageBlockField **之后**
 *   （其 collectSkipRanges 经 state.field 读取 atomic.blocks / imageBlockField.images 作
 *   skipRanges —— 扩展顺序决定 StateField 求值顺序）。
 */
export const livePreviewExtension: Extension[] = [
  livePreviewOptionsField,
  atomicBlockField,
  imageBlockField,
  inlineMathField,
  ViewPlugin.fromClass(LivePreviewPlugin, {
    decorations: (v) => v.deco,
  }),
]