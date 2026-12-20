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
  type Text,
  type Transaction,
} from '@codemirror/state'
import { EditorView, Decoration, type DecorationSet, type WidgetType } from '@codemirror/view'
// ★ M2 修复（C2 DRY）：语法树「强制解析到文档尾」逻辑抽到 ../ensure-tree 共用
//   （与 outline.ts 同源，消除两处复制的 ENSURE_PARSE_TIMEOUT_MS 与回退模式）
// ★ U8：新增 ensureTreeForScan（树完整短路 + 超大文档每事务降超时），docChanged 增量扫描用
import { ensureFullTree, ensureTreeForScan } from '../ensure-tree'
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

// ---------------------------------------------------------------------------
// ★ U8：识别逻辑拆为四个纯函数 —— findAtomicBlocks（全量 oracle）与
//   computeAtomicIncremental（docChanged 增量路径）共用同一套逐块一致的构件，
//   保证「增量结果 === 全量扫描结果」（性质测试 atomic-blocks.incremental.test.ts 锁定）。
// ---------------------------------------------------------------------------

/**
 * 树遍历收集 table / diagram 块。
 * ★ 修复（语法树未解析完漏检，回归见 atomic-blocks.parse-tree.test.ts）：
 *   syntaxTree(state) 返回「解析到当前为止」的树，headless / 高负载 / 大文档下树
 *   长期不完整 → 未解析区域的 Table / FencedCode 节点不存在 → 漏检原子块。
 *   全量路径用 ensureFullTree 强制解析到文档尾；tree 由调用方传入（增量路径用
 *   ensureTreeForScan），本函数只负责遍历。
 */
function scanTreeBlocks(state: EditorState, tree: ReturnType<typeof ensureFullTree>): AtomicBlock[] {
  const doc = state.doc
  const blocks: AtomicBlock[] = []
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
  return blocks
}

/**
 * ★ U8：逐行收集 $$ 行的 from 位置（升序）。$$ 判定与全量扫描完全一致
 * （line.text.trim() === '$$'）。O(lines) —— 仅 create / 全量回退时调用一次；
 * docChanged 增量路径用 updateMathFroms 维护，避免每次按键全行扫描。
 */
function scanMathFroms(doc: Text): number[] {
  const froms: number[] = []
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i)
    if (line.text.trim() === '$$') froms.push(line.from)
  }
  return froms
}

/**
 * ★ KaTeX Batch 1 路 A2（D1 同型，math 块）：从 math 块 source 提取纯 TeX content
 * —— 去掉首行 $$ 定界行与末行 $$ 定界行（成对块）；未闭合块（无末行 $$）只去首行，
 * 取到文尾。供渲染器用（KaTeX renderToString 只接受纯 TeX，不含 $$ 定界）；占位
 * widget 仍用 source（完整源码保真，含 $$ 行）。
 *
 * 正确性（与 mathBlocksFromFroms 配对语义一致）：成对块的 from/to 边界即两个 $$ 行，
 * 块内部不含其他 $$ 行（配对逻辑保证），故「去首行 + 去末行 $$」精确得到中间纯 TeX；
 * 未闭合块从最后一个 $$ 行到文尾，内部亦无 $$ 行。空内容块（$$ 紧跟 $$ / 单行 $$）
 * → 空串。
 */
function mathContentFromSource(source: string): string {
  const lines = source.split('\n')
  // 首行必为 $$ 定界行（scanMathFroms 保证 line.text.trim() === '$$'）→ 去首行
  let start = 1
  let end = lines.length
  // 成对块末行为闭合 $$ 行（trim === '$$'）→ 一并去除；未闭合块末行非 $$ → 保留到文尾
  if (end > start && lines[end - 1].trim() === '$$') end -= 1
  return lines.slice(start, end).join('\n')
}

/**
 * ★ U8：由 $$ 行 from 列表两两配对生成 math 块 —— 与原全量 $$ 行扫描逐块等价。
 *
 * 原扫描的跳转语义（`i = closed ? j : total`）即「$$ 行两两配对」：第 1、2 个 $$ 行
 * 配成一块（块尾 = 第 2 个 $$ 行的行尾），第 3、4 个配成一块……奇数个时最后一块
 * 延伸到文档尾。mathFroms 即 $$ 行 from 的有序集合，配对在此线性完成 O(#$$)。
 *
 * ★ KaTeX Batch 1 路 A2：math 块补 content（去首尾 $$ 行纯 TeX，见
 * mathContentFromSource）—— 渲染器收纯 TeX；占位仍用 source。增量路径
 * （computeAtomicIncremental）与全量路径（findAtomicBlocks）共用本函数，content
 * 逐块一致（U8 增量性质测试 atomic-blocks.incremental.test.ts 锁定）。
 */
