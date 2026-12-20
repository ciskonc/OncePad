// ============================================================================
// ui 层 · CodeMirrorEditor.tsx —— CM6 EditorView 的 React 包装（设计书 §4 / §16 M0b）
//
// ★ 对抗审查 P0-2 修复（编辑内核"双皮"）：初版 UI 自建 EditorState/EditorView
//   并自配第二套扩展集，内核 CM6EditorKernel 从未被实例化（attachView 零调用）。
//   现本组件**持有 CM6EditorKernel 实例**，一切编辑操作经契约方法驱动
//   （getText/open/focusLine/getOutline/setSequenceOptions/setIndent/setPlaceholder/
//   registerUIExtension），扩展集单一来源 = kernel 的 buildBaseExtensions()；
//   UI 特有项（lineNumbers / 搜索高亮 / updateListener / 占位符）经
//   kernel.registerUIExtension 注册点接入，**不再在 UI 另配 keymap**。
//
// 其它修复落点：
//   - P0-1 软换行：lineWrapping 在 kernel.buildBaseExtensions 启用；
//   - P1-5 序号补全幽灵预览 + 空项退出：core/kernel/cm6/sequence-cm6.ts；
//   - P1-6 indentType/indentSize：kernel.setIndent（indentUnit Compartment）；
//   - P1-10 跨文件撤销隔离：documentId 变化 → kernel.open（重建 state 清 history）；
//   - P1-12 设置开关动态生效：placeholder/序号/缩进均走 Compartment reconfigure。
//
// 受控同步（CM6 非受控 ↔ React text prop）：
//   - 用户编辑 → updateListener.docChanged → onChange（React setText）；
//   - documentId 变化（打开/切换文件）→ kernel.open（整体重建，history 隔离）；
//     例外：草稿身份升级（draft:N → 真实 id，内容与元数据未变）不重建，保留光标与撤销栈；
//   - 同文档 text 外部变化 → dispatch 整体替换（保留 undo 栈）。
//   lastEmittedRef 防止回环。
// ============================================================================

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react'
import {
  EditorState,
  StateEffect,
  StateField,
  RangeSetBuilder,
  Compartment,
  type TransactionSpec,
  type Extension,
} from '@codemirror/state'
import {
  EditorView,
  lineNumbers,
  drawSelection,
  highlightActiveLine,
  Decoration,
  type DecorationSet,
} from '@codemirror/view'
import { createCM6Kernel, type CM6EditorKernel } from '../core/kernel/cm6/kernel'
// ★ M1：视觉行号 gutter（§24.4 前置 3）
import { visualLineNumbersGutter } from '../core/kernel/cm6/visual-line-numbers'
// ★ M2-b：懒加载能力状态 / 文案类型（core 自定义；App 经 props 注入 → kernel.setLazy*）
// ★ M3-e：图片解析上下文 / 点击回调类型（App 经 props 注入 → kernel.setImage*）
// ★ M4-c：块级主题类型（App 经 props 注入 → kernel.setBlockTheme）
import type {
  LazyFeatureStates,
  LazyLabels,
  ImageOpener,
  ImageContext,
  BlockTheme,
} from '../core/kernel/cm6/live-preview'
// ★ M4：mermaid 渲染器文案 / 实例类型 —— **type-only 引用**（编译后删除，不把
//   lib/mermaid-renderer 拉进入口静态链；运行时渲染器经下方 effect 内
//   `await import('../lib/mermaid-renderer')` 动态加载，命中 LAZY_LOADERS.mermaid
//   已预取的 chunk）。日志回调为纯函数模块（极小，静态引用安全）。
import type { MermaidRendererLabels, MermaidRenderer, MermaidLike } from '../lib/mermaid-renderer'
// ★ KaTeX Batch 1：KaTeX 渲染器文案 / 实例类型 —— **type-only 引用**（编译后删除，不把
//   lib/katex-renderer 拉进入口静态链；运行时渲染器经下方 effect 内
//   `await import('../lib/katex-renderer')` + `import('katex')` 动态加载，命中
//   LAZY_LOADERS.katex 已预取的 chunk）。
import type { KatexRendererLabels, KatexRenderer, KatexLike } from '../lib/katex-renderer'
import { writeRendererErrorLog } from '../lib/lazy-load-convergence'
// ★ M1 ⑤：行首序号建议（契约 onLinePrefixSuggestion 承载 core/feature/sequence 9 模式）
import { parseListPrefix, nextListPrefix } from '../core/feature/sequence'
import type { FileMeta } from '../core/kernel/ports/fs'
import type {
  OutlineItem,
  FeatureSet,
  Prefix,
  SearchOptions,
  SearchSession,
  KeyBinding,
  Disposable,
} from '../core/kernel/contracts'
// ★ M3-c：图片文件判定助手（drop 拦截用；纯逻辑，见 lib/image-insert）
import { isImageFileLike } from '../lib/image-insert'

// ---------------------------------------------------------------------------
// 草稿文档标识（★ M1 对抗审查 P1 修复）
//
// documentId 的语义是「变化 = 用户切换了文档」。但「未持久化草稿」在首次自动保存
// 后会从草稿会话 id 变成真实笔记 id —— 内容没变，变的只是存储身份。为让组件能区分
// 这两种变化，约定草稿会话 id 统一带 draft: 前缀；每次「新建」都取一个新鲜值，保证
// 连续两次新建之间 documentId 一定不同（否则不会重建，撤销栈会把上一篇草稿带进来）。
// ---------------------------------------------------------------------------

/** 草稿会话 id 前缀（App 侧一律用 createDraftDocumentId() 生成，不要手写字面量） */
export const DRAFT_DOCUMENT_ID_PREFIX = 'draft:'

