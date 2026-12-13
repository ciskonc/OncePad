// ============================================================================
// core/kernel/cm6/kernel.ts —— IEditorKernel 的 CodeMirror 6 实现（设计书 §3.2 / §4）
//
// M0b 范围：**源码模式**（live 装饰层是 M1，setMode('live') 显式抛错防误用）。
//
// ★ 对抗审查 P0-2 修复（编辑内核"双皮"）：初版内核完整实现 IEditorKernel，
//   但 UI 运行时从未实例化它（CodeMirrorEditor.tsx 自建 EditorState/EditorView
//   并自配第二套扩展集）。现：**buildBaseExtensions() 是扩展集唯一出处**，
//   UI 通过 kernel 暴露的注册点（registerUIExtension / setSequenceOptions /
//   setIndent / setPlaceholder）接入 UI 特有项，不再另配 keymap。
//
// 双模式设计（兼顾单测与 UI）：
//   - headless：仅持有 EditorState（node 环境单测用，state.update 驱动）；
//   - view：attachView(EditorView) 后，state 真相 = view.state，编辑走 view.dispatch。
//   统一入口 applyTr() 屏蔽两种模式差异。
//
// 依赖方向：本文件在 core/，只 import @codemirror/*（纯 JS）与 core 内部模块，
// 不 import electron / node:* / platform / ui（check:arch 规则①）。
// ============================================================================

import {
  EditorState,
  EditorSelection,
  Compartment,
  StateEffect,
  StateField,
  RangeSetBuilder,
  type TransactionSpec,
  type Extension,
} from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder, Decoration, type DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown'
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import type {
  IEditorKernel,
  SearchOptions,
  SearchSession,
  OutlineItem,
  KeyBinding,
  Prefix,
  EditorExtension,
  FeatureSet,
  Disposable,
} from '../contracts'
import type { FileMeta } from '../ports/fs'
import { extractOutline } from './outline'
import { oncepadEnter } from './commands'
import { createSearchSession, type SearchableDoc } from './search'
import { detectFeaturesFromText } from '../../feature/detect'
import {
  sequenceOptionsFacet,
  sequenceOptionsField,
  sequencePreviewExtension,
  sequenceEnterCommand,
  sequenceAcceptTabCommand,
  DEFAULT_SEQUENCE_OPTIONS,
  type SequenceOptions,
} from './sequence-cm6'

/** buildBaseExtensions 的可选项（kernel 注入 compartment 与初始配置） */
export interface BaseExtensionOptions {
  /** 序号配置 compartment（kernel 持有，setSequenceOptions 时 reconfigure） */
  sequenceCompartment?: Compartment
  /** 缩进单位 compartment（kernel 持有，setIndent 时 reconfigure） */
  indentCompartment?: Compartment
  /** 序号初始配置 */
  sequenceOptions?: SequenceOptions
  /** 初始缩进单位（空格数或 '\t'） */
  indent?: number | string
}

/**
 * 基础扩展集（★ 扩展集**单一来源**，P0-2）：
 *   markdown 语言 + 软换行 + 序号补全（幽灵预览 + Enter/Tab 命令）+
 *   oncepad Enter + markdownKeymap + 默认键位 + 撤销/重做 + indentWithTab。
 *
 * ★ P0-1：EditorView.lineWrapping 在此启用（CM6 默认不软换行，中文便签的
 *   无空格长段落会水平滚动，与 v1 textarea 默认软换行行为相悖）。
 * ★ P1-6：indentWithTab（Tab=indentMore / Shift-Tab=indentLess）+ indentUnit
 *   由 indentCompartment 驱动，设置切换立即生效。
 * ★ P1-5：序号补全 keymap 置于 markdownKeymap **之前**（标题行 Enter 优先被
 *   oncepadEnter 拦截 → 序号续行/空项退出 → 官方列表续行）。
 */