function mathBlocksFromFroms(mathFroms: readonly number[], doc: Text): AtomicBlock[] {
  const blocks: AtomicBlock[] = []
  let i = 0
  while (i < mathFroms.length) {
    const from = mathFroms[i]
    if (i + 1 < mathFroms.length) {
      const to = doc.lineAt(mathFroms[i + 1]).to
      const source = doc.sliceString(from, to)
      blocks.push({ from, to, kind: 'math', source, content: mathContentFromSource(source) })
      // ★ L2 r1 P1 修复：配对后步进 2（跳过这两个 $$ 行，进入下一对）。
      //   此前循环末尾另有统一 i += 1，使配对分支实际步进 3，跳过奇数索引 $$ 行
      //   （[a,b,c,d,e,f] → 配 (a,b)+(d,e)，漏 c、f）——≥2 块文档丢块、错误块误吞
      //   块间普通段落（L2 K1：3 块仅 2 渲染，第二块把「普通段落乙」当 TeX 渲染）。
      //   现 i += 1 仅保留在下方未闭合分支。
      i += 2
    } else {
      // 未闭合 $$ → 延伸到文档尾（与原扫描 endLine = doc.line(total) 一致）；
      //   步进 1（该 $$ 行无配对，循环随之退出）
      const source = doc.sliceString(from, doc.length)
      blocks.push({
        from,
        to: doc.length,
        source,
        content: mathContentFromSource(source),
        kind: 'math',
      })
      i += 1
    }
  }
  return blocks
}

