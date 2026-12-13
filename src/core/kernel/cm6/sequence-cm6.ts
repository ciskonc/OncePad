// ============================================================================
// core/kernel/cm6/sequence-cm6.ts —— 序号补全的 CM6 集成（设计书 §5.1 / §16 M0b）
//
// ★ 对抗审查 P1-5 修复：M0b 初版把序号补全降级为「Enter 直接续行」，丢失了
//   v1 的两项行为：
//     ① inline 幽灵文本预览（半透明显示下一序号，Tab/Enter 接受、继续输入拒绝）；
//     ② 空列表项的专门键位分支（原 §5.1「空项再按 → 退出列表」；★ D25 2026-12-14
//       裁决改为：空项 Enter 续下一项、Shift+Enter 才退出列表）。
//   本模块在 CM6 下恢复两者：
//     - 幽灵预览用 Decoration.widget（半透明 span，CSS 类 .cm-sequence-ghost）；
//     - 空列表项 Enter 返回 false，交 commands.ts 的 continueEmptyListItemOnEnter
//       续下一项（★ D25：官方 insertNewlineContinueMarkup 对空项从不续行，只会
//       「剥标记退出」或「下移变非紧凑」，故空项续行由自定义命令补齐）；
//     - 接受键沿用 v1 语义：acceptOnEnter / acceptOnTab 两个开关（设置面板驱动）。
//
// 配置经 sequenceOptionsFacet（Compartment 可 reconfigure，设置切换立即生效，
// 见 P1-12）；幽灵计算抽成纯函数 computeSequenceGhost，headless 可单测。
//
// CM6 API 要点（实测类型签名）：
//   - 读 facet 值用 `state.facet(facetReader)`（**不是** state.field，field 只收 StateField）；
//   - ViewPlugin.fromClass 返回 ViewPlugin 实例，`view.plugin(thatInstance)` 取插件实例；
//   - PluginSpec 的装饰属性是 `decorations`（非 decorators）；
//   - keymap 的 run 类型是 Command = (target: EditorView) => boolean，需要 view 的
//     命令（如取插件实例）直接声明为接收 EditorView。
//
// 依赖方向：core/，只 import @codemirror/*（纯 JS）与 core/feature/sequence，
// 不 import electron / node:* / platform / ui（check:arch 规则①）。
// ============================================================================

import { Facet, StateField, type StateCommand, type EditorState } from '@codemirror/state'
import {
  ViewPlugin,
  Decoration,
  WidgetType,
  type EditorView,
  type ViewUpdate,
  type DecorationSet,
} from '@codemirror/view'
import { parseListPrefix, nextListPrefix } from '../../feature/sequence'

// ---------------------------------------------------------------------------
// 配置（facet 驱动，Compartment 可动态 reconfigure）
// ---------------------------------------------------------------------------

export interface SequenceOptions {
  /** 序号补全总开关（设置面板 enableSequenceSuggestion） */
  enabled: boolean
  /** Enter 接受续行（v1.1.0 方案 B：默认关） */
  acceptOnEnter: boolean
  /** Tab 接受续行（v1.1.0 方案 B：默认开） */
  acceptOnTab: boolean
}

export const DEFAULT_SEQUENCE_OPTIONS: SequenceOptions = {
  enabled: false,
  acceptOnEnter: true,
  acceptOnTab: true,
}

/** 序号配置 facet（kernel 用 Compartment 包裹，reconfigure 即生效） */
export const sequenceOptionsFacet = Facet.define<SequenceOptions, SequenceOptions>({
  combine: (values) => (values.length ? values[values.length - 1] : DEFAULT_SEQUENCE_OPTIONS),
})

/**
 * 序号配置 StateField（facet 的 state 投影；命令经 state.field 读取，类型干净）。
 * ★ facet 值用 `state.facet(...)` 读取（field 只接受 StateField，误用会类型报错）。
 */
export const sequenceOptionsField = StateField.define<SequenceOptions>({
  create: (state) => state.facet(sequenceOptionsFacet),
  update: (value, tr) => {
    const next = tr.state.facet(sequenceOptionsFacet)
    return Object.is(next, value) ? value : next
  },
})

