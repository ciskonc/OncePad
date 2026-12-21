// ============================================================================
// core/kernel/cm6/kernel.ts —— IEditorKernel 的 CodeMirror 6 实现（设计书 §3.2 / §4）
//
// ★ M1：live preview 装饰层落地（§4.3 decoration, never transformation）。
//   setMode('live'|'source') 经 Compartment 切换装饰层（§24.4 前置 1：解除 M0b 抛错）；
//   标题 # 的 Backspace 去标记（§24.4 前置 2）；Typora 式空行设置（§24.4 前置 8 / D11）；
//   契约接线（§24.4 前置 5）：setMode / detectFeatures / onLinePrefixSuggestion /
//   registerCommand 由 UI 经契约驱动，消除契约空化。
//
// ★ 对抗审查 P0-2（编辑内核"双皮"）延续：buildBaseExtensions() 是扩展集唯一出处，
//   UI 通过 kernel 暴露的注册点接入 UI 特有项，不再另配 keymap。
//
// 双模式设计（兼顾单测与 UI）：
//   - headless：仅持有 EditorState（node 环境单测用，state.update 驱动）；
//   - view：attachView(EditorView) 后，state 真相 = view.state，编辑走 view.dispatch。
//   统一入口 applyTr() 屏蔽两种模式差异。
//
// 依赖方向：本文件在 core/，只 import @codemirror/* / @lezer/*（纯 JS）与 core 内部模块，
//   不 import electron / node:* / platform / ui（check:arch 规则①）。
// ============================================================================

import {
  EditorState,
  EditorSelection,
  Compartment,
  StateEffect,
  StateField,
  RangeSetBuilder,
  Prec,
  type TransactionSpec,
  type Extension,
} from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder, Decoration, type DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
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
import {
  oncepadEnter,
  deleteHeadingMarkupBackward,
  exitEmptyListItemOnShiftEnter,
  continueEmptyListItemOnEnter,
  typoraBlankLineFacet,
  DEFAULT_TYPORA_BLANK_LINE,
  type TyporaBlankLineOptions,
} from './commands'
import { createSearchSession, type SearchableDoc } from './search'
import { detectFeaturesFromText } from '../../feature/detect'
import {
  sequenceOptionsFacet,
  sequenceOptionsField,
  sequencePreviewExtension,
  sequenceEnterCommand,
  sequenceAcceptTabCommand,
  linePrefixResolverFacet,
  type LinePrefixResolver,
  DEFAULT_SEQUENCE_OPTIONS,
  type SequenceOptions,
} from './sequence-cm6'
import {
  livePreviewExtension,
  livePreviewOptionsFacet,
  // ★ D2：focusLine 程序性定位需读取原子块集合做避让（读 atomicBlockField.blocks）
  atomicBlockField,
  DEFAULT_LIVE_PREVIEW_OPTIONS,
  type LivePreviewOptions,
  type LazyFeatureStates,
  type LazyLabels,
  type LazyBlockKind,
  type BlockRenderer,
  type BlockRendererMap,
  // ★ M4-c：块级主题类型（mermaid 'dark' | 'default'；经 setBlockTheme 注入）
  type BlockTheme,
  // ★ M3-e：图片点击回调类型
  type ImageOpener,
  // ★ KaTeX Batch 1 路 C：行内数学渲染器类型（经 setInlineMathRenderer 注入）
  type InlineMathRenderer,
  type InlineMathRenderers,
} from './live-preview'
// ★ M3-e：图片解析上下文（单一来源 core/image/resolve.ts；与 live-preview/options 同源）
import type { ImageContext } from '../../image/resolve'

/** buildBaseExtensions 的可选项（kernel 注入 compartment 与初始配置） */
export interface BaseExtensionOptions {
  /** 序号配置 compartment（kernel 持有，setSequenceOptions 时 reconfigure） */
  sequenceCompartment?: Compartment
  /** 缩进单位 compartment（kernel 持有，setIndent 时 reconfigure） */
  indentCompartment?: Compartment
  /** ★ M1：live preview 模式 compartment（kernel 持有，setMode 时 reconfigure） */
  livePreviewCompartment?: Compartment
  /** ★ M1：Typora 式空行 compartment（kernel 持有，setTyporaBlankLine 时 reconfigure） */
  typoraBlankLineCompartment?: Compartment
  /** ★ M1：行首序号 resolver compartment（kernel 持有，onLinePrefixSuggestion 时 reconfigure） */
  linePrefixResolverCompartment?: Compartment
  /** ★ M1：UI 注册命令的动态 keymap compartment（registerCommand 时 reconfigure） */
  commandKeymapCompartment?: Compartment
  /** 序号初始配置 */
  sequenceOptions?: SequenceOptions
  /** 初始缩进单位（空格数或 '\t'） */
  indent?: number | string
  /** ★ M1：live preview 初始配置 */
  livePreviewOptions?: LivePreviewOptions
  /** ★ M1：Typora 式空行初始配置 */
  typoraBlankLine?: TyporaBlankLineOptions
}

