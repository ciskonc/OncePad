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
// ★ M2 修复（C2 DRY）：语法树「强制解析到文档尾」逻辑抽到 ../ensure-tree 共用
//   （与 outline.ts 同源，消除两处复制的 ENSURE_PARSE_TIMEOUT_MS 与回退模式）
import { ensureFullTree } from '../ensure-tree'
import { livePreviewOptionsField, type LivePreviewOptions, type LazyFeatureId } from './options'
import {
  TablePreviewWidget,
  SourcePlaceholderWidget,
  LoadingPlaceholderWidget,
  RenderedBlockWidget,
  parsePipeTable,
} from './widgets'

// 语法树「强制解析到文档尾」的超时与回退逻辑已抽到 ../ensure-tree（C2 DRY，
// 与 outline.ts 共用单一来源；取值理由与根因见该文件头注释）。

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
  /**
   * ★ D1：diagram 围栏内的纯内容源码（Lezer FencedCode 的 CodeText 子节点文本：
   * 开栏行之后到闭栏行之前；无闭栏则到节点末尾；空块为空串；保留内容原换行与缩进）。
   * 供渲染器用 —— mermaid.render 只接受纯源码；占位 widget 仍用 source（完整源码
   * 保真）。仅 diagram 块有值，其余 kind 为 undefined。
   */
  content?: string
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
  // ★ 修复（语法树未解析完漏检，回归见 atomic-blocks.parse-tree.test.ts）：
  //   syntaxTree(state) 返回「解析到当前为止」的树，headless / 高负载 / 大文档下树
  //   长期不完整 → 未解析区域的 Table / FencedCode 节点不存在 → 漏检原子块。
  //   改用 ensureFullTree 强制解析到文档尾（有界 T 毫秒，解析不完回退 syntaxTree，
  //   不抛错不死等；树已完整时 isDone 短路零开销）——根因与取值理由见 ../ensure-tree。
  const tree = ensureFullTree(state)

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
          // ★ D1：渲染器需要纯源码（不含 ```mermaid 开栏与 ``` 闭栏），取 FencedCode
          //   的 CodeText 子节点（开栏行之后到闭栏行之前；无闭栏到节点末尾；空块无
          //   CodeText → 空串）。getChild 为只读查询，不依赖 iterate 下钻子节点。
          const codeText = node.node.getChild('CodeText')
          blocks.push({
            from: node.from,
            to: node.to,
            kind: 'diagram',
            source: doc.sliceString(node.from, node.to),
            content: codeText ? doc.sliceString(codeText.from, codeText.to) : '',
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
  /** ★ U5：当前显示源码（不整体替换为 widget、不进 atomicRanges）的块 —— 光标
   *  落在其范围内或紧邻其边界时。其余块仍替换为 widget。 */
  revealed: AtomicBlock[]
  /** 原子块整体替换为 widget 的装饰集（仅非 revealed 块） */
  deco: DecorationSet
  /** atomicRanges facet 用（光标约束；仅非 revealed 块）；facet 值类型为 RangeSet<any> */
  ranges: RangeSet<any>
  /**
   * ★ M2-b：构建 deco 时的选项快照（引用比较）。懒加载选项（能力状态 / 文案 /
   * 渲染器注册）变化时走 rebuildForOptions：复用 blocks 只重建装饰，**绝不重新
   * 扫描全文档**（保持「全文档扫描只发生在 docChanged / mode 变化」的分层）。
   */
  opts: LivePreviewOptions
}

/** ★ M2-b：块类型 → 懒加载能力 id（math → katex / diagram → mermaid；table 不走懒加载） */
function featureIdOfBlock(b: AtomicBlock): LazyFeatureId {
  return b.kind === 'math' ? 'katex' : 'mermaid'
}

/**
 * ★ M2-b：块 widget 决策（设计书 §7.1 三态显示）。
 * - table：不走懒加载，保持 M1 表格 widget 与解析失败兜底不变；
 * - math / diagram：映射 katex / mermaid 能力状态 ——
 *   - loading → 一行灰字 + 加载态（LoadingPlaceholderWidget，不显示整块源码）；
 *   - failed  → 源码 + 简短原因（SourcePlaceholderWidget + failureNote 原因行）；
 *   - ready 且对应 kind 已注册渲染器 → 渲染器产出的真实内容（RenderedBlockWidget）；
 *   - unavailable / idle / planned / ready 无渲染器 / 未注入 → 中性源码占位
 *     （SourcePlaceholderWidget，与 M1 视觉一致）。
 * 光标 reveal（U5）优先于以上全部规则 —— 由调用方（buildAtomicDecorations）在
 * revealed 块上跳过本函数实现。
 */
function makeWidget(b: AtomicBlock, opts: LivePreviewOptions): WidgetType {
  if (b.kind === 'table') {
    const parsed = parsePipeTable(b.source)
    if (parsed) return new TablePreviewWidget(parsed)
    // 解析失败（非标准管道表）→ 源码占位兜底
    return new SourcePlaceholderWidget(b.source, 'table', 'cm-live-ph-table')
  }

  const featureId = featureIdOfBlock(b)
  const featureState = opts.lazyFeatures?.[featureId]
  // 未注入状态快照（或键缺失）按 unavailable 处理 → 中性源码占位（M1 行为）
  const status = featureState?.status ?? 'unavailable'
  const kindLabel = b.kind === 'math' ? '$$' : (b.info ?? 'diagram')
  const kindClass = b.kind === 'math' ? 'cm-live-ph-math' : 'cm-live-ph-diagram'

  // loading → 一行灰字 + 加载态（§7.1；文案由 UI 层 i18n 注入，core 不含文案）
  if (status === 'loading') {
    return new LoadingPlaceholderWidget(opts.lazyLabels?.loading ?? '')
  }

  // failed → 源码 + 简短原因（§7.1 / §8.1；reason 取状态机快照，单行截断由状态机负责）
  if (status === 'failed') {
    const reason = featureState?.reason
    const label = opts.lazyLabels?.failed
    // 组合串仅含中性分隔符（": "）；前缀文案与 reason 全部来自注入值
    const failureNote = reason ? (label ? `${label}: ${reason}` : reason) : label
    return new SourcePlaceholderWidget(b.source, kindLabel, kindClass, failureNote || undefined)
  }

  // ready 且已注册渲染器 → 渲染器产出的真实内容（M4/M7 注入真实渲染器后启用）
  // ★ M4-c：opts.blockTheme 经 ctx.theme 传入渲染器（主题变化 → eq 不等 → 重建 →
  //   渲染器收到新主题；渲染器闭包自身不捕获主题）。未注入 blockTheme 时为 undefined。
  const renderer = opts.lazyRenderers?.[b.kind]
  if (status === 'ready' && renderer) {
    return new RenderedBlockWidget(renderer, {
      // ★ D1：渲染器收纯源码 —— diagram 用 content（围栏内容）；其余 kind 无
      //   content 退回 source（math/table 行为不变）。
      source: b.content ?? b.source,
      kind: b.kind,
      info: b.info,
      theme: opts.blockTheme,
    })
  }

  // 中性源码占位：unavailable / idle / planned / ready 无渲染器（M1 视觉一致）
  return new SourcePlaceholderWidget(b.source, kindLabel, kindClass)
}

// ---------------------------------------------------------------------------
// ★ U5：光标感知的显示决策（纯函数，headless 可单测）
// ---------------------------------------------------------------------------

/**
 * 光标 pos 是否落在块 b 的范围内或紧邻其边界（U5 的「紧邻」判定）。
 * 紧邻 = 光标恰在块首字符前（pos === from）或块尾字符后（pos === to）。
 */
function cursorTouchesBlock(b: AtomicBlock, pos: number): boolean {
  return pos >= b.from && pos <= b.to
}

/**
 * 决策（纯函数）：给定块列表与主选区 anchor / head，返回应**显示源码**（不加
 * replace 装饰、不进 atomicRanges）的块 —— 即光标落在块内或紧邻块首/块尾的块。
 * 其余块仍整体替换为 widget。anchor 与 head 任一触碰即算（兼容反向选区/多光标主段）。
 */
export function computeRevealedBlocks(
  blocks: readonly AtomicBlock[],
  anchor: number,
  head: number,
): AtomicBlock[] {
  if (blocks.length === 0) return []
  return blocks.filter((b) => cursorTouchesBlock(b, anchor) || cursorTouchesBlock(b, head))
}

/** revealed 集合是否与旧值相同（按 from/to 逐块比较；选区变化时的短路复用依据） */
function sameBlockRanges(a: readonly AtomicBlock[], b: readonly AtomicBlock[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].from !== b[i].from || a[i].to !== b[i].to) return false
  }
  return true
}