// ---------------------------------------------------------------------------
// ★ M1 ⑤：行首序号建议 resolver（契约 onLinePrefixSuggestion 的消费接缝）
//
// 设计书 §3.4：onLinePrefixSuggestion「承载 core/feature/sequence.ts 的 9 种模式」。
// M0b 的幽灵计算直接内建 parseListPrefix/nextListPrefix，契约回调空转。M1 起：
// UI 经 kernel.onLinePrefixSuggestion 注册回调 → kernel 把回调链注入本 facet →
// SequencePreviewPlugin 优先用 resolver 算"下一序号"，无 resolver 时回退内建逻辑
// （向后兼容，既有 computeSequenceGhost 两参调用与 P1-5 测试不受影响）。
// ---------------------------------------------------------------------------

/** 行首序号建议解析器：输入整行文本，输出下一序号前缀（null = 无建议） */
export type LinePrefixResolver = (lineText: string) => string | null

// ★ Input 含 null：kernel 在无回调时注入 null（回退内建 nextListPrefix），
//   Facet.of() 的参数类型 = Input，故 Input 必须接受 null。
export const linePrefixResolverFacet = Facet.define<LinePrefixResolver | null, LinePrefixResolver | null>({
  combine: (values) => (values.length ? values[values.length - 1] : null),
})

// ---------------------------------------------------------------------------
// 幽灵计算（纯函数，headless 可单测）
// ---------------------------------------------------------------------------

export interface SequenceGhost {
  /** 幽灵所在行尾偏移（接受时在此插入 \n + next） */
  lineTo: number
  /** 下一序号前缀（如 "2. "） */
  next: string
}

/**
 * 计算当前应显示的序号幽灵（null = 不显示）。
 * 条件：enabled + 空选区 + 光标在行尾 + 行有序号前缀 + **非空列表项** + 可生成下一序号。
 * 空列表项（前缀后无内容）返回 null —— 空项 Enter 的续行由 continueEmptyListItemOnEnter
 * 处理（D25），不走幽灵接受。
 */
export function computeSequenceGhost(
  state: EditorState,
  opts: SequenceOptions,
  /** ★ M1 ⑤：可选 resolver（契约 onLinePrefixSuggestion 注入）；缺省用内建 nextListPrefix */
  resolveNext?: LinePrefixResolver,
): SequenceGhost | null {
  if (!opts.enabled) return null
  const sel = state.selection.main
  if (!sel.empty) return null
  const pos = sel.head
  const line = state.doc.lineAt(pos)
  if (pos !== line.to) return null // 仅行尾触发
  const current = parseListPrefix(line.text)
  if (!current) return null
  // 空列表项：前缀后无实际内容 → 不显示续行幽灵（空项 Enter 续行由 continueEmptyListItemOnEnter 处理，D25）
  if (line.text.slice(current.length).trim() === '') return null
  const next = resolveNext ? resolveNext(line.text) : nextListPrefix(current)
  if (!next) return null
  return { lineTo: line.to, next }
}

// ---------------------------------------------------------------------------
// 幽灵 widget（半透明预览，CSS 类 .cm-sequence-ghost 在 App.css）
// ---------------------------------------------------------------------------

class SequenceGhostWidget extends WidgetType {
  constructor(private readonly next: string) {
    super()
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-sequence-ghost'
    span.textContent = this.next
    return span
  }

  eq(other: SequenceGhostWidget): boolean {
    return other.next === this.next
  }

  /** 点击幽灵不夺取焦点（避免打断编辑） */
  ignoreEvent(): boolean {
    return true
  }
}

// ---------------------------------------------------------------------------
// 幽灵预览 ViewPlugin（class 引用供 view.plugin() 取实例）
// ---------------------------------------------------------------------------

export class SequencePreviewPlugin {
  // deco 为 public：ViewPlugin 的 decorations 回调（v) => v.deco）需访问
  deco: DecorationSet = Decoration.none
  private pending: SequenceGhost | null = null

  constructor(view: EditorView) {
    this.deco = this.build(view.state)
  }