let draftDocumentSeq = 0

/** 生成一个新的草稿会话 id（应用会话内唯一即可） */
export function createDraftDocumentId(): string {
  draftDocumentSeq += 1
  return `${DRAFT_DOCUMENT_ID_PREFIX}${draftDocumentSeq}`
}

// ---------------------------------------------------------------------------
// EditorHandle：命令式接口（承接 App.tsx / useSearchReplace 对编辑器的操作）
// ---------------------------------------------------------------------------

export interface EditorSelectionRange {
  from: number
  to: number
}

export interface EditorHandle {
  focus(): void
  isFocused(): boolean
  getText(): string
  /** 整体替换文本（单个事务，可撤销）；selection 可选，替换后设置选区 */
  setText(text: string, selection?: { anchor: number; head?: number }): void
  getSelection(): EditorSelectionRange
  setSelection(anchor: number, head?: number): void
  replaceRange(from: number, to: number, text: string): void
  /** 光标所在行号（0-based） */
  getCursorLine(): number
  /** 滚动到某行（0-based），置于视口上 1/3 处（对齐 v1 jumpToLine 行为） */
  scrollToLine(line: number): void
  /** ★ P1-9：聚焦某行（viewportFrac=视口比例位置，highlightMs=高亮时长） */
  focusLine(line: number, opts?: { viewportFrac?: number; highlightMs?: number }): void
  /** ★ P0-2：大纲（Lezer tree extractOutline，经内核契约） */
  getOutline(): OutlineItem[]
  getScrollTop(): number
  setScrollTop(top: number): void
  getLineHeight(): number
  getClientHeight(): number
  /** ★ P1-8：CM6 scroller DOM（getComputedStyle 实测 padding 用） */
  getScrollDom(): HTMLElement | null
  /** EditorView 根 DOM（焦点判断 / 事件委托用） */
  getDom(): HTMLElement | null
  /** 底层 CM6 state（高级操作 / 搜索） */
  getState(): EditorState
  dispatch(spec: TransactionSpec): void
  // ★ M1 ⑤：契约方法暴露（UI 经契约驱动，消除契约空化）
  /** 内核 dirty 状态（与保存基线比较） */
  dirty(): boolean
  /**
   * 保存成功后刷新基线（dirty 归 false）。
   * ★ M2 修复（P1-1 保存竞态）：传入「发起保存时捕获、实际落盘的文本」可消除
   *   「await saveFile 期间用户继续输入 → 基线误设为含未落盘输入的文本」的竞态；
   *   不传参时基线=当前文本（旧行为）。透传给 kernel.markSaved。
   */
  markSaved(savedText?: string): void
  /** 经内核契约创建搜索会话 */
  search(q: string, o: SearchOptions): SearchSession
  /** 经内核契约批量应用补丁（单事务） */
  applyPatch(patches: Array<{ from: number; to: number; text: string }>): void
  /** 切换编辑模式（live=装饰渲染 / source=纯源码，§4.3） */
  setMode(mode: 'source' | 'live'): void
  /** 特性探测（§7 静默懒加载接缝） */
  detectFeatures(): FeatureSet
  /**
   * ★ M1 ⑤：经内核契约注册命令。带 binding 者装入内核动态 keymap（commandKeymapCompartment），
   * 在真实按键派发下先于自定义链与官方键位匹配（run 显式返回 false 才放行给后续链）。
   */
  registerCommand(id: string, run: () => void, binding?: KeyBinding): Disposable
}

// ---------------------------------------------------------------------------
// 搜索高亮 Decoration（替代 v1 手写 overlay + mark.js）
// ---------------------------------------------------------------------------

const setSearchMatches = StateEffect.define<{ matches: EditorSelectionRange[]; current: number }>()

const searchDecorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(setSearchMatches)) {
        const builder = new RangeSetBuilder<Decoration>()
        const { matches, current } = e.value
        // 按 from 升序添加（RangeSetBuilder 要求有序）
        const sorted = [...matches].sort((a, b) => a.from - b.from)
        for (let i = 0; i < sorted.length; i++) {
          const m = sorted[i]
          builder.add(m.from, m.to, Decoration.mark({ class: i === current ? 'cm-search-current' : 'cm-search-match' }))
        }
        deco = builder.finish()
      }
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

/** 默认 FileMeta（笔记模式无文件元数据时的兜底） */
const DEFAULT_FILE_META: FileMeta = { encoding: 'utf-8', eol: 'lf', bom: false }

// ---------------------------------------------------------------------------
// ★ M4：块布局重测事件接线（方案 §2.3 M4-b 布局重测 / 技术席 P2-4）
//
// mermaid 渲染器（lib/mermaid-renderer.ts）在 SVG 写入 / 降级替换完成后于容器
// 派发 `oncepad:block-layout-changed`（bubbles:true）。CM6 的 widget 高度在异步
// 填充前后会变化，编辑器须重测行高（view.requestMeasure），否则后续块与 SVG 块
// 重叠 / 留白。事件名与 lib/mermaid-renderer.ts 的 LAYOUT_EVENT 冻结一致（路 D
// 契约）；本常量供编辑器侧监听与单测断言。
// ---------------------------------------------------------------------------

/** 块布局变化事件名（冻结；与 lib/mermaid-renderer.ts 的派发事件一致） */
export const BLOCK_LAYOUT_EVENT = 'oncepad:block-layout-changed'

/**
 * 在编辑器容器上监听块布局变化事件 → view.requestMeasure()。
 * 返回解绑函数（组件卸载 cleanup 调用）。
 *
 * 入参为结构化最小子集（dom + requestMeasure），便于单测以 mock view 验证
 * 「事件派发 → requestMeasure 被调」。真实 EditorView 结构兼容此签名。
 */
