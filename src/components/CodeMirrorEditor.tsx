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
import type { FileMeta } from '../core/kernel/ports/fs'
import type { OutlineItem } from '../core/kernel/contracts'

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
      kernel.registerUIExtension(
        lineNumbersCompartment.of(propsRef.current.showLineNumbers ? lineNumbers() : []),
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
      view.dispatch({ effects: setSearchMatches.of({ matches, current }) })
    }, [props.searchMatches, props.searchCurrentIndex])

    // --- 行号显隐动态切换（Compartment reconfigure，经内核注册的 compartment） ---
    useEffect(() => {
      const view = viewRef.current
      const comp = lineNumbersCompartmentRef.current
      if (!view || !comp) return
      view.dispatch({
        effects: comp.reconfigure(props.showLineNumbers ? lineNumbers() : []),
      })
    }, [props.showLineNumbers])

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