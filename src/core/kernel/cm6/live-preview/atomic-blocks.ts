// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.ts —— 原子块识别与 StateField（§4.3 ④ / §4.4）
//
// 原子块 = 表格 / 数学公式 / Mermaid 代码块。live 模式下整体替换为 widget，并声明
// EditorView.atomicRanges（§4.4 坑表「方向键掉进被隐藏的标记字符 → 声明 atomicRanges」）
// —— 在这些块内用方向键不会掉进隐藏字符，光标只能停在块边界。
//
// ★ 设计书 §4.4：「表格整体替换需 StateField 而非纯 ViewPlugin」—— 本模块即该 StateField。
//   它同时 provide 两个 facet：EditorView.decorations（widget 替换）与
//   EditorView.atomicRanges（光标约束）。
//
// 识别来源（实测，探针 out/probe-tree.mjs）：
//   - 表格：gfm 扩展的 Table 节点；
//   - Mermaid：FencedCode 节点且首行 fence info 含 "mermaid"；
//   - 数学：$$ 围栏（Lezer 不认识，解析为 Paragraph）→ 行级扫描识别。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import {
  StateField,
  RangeSetBuilder,
  RangeSet,
  RangeValue,
  type EditorState,
} from '@codemirror/state'
import { EditorView, Decoration, type DecorationSet, type WidgetType } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { livePreviewOptionsField } from './options'
import { TablePreviewWidget, SourcePlaceholderWidget, parsePipeTable } from './widgets'

/**
 * atomicRanges 的占位 RangeValue（★ 修复探针发现的运行时崩溃）。
 *
 * RangeValue 是抽象类（不可直接 new），且 RangeSetBuilder.add 内部（addInner）会访问
 * value.point / value.startSide 等属性 —— 传 undefined 会抛
 * "Cannot read properties of undefined (reading 'point')"，导致整个 React 应用挂载失败。
 * atomicRanges 的消费方（EditorView.skipAtomicRanges）只读 RangeSet 的 from/to，
 * 不读 value，故用一个「所有实例等价」的最小具体标记即可。
 */
class AtomicMarker extends RangeValue {
  eq(): boolean {
    return true
  }
}

/** 复用单实例（eq 恒 true，语义上所有原子标记等价；避免每块 new） */
const ATOMIC_MARKER = new AtomicMarker()

export type AtomicBlockKind = 'table' | 'math' | 'diagram'

export interface AtomicBlock {
  from: number
  to: number
  kind: AtomicBlockKind
  /** 块源码（widget 占位渲染用；表格解析也用此文本） */
  source: string
  /** diagram 的语言标签（fence info，如 "mermaid"） */
  info?: string
}

// ---------------------------------------------------------------------------
// 识别（纯函数，node 可单测）
// ---------------------------------------------------------------------------