export function attachBlockLayoutMeasure(view: {
  dom: HTMLElement
  requestMeasure(): void
}): () => void {
  const onLayoutChanged = (): void => {
    view.requestMeasure()
  }
  view.dom.addEventListener(BLOCK_LAYOUT_EVENT, onLayoutChanged)
  return () => view.dom.removeEventListener(BLOCK_LAYOUT_EVENT, onLayoutChanged)
}

/**
 * ★ M1 ③：行号扩展构建（§24.4 前置 3）。
 * show=false → 无行号；mode=visual → 视觉行号 gutter（软换行展开计数）；
 * mode=logical（默认）→ CM6 原生 lineNumbers()（逻辑行号）。二者互斥（避免双 gutter）。
 */
function buildLineNumbersExt(show: boolean, mode: 'logical' | 'visual' | undefined): Extension[] {
  if (!show) return []
  return mode === 'visual' ? [visualLineNumbersGutter()] : [lineNumbers()]
}

// ---------------------------------------------------------------------------
// 组件 props
// ---------------------------------------------------------------------------

export interface CodeMirrorEditorProps {
  text: string
  onChange: (text: string) => void
  /** code 模式才渲染/可交互；preview 模式隐藏 */
  visible: boolean
  /** ★ P1-10：文档标识（文件路径 / 笔记 id）。变化 → kernel.open 重建 state，
   *   history 随之清空，杜绝跨文件撤销污染。 */
  documentId: string
  /** ★ P1-10：保真元数据（kernel.open 需要；笔记模式为 null） */
  fileMeta?: FileMeta | null
  indentType: 'space' | 'tab'
  indentSize: number
  showLineNumbers: boolean
  placeholder?: string
  /** 光标行变化回调（0-based） */
  onCursorLine?: (line: number) => void
  onScroll?: () => void
  /** 序号补全开关 + 接受方式（P1-5：经 kernel.setSequenceOptions 动态生效） */
  enableSequenceSuggestion?: boolean
  seqAcceptOnEnter?: boolean
  /** Tab 接受序号建议（设置面板开关）；缺省视为 false */
  seqAcceptOnTab?: boolean
  /** 搜索高亮匹配（CM6 Decoration） */
  searchMatches?: EditorSelectionRange[]
  searchCurrentIndex?: number
  /** 编辑区字体/行高等 CSS 变量由 App.css 的 .cm-editor 承接 */
  onFocusChange?: (focused: boolean) => void
  /** ★ M1 ③：行号模式（logical=逻辑行号 / visual=视觉行号，软换行展开计数，§24.4 前置 3） */
  lineNumberMode?: 'logical' | 'visual'
  /** ★ M1 ①：live preview 开关（true=装饰渲染所见即所得 / false=纯源码，§4.3） */
  livePreview?: boolean
  /** ★ M1 ④：Typora 式空行（普通段落 Enter 插空行；默认关，D11 / §5.2） */
  typoraBlankLine?: boolean
  /** ★ M1 ⑤：切换 live/source（Ctrl+/ 命令回调；状态由 App 持有） */
  onToggleLivePreview?: () => void
  /** ★ M1 ⑥：特性探测回调（静默懒加载入口，§7.1；防抖后触发） */
  onFeaturesDetected?: (features: FeatureSet) => void
  /**
   * ★ M2-b：懒加载能力状态快照（App 从 useFeatureLazyLoad 的 states 注入）。
   * 变化经 kernel.setLazyFeatureStates 进编辑内核 → 原子块三态显示（§7.1）；
   * 状态变化只重建原子块装饰，不重新扫描全文档。
   */
  lazyFeatureStates?: LazyFeatureStates
  /** ★ M2-b：懒加载 UI 文案（App 用 i18n t() 生成后注入；core 不含文案字符串） */
  lazyLabels?: LazyLabels
  /** ★ M3-c：纯图片粘贴回调（剪贴板有 image/* 文件项且无纯文本时触发；App 落盘并插入引用） */
  onImagePaste?: (file: File) => void
  /** ★ M3-c：拖入图片文件回调（dataTransfer.files 含图片文件时触发；App 逐张落盘并插入引用） */
  onImageDrop?: (files: File[]) => void
  /**
   * ★ M3-e：图片解析上下文（App 从 fileInfo / currentNoteId 投影，与 renderMarkdown
   * 的 imageContext 同源同引用）。变化经 kernel.setImageContext 进编辑内核 →
   * live 模式图片 widget 的 src 按文档目录解析（§9.1）；上下文变化只重建图片装饰。
   */
  imageContext?: ImageContext
  /**
   * ★ M3-e：图片点击回调（App 接线 lightbox：仅 image 能力 ready 时打开）。
   * 变化经 kernel.setImageOpener 进编辑内核；缺省时 widget 仍渲染、点击无动作。
   */
  imageOpener?: ImageOpener
  /**
   * ★ M4-c：块级主题（'dark' | 'default'；App 经 core/theme/schemes.ts 的
   * mermaidThemeFor(配色方案) 计算后注入）。变化经 kernel.setBlockTheme 进编辑
   * 内核 → 原子块装饰重建 → 渲染器收到新 ctx.theme；同时同步给已创建的 mermaid
   * 渲染器 setTheme（取消旧主题未开始任务）。缺省时 core 用渲染器自身缺省主题。
   */
  blockTheme?: BlockTheme
  /**
   * ★ M4：mermaid 降级文案（失败 / 超时 / 超长 / 队列满；App 用 i18n t() 生成后
   * 注入，core 与 lib 不含用户可见文案）。仅 mermaid 能力 ready、渲染器创建时消费。
   */
  mermaidLabels?: MermaidRendererLabels
  /**
   * ★ KaTeX Batch 1：KaTeX 降级文案（渲染失败 / 源码过长；App 用 i18n t() 生成后
   * 注入，core 与 lib 不含用户可见文案）。仅 katex 能力 ready、渲染器创建时消费；
   * 语言切换经 setLabels 刷新（与 mermaidLabels 同型）。
   */
  katexLabels?: KatexRendererLabels
  /**
   * ★ KaTeX Batch 1 / 方案 §1.4.1（安全 P1）：单文档公式数量门禁超限标志（App 以
   * countMathTokens(text) > MAX_MATH_TOKENS 计算）。变化经 kernel.setMathBudgetExceeded
   * 进编辑内核 → 超限时行内层零替换 + 原子块 math 中性源码占位（all-or-nothing，
   * 与预览全部字面同语义）。缺省（undefined）视为未超限。
   */
  mathBudgetExceeded?: boolean
}

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