  update(u: ViewUpdate): void {
    // 配置变化（Compartment reconfigure 产生新 facet 值对象）也触发重算
    const optsChanged =
      u.startState.facet(sequenceOptionsFacet) !== u.state.facet(sequenceOptionsFacet)
    // ★ M1 ⑤：resolver（契约回调链）变化也触发重算
    const resolverChanged =
      u.startState.facet(linePrefixResolverFacet) !== u.state.facet(linePrefixResolverFacet)
    if (u.docChanged || u.selectionSet || optsChanged || resolverChanged || u.viewportChanged) {
      this.deco = this.build(u.state)
    }
  }

  private build(state: EditorState): DecorationSet {
    const opts = state.facet(sequenceOptionsFacet)
    // ★ M1 ⑤：契约 onLinePrefixSuggestion 注入的 resolver 优先；无则回退内建逻辑
    const resolver = state.facet(linePrefixResolverFacet)
    this.pending = computeSequenceGhost(state, opts, resolver ?? undefined)
    if (!this.pending) return Decoration.none
    const widget = Decoration.widget({ widget: new SequenceGhostWidget(this.pending.next), side: 1 })
    return Decoration.set([widget.range(this.pending.lineTo)])
  }

  /** 当前活跃幽灵（接受命令读取）；null = 无幽灵 */
  getPending(): SequenceGhost | null {
    return this.pending
  }
}

/** 幽灵预览插件（decorations 提供 DecorationSet；★ 属性名是 decorations 非 decorators） */
export const sequencePreviewExtension = ViewPlugin.fromClass(SequencePreviewPlugin, {
  decorations: (v) => v.deco,
})

// ---------------------------------------------------------------------------
// 命令：Enter 续行 / 空项退出、Tab 接受幽灵
// ---------------------------------------------------------------------------

/**
 * Enter 序号命令（StateCommand；置于 oncepadEnter 之后、continueEmptyListItemOnEnter 之前）。
 * - 未启用 / acceptOnEnter=false / 非行尾 / 无前缀 → 返回 false 放行；
 * - **空列表项 → 返回 false**（交 continueEmptyListItemOnEnter 续下一项，D25：空项 Enter 续行）；
 * - 否则插入 \n + 下一序号（acceptOnEnter=true 时）。
 */
export const sequenceEnterCommand: StateCommand = ({ state, dispatch }) => {
  const opts = state.field(sequenceOptionsField)
  if (!opts.enabled || !opts.acceptOnEnter) return false
  const sel = state.selection.main
  if (!sel.empty) return false
  const pos = sel.head
  const line = state.doc.lineAt(pos)
  if (pos !== line.to) return false
  const current = parseListPrefix(line.text)
  if (!current) return false
  // ★ 空列表项 → 不在这里续行（返回 false 交 continueEmptyListItemOnEnter 续下一项；D25：空项 Enter 续行、Shift+Enter 退出）
  if (line.text.slice(current.length).trim() === '') return false
  const next = nextListPrefix(current)
  if (!next) return false
  dispatch(
    state.update({
      changes: { from: line.to, to: line.to, insert: '\n' + next },
      selection: { anchor: line.to + 1 + next.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

/** 从 view 取活跃幽灵并接受（插入 \n + next）；无幽灵返回 false */
function acceptGhost(view: EditorView): boolean {
  // ★ view.plugin 接收 ViewPlugin 实例（fromClass 的返回值），非 class 本身
  const pv = view.plugin(sequencePreviewExtension)
  const pending = pv?.getPending()
  if (!pending) return false
  view.dispatch({
    changes: { from: pending.lineTo, to: pending.lineTo, insert: '\n' + pending.next },
    selection: { anchor: pending.lineTo + 1 + pending.next.length },
    scrollIntoView: true,
    userEvent: 'input',
  })
  return true
}

/**
 * Tab 接受幽灵（acceptOnTab=true 且有幽灵时）；否则返回 false 交 indentWithTab。
 * ★ 需要 view（取插件实例），故声明为接收 EditorView 的 Command（keymap.run 类型），
 *   而非 StateCommand（其 context 不含 view）。
 */
export const sequenceAcceptTabCommand = (view: EditorView): boolean => {
  const opts = view.state.field(sequenceOptionsField)
  if (!opts.enabled || !opts.acceptOnTab) return false
  return acceptGhost(view)
}