export function buildBaseExtensions(opts: BaseExtensionOptions = {}): Extension[] {
  const seqComp = opts.sequenceCompartment ?? new Compartment()
  const indentComp = opts.indentCompartment ?? new Compartment()
  // ★ CM6 的 indentUnit facet 只接受**字符串**（同一空白字符重复，如 '  ' / '\t'），
  //   number 会抛 "Invalid indent unit"。此处把 number（N 空格）归一为字符串。
  const indentValue =
    typeof opts.indent === 'number' ? ' '.repeat(Math.max(1, opts.indent)) : (opts.indent ?? '    ')
  return [
    markdown({ base: markdownLanguage }),
    EditorView.lineWrapping,
    sequenceOptionsField,
    seqComp.of(sequenceOptionsFacet.of(opts.sequenceOptions ?? DEFAULT_SEQUENCE_OPTIONS)),
    sequencePreviewExtension,
    indentComp.of(indentUnit.of(indentValue)),
    keymap.of([
      { key: 'Enter', run: oncepadEnter },
      { key: 'Enter', run: sequenceEnterCommand },
      { key: 'Tab', run: sequenceAcceptTabCommand },
      ...markdownKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      // ★ P1-6：indentWithTab 是 KeyBinding（非 Extension），必须包在 keymap 内；
      //   置于数组末尾 → Tab 先被 sequenceAcceptTabCommand 匹配（有幽灵时接受），
      //   无幽灵返回 false 后落到 indentWithTab（indentMore / Shift-Tab indentLess）。
      indentWithTab,
    ]),
    history(),
  ]
}

// ---------------------------------------------------------------------------
// focusLine 高亮（viewportFrac 的配套高亮，highlightMs 后自动清除）
// ---------------------------------------------------------------------------

const setFocusHighlight = StateEffect.define<{ from: number } | null>()

const focusHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(setFocusHighlight)) {
        if (e.value === null) return Decoration.none
        const builder = new RangeSetBuilder<Decoration>()
        builder.add(e.value.from, e.value.from, Decoration.line({ class: 'cm-focused-line' }))
        deco = builder.finish()
      }
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

const DEFAULT_META: FileMeta = { encoding: 'utf-8', eol: 'lf', bom: false }

interface CommandEntry {
  run: () => void
  binding?: KeyBinding
}

export class CM6EditorKernel implements IEditorKernel {
  private _state: EditorState | null = null
  private _view: EditorView | null = null
  private meta: FileMeta = { ...DEFAULT_META }
  /** 已保存/打开基线文本 —— dirty() 与之比较；保存成功后由 UI 调 markSaved() 刷新 */
  private baseline = ''
  private mode: 'source' | 'live' = 'source'
  private commands = new Map<string, CommandEntry>()
  private prefixCallbacks: Array<(line: string) => Prefix | null> = []
  private extensions: EditorExtension[] = []
  private disposed = false

  // --- compartments（设置切换立即生效，P1-6 / P1-12） ---
  private seqCompartment = new Compartment()
  private indentCompartment = new Compartment()
  private uiCompartment = new Compartment()
  private placeholderCompartment = new Compartment()
  private seqOptions: SequenceOptions = { ...DEFAULT_SEQUENCE_OPTIONS }
  private indentType: 'space' | 'tab' = 'space'
  private indentSize = 4
  private placeholderText = ''
  private uiExtensions: Extension[] = []
  private highlightTimer: ReturnType<typeof setTimeout> | null = null

  constructor(initialText = '') {
    this.baseline = initialText
    // headless 初始 state：doc = initialText（否则 get state() 兜底创建的是空 doc）
    this._state = EditorState.create({ doc: initialText, extensions: this.buildExtensions() })
  }

  /** 完整扩展集 = 基础扩展（单一来源）+ UI compartment + 占位符 compartment */
  private buildExtensions(): Extension[] {
    return [
      ...buildBaseExtensions({
        sequenceCompartment: this.seqCompartment,
        indentCompartment: this.indentCompartment,
        sequenceOptions: this.seqOptions,
        indent: this.indentType === 'tab' ? '\t' : this.indentSize,
      }),
      this.uiCompartment.of(this.uiExtensions),
      this.placeholderCompartment.of(cmPlaceholder(this.placeholderText)),
      focusHighlightField,
    ]
  }

  // -------------------------------------------------------------------------
  // state 真相（view 优先，headless 兜底）
  // -------------------------------------------------------------------------

  get state(): EditorState {
    if (this._view) return this._view.state
    if (!this._state) this._state = EditorState.create({ doc: '', extensions: this.buildExtensions() })
    return this._state
  }

  /** 当前保真元数据（encoding/eol/bom）—— open() 时记录，保存链路读取 */
  get fileMeta(): FileMeta {
    return this.meta
  }

  private applyTr(spec: TransactionSpec): void {
    if (this._view) {
      this._view.dispatch(spec)
    } else {
      this._state = this.state.update(spec).state
    }
  }

  // -------------------------------------------------------------------------
  // view 接入（UI 层创建 EditorView 后调用）
  // -------------------------------------------------------------------------

  attachView(view: EditorView): void {
    this._view = view
  }

  detachView(): void {
    this._view = null
  }

  get view(): EditorView | null {
    return this._view
  }