/**
 * 基础扩展集（★ 扩展集**单一来源**，P0-2）：
 *   markdown 语言（★ M1 加 GFM 扩展：表格/删除线识别）+ 软换行 + 序号补全 +
 *   live preview 装饰层 + Typora 空行 + oncepad Enter/Backspace + 默认键位 + 撤销/重做。
 *
 * ★ P0-1：EditorView.lineWrapping 在此启用。
 * ★ P1-6：indentWithTab + indentUnit 由 indentCompartment 驱动。
 * ★ P1-5：序号补全 keymap 置于官方 markdownKeymap 之前（★ M1-close 起由 Prec.highest 保证）。
 * ★ M1 ②：deleteHeadingMarkupBackward 置于官方 deleteMarkupBackward 之前（官方 getContext
 *   不覆盖 ATX 标题 #；★ M1-close 起同样由 Prec.highest 保证早于官方键位）。
 * ★ M1 ⑤ / 架构审查 P2：commandKeymapCompartment 以 Prec.highest 注册 —— 界面经
 *   registerCommand 注册的带按键命令，在真实按键派发下先于 oncepad 自定义链与官方键位
 *   被匹配（返回 true 截停；run 显式返回 false 才放行给后续链）。机制详见下方两处注释。
 * ★ M1-close（U4 根因）：oncepad Enter/Backspace/Tab 语义链以 Prec.highest 注册，严格早于
 *   markdown() 内建的 Prec.high(keymap.of(markdownKeymap))；机制详见下方 keymap 处注释。
 */