/** 首行 fence 的 info 提取：```mermaid / ~~~mermaid 等 */
const FENCE_INFO_RE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*([^\s`]+)/

/**
 * 扫描全文档，识别原子块（表格 / Mermaid / 数学 $$ 围栏）。
 * 结果按 from 升序、去重叠（先发现者优先；表格/Mermaid 来自语法树，数学来自行扫描）。
 */
export function findAtomicBlocks(state: EditorState): AtomicBlock[] {
  const doc = state.doc
  const blocks: AtomicBlock[] = []
  const tree = syntaxTree(state)

  tree.iterate({
    from: 0,
    to: doc.length,
    enter: (node) => {
      if (node.name === 'Table') {
        blocks.push({
          from: node.from,
          to: node.to,
          kind: 'table',
          source: doc.sliceString(node.from, node.to),
        })
        return false // Table 子节点无需再遍历
      }
      if (node.name === 'FencedCode') {
        const firstLine = doc.lineAt(node.from).text
        const m = FENCE_INFO_RE.exec(firstLine)
        const info = m ? m[1] : ''
        if (/mermaid/i.test(info)) {
          blocks.push({
            from: node.from,
            to: node.to,
            kind: 'diagram',
            source: doc.sliceString(node.from, node.to),
            info: info.toLowerCase(),
          })
        }
        return false
      }
    },
  })

  // 数学 $$ 围栏（行级）：独占行的 $$ 开始，到下一个独占行的 $$ 结束（无闭合则到文档尾）
  const total = doc.lines
  for (let i = 1; i <= total; i++) {
    const line = doc.line(i)
    if (line.text.trim() !== '$$') continue
    let j = i + 1
    let closed = false
    while (j <= total) {
      if (doc.line(j).text.trim() === '$$') {
        closed = true
        break
      }
      j++
    }
    const endLine = doc.line(closed ? j : total)
    blocks.push({
      from: line.from,
      to: endLine.to,
      kind: 'math',
      source: doc.sliceString(line.from, endLine.to),
    })
    i = closed ? j : total
  }

  // 排序 + 去重叠
  blocks.sort((a, b) => a.from - b.from || a.to - b.to)
  const out: AtomicBlock[] = []
  let lastTo = -1
  for (const b of blocks) {
    if (b.from >= lastTo) {
      out.push(b)
      lastTo = b.to
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// StateField：widget 替换装饰 + atomicRanges
// ---------------------------------------------------------------------------

export interface AtomicFieldState {
  mode: 'live' | 'source'
  blocks: AtomicBlock[]
  /** 原子块整体替换为 widget 的装饰集 */
  deco: DecorationSet
  /** atomicRanges facet 用（光标约束）；facet 值类型为 RangeSet<any> */
  ranges: RangeSet<any>
}

function makeWidget(b: AtomicBlock): WidgetType {
  if (b.kind === 'table') {
    const parsed = parsePipeTable(b.source)
    if (parsed) return new TablePreviewWidget(parsed)
    // 解析失败（非标准管道表）→ 源码占位兜底
    return new SourcePlaceholderWidget(b.source, 'table', 'cm-live-ph-table')
  }
  if (b.kind === 'math') {
    return new SourcePlaceholderWidget(b.source, '$$', 'cm-live-ph-math')
  }
  return new SourcePlaceholderWidget(b.source, b.info ?? 'diagram', 'cm-live-ph-diagram')
}

function computeAtomic(state: EditorState, mode: 'live' | 'source'): AtomicFieldState {
  if (mode === 'source') {
    return { mode, blocks: [], deco: Decoration.none, ranges: RangeSet.empty }
  }
  const blocks = findAtomicBlocks(state)
  if (blocks.length === 0) {
    return { mode, blocks, deco: Decoration.none, ranges: RangeSet.empty }
  }
  const builder = new RangeSetBuilder<Decoration>()
  for (const b of blocks) {
    builder.add(b.from, b.to, Decoration.replace({ widget: makeWidget(b), inclusive: true }))
  }
  // atomicRanges 的 RangeSet：Range 构造函数私有，用 RangeSetBuilder 构建；
  // value 必须是有效 RangeValue（AtomicMarker），不可用 undefined（addInner 会读 value.point）。
  const rangeBuilder = new RangeSetBuilder<AtomicMarker>()
  for (const b of blocks) {
    rangeBuilder.add(b.from, b.to, ATOMIC_MARKER)
  }
  return { mode, blocks, deco: builder.finish(), ranges: rangeBuilder.finish() }
}

/**
 * 原子块 StateField（§4.4：表格整体替换用 StateField）。
 * provide：EditorView.decorations（widget 替换）+ EditorView.atomicRanges（光标约束）。
 * 仅在 mode 变化或文档变化时重算（selectionSet 不影响原子块）。
 */
export const atomicBlockField = StateField.define<AtomicFieldState>({
  create: (state) => computeAtomic(state, state.field(livePreviewOptionsField).mode),
  update: (value, tr) => {
    const nextMode = tr.state.field(livePreviewOptionsField).mode
    if (!tr.docChanged && nextMode === value.mode) return value
    return computeAtomic(tr.state, nextMode)
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.deco),
    // ★ atomicRanges 的 facet 值类型是 (view: EditorView) => RangeSet<any>，
    //   故 getter 须返回一个函数（忽略 view 实参，返回预计算的 RangeSet）
    EditorView.atomicRanges.from(f, (v) => () => v.ranges),
  ],
})