  // -------------------------------------------------------------------------
  // UI 扩展注册点（P0-2：UI 特有项经此接入，不在 UI 另配 keymap）
  // -------------------------------------------------------------------------

  /**
   * 注册 UI 层扩展（lineNumbers / 搜索高亮 field / updateListener /
   * domEventHandlers 等）。经 uiCompartment 注入，可重复注册/注销；
   * 已 attachView 时立即 reconfigure 生效。
   */
  registerUIExtension(ext: Extension): Disposable {
    this.uiExtensions.push(ext)
    this.applyTr({ effects: this.uiCompartment.reconfigure(this.uiExtensions) })
    return {
      dispose: () => {
        const i = this.uiExtensions.indexOf(ext)
        if (i >= 0) this.uiExtensions.splice(i, 1)
        this.applyTr({ effects: this.uiCompartment.reconfigure(this.uiExtensions) })
      },
    }
  }

  // -------------------------------------------------------------------------
  // 设置项动态生效（P1-6 / P1-12：Compartment reconfigure，无需重开文件）
  // -------------------------------------------------------------------------

  /** 序号补全开关 + 接受方式（设置切换立即生效） */
  setSequenceOptions(opts: SequenceOptions): void {
    this.seqOptions = { ...opts }
    this.applyTr({
      effects: this.seqCompartment.reconfigure(sequenceOptionsFacet.of(this.seqOptions)),
    })
  }

  getSequenceOptions(): SequenceOptions {
    return { ...this.seqOptions }
  }

  /** 缩进设置（indentType/indentSize）：Tab 用 N 空格或制表符，Shift+Tab 反缩进。
   *  ★ indentUnit 只接受字符串（'  ' / '\t'），number 需归一为重复空白字符串。 */
  setIndent(type: 'space' | 'tab', size: number): void {
    this.indentType = type
    this.indentSize = size
    this.applyTr({
      effects: this.indentCompartment.reconfigure(
        indentUnit.of(type === 'tab' ? '\t' : ' '.repeat(Math.max(1, size))),
      ),
    })
  }

  getIndent(): { type: 'space' | 'tab'; size: number } {
    return { type: this.indentType, size: this.indentSize }
  }

  /** 占位符文本（随语言切换更新，P1-12） */
  setPlaceholder(text: string): void {
    this.placeholderText = text
    this.applyTr({
      effects: this.placeholderCompartment.reconfigure(cmPlaceholder(text)),
    })
  }

  // -------------------------------------------------------------------------
  // IEditorKernel 实现
  // -------------------------------------------------------------------------

  /**
   * 打开文档：保真元数据随文本进契约（§9.3）；**重建 EditorState** ——
   * history 随新 state 清空，杜绝跨文件撤销污染（P1-10：打开 A→B 后 Ctrl+Z
   * 不会把 A 的内容回退进 B）。
   */
  open(doc: { text: string; meta: FileMeta }): void {
    this.meta = { ...doc.meta }
    const extensions = this.buildExtensions()
    if (this._view) {
      this._view.setState(EditorState.create({ doc: doc.text, extensions }))
    } else {
      this._state = EditorState.create({ doc: doc.text, extensions })
    }
    this.baseline = doc.text
    this.clearFocusHighlight()
  }

  getText(): string {
    return this.state.doc.toString()
  }

  applyPatch(patches: Array<{ from: number; to: number; text: string }>): void {
    if (patches.length === 0) return
    // 单事务批量应用（CM6 语义：一个 transaction 一个 undo step）
    const changes = patches
      .map((p) => ({ from: p.from, to: p.to, insert: p.text }))
      .sort((a, b) => a.from - b.from)
    this.applyTr({ changes })
  }

  dirty(): boolean {
    return this.getText() !== this.baseline
  }

  /** UI 层保存成功后调用：刷新基线，dirty() 归 false */
  markSaved(): void {
    this.baseline = this.getText()
  }

  search(q: string, o: SearchOptions): SearchSession {
    const doc: SearchableDoc = {
      getText: () => this.getText(),
      replaceRange: (from, to, text) => {
        try {
          this.applyTr({ changes: { from, to, insert: text } })
          return true
        } catch {
          return false
        }
      },
    }
    return createSearchSession(doc, q, o)
  }

  getOutline(): OutlineItem[] {
    return extractOutline(this.state)
  }

  registerCommand(id: string, run: () => void, binding?: KeyBinding): Disposable {
    this.commands.set(id, { run, binding })
    return { dispose: () => { this.commands.delete(id) } }
  }