export function buildBaseExtensions(opts: BaseExtensionOptions = {}): Extension[] {
  const seqComp = opts.sequenceCompartment ?? new Compartment()
  const indentComp = opts.indentCompartment ?? new Compartment()
  const liveComp = opts.livePreviewCompartment ?? new Compartment()
  const typoraComp = opts.typoraBlankLineCompartment ?? new Compartment()
  const resolverComp = opts.linePrefixResolverCompartment ?? new Compartment()
  const cmdKeyComp = opts.commandKeymapCompartment ?? new Compartment()
  // ★ CM6 的 indentUnit facet 只接受**字符串**；number（N 空格）归一为重复空白字符串。
  const indentValue =
    typeof opts.indent === 'number' ? ' '.repeat(Math.max(1, opts.indent)) : (opts.indent ?? '    ')
  return [
    // ★ M1：GFM 扩展（表格 Table / 删除线 Strikethrough / TaskList / Autolink）
    markdown({ base: markdownLanguage, extensions: [GFM] }),
    EditorView.lineWrapping,
    // ★ M1 ⑤ / 架构审查 P2：UI 注册命令的动态 keymap 以 Prec.highest 注册。
    //   为什么真实按键派发下它先于自定义链与官方键位（CM6 按键分发机制，见下方自定义链注释）：
    //   keymap facet 的值按扩展 Prec 分桶（highest=0 < high=1 < default=2）升序拼接，同桶内
    //   按扩展数组顺序入队，runHandlers 顺序执行、首个返回 true 截停。本 compartment 用
    //   Prec.highest（0）且位于扩展数组前部 → 与自定义链同桶但排在自定义链之前；自定义链
    //   又是 Prec.highest → 先于 markdown() 的 Prec.high 官方键位与 default 键位。
    //   （5eb94bb 上本 compartment 为默认优先级，UI 的 Enter/Tab/Backspace 绑定会被自定义链
    //    静默截停，与契约「UI 注册命令优先」不符 —— 架构审查 P2 修复。）
    Prec.highest(cmdKeyComp.of(keymap.of([]))),
    seqComp.of(sequenceOptionsFacet.of(opts.sequenceOptions ?? DEFAULT_SEQUENCE_OPTIONS)),
    // ★ M1 ④：Typora 式空行配置（默认关，D11）
    typoraComp.of(typoraBlankLineFacet.of(opts.typoraBlankLine ?? DEFAULT_TYPORA_BLANK_LINE)),
    // ★ M1 ⑤：行首序号 resolver（初始 null = 用内建 nextListPrefix）
    resolverComp.of(linePrefixResolverFacet.of(null)),
    sequenceOptionsField,
    sequencePreviewExtension,
    indentComp.of(indentUnit.of(indentValue)),
    // ★ M1 ①：live preview 配置注入（compartment 必须在扩展集中，setMode 的 reconfigure 才生效）
    liveComp.of(livePreviewOptionsFacet.of(opts.livePreviewOptions ?? DEFAULT_LIVE_PREVIEW_OPTIONS)),
    // ★ M1 ①：live preview 装饰层（optionsField → atomicBlockField → ViewPlugin，顺序契约见 live-preview.ts）
    ...livePreviewExtension,
    // ★ M1-close（U4 根因修复）+ ★ D25（2026-12-14 用户裁决）：oncepad 自定义
    //   Enter / Shift+Enter / Backspace / Tab 语义链以 Prec.highest 注册，严格早于
    //   markdown() 内建的 Prec.high(keymap.of(markdownKeymap))。
    //
    //   为什么这样能排在官方键位之前（CM6 按键分发机制）：
    //   ① keymap facet 的值按扩展 Prec 排序后拼接成一个绑定数组（Prec 数值 highest=0 <
    //      high=1 < default=2，越小越靠前；@codemirror/state Prec 定义）；
    //   ② view 的 buildKeymap 按该数组顺序把同键命令依次 push 进同一个 run 队列；
    //   ③ runHandlers 顺序执行队列，首个返回 true 的命令截停（@codemirror/view）。
    //   markdown() 把官方 markdownKeymap 包在 Prec.high（lang-markdown dist 第 424 行），
    //   而内核自定义 keymap 原为 Prec.default → 官方 insertNewlineContinueMarkup 恒先匹配，
    //   自定义命令永远轮不到（真实 Electron 复现：`- a\n- ` 按 Enter → `- a\n\n- `）。
    //   本链提到 Prec.highest（0 < 1）后必然先于官方键位运行 —— 上一轮真实验收的教训：
    //   手工拼命令链的单测测不到键位优先级，必须真实按键派发验证（enter-shift-exit.test.ts）。
    //
    //   ★ D25 规则裁决（2026-12-14）键位调整：
    //   - Enter 链：oncepadEnter → sequenceEnterCommand → continueEmptyListItemOnEnter
    //     （空项 Enter 续下一项，与有内容项一致；序号接受仍先于空项续行判定，
    //     sequenceEnterCommand 对空项返回 false 放行）。空项不再在 Enter 上退出。
    //   - Shift-Enter：exitEmptyListItemOnShiftEnter（空项退出列表：剥标记 / 保留缩进 /
    //     不新建行；非空项返回 false，放行给 defaultKeymap 的 insertNewlineAndIndent 做项内
    //     软换行）。markdownKeymap 无 Shift-Enter 绑定；defaultKeymap 的 Enter 绑定带
    //     shift → insertNewlineAndIndent（Prec.default）。本链 Prec.highest 保证空项退出
    //     在真实按键派发下先生效。
    //   - Backspace：deleteHeadingMarkupBackward 先于官方 deleteMarkupBackward（防御性，
    //     官方 getContext 本就不覆盖 ATX 标题）。Tab：sequenceAcceptTabCommand 先于 indentWithTab。
    Prec.highest(
      keymap.of([
        { key: 'Enter', run: oncepadEnter },
        { key: 'Enter', run: sequenceEnterCommand },
        { key: 'Enter', run: continueEmptyListItemOnEnter },
        { key: 'Shift-Enter', run: exitEmptyListItemOnShiftEnter },
        { key: 'Tab', run: sequenceAcceptTabCommand },
        { key: 'Backspace', run: deleteHeadingMarkupBackward },
      ]),
    ),
    keymap.of([
      ...markdownKeymap,
      ...defaultKeymap,
      ...historyKeymap,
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
  /**
   * 已保存/打开基线文本 —— dirty() 与之比较；保存成功后由 UI 调 markSaved() 刷新。
   * ★ M2 修复（三路对抗审查 P1-1 保存竞态）：保存路径在 await saveFile(...) 返回
   *   之后才调 markSaved —— 等待期间用户继续输入时，若基线设为「此刻」内核文本，
   *   会把含未落盘新输入的文本误判为已保存 → dirty() 误为 false → 关窗/切换文档
   *   不弹「未保存」→ 静默丢数据。故 markSaved 支持传入「发起保存时捕获、实际落盘
   *   的文本」；不传参时基线=当前文本（与旧行为完全一致）。
   */
  private baseline = ''
  private mode: 'source' | 'live' = 'source'
  private commands = new Map<string, CommandEntry>()
  private prefixCallbacks: Array<(line: string) => Prefix | null> = []
  private extensions: EditorExtension[] = []
  private disposed = false

  // --- compartments（设置切换立即生效，P1-6 / P1-12 / ★ M1） ---
  private seqCompartment = new Compartment()
  private indentCompartment = new Compartment()
  private uiCompartment = new Compartment()
  private placeholderCompartment = new Compartment()
  private livePreviewCompartment = new Compartment()
  private typoraBlankLineCompartment = new Compartment()
  private linePrefixResolverCompartment = new Compartment()
  private commandKeymapCompartment = new Compartment()
  private seqOptions: SequenceOptions = { ...DEFAULT_SEQUENCE_OPTIONS }
  private indentType: 'space' | 'tab' = 'space'
  private indentSize = 4
  private placeholderText = ''
  private uiExtensions: Extension[] = []
  private highlightTimer: ReturnType<typeof setTimeout> | null = null
  // ★ M1：live preview / Typora 空行配置镜像
  private livePreviewOptions: LivePreviewOptions = { ...DEFAULT_LIVE_PREVIEW_OPTIONS }
  private typoraBlankLine: TyporaBlankLineOptions = { ...DEFAULT_TYPORA_BLANK_LINE }
  // ★ M2-b：懒加载能力状态 / UI 文案 / 块渲染器镜像（经 livePreviewCompartment 注入）
  private lazyFeatureStates: LazyFeatureStates | undefined
  private lazyLabels: LazyLabels | undefined
  private blockRenderers: BlockRendererMap = {}
  // ★ M4-c：块级主题镜像（UI 层经 setBlockTheme 注入；mermaid 渲染器经 ctx.theme 消费）
  private blockTheme: BlockTheme | undefined
  // ★ M3-e：图片解析上下文 / 点击回调镜像（经 livePreviewCompartment 注入）
  private imageContext: ImageContext | undefined
  private imageOpener: ImageOpener | undefined
  // ★ KaTeX Batch 1 路 C：行内数学渲染器 / 数量门禁超限标志镜像（经 livePreviewCompartment 注入）
  private inlineMathRenderers: InlineMathRenderers | undefined
  private mathBudgetExceeded: boolean | undefined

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
        livePreviewCompartment: this.livePreviewCompartment,
        typoraBlankLineCompartment: this.typoraBlankLineCompartment,
        linePrefixResolverCompartment: this.linePrefixResolverCompartment,
        commandKeymapCompartment: this.commandKeymapCompartment,
        livePreviewOptions: this.livePreviewOptions,
        typoraBlankLine: this.typoraBlankLine,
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

  setSequenceOptions(opts: SequenceOptions): void {
    this.seqOptions = { ...opts }
    this.applyTr({
      effects: this.seqCompartment.reconfigure(sequenceOptionsFacet.of(this.seqOptions)),
    })
  }

  getSequenceOptions(): SequenceOptions {
    return { ...this.seqOptions }
  }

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

  setPlaceholder(text: string): void {
    this.placeholderText = text
    this.applyTr({
      effects: this.placeholderCompartment.reconfigure(cmPlaceholder(text)),
    })
  }

  // -------------------------------------------------------------------------
  // ★ M1 ④：Typora 式空行（默认关，D11 / §5.2）
  // -------------------------------------------------------------------------

  /** 普通段落 Enter 是否插空行（\n\n = 真·新段落）；默认关（v1 习惯：插单个 \n） */
  setTyporaBlankLine(enabled: boolean): void {
    this.typoraBlankLine = { enabled }
    this.applyTr({
      effects: this.typoraBlankLineCompartment.reconfigure(
        typoraBlankLineFacet.of(this.typoraBlankLine),
      ),
    })
  }

  getTyporaBlankLine(): boolean {
    return this.typoraBlankLine.enabled
  }

  // -------------------------------------------------------------------------
  // IEditorKernel 实现
  // -------------------------------------------------------------------------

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
    // ★ K15 修复（L2 r2 K15 UNVERIFIED 根因，M1 ⑤ 既有命令链路缺陷）：open() 用
    //   buildExtensions() 重建整套扩展集，而 commandKeymapCompartment /
    //   linePrefixResolverCompartment 的初值在 buildBaseExtensions 里硬编码（空 keymap /
    //   null）——open() 之前 registerCommand / onLinePrefixSuggestion 写入 compartment 的
    //   动态 keymap / resolver 被重置，且 open() 后无路径重新同步（syncCommandKeymap /
    //   syncPrefixResolver 仅在 registerCommand / dispose / onLinePrefixSuggestion 自身
    //   调用时触发）。后果：App 打开 / 切换文件（documentId 变化 → kernel.open）后，
    //   Ctrl+/（oncepad.toggleLiveSource）等 UI 命令键位失效，而行内 Ctrl+A 属
    //   defaultKeymap（buildExtensions 静态包含）不受影响 —— 与 L2「Ctrl+A 有效、
    //   Ctrl+/ 三种注入均不触发」证据吻合。重建后重新同步两个镜像恢复动态状态。
    this.syncCommandKeymap()
    this.syncPrefixResolver()
  }

  getText(): string {
    return this.state.doc.toString()
  }

  applyPatch(patches: Array<{ from: number; to: number; text: string }>): void {
    if (patches.length === 0) return
    const changes = patches
      .map((p) => ({ from: p.from, to: p.to, insert: p.text }))
      .sort((a, b) => a.from - b.from)
    this.applyTr({ changes })
  }

  dirty(): boolean {
    return this.getText() !== this.baseline
  }

  /**
   * 刷新保存基线（dirty 归 false）。
   * @param savedText 实际落盘的文本（发起保存时捕获）。传入时基线 = 传参值 ——
   *   消除「await saveFile 期间用户继续输入 → 基线被设成含未落盘输入的文本」的
   *   竞态（P1-1）；不传时基线 = 当前文本（旧行为，既有调用与测试不受影响）。
   *   用 ?? 而非 ||：空串是合法落盘文本（保存空文件后基线应为空），不回退。
   */
  markSaved(savedText?: string): void {
    this.baseline = savedText ?? this.getText()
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

  /**
   * ★ M1 ⑤ / 架构审查 P2：注册命令。有 binding 的命令经 commandKeymapCompartment 自动
   * 装入动态 keymap —— 该 compartment 以 Prec.highest 注册且位于扩展数组前部，真实按键
   * 派发下先于 oncepad 自定义链与官方键位被匹配。截停语义：run 缺省（返回 void）或返回
   * true 即截停本次按键；run 显式返回 false 则放行，交后续自定义链 / 官方键位继续派发。
   * UI 经契约注册命令并即时可按键，消除契约空化。
   */
  registerCommand(id: string, run: () => void, binding?: KeyBinding): Disposable {
    this.commands.set(id, { run, binding })
    this.syncCommandKeymap()
    return {
      dispose: () => {
        this.commands.delete(id)
        this.syncCommandKeymap()
      },
    }
  }

  getCommand(id: string): CommandEntry | undefined {
    return this.commands.get(id)
  }

  /**
   * 把已注册命令（有 binding 者）同步进动态 keymap compartment。
   * ★ 架构审查 P2：截停语义与契约一致 —— CM6 handler 返回 true 截停、false 放行；
   * 契约 run 类型为 () => void，故仅当 run **显式返回 false** 时放行（返回 undefined/true
   * 均截停）。向后兼容：既有返回 void 的 UI 命令（如 Ctrl+/ 切换）行为不变。
   */
  private syncCommandKeymap(): void {
    const cmBindings = []
    for (const entry of this.commands.values()) {
      if (!entry.binding) continue
      const b = entry.binding
      const run = entry.run
      cmBindings.push({
        key: b.key,
        preventDefault: b.preventDefault,
        stopPropagation: b.stopPropagation,
        precondition: b.precondition,
        run: () => {
          const result: unknown = run()
          return result !== false
        },
      })
    }
    this.applyTr({ effects: this.commandKeymapCompartment.reconfigure(keymap.of(cmBindings)) })
  }

  /**
   * ★ M1 ⑤：行首序号建议回调（契约 onLinePrefixSuggestion）。
   * 回调链经 linePrefixResolverFacet 注入 SequencePreviewPlugin —— 幽灵计算优先用
   * UI 注册的回调，无回调时回退内建 nextListPrefix（向后兼容）。
   */
  onLinePrefixSuggestion(cb: (line: string) => Prefix | null): Disposable {
    this.prefixCallbacks.push(cb)
    this.syncPrefixResolver()
    return {
      dispose: () => {
        const i = this.prefixCallbacks.indexOf(cb)
        if (i >= 0) this.prefixCallbacks.splice(i, 1)
        this.syncPrefixResolver()
      },
    }
  }

  private syncPrefixResolver(): void {
    const resolver: LinePrefixResolver | null =
      this.prefixCallbacks.length > 0 ? this.buildResolver() : null
    this.applyTr({
      effects: this.linePrefixResolverCompartment.reconfigure(linePrefixResolverFacet.of(resolver)),
    })
  }

  private buildResolver(): LinePrefixResolver {
    return (lineText: string): string | null => {
      for (const cb of this.prefixCallbacks) {
        const p = cb(lineText)
        if (p) return p.prefix
      }
      return null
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
   */
  focusLine(line: number, opts?: { viewportFrac?: number; highlightMs?: number }): void {
    if (!this._view) return
    const view = this._view
    const total = view.state.doc.lines
    const lineNo = Math.max(1, Math.min(line + 1, total))
    // ★ D2 修复：程序性定位避让原子块。focusLine 承载模式切换（preview→code 恢复阅读
    //   位置）与大纲跳转，是程序性导航而非用户编辑意图。目标行落入原子块（mermaid/表格/
    //   数学）内时，U5 cursor reveal 会把渲染 widget 换成源码显示 —— L2 复跑 D2 即模式
    //   切换后首块 mermaid 渲染图因此消失。故此处把光标避让到块外，使块保持渲染；用户
    //   主动点进块内走 CM6 原生 selection，reveal 编辑语义不受影响（回归见
    //   live-preview/atomic-blocks.focus-line.test.ts）。
    const pos = this.resolveFocusPosAvoidAtomic(view, view.state.doc.line(lineNo).from)
    const frac = opts?.viewportFrac
    view.dispatch({
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: frac === undefined ? 'nearest' : 'center' }),
    })
    if (frac !== undefined) {
      requestAnimationFrame(() => {
        if (this._view !== view) return
        const scrollDOM = view.scrollDOM
        const coords = view.coordsAtPos(pos)
        if (!coords) return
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

  /**
   * ★ D2：程序性光标定位避让原子块（focusLine 专用私有 helper）。
   *
   * focusLine 是模式切换（preview→code 恢复阅读位置）与大纲跳转的程序性导航入口，不
   * 代表用户要编辑某个原子块。目标位置落在原子块（mermaid/表格/数学，atomicBlockField
   * .blocks）范围内时，U5 的 cursor reveal 会把该块从渲染 widget 换成源码显示 —— 模式
   * 切换后 mermaid 渲染图因此「消失」（L2 复跑 D2，P1）。故目标落入块内时把光标移到
   * 块外：取块尾所在行的下一行行首；连续块逐块跳过；块延伸至文档尾（无下一行）时退回
   * 块首前一位。用户主动点进块内走 CM6 原生 selection（不经本方法），U5 的 reveal 编辑
   * 语义保留。目标本就不在任何块内时原样返回（大纲跳转标题行等主路径行为不变）。
   */
  private resolveFocusPosAvoidAtomic(view: EditorView, pos: number): number {
    const blocks = view.state.field(atomicBlockField).blocks
    if (blocks.length === 0) return pos
    const doc = view.state.doc
    let cur = pos
    // 连续块保护：至多跳 blocks.length 次（每轮至多消化一个块）
    for (let guard = 0; guard < blocks.length; guard++) {
      const block = blocks.find((b) => cur >= b.from && cur <= b.to)
      if (!block) return cur
      const toLineNo = doc.lineAt(Math.min(block.to, doc.length)).number
      if (toLineNo < doc.lines) {
        cur = doc.line(toLineNo + 1).from
        continue
      }
      // 块延伸至文档尾：无法后移，退回块首前一位（若仍落他块内由下轮循环继续处理）
      if (block.from > 0) {
        cur = block.from - 1
        continue
      }
      return cur // 块自文档首且无后续行：无处可避，接受 reveal（极端兜底）
    }
    return cur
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

  /**
   * ★ M1 ①/⑤：编辑模式切换（§4.3 decoration, never transformation）。
   * live=装饰渲染（所见即所得）；source=纯源码。经 livePreviewCompartment reconfigure，
   * 无需增删扩展、不污染 undo 栈。M0b 的抛错已按设计书 §24.4 前置 1 解除。
   */
  setMode(mode: 'source' | 'live'): void {
    this.mode = mode
    this.livePreviewOptions = { ...this.livePreviewOptions, mode }
    this.commitLivePreviewOptions()
  }

  /**
   * ★ M2-b：把 live preview 选项镜像（含懒加载字段）经 compartment 注入。
   * setMode / setLazyFeatureStates / setLazyLabels / registerBlockRenderer 共用 ——
   * reconfigure 即生效，无需增删扩展、不污染 undo 栈（与 setMode 同模式）。
   */
  private commitLivePreviewOptions(): void {
    this.applyTr({
      effects: this.livePreviewCompartment.reconfigure(
        livePreviewOptionsFacet.of(this.livePreviewOptions),
      ),
    })
  }

  getMode(): 'source' | 'live' {
    return this.mode
  }

  // -------------------------------------------------------------------------
  // ★ M2-b：静默懒加载能力注入（设计书 §7.1；能力状态与文案经选项进 core，
  //   core 不 import hooks / ui / i18n）
  // -------------------------------------------------------------------------

  /**
   * 注入懒加载能力状态快照（mermaid / katex / image）。UI 层（App.tsx）从
   * useFeatureLazyLoad 的 states 投影调用；存快照副本防外部变更串扰。
   * 状态变化只重建原子块装饰，不重新扫描全文档（atomic-blocks.rebuildForOptions）。
   */
  setLazyFeatureStates(states: LazyFeatureStates): void {
    // ★ M2 修复（C1）：kernel 已 dispose → 静默忽略（避免 applyTr → get state()
    //   复活幽灵 EditorState）。
    if (this.disposed) return
    this.lazyFeatureStates = {
      mermaid: { ...states.mermaid },
      katex: { ...states.katex },
      image: { ...states.image },
    }
    this.livePreviewOptions = { ...this.livePreviewOptions, lazyFeatures: this.lazyFeatureStates }
    this.commitLivePreviewOptions()
  }

  /**
   * 注入懒加载 UI 文案（UI 层 i18n t() 生成后传入；core 不放任何文案字符串）。
   * loading：加载态一行灰字；failed：失败原因前缀（与状态机 reason 组合显示）。
   */
  setLazyLabels(labels: LazyLabels): void {
    // ★ M2 修复（C1）：kernel 已 dispose → 静默忽略（避免 applyTr → get state()
    //   复活幽灵 EditorState）。
    if (this.disposed) return
    this.lazyLabels = { ...labels }
    this.livePreviewOptions = { ...this.livePreviewOptions, lazyLabels: this.lazyLabels }
    this.commitLivePreviewOptions()
  }

  /**
   * ★ M4-c：注入块级主题（'dark' | 'default'；UI 层经 core/theme/schemes.ts 的
   * mermaidThemeFor(配色方案) 计算后传入；core 不出现配色方案 id / 文案）。
   * 与 setLazyLabels 同型：disposed 守卫 + 存快照 + 经 livePreviewCompartment
   * reconfigure 触发原子块装饰重建（rebuildForOptions，不重新扫描全文档）→
   * RenderedBlockWidget.eq 判不等 → 渲染器收到新 ctx.theme。
   */
  setBlockTheme(theme: BlockTheme): void {
    // ★ C1 同口径：kernel 已 dispose → 静默忽略（避免 applyTr → get state()
    //   复活幽灵 EditorState）。
    if (this.disposed) return
    this.blockTheme = theme
    this.livePreviewOptions = { ...this.livePreviewOptions, blockTheme: this.blockTheme }
    this.commitLivePreviewOptions()
  }

  /**
   * 块渲染器注册位 —— render 同步返回 HTMLElement（M2 无真实渲染器，注册位先行；
   * M4 mermaid / M7 katex 落地后由 UI 注入）。重复注册同 kind 覆盖；
   * 返回 Disposable 撤销注册（撤销后该 kind 即使 ready 也回中性源码占位）。
   */
  registerBlockRenderer(kind: LazyBlockKind, render: BlockRenderer): Disposable {
    // ★ M2 修复（C1）：kernel 已 dispose → 静默忽略（返回 no-op 句柄，调用方
    //   dispose 亦安全）。否则 commitLivePreviewOptions → applyTr → get state()
    //   会把 _state 从 null 复活成幽灵 EditorState，破坏 disposed 语义。
    if (this.disposed) return { dispose: () => {} }
    this.blockRenderers = { ...this.blockRenderers, [kind]: render }
    this.livePreviewOptions = { ...this.livePreviewOptions, lazyRenderers: this.blockRenderers }
    this.commitLivePreviewOptions()
    return {
      dispose: () => {
        // ★ M2 修复（C1 句柄对称）：仅当「当前注册者仍是自己」才撤销。重复注册
        //   同 kind 时，旧句柄的 dispose 不得误删新注册者（校验引用同一性）。
        if (this.disposed) return
        if (this.blockRenderers[kind] !== render) return
        const next = { ...this.blockRenderers }
        delete next[kind]
        this.blockRenderers = next
        this.livePreviewOptions = { ...this.livePreviewOptions, lazyRenderers: this.blockRenderers }
        this.commitLivePreviewOptions()
      },
    }
  }

  // -------------------------------------------------------------------------
  // ★ M3-e：live 模式内联图片注入（设计书 §9.1；解析上下文与点击回调经选项进
  //   core，core 不 import ui / lightbox）
  // -------------------------------------------------------------------------

  /**
   * 注入图片解析上下文（UI 层 App.tsx 从 fileInfo / currentNoteId 投影调用，
   * 与 renderMarkdown 的 imageContext 同源同引用）。存快照副本防外部变更串扰
   * （与 setLazyFeatureStates 同模式）。
   * 上下文变化只重建图片装饰（imageBlockField.rebuildForOptions），不重新扫描全文档。
   */
  setImageContext(ctx: ImageContext): void {
    // ★ C1 同口径：kernel 已 dispose → 静默忽略（避免 applyTr → get state()
    //   复活幽灵 EditorState）。
    if (this.disposed) return
    this.imageContext = { ...ctx }
    this.livePreviewOptions = { ...this.livePreviewOptions, imageContext: this.imageContext }
    this.commitLivePreviewOptions()
  }

  /**
   * 注入图片点击回调（UI 层 App.tsx 接线 lightbox：仅 image 能力 ready 时打开）。
   * 函数引用直接存（不复制）；回调变化只重建图片装饰，不重新扫描全文档。
   */
  setImageOpener(opener: ImageOpener): void {
    // ★ C1 同口径：kernel 已 dispose → 静默忽略。
    if (this.disposed) return
    this.imageOpener = opener
    this.livePreviewOptions = { ...this.livePreviewOptions, imageOpener: this.imageOpener }
    this.commitLivePreviewOptions()
  }

  // -------------------------------------------------------------------------
  // ★ KaTeX Batch 1 路 C：行内数学注入（方案 §3.3.B；行内层 inline-math-deco
  //   消费 —— core 不 import katex / lib/katex*，渲染器由 UI 层注入）
  // -------------------------------------------------------------------------

  /**
   * ★ 方案 §1.4.1（安全 P1）：注入单文档公式数量门禁超限标志。与 setBlockTheme
   * 同型：disposed 守卫 + 存快照 + 经 livePreviewCompartment reconfigure →
   * 行内层（inline-math-deco）与原子块 math 分支读取（true → 全部字面/源码占位，
   * all-or-nothing，不渲前 N 个）。UI 层（App）以 countMathTokens(text) >
   * MAX_MATH_TOKENS 计算后注入（与预览 renderMarkdown 同一函数/常量）。
   */
  setMathBudgetExceeded(flag: boolean): void {
    // ★ C1 同口径：kernel 已 dispose → 静默忽略（避免 applyTr → get state()
    //   复活幽灵 EditorState）。
    if (this.disposed) return
    this.mathBudgetExceeded = flag
    this.livePreviewOptions = { ...this.livePreviewOptions, mathBudgetExceeded: this.mathBudgetExceeded }
    this.commitLivePreviewOptions()
  }

  /**
   * ★ 行内数学渲染器注册位 —— render 同步返回 HTMLElement（真实实现 =
   * lib/katex-renderer.ts 的 renderInline；UI 层 katex ready 后注入）。与
   * registerBlockRenderer 同型：重复注册覆盖；返回 Disposable 撤销注册（撤销后
   * 行内数学回源码字面）；句柄 dispose 校验「当前注册者仍是自己」才撤销
   * （C1 句柄对称，避免旧句柄误删新注册者）。
   */
  setInlineMathRenderer(render: InlineMathRenderer): Disposable {
    // ★ C1 同口径：kernel 已 dispose → 静默忽略（返回 no-op 句柄）。
    if (this.disposed) return { dispose: () => {} }
    this.inlineMathRenderers = { ...this.inlineMathRenderers, math: render }
    this.livePreviewOptions = { ...this.livePreviewOptions, inlineMathRenderers: this.inlineMathRenderers }
    this.commitLivePreviewOptions()
    return {
      dispose: () => {
        // ★ C1 句柄对称：仅当「当前注册者仍是自己」才撤销（重复注册时旧句柄
        //   的 dispose 不得误删新注册者）。
        if (this.disposed) return
        if (this.inlineMathRenderers?.math !== render) return
        this.inlineMathRenderers = undefined
        this.livePreviewOptions = { ...this.livePreviewOptions, inlineMathRenderers: this.inlineMathRenderers }
        this.commitLivePreviewOptions()
      },
    }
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

  getExtensions(): readonly EditorExtension[] {
    return this.extensions
  }

  /** 特性探测（§7 懒加载接缝）。实现委托 core/feature/detect.ts（§7.1 指定落点）。 */
  detectFeatures(): FeatureSet {
    return detectFeaturesFromText(this.getText())
  }

  dispose(): void {
    this.clearFocusHighlight()
    this.commands.clear()
    this.prefixCallbacks = []
    this.extensions = []
    this.uiExtensions = []
    // ★ M2-b：懒加载注入位清理
    this.blockRenderers = {}
    this.lazyFeatureStates = undefined
    this.lazyLabels = undefined
    // ★ M4-c：块级主题注入位清理
    this.blockTheme = undefined
    // ★ M3-e：图片注入位清理
    this.imageContext = undefined
    this.imageOpener = undefined
    // ★ KaTeX Batch 1 路 C：行内数学渲染器 / 数量门禁注入位清理
    this.inlineMathRenderers = undefined
    this.mathBudgetExceeded = undefined
    this._view = null
    this._state = null
    this.disposed = true
  }
}

/** 工厂函数（与契约对齐的创建入口） */
export function createCM6Kernel(initialText = ''): CM6EditorKernel {
  return new CM6EditorKernel(initialText)
}