/**
 * 对「非 revealed」的块构建 replace 装饰（widget 替换）+ atomicRanges。
 * ★ U5：revealed（光标处显示源码）的块跳过 —— 不加 replace、不进 atomicRanges，
 *   否则光标无法进入（§4.4「方向键掉进被隐藏的标记字符 → atomicRanges」的反向应用）。
 * ★ RangeSetBuilder 的 value 不可为 undefined（§2.4 探针崩溃：addInner 读 value.point），
 *   atomicRanges 用 AtomicMarker 占位。
 */
function buildAtomicDecorations(
  blocks: readonly AtomicBlock[],
  revealed: readonly AtomicBlock[],
  opts: LivePreviewOptions,
): { deco: DecorationSet; ranges: RangeSet<any> } {
  const revealedFrom = new Set(revealed.map((b) => b.from))
  const decoBuilder = new RangeSetBuilder<Decoration>()
  const rangeBuilder = new RangeSetBuilder<AtomicMarker>()
  for (const b of blocks) {
    if (revealedFrom.has(b.from)) continue
    decoBuilder.add(b.from, b.to, Decoration.replace({ widget: makeWidget(b, opts), inclusive: true }))
    rangeBuilder.add(b.from, b.to, ATOMIC_MARKER)
  }
  return { deco: decoBuilder.finish(), ranges: rangeBuilder.finish() }
}