/** ★ U8：排序 + 去重叠（与原 findAtomicBlocks 完全一致：from 升序、to 升序，from >= lastTo 保留） */
function dedupBlocks(blocks: AtomicBlock[]): AtomicBlock[] {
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

/**
 * 扫描全文档，识别原子块（表格 / Mermaid / 数学 $$ 围栏）。
 * 结果按 from 升序、去重叠（先发现者优先；表格/Mermaid 来自语法树，数学来自行扫描）。
 *
 * ★ U8：对外签名与行为完全不变（性质测试的 oracle）；内部拆为纯函数构件，
 * 与增量路径共用。全量成本 = ensureFullTree + O(nodes) 树遍历 + O(lines) $$ 扫描。
 */
export function findAtomicBlocks(state: EditorState): AtomicBlock[] {
  const doc = state.doc
  const tree = ensureFullTree(state)
  const blocks = scanTreeBlocks(state, tree)
  blocks.push(...mathBlocksFromFroms(scanMathFroms(doc), doc))
  return dedupBlocks(blocks)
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
  /**
   * ★ U8：$$ 行 from 位置的有序集合（升序，当前文档坐标）。math 块由此两两配对
   * 生成（mathBlocksFromFroms），与全量 $$ 行扫描逐块等价。docChanged 增量路径用
   * updateMathFroms 维护（mapPos 映射旧位置 + 仅重判受影响行窗口），避免每次按键
   * O(lines) 全行扫描；create / 全量回退由 scanMathFroms 重建基线。
   * source 模式恒为空数组。
   */
  mathFroms: number[]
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

  // ★ KaTeX Batch 1 路 A2 / 方案 §1.4.1（安全 P1）：math 块数量门禁超限 → 中性源码
  //   占位（最高优先，覆盖 loading/failed/ready 全状态 —— all-or-nothing「块源码
  //   占位」，不建 RenderedBlockWidget、不调 katex/渲染器；与行内层零替换 / 预览
  //   全部字面同语义）。占位用 source 保真（含 $$ 定界行）。diagram 不受门禁约束
  //   （数量门禁只针对数学公式）。opts.mathBudgetExceeded 由 UI 层经
  //   kernel.setMathBudgetExceeded 注入（App 以 countMathTokens > MAX_MATH_TOKENS 计算）。
  if (b.kind === 'math' && opts.mathBudgetExceeded === true) {
    return new SourcePlaceholderWidget(b.source, kindLabel, kindClass)
  }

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
      // ★ D1 + KaTeX Batch 1 路 A2：渲染器收纯源码 —— diagram 用 content（围栏内容）；
      //   math 用 content（去首尾 $$ 行纯 TeX，KaTeX renderToString 只接受纯 TeX）；
      //   table 无 content 退回 source（行为不变）。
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
  return { mode, blocks: [], revealed: [], deco: Decoration.none, ranges: RangeSet.empty, opts, mathFroms: [] }
}

/**
 * 完整重算：扫描文档得块列表，useCursor=true 时再按当前光标算 revealed。
 * ★ 性能（§4.4）：全文档扫描**只**发生在这里（create / mode 变化 / U8 开关回退）；
 * 选区变化走 rebuildForSelection，docChanged 增量路径走 computeAtomicIncremental。
 *
 * ★ U8：与 findAtomicBlocks 共用同一套纯函数构件（ensureFullTree + scanTreeBlocks +
 * scanMathFroms + mathBlocksFromFroms + dedupBlocks），逐块一致；顺带重建 mathFroms
 * 基线供增量路径使用（避免增量路径再调 findAtomicBlocks 后重复一次 $$ 全行扫描）。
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
  const tree = ensureFullTree(state)
  const doc = state.doc
  const blocks = scanTreeBlocks(state, tree)
  const mathFroms = scanMathFroms(doc)
  blocks.push(...mathBlocksFromFroms(mathFroms, doc))
  const finalBlocks = dedupBlocks(blocks)
  if (finalBlocks.length === 0) return { ...emptyAtomicState('live', opts), mathFroms }
  const revealed = useCursor
    ? computeRevealedBlocks(finalBlocks, state.selection.main.anchor, state.selection.main.head)
    : []
  const { deco, ranges } = buildAtomicDecorations(finalBlocks, revealed, opts)
  return { mode, blocks: finalBlocks, revealed, deco, ranges, opts, mathFroms }
}

// ---------------------------------------------------------------------------
// ★ U8：docChanged 增量重算（Batch 5 路 U8）
// ---------------------------------------------------------------------------

/**
 * ★ U8：mathFroms 增量维护 —— docChanged 时把旧 $$ 行位置经 tr.changes.mapPos 映射
 * 到新文档，仅重判受编辑影响的行窗口，避免每次按键 O(lines) 全行扫描。
 *
 * 正确性依据：
 * - 行文本未变的 $$ 行，其 from 经 mapPos 映射后仍是该行的新 from，$$ 状态不变 →
 *   直接保留（这就是「用 mapPos 把旧块映射到新文档，未受影响块复用」）；
 * - 与编辑区相交的行（文本可能变）→ 丢弃旧位置，按新文档逐行重判 $$ 状态；
 * - 窗口 [wLo, wHi] 保守覆盖所有与编辑区 [editFrom, editTo) 相交的行（含删除点所在
 *   行与其后一行，覆盖行合并 / 删除边界）。
 *
 * 性质测试（atomic-blocks.incremental.test.ts）以「随机编辑后增量 mathFroms 配对结果
 * === 全量 scanMathFroms 配对结果」锁定本函数正确性。
 */
function updateMathFroms(prevFroms: readonly number[], tr: Transaction, state: EditorState): number[] {
  const doc = state.doc
  const changes = tr.changes
  // 编辑区新坐标范围 [editFrom, editTo)：所有 change 在新文档中的覆盖范围
  let editFrom = Infinity
  let editTo = -Infinity
  changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
    if (fromB < editFrom) editFrom = fromB
    const end = fromB + inserted.length
    if (end > editTo) editTo = end
  })
  if (editFrom > editTo) {
    // 无插入/替换内容（理论上 docChanged 事务不会至此）：仅映射旧位置兜底
    return prevFroms.map((f) => changes.mapPos(f, -1))
  }
  // 编辑区末位置（纯删除时 editTo === editFrom，取 editFrom+1 保证至少覆盖一行）
  const effEnd = Math.min(Math.max(editTo, editFrom + 1), doc.length)
  // ★ U8 性能：位置窗口 [winFrom, winTo] 覆盖编辑区所在整行（行首 → 末行行尾+1 含换行符）。
  //   prevFroms 的保留判定用此位置区间做 O(1) 比较 —— 避免对每个 $$ 行调 doc.lineAt
  //   （O(log lines)；$$ 行密集的大文档下 per-行 lineAt 会反超全量顺序扫描，实测 500KB）。
  const winFrom = doc.lineAt(editFrom).from
  const winToLine = doc.lineAt(effEnd)
  const winTo = winToLine.to + 1
  // 重判行范围 [wLo, wHi]：必须覆盖位置窗口的全部行（winTo 可能落在下一行行首），
  // 否则「位置在窗口内被丢弃、行号却超出重判范围」的 $$ 行会丢失。lineAt 仅常数次。
  const wLo = Math.max(1, doc.lineAt(winFrom).number)
  const wHi = Math.min(doc.lines, doc.lineAt(Math.min(winTo, doc.length)).number)
  const out: number[] = []
  for (const f of prevFroms) {
    const newF = changes.mapPos(f, -1)
    // 位置窗口外：行文本未变 → $$ 状态不变 → 保留映射后的位置（复用，O(1) 判定）
    if (newF < winFrom || newF > winTo) out.push(newF)
    // 位置窗口内：行文本可能变 → 丢弃，由下方逐行重判覆盖（重判范围 ⊇ 位置窗口行范围）
  }
  // 逐行重判窗口内 $$ 状态（判定与 scanMathFroms 完全一致：line.text.trim() === '$$'）
  for (let n = wLo; n <= wHi; n++) {
    const line = doc.line(n)
    if (line.text.trim() === '$$') out.push(line.from)
  }
  out.sort((a, b) => a - b)
  return out
}