  /** 取已注册命令（UI keymap 装配用） */
  getCommand(id: string): CommandEntry | undefined {
    return this.commands.get(id)
  }

  onLinePrefixSuggestion(cb: (line: string) => Prefix | null): Disposable {
    this.prefixCallbacks.push(cb)
    return {
      dispose: () => {
        const i = this.prefixCallbacks.indexOf(cb)
        if (i >= 0) this.prefixCallbacks.splice(i, 1)
      },
    }
  }

  /** 对某行文本求行首序号建议：依次询问已注册回调，返回第一个非 null */
  computeLinePrefix(lineText: string): Prefix | null {
    for (const cb of this.prefixCallbacks) {
      const p = cb(lineText)
      if (p) return p
    }
    return null
  }

  /**
   * 聚焦某行（P1-9：实现契约签名里的 viewportFrac 与 highlightMs）。
   *   - viewportFrac（0~1）：目标行落在视口的该比例处（v1：1/3）——
   *     先 scrollIntoView 保证行渲染，再 rAF 精调 scrollTop；
   *   - highlightMs：目标行加 .cm-focused-line 高亮，到时自动清除（v1：3000ms）。
   */
  focusLine(line: number, opts?: { viewportFrac?: number; highlightMs?: number }): void {
    if (!this._view) return
    const view = this._view
    const total = view.state.doc.lines
    const lineNo = Math.max(1, Math.min(line + 1, total)) // 契约 line 为 0-based
    const pos = view.state.doc.line(lineNo).from
    const frac = opts?.viewportFrac
    view.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: frac === undefined ? 'nearest' : 'center' }),
    })
    if (frac !== undefined) {
      // 行入视野后精调：使目标行顶部落在视口 frac 比例处（替代粗粒度 y:'center'）
      requestAnimationFrame(() => {
        if (this._view !== view) return
        const scrollDOM = view.scrollDOM
        const coords = view.coordsAtPos(pos)
        if (!coords) return // 行不在渲染范围（极端情况）→ 放弃精调
        const scrollerRect = scrollDOM.getBoundingClientRect()
        const lineTopInContent = coords.top - scrollerRect.top + scrollDOM.scrollTop
        scrollDOM.scrollTop = Math.max(0, lineTopInContent - frac * scrollDOM.clientHeight)
      })
    }
    if (opts?.highlightMs) {
      this.clearFocusHighlight()
      const lineFrom = view.state.doc.line(lineNo).from
      view.dispatch({ effects: setFocusHighlight.of({ from: lineFrom }) })
      this.highlightTimer = setTimeout(() => {
        this.clearFocusHighlight()
        this.highlightTimer = null
      }, opts.highlightMs)
    }
  }

  private clearFocusHighlight(): void {
    if (this.highlightTimer !== null) {
      clearTimeout(this.highlightTimer)
      this.highlightTimer = null
    }
    if (this._view) {
      this._view.dispatch({ effects: setFocusHighlight.of(null) })
    }
  }

  setMode(mode: 'source' | 'live'): void {
    if (mode === 'live') {
      // 设计书 §4.3：live preview = decoration, never transformation —— 装饰层是 M1。
      // M0b 显式抛错，防止 UI 误入未实现的装饰态。
      throw new Error('[oncepad] CM6 kernel: live mode (decoration layer) lands in M1; M0b is source-only')
    }
    this.mode = 'source'
  }

  getMode(): 'source' | 'live' {
    return this.mode
  }

  registerExtension(ext: EditorExtension): Disposable {
    this.extensions.push(ext)
    return {
      dispose: () => {
        const i = this.extensions.indexOf(ext)
        if (i >= 0) this.extensions.splice(i, 1)
      },
    }
  }

  /** 已注册的声明式扩展（M5 语法包接缝） */
  getExtensions(): readonly EditorExtension[] {
    return this.extensions
  }

  /**
   * 特性探测（§7 懒加载接缝）。★ P0-2：实现已迁至 core/feature/detect.ts
   * （设计书 §7.1 指定落点），此处委托调用。
   */
  detectFeatures(): FeatureSet {
    return detectFeaturesFromText(this.getText())
  }

  dispose(): void {
    this.clearFocusHighlight()
    this.commands.clear()
    this.prefixCallbacks = []
    this.extensions = []
    this.uiExtensions = []
    this._view = null
    this._state = null
    this.disposed = true
  }
}

/** 工厂函数（与契约对齐的创建入口） */
export function createCM6Kernel(initialText = ''): CM6EditorKernel {
  return new CM6EditorKernel(initialText)
}