function emptyAtomicState(mode: 'live' | 'source', opts: LivePreviewOptions): AtomicFieldState {
  return { mode, blocks: [], revealed: [], deco: Decoration.none, ranges: RangeSet.empty, opts }
}

/**
 * 完整重算：扫描文档得块列表（findAtomicBlocks），useCursor=true 时再按当前光标
 * 算 revealed。★ 性能（§4.4）：全文档扫描**只**发生在这里（docChanged / mode 变化）；
 * 选区变化走 rebuildForSelection，绝不重新扫描。
 *
 * useCursor=false 仅用于 create：初始基线全部块替换、不依赖光标（避免文档初始
 * 光标恰落在首个块上时把首块误 reveal；交互后由 selectionSet/docChanged 接管）。
 */
function computeAtomic(
  state: EditorState,
  mode: 'live' | 'source',
  useCursor: boolean,
): AtomicFieldState {
  const opts = state.field(livePreviewOptionsField)
  if (mode === 'source') return emptyAtomicState('source', opts)
  const blocks = findAtomicBlocks(state)
  if (blocks.length === 0) return emptyAtomicState('live', opts)
  const revealed = useCursor
    ? computeRevealedBlocks(blocks, state.selection.main.anchor, state.selection.main.head)
    : []
  const { deco, ranges } = buildAtomicDecorations(blocks, revealed, opts)
  return { mode, blocks, revealed, deco, ranges, opts }
}