export const CodeMirrorEditor = forwardRef<EditorHandle, CodeMirrorEditorProps>(
  function CodeMirrorEditor(props, ref) {
    const hostRef = useRef<HTMLDivElement>(null)
    const viewRef = useRef<EditorView | null>(null)
    const kernelRef = useRef<CM6EditorKernel | null>(null)
    // 最近一次由本组件发出/接受的文本，防止受控回环
    const lastTextRef = useRef(props.text)
    // documentId / fileMeta 的镜像（检测文档切换与元数据变化）
    const docIdRef = useRef(props.documentId)
    const metaRef = useRef<string>(JSON.stringify(props.fileMeta ?? null))
    // props 的最新镜像（闭包内读取）
    const propsRef = useRef(props)
    propsRef.current = props
    // lineNumbers 显隐的 Compartment（经 kernel.registerUIExtension 注入）
    const lineNumbersCompartmentRef = useRef<Compartment | null>(null)
    // ★ M4：当前 mermaid 渲染器实例（mermaid ready 时异步创建；主题 effect 经它
    //   调 setTheme 取消旧主题未开始任务；注册 cleanup 置 null）
    const mermaidRendererRef = useRef<MermaidRenderer | null>(null)
    // ★ KaTeX Batch 1：当前 KaTeX 渲染器实例（katex ready 时异步创建；文案 effect
    //   经它调 setLabels；注册 cleanup 置 null）
    const katexRendererRef = useRef<KatexRenderer | null>(null)

    // --- 创建内核 + EditorView（仅一次） ---
    useEffect(() => {
      const host = hostRef.current
      if (!host) return

      // ★ P0-2：UI 持有内核实例（不再自建第二套扩展集）
      const kernel = createCM6Kernel(propsRef.current.text)
      kernelRef.current = kernel
      lastTextRef.current = propsRef.current.text

      // UI 特有扩展经 kernel 注册点接入（keymap 一律由内核的 buildBaseExtensions 提供）
      const lineNumbersCompartment = new Compartment()
      lineNumbersCompartmentRef.current = lineNumbersCompartment
      // ★ M1 ③：初始行号按 lineNumberMode 构建（logical=原生 / visual=自定义 gutter）
      kernel.registerUIExtension(
        lineNumbersCompartment.of(
          buildLineNumbersExt(propsRef.current.showLineNumbers, propsRef.current.lineNumberMode),
        ),
      )
      kernel.registerUIExtension(drawSelection())
      kernel.registerUIExtension(highlightActiveLine())
      kernel.registerUIExtension(searchDecorationField)
      kernel.registerUIExtension(
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const text = update.state.doc.toString()
            lastTextRef.current = text
            propsRef.current.onChange(text)
          }
          if (update.selectionSet || update.docChanged || update.focusChanged) {
            propsRef.current.onCursorLine?.(update.state.doc.lineAt(update.state.selection.main.head).number - 1)
            propsRef.current.onFocusChange?.(update.focusChanged)
          }
        }),
      )
      kernel.registerUIExtension(
        EditorView.domEventHandlers({
          scroll: () => {
            propsRef.current.onScroll?.()
            return false
          },
          // ★ M3-c：图片粘贴 / 拖拽拦截（m3-plan §2.1；设计书 §9.2）。
          //   处理器经 uiCompartment 注册，先于 CM6 内置 paste / drop 执行
          //   （computeHandlers 把内置 handlers 追加在插件处理器之后）：
          //   - paste：纯图片粘贴（有 image/* 文件项且无纯文本）→ preventDefault 交
          //     onImagePaste（App 落盘插入引用）；带纯文本的粘贴放行（文本优先，内置处理）；
          //   - drop：拖入图片文件 → 必须 preventDefault（否则 Electron 把文件当导航、
          //     CM6 内置 drop 把文件 readAsText 插入），并 stopPropagation 阻断 App 容器级
          //     「拖拽打开文件」把图片误当文本文件打开；非图片放行（保留拖拽打开 .md 等）。
          paste: (event) => {
            const data = (event as ClipboardEvent).clipboardData
            if (!data || !data.items) return false
            // 纯文本优先：剪贴板含纯文本时不接管（交 CM6 内置粘贴，文本粘贴不受影响）
            if (data.getData('text/plain')) return false
            let imageItem: DataTransferItem | null = null
            for (let i = 0; i < data.items.length; i++) {
              const item = data.items[i]
              if (item && item.kind === 'file' && item.type.startsWith('image/')) {
                imageItem = item
                break
              }
            }
            if (!imageItem) return false
            const file = imageItem.getAsFile()
            if (!file) return false
            event.preventDefault()
            propsRef.current.onImagePaste?.(file)
            return true
          },
          drop: (event) => {
            const files = (event as DragEvent).dataTransfer?.files
            if (!files || files.length === 0) return false
            let hasImage = false
            for (let i = 0; i < files.length; i++) {
              if (isImageFileLike(files[i])) {
                hasImage = true
                break
              }
            }
            if (!hasImage) return false
            event.preventDefault()
            event.stopPropagation()
            propsRef.current.onImageDrop?.(Array.from(files))
            return true
          },
        }),
      )

      // 初始配置下发（设置项经 Compartment，P1-6 / P1-12）
      kernel.setPlaceholder(propsRef.current.placeholder || '')
      kernel.setSequenceOptions({
        enabled: propsRef.current.enableSequenceSuggestion === true,
        acceptOnEnter: propsRef.current.seqAcceptOnEnter === true,
        acceptOnTab: propsRef.current.seqAcceptOnTab === true,
      })
      kernel.setIndent(propsRef.current.indentType, propsRef.current.indentSize)
      // ★ M1 ①：live preview 初始模式（默认 live；显式 false 才 source）
      kernel.setMode(propsRef.current.livePreview === false ? 'source' : 'live')
      // ★ M1 ④：Typora 式空行初始值（默认关，D11）
      kernel.setTyporaBlankLine(propsRef.current.typoraBlankLine === true)
      // ★ M1 ⑤：契约 onLinePrefixSuggestion —— 承载 core/feature/sequence 的 9 种模式，
      //   内核幽灵计算优先用此回调（无回调时回退内建 nextListPrefix）
      kernel.onLinePrefixSuggestion((lineText: string): Prefix | null => {
        const current = parseListPrefix(lineText)
        if (!current) return null
        const next = nextListPrefix(current)
        if (!next) return null
        return { prefix: next, kind: /^\d/.test(current) ? 'number' : 'bullet' }
      })
      // ★ M1 ⑤：契约 registerCommand 统一命令注册 —— Ctrl+/ 切换 live/source
      //   （命令经内核动态 keymap 即时生效；状态翻转由 App 持有并回传 livePreview prop）
      kernel.registerCommand(
        'oncepad.toggleLiveSource',
        () => {
          propsRef.current.onToggleLivePreview?.()
        },
        { key: 'Mod-/', preventDefault: true },
      )

      // EditorView 用内核的 state（扩展单一来源），创建后 attachView
      const view = new EditorView({ state: kernel.state, parent: host })
      viewRef.current = view
      kernel.attachView(view)

      return () => {
        kernel.detachView()
        view.destroy()
        kernel.dispose()
        viewRef.current = null
        kernelRef.current = null
      }
      // 仅挂载时创建一次；配置变化通过下方 effect 用 kernel 方法/Compartment 处理
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // --- 文档切换 / 文本同步（P1-10：documentId 变化走 kernel.open 隔离 history） ---
    useEffect(() => {
      const kernel = kernelRef.current
      const view = viewRef.current
      if (!kernel || !view) return
      const metaKey = JSON.stringify(props.fileMeta ?? null)
      const docChanged = props.documentId !== docIdRef.current
      const metaChanged = metaKey !== metaRef.current
      // ★ 审查修复（M1 对抗审查 P1）：草稿身份升级 ≠ 文档切换。
      // 未持久化草稿（documentId 形如 draft:N）首次自动保存后，App 会把 documentId
      // 换成真实笔记 id —— 文档内容与元数据都没变，变的只是存储身份。此时不能
      // kernel.open：EditorState.create 会把光标归 0、清空撤销栈，用户停笔 2 秒后
      // 继续输入，字符会插到文档开头（v1 是 textarea，无此问题）。
      // 判定从严：旧 id 必须是草稿会话 id，且文本、元数据同时未变；任一不满足仍按
      // 「真正切换文档」重建，保住 P1-10 的跨文件撤销隔离。
      const isDraftIdentityUpgrade =
        docChanged &&
        !metaChanged &&
        docIdRef.current.startsWith(DRAFT_DOCUMENT_ID_PREFIX) &&
        props.text === view.state.doc.toString()
      if (isDraftIdentityUpgrade) {
        docIdRef.current = props.documentId
        return
      }
      if (docChanged || metaChanged) {
        docIdRef.current = props.documentId
        metaRef.current = metaKey
        // 打开/切换文件（或外部重载改了编码）：kernel.open 重建 state，
        // history 清空 —— 修复"打开 A→B 后 Ctrl+Z 把 A 回退进 B"（P1-10）。
        kernel.open({ text: props.text, meta: props.fileMeta ?? DEFAULT_FILE_META })
        lastTextRef.current = props.text
        propsRef.current.onCursorLine?.(0)
      } else if (props.text !== view.state.doc.toString() && props.text !== lastTextRef.current) {
        // 同文档外部更新（如全部替换）：单事务整体替换，保留 undo 栈
        lastTextRef.current = props.text
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: props.text },
        })
      }
    }, [props.text, props.documentId, props.fileMeta])

    // --- 搜索高亮 → Decoration ---
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const matches = props.searchMatches ?? []
      const current = props.searchCurrentIndex ?? -1
      // ★ 审查修复（M1 对抗审查）：把当前匹配滚入视野（对齐 v1 scrollToCurrentMatch）。
      //   CM6 的 dispatch({ selection }) 默认不滚动；此前匹配在屏幕外时点「下一个」
      //   只有高亮变化、视口不动。只在编辑区可见时滚（预览模式的滚动由 App 侧负责）。
      const effects: StateEffect<unknown>[] = [setSearchMatches.of({ matches, current })]
      if (props.visible && current >= 0 && current < matches.length) {
        effects.push(EditorView.scrollIntoView(matches[current].from, { y: 'center' }))
      }
      view.dispatch({ effects })
    }, [props.searchMatches, props.searchCurrentIndex])

    // --- 行号显隐 + 模式动态切换（Compartment reconfigure，经内核注册的 compartment） ---
    // ★ M1 ③：lineNumberMode 变化时 logical ↔ visual gutter 互斥切换
    useEffect(() => {
      const view = viewRef.current
      const comp = lineNumbersCompartmentRef.current
      if (!view || !comp) return
      view.dispatch({
        effects: comp.reconfigure(buildLineNumbersExt(props.showLineNumbers, props.lineNumberMode)),
      })
    }, [props.showLineNumbers, props.lineNumberMode])

    // --- ★ M1 ①：live/source 切换（kernel.setMode → compartment reconfigure，§4.3） ---
    useEffect(() => {
      kernelRef.current?.setMode(props.livePreview === false ? 'source' : 'live')
    }, [props.livePreview])

    // --- ★ M1 ④：Typora 式空行设置动态生效（kernel.setTyporaBlankLine） ---
    useEffect(() => {
      kernelRef.current?.setTyporaBlankLine(props.typoraBlankLine === true)
    }, [props.typoraBlankLine])

    // --- ★ M2-b：懒加载能力状态 / 文案注入（kernel.setLazy* → compartment reconfigure） ---
    //   未注入时原子块走中性源码占位（M1 行为）；注入后按能力状态三态显示（§7.1）。
    useEffect(() => {
      if (props.lazyFeatureStates) {
        kernelRef.current?.setLazyFeatureStates(props.lazyFeatureStates)
      }
    }, [props.lazyFeatureStates])
    useEffect(() => {
      if (props.lazyLabels) {
        kernelRef.current?.setLazyLabels(props.lazyLabels)
      }
    }, [props.lazyLabels])

    // --- ★ M4-c：块主题注入（kernel.setBlockTheme → compartment reconfigure） ---
    //   未注入时原子块 ctx.theme 为 undefined（渲染器用自身缺省主题），既有行为不变。
    useEffect(() => {
      if (props.blockTheme) {
        kernelRef.current?.setBlockTheme(props.blockTheme)
      }
    }, [props.blockTheme])

    // --- ★ M4：主题变化 → 已创建的 mermaid 渲染器 setTheme（取消旧主题未开始任务；
    //   运行中任务由渲染器 stale guard 拦截写回） ---
    //   渲染器在 mermaid ready 后异步创建（见下方 mermaidReady effect）；尚未创建时
    //   本 effect 无操作 —— 创建时以 propsRef.current.blockTheme 为初始主题，天然取
    //   最新值，无竞态窗口。
    useEffect(() => {
      if (props.blockTheme) {
        mermaidRendererRef.current?.setTheme(props.blockTheme)
      }
    }, [props.blockTheme])

    // --- ★ P2-③：语言切换 → 已创建 mermaid 渲染器 setLabels（降级文案随新语言刷新） ---
    //   渲染器在 mermaid ready 后异步创建（见下方 mermaidReady effect），创建时以
    //   propsRef.current.mermaidLabels（最新值）为初始文案 —— 创建前的文案变化无竞态窗口；
    //   创建后的文案变化经 setLabels 更新（其后派发的降级用新语言文案）。
    useEffect(() => {
      mermaidRendererRef.current?.setLabels(props.mermaidLabels)
    }, [props.mermaidLabels])

    // --- ★ M4：mermaid 能力 ready 时创建并注册块渲染器（M4-b 渲染器接线） ---
    //   动态 import 路 D 渲染器模块：命中 App LAZY_LOADERS.mermaid 已预取的 chunk
    //   （不把 mermaid-renderer / mermaid 静态打进入口）；mermaid 实体再经
    //   loadMermaid 动态 import（vite manualChunks 独立 chunk）。cleanup 取消注册 +
    //   dispose（清队列与缓存；disposed 后渲染器写回一律拦截）。
    const mermaidReady = props.lazyFeatureStates?.mermaid.status === 'ready'
    useEffect(() => {
      if (!mermaidReady) return
      const kernel = kernelRef.current
      if (!kernel) return
      // 竞态守卫：异步 import 完成前组件卸载 / mermaid 转非 ready → 不注册、不写 ref
      let cancelled = false
      let renderer: MermaidRenderer | null = null
      let disposable: Disposable | null = null
      void (async () => {
        try {
          const mod = await import('../lib/mermaid-renderer')
          if (cancelled) return
          renderer = mod.createMermaidRenderer({
            loadMermaid: async () => {
              const mermaidModule = await import('mermaid')
              // mermaid 11.17.2 经 default 导出 API 对象（mermaid.d.ts：
              // `declare const mermaid: Mermaid; export default mermaid`，含
              // initialize/render）。MermaidLike 是路 D 注入解耦的最小结构契约，
              // 运行时与真实 mermaid API 兼容（initialize(config) / render(id,text)）；
              // 类型层因 MermaidConfig 与 Record<string,unknown> 的函数参数逆变差异
              // 经断言桥接（mermaid 真实 API 即按此契约调用，见路 B 兼容矩阵实证）。
              return mermaidModule.default as unknown as MermaidLike
            },
            // 初始主题取最新 props（创建前主题变化由上方 setTheme effect 兜底语义覆盖：
            // 创建即最新值；创建后变化走 setTheme 递增 epoch）
            theme: propsRef.current.blockTheme ?? 'default',
            labels: propsRef.current.mermaidLabels,
            writeErrorLog: writeRendererErrorLog,
          })
          const handle = renderer
          // ★ render 闭包不捕获主题：主题经 ctx.theme 由原子块装饰层注入
          //   （atomic-blocks.makeWidget 从 opts.blockTheme 传入）—— 主题切换只需
          //   装饰重建 + 渲染器 setTheme，无需重建闭包。
          disposable = kernel.registerBlockRenderer('diagram', (ctx) => handle.render(ctx))
          mermaidRendererRef.current = renderer
        } catch (err) {
          // 渲染器模块加载失败：细节进主进程日志，UI 不显示（能力状态由 loadRegistry
          // 管理；mermaid 非 ready 时块走中性占位 / 既有降级路径）
          writeRendererErrorLog(
            '[mermaid] renderer wiring failed: ' +
              (err instanceof Error ? err.message : String(err)),
          )
        }
      })()
      return () => {
        cancelled = true
        mermaidRendererRef.current = null
        disposable?.dispose()
        renderer?.dispose()
      }
    }, [mermaidReady])

    // --- ★ KaTeX Batch 1：数量门禁标志注入（kernel.setMathBudgetExceeded → compartment reconfigure） ---
    //   方案 §1.4.1（安全 P1）：超阈值 → 行内层零替换 + 原子块 math 中性源码占位。
    //   恒设置（undefined 归一为 false）—— 从超限恢复未超限时须显式复位，避免停留 true。
    useEffect(() => {
      kernelRef.current?.setMathBudgetExceeded(props.mathBudgetExceeded === true)
    }, [props.mathBudgetExceeded])

    // --- ★ KaTeX Batch 1：语言切换 → 已创建 katex 渲染器 setLabels（降级文案随新语言刷新） ---
    //   与 mermaidLabels 同型：渲染器在 katex ready 后异步创建（见下方 katexReady effect），
    //   创建时以 propsRef.current.katexLabels（最新值）为初始文案；创建后的文案变化经
    //   setLabels 更新（其后派发的降级用新语言文案）。
    useEffect(() => {
      katexRendererRef.current?.setLabels(props.katexLabels)
    }, [props.katexLabels])

    // --- ★ KaTeX Batch 1：katex 能力 ready 时创建渲染器并注册块 + 行内渲染器 ---
    //   动态 import 渲染器模块 + katex 实体（命中 App LAZY_LOADERS.katex 已预取的 chunk；
    //   不把 katex-renderer / katex 静态打进入口）。render 同步（renderToString，无队列/
    //   超时/唯一 id，与 M4 mermaid 异步队列差异）。cleanup 取消注册 + dispose（清缓存；
    //   disposed 后渲染器降级一律不抛错）。
    const katexReady = props.lazyFeatureStates?.katex.status === 'ready'
    useEffect(() => {
      if (!katexReady) return
      const kernel = kernelRef.current
      if (!kernel) return
      // 竞态守卫：异步 import 完成前组件卸载 / katex 转非 ready → 不注册、不写 ref
      let cancelled = false
      let renderer: KatexRenderer | null = null
      let blockDisposable: Disposable | null = null
      let inlineDisposable: Disposable | null = null
      void (async () => {
        try {
          const [rendererMod, katexMod] = await Promise.all([
            import('../lib/katex-renderer'),
            import('katex'),
          ])
          if (cancelled) return
          renderer = rendererMod.createKatexRenderer({
            // katex 0.19 经 default 导出 API 对象（含 renderToString）；KatexLike 是注入
            // 解耦的最小结构契约，运行时与真实 katex API 兼容。类型层因 renderToString
            // 参数与 Record<string,unknown> 的逆变差异经断言桥接（同 M4 mermaid 的
            // mermaidModule.default as unknown as MermaidLike）。
            katex: (katexMod.default ?? katexMod) as unknown as KatexLike,
            // 初始文案取最新 props（创建前文案变化由上方 setLabels effect 兜底语义覆盖：
            // 创建即最新值；创建后变化走 setLabels）
            labels: propsRef.current.katexLabels,
            writeErrorLog: writeRendererErrorLog,
          })
          const handle = renderer
          // 块渲染器（独占行 $$ 围栏；atomic-blocks.makeWidget 经 RenderedBlockWidget 消费）
          blockDisposable = kernel.registerBlockRenderer('math', (ctx) => handle.render(ctx))
          // 行内渲染器（inline-math-deco 的 InlineMathWidget 消费；同步 renderInline）
          inlineDisposable = kernel.setInlineMathRenderer((tex, display) => handle.renderInline(tex, display))
          katexRendererRef.current = renderer
        } catch (err) {
          // 渲染器模块加载失败：细节进主进程日志，UI 不显示（能力状态由 loadRegistry
          // 管理；katex 非 ready 时块走中性占位 / 既有降级路径）
          writeRendererErrorLog(
            '[katex] renderer wiring failed: ' +
              (err instanceof Error ? err.message : String(err)),
          )
        }
      })()
      return () => {
        cancelled = true
        katexRendererRef.current = null
        inlineDisposable?.dispose()
        blockDisposable?.dispose()
        renderer?.dispose()
      }
    }, [katexReady])

    // --- ★ M4：块布局变化事件 → view.requestMeasure()（异步 SVG 填充后行高重测） ---
    //   mermaid 渲染器写入 / 降级替换完成后在容器派发 oncepad:block-layout-changed
    //   （bubbles），本监听在编辑器容器接收 → CM6 重测 → 后续块不与 SVG 块重叠。
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      return attachBlockLayoutMeasure(view)
    }, [])

    // --- ★ M3-e：图片解析上下文 / 点击回调注入（kernel.setImage* → compartment reconfigure） ---
    //   与 lazyFeatureStates / lazyLabels 同注入方式：未注入时 widget 按空 context 解析、
    //   点击无动作；注入后 live 模式图片 src 经 resolveImageSrc 解析、点击调回调。
    //   引用稳定由 App 侧 useMemo / useCallback 保证（避免每帧重复注入）。
    useEffect(() => {
      if (props.imageContext) {
        kernelRef.current?.setImageContext(props.imageContext)
      }
    }, [props.imageContext])
    useEffect(() => {
      if (props.imageOpener) {
        kernelRef.current?.setImageOpener(props.imageOpener)
      }
    }, [props.imageOpener])

    // --- ★ M1 ⑥：文本/文档变化防抖 → kernel.detectFeatures → 静默懒加载入口（§7.1） ---
    //   命中重内容时由 App 的懒加载逻辑决定动态 import 哪个模块（不弹窗、不打断）。
    useEffect(() => {
      const kernel = kernelRef.current
      if (!kernel) return
      const timer = setTimeout(() => {
        propsRef.current.onFeaturesDetected?.(kernel.detectFeatures())
      }, 300)
      return () => clearTimeout(timer)
    }, [props.text, props.documentId])

    // --- 占位符随语言/设置切换更新（P1-12） ---
    useEffect(() => {
      kernelRef.current?.setPlaceholder(props.placeholder || '')
    }, [props.placeholder])

    // --- 序号补全设置动态生效（P1-5 / P1-12） ---
    useEffect(() => {
      kernelRef.current?.setSequenceOptions({
        enabled: props.enableSequenceSuggestion === true,
        acceptOnEnter: props.seqAcceptOnEnter === true,
        acceptOnTab: props.seqAcceptOnTab === true,
      })
    }, [props.enableSequenceSuggestion, props.seqAcceptOnEnter, props.seqAcceptOnTab])

    // --- 缩进设置动态生效（P1-6 / P1-12） ---
    useEffect(() => {
      kernelRef.current?.setIndent(props.indentType, props.indentSize)
    }, [props.indentType, props.indentSize])

    // --- 暴露 EditorHandle ---
    const handle = useRef<EditorHandle>({
      focus: () => viewRef.current?.focus(),
      isFocused: () => viewRef.current?.hasFocus ?? false,
      getText: () => kernelRef.current?.getText() ?? viewRef.current?.state.doc.toString() ?? '',
      setText: (text, selection) => {
        const view = viewRef.current
        if (!view) return
        lastTextRef.current = text
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          selection: selection ?? undefined,
        })
      },
      getSelection: () => {
        const view = viewRef.current
        if (!view) return { from: 0, to: 0 }
        const { from, to } = view.state.selection.main
        return { from: Math.min(from, to), to: Math.max(from, to) }
      },
      setSelection: (anchor, head) => {
        viewRef.current?.dispatch({ selection: { anchor, head: head ?? anchor } })
      },
      replaceRange: (from, to, text) => {
        viewRef.current?.dispatch({ changes: { from, to, insert: text } })
      },
      getCursorLine: () => {
        const view = viewRef.current
        if (!view) return 0
        return view.state.doc.lineAt(view.state.selection.main.head).number - 1
      },
      scrollToLine: (line) => {
        // 委托内核 focusLine（视口上 1/3，对齐 v1 jumpToLine；P1-9）
        kernelRef.current?.focusLine(line, { viewportFrac: 1 / 3 })
      },
      focusLine: (line, opts) => {
        kernelRef.current?.focusLine(line, opts)
      },
      getOutline: () => kernelRef.current?.getOutline() ?? [],
      getScrollTop: () => viewRef.current?.scrollDOM.scrollTop ?? 0,
      setScrollTop: (top) => {
        if (viewRef.current) viewRef.current.scrollDOM.scrollTop = top
      },
      getLineHeight: () => {
        const view = viewRef.current
        if (!view) return 20
        const line = view.contentDOM.querySelector('.cm-line') as HTMLElement | null
        return line ? line.getBoundingClientRect().height : 20
      },
      getClientHeight: () => viewRef.current?.scrollDOM.clientHeight ?? 0,
      getScrollDom: () => viewRef.current?.scrollDOM ?? null,
      getDom: () => viewRef.current?.dom ?? null,
      getState: () => viewRef.current?.state ?? EditorState.create({ doc: '' }),
      dispatch: (spec) => viewRef.current?.dispatch(spec),
      // ★ M1 ⑤：契约方法暴露（UI 经 IEditorKernel 驱动，消除契约空化）
      dirty: () => kernelRef.current?.dirty() ?? false,
      markSaved: (savedText?: string) => {
        kernelRef.current?.markSaved(savedText)
      },
      search: (q, o): SearchSession => {
        const k = kernelRef.current
        if (!k) {
          // 兜底空会话（handle 仅在挂载后暴露，kernel 必已创建；此分支防御性保留）
          return {
            matches: [],
            next: () => null,
            prev: () => null,
            replaceCurrent: () => false,
            replaceAll: () => 0,
            setAnchor: () => {},
            dispose: () => {},
          }
        }
        return k.search(q, o)
      },
      applyPatch: (patches) => {
        kernelRef.current?.applyPatch(patches)
      },
      setMode: (mode) => {
        kernelRef.current?.setMode(mode)
      },
      detectFeatures: (): FeatureSet =>
        kernelRef.current?.detectFeatures() ?? {
          hasImage: false,
          hasDiagram: false,
          hasMath: false,
          hasTable: false,
          hasPluginSyntax: false,
          hasLocalAsset: false,
        },
      // ★ M1 ⑤：契约 registerCommand 透传（UI 经 IEditorKernel 驱动；兜底空 Disposable 防御）
      registerCommand: (id, run, binding): Disposable =>
        kernelRef.current?.registerCommand(id, run, binding) ?? { dispose: () => {} },
    })

    useImperativeHandle(ref, () => handle.current, [])

    return (
      <div
        ref={hostRef}
        className="cm-editor-host"
        style={{ display: props.visible ? 'flex' : 'none' }}
      />
    )
  },
)

export default CodeMirrorEditor