/**
 * ★ U8：docChanged 增量重算 —— 替代全量 computeAtomic 的每次按键路径。
 *
 * 与全量的差异（实测依据 out/bench-decompose.ts / out/probe-tree.ts，2026-12-20）：
 * - 树获取用 ensureTreeForScan（树完整短路 + 超大文档降超时），避免每次按键全文档
 *   强制解析（M2 #7 的每键至多 50 ms 阻塞 → 超大文档降至每键至多 8 ms）；
 * - $$ math 块不再 O(lines) 全行扫描，改由 updateMathFroms 增量维护 mathFroms 后
 *   O(#$$) 配对（1 MB 实测 $$ 全行扫描 14.5 ms 是每次按键的最大单项成本）；
 * - 树节点块（table / diagram）仍全量遍历树 —— O(nodes) 实测便宜（200 KB 树完整仅
 *   1.8 ms），且保证与全量扫描逐块一致（正确性优先；权衡说明见提交报告）。
 *
 * 输出与 computeAtomic / findAtomicBlocks 逐块一致（性质测试锁定）。prev 为旧 field
 * 值（对应 tr.startState），其 mathFroms 经映射 + 窗口重判得到新 mathFroms。
 */
function computeAtomicIncremental(
  prev: AtomicFieldState,
  tr: Transaction,
  state: EditorState,
  useCursor: boolean,
): AtomicFieldState {
  const opts = state.field(livePreviewOptionsField)
  if (opts.mode === 'source') return emptyAtomicState('source', opts)
  const doc = state.doc
  const tree = ensureTreeForScan(state)
  const blocks = scanTreeBlocks(state, tree)
  const mathFroms = updateMathFroms(prev.mathFroms, tr, state)
  blocks.push(...mathBlocksFromFroms(mathFroms, doc))
  const finalBlocks = dedupBlocks(blocks)
  if (finalBlocks.length === 0) return { ...emptyAtomicState('live', opts), mathFroms }
  const revealed = useCursor
    ? computeRevealedBlocks(finalBlocks, state.selection.main.anchor, state.selection.main.head)
    : []
  const { deco, ranges } = buildAtomicDecorations(finalBlocks, revealed, opts)
  return { mode: 'live', blocks: finalBlocks, revealed, deco, ranges, opts, mathFroms }
}

// ---------------------------------------------------------------------------
// ★ U8 开关级回滚
// ---------------------------------------------------------------------------

let u8IncrementalEnabled = true

/** U8 增量扫描是否启用（docChanged 走 computeAtomicIncremental）。默认 true。 */
export function isU8IncrementalEnabled(): boolean {
  return u8IncrementalEnabled
}

/**
 * ★ U8 开关级回滚：置 false 后 docChanged 回退全量 computeAtomic（M1/M2 行为）。
 * 性能回归排查 / 灰度回滚用；门禁与性质测试均在默认 true 下运行。
 */
export function setU8IncrementalEnabled(v: boolean): void {
  u8IncrementalEnabled = v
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
  // ★ U8：blocks 复用 → mathFroms 一并复用（选区变化不触碰 $$ 行集合）
  return { mode: 'live', blocks: value.blocks, revealed, deco, ranges, opts: value.opts, mathFroms: value.mathFroms }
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
    // ★ U8：blocks 复用 → mathFroms 一并复用（选项变化不触碰 $$ 行集合）
    mathFroms: value.mathFroms,
  }
}

/**
 * 原子块 StateField（§4.4：表格整体替换用 StateField）。
 * provide：EditorView.decorations（widget 替换）+ EditorView.atomicRanges（光标约束）。
 *
 * 重算时机（★ U5 性能分层，§4.4「移动光标不得触发全文档扫描」）：
 *   - mode 变化：computeAtomic 完整重算（含全文档扫描，重建 mathFroms 基线）；
 *   - ★ U8 docChanged：computeAtomicIncremental 增量重算（mathFroms mapPos 复用 +
 *     ensureTreeForScan 树完整短路；开关 setU8IncrementalEnabled(false) 回退全量）；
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
    if (tr.docChanged) {
      // ★ U8：docChanged 增量重算（开关级回滚：false → 全量 computeAtomic，M1/M2 行为）
      if (u8IncrementalEnabled) return computeAtomicIncremental(value, tr, tr.state, true)
      return computeAtomic(tr.state, nextOpts.mode, true)
    }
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