/**
 * ★ U5 轻量重建：仅选区变化时调用 —— 复用已扫描的 blocks（**不重新扫描**），按新
 * 光标重算 revealed / deco / ranges。revealed 集合未变时整体复用旧值（光标在同一
 * 块内移动零重建成本）。
 */
function rebuildForSelection(value: AtomicFieldState, state: EditorState): AtomicFieldState {
  if (value.mode === 'source' || value.blocks.length === 0) return value
  const sel = state.selection.main
  const revealed = computeRevealedBlocks(value.blocks, sel.anchor, sel.head)
  if (sameBlockRanges(revealed, value.revealed)) return value
  const { deco, ranges } = buildAtomicDecorations(value.blocks, revealed, value.opts)
  return { mode: 'live', blocks: value.blocks, revealed, deco, ranges, opts: value.opts }
}

/**
 * ★ M2-b 轻量重建：懒加载选项（能力状态 / 文案 / 渲染器注册）变化时调用 ——
 * 复用已扫描的 blocks（**不重新扫描**），按新选项重建装饰与 atomicRanges。
 * 保持「全文档扫描只发生在 docChanged / mode 变化」的分层（§4.4 / §7.1）。
 */
function rebuildForOptions(value: AtomicFieldState, state: EditorState): AtomicFieldState {
  const opts = state.field(livePreviewOptionsField)
  // source 模式或无块：装饰恒为空，仅刷新选项快照
  if (value.mode === 'source' || value.blocks.length === 0) {
    return { ...value, opts }
  }
  const { deco, ranges } = buildAtomicDecorations(value.blocks, value.revealed, opts)
  return {
    mode: 'live',
    blocks: value.blocks,
    revealed: value.revealed,
    deco,
    ranges,
    opts,
  }
}

/**
 * 原子块 StateField（§4.4：表格整体替换用 StateField）。
 * provide：EditorView.decorations（widget 替换）+ EditorView.atomicRanges（光标约束）。
 *
 * 重算时机（★ U5 性能分层，§4.4「移动光标不得触发全文档扫描」）：
 *   - mode 变化 / docChanged：computeAtomic 完整重算（含全文档扫描）；
 *   - ★ M2-b 懒加载选项变化（能力状态/文案/渲染器）：rebuildForOptions 轻量重建
 *     （复用 blocks，不扫描）—— 状态变化只重建装饰；
 *   - 仅 selectionSet：rebuildForSelection 轻量重建（复用 blocks，不扫描）；
 *   - 其余事务（视口/焦点/几何等）：原值复用。
 * create 为初始基线（useCursor=false，全部块替换）。
 */
export const atomicBlockField = StateField.define<AtomicFieldState>({
  create: (state) => computeAtomic(state, state.field(livePreviewOptionsField).mode, false),
  update: (value, tr) => {
    const nextOpts = tr.state.field(livePreviewOptionsField)
    if (nextOpts.mode !== value.mode) return computeAtomic(tr.state, nextOpts.mode, true)
    if (tr.docChanged) return computeAtomic(tr.state, nextOpts.mode, true)
    // ★ M2-b：懒加载选项变化 → 复用 blocks 只重建装饰，绝不重新扫描全文档
    if (!Object.is(nextOpts, value.opts)) return rebuildForOptions(value, tr.state)
    // ★ U5：Transaction 上**没有** selectionSet 属性（那是 ViewUpdate 的）；
    //   选区是否变化用 startState.selection 与 state.selection 比较。
    if (!tr.startState.selection.eq(tr.state.selection)) return rebuildForSelection(value, tr.state)
    return value
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.deco),
    // ★ atomicRanges 的 facet 值类型是 (view: EditorView) => RangeSet<any>，
    //   故 getter 须返回一个函数（忽略 view 实参，返回预计算的 RangeSet）
    EditorView.atomicRanges.from(f, (v) => () => v.ranges),
  ],
})
