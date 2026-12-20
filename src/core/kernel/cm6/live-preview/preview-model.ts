// ============================================================================
// core/kernel/cm6/live-preview/preview-model.ts —— live preview 装饰规格模型（设计书 §4.3）
//
// ★ 红线①「decoration, never transformation」：本模块**只读**语法树、只产出
//   装饰规格（MarkDecoSpec），绝不修改文档。源码真相始终 = EditorState.doc。
//
// 纯函数设计（node 环境可单测，不依赖 DOM / EditorView）：
//   - 输入：EditorState + 光标行信息 + 待处理范围（ViewPlugin 传 view.visibleRanges）；
//   - 输出：MarkDecoSpec[]（hide / style 两类动作），由 live-preview.ts 转成 CM6 Decoration。
//
// ★ 节点名以 @lezer/markdown@1.8.3 + GFM 扩展**实测**为准（探针 out/probe-tree.mjs，
//   与 M0b 的 ATXHeading1-6 实测同一方法论）：
//   - 块级标记：HeaderMark(#) / ListMark(-/1.) / QuoteMark(>) / CodeMark(``` 围栏) / CodeInfo(js)
//   - 行内标记：EmphasisMark（父 StrongEmphasis=** / 父 Emphasis=*）、
//               StrikethroughMark(~~)、CodeMark（父 InlineCode=`）、LinkMark([ ] ( ))、URL
//   - 表格 = Table 节点；Mermaid = FencedCode + CodeInfo(mermaid)；
//     数学 $$ 围栏 Lezer 不认识（解析为 Paragraph），由 atomic-blocks.ts 行级识别。
//
// cursor reveal（§4.3 / §6 ①）：光标所在逻辑行内的标记 → revealed=true（不隐藏，显形）；
//   其余标记 → revealed=false（隐藏）。ViewPlugin 据此决定加不加 Decoration.replace。
//
// 依赖方向：core/，只 import @codemirror/*（纯 JS），不 import electron / node:* / platform / ui。
// ============================================================================

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { headingLevelFromName } from '../nodes'

// ---------------------------------------------------------------------------
// 装饰规格（纯数据）
// ---------------------------------------------------------------------------

/**
 * 装饰动作：
 * - hide = 隐藏标记本体（replace 空）；
 * - style = 给范围加格式化样式 class（mark 装饰）；
 * - line = 给**整行**加行级样式 class（Decoration.line，审查修复：标题层级
 *   视觉区分 —— live 模式是 CM6 行内装饰，不吃 .md-preview h1..h6 的 CSS）。
 */
export type MarkAction = 'hide' | 'style' | 'line'

export interface MarkDecoSpec {
  from: number
  to: number
  action: MarkAction
  /** style 的 CSS class（App.css 定义，色值走 CSS 变量 = schemes.ts 单一数据源） */
  cls: string
  /**
   * hide 专用：true = 光标 reveal 显形（ViewPlugin 跳过该标记的 replace 装饰）。
   * style 装饰不受 reveal 影响（显形时内容保持格式化）。
   */
  revealed?: boolean
}

export interface LivePreviewOpts {
  /** cursor reveal 开关（设计书默认开；§6 ① 光标行显隐） */
  cursorReveal: boolean
  /** 光标所在逻辑行范围 [from, to]（doc 位置） */
  cursorLineFrom: number
  cursorLineTo: number
  /** false = 无活动光标（如编辑器失焦）→ 所有标记按隐藏处理 */
  hasCursor: boolean
}

/** ViewPlugin 传入的范围列表（通常 = view.visibleRanges） */
export interface DocRange {
  from: number
  to: number
}

// ---------------------------------------------------------------------------
// 节点名表（实测）
// ---------------------------------------------------------------------------

/** 需要隐藏的标记节点（本体隐藏，保留内容） */
const HIDE_MARK_NAMES: ReadonlySet<string> = new Set([
  'HeaderMark', // # / ## ...
  'ListMark', // - / * / + / 1.
  'QuoteMark', // >
  'CodeMark', // ``` 围栏 或 ` 行内代码（父节点区分，动作同为隐藏）
  'EmphasisMark', // ** 或 *
  'StrikethroughMark', // ~~
  'LinkMark', // [ ] ( )
  'URL', // 链接目标（隐藏后只露链接文字）
])

/** 块级标记：隐藏本体 + 其后紧跟的一个空白（v1 观感：`# 标题` → `标题`） */
const BLOCK_MARK_NAMES: ReadonlySet<string> = new Set(['HeaderMark', 'ListMark', 'QuoteMark'])

/** 父节点 → 格式化样式 class（行内标记格式化，§4.3 ②） */
const STYLE_PARENT_CLASS: Readonly<Record<string, string>> = {
  StrongEmphasis: 'cm-live-strong', // **粗体**
  Emphasis: 'cm-live-emphasis', // *斜体*
  Strikethrough: 'cm-live-strike', // ~~删除~~
  InlineCode: 'cm-live-code', // `代码`
  Link: 'cm-live-link', // [文字](url)
}

// ---------------------------------------------------------------------------
// 核心：收集装饰规格
// ---------------------------------------------------------------------------

/**
 * 遍历语法树（仅给定范围），收集 live preview 装饰规格。
 *
 * ★ 性能（§4.4 / 任务①-5）：ranges 由 ViewPlugin 传 view.visibleRanges ——
 *   只处理视口内节点，大文档不全量重算。Lezer 树本身是增量解析的。
 * ★ cursor reveal：光标行由调用方算好传入（state.selection.main → doc.lineAt）。
 */
export function collectMarkDecos(
  state: EditorState,
  opts: LivePreviewOpts,
  ranges: ReadonlyArray<DocRange>,
): MarkDecoSpec[] {
  const tree = syntaxTree(state)
  const doc = state.doc
  const specs: MarkDecoSpec[] = []

  const isRevealed = (from: number, to: number): boolean => {
    if (!opts.cursorReveal || !opts.hasCursor) return false
    // 标记与光标行有交集即显形（重叠判定：标记起点 ≤ 行尾 且 标记终点 ≥ 行首）
    return from <= opts.cursorLineTo && to >= opts.cursorLineFrom
  }

  for (const r of ranges) {
    // 父节点名栈：iterate 深度遍历，enter 时栈顶（push 前）即父节点
    const stack: string[] = []
    tree.iterate({
      from: r.from,
      to: r.to,
      enter: (node) => {
        const parent = stack.length ? stack[stack.length - 1] : ''
        stack.push(node.name)
        const name = node.name

        // ① 格式化样式：父节点整体加 class（标记被 hide 后不可见，样式含标记范围无视觉影响）
        const styleCls = STYLE_PARENT_CLASS[name]
        if (styleCls) {
          specs.push({ from: node.from, to: node.to, action: 'style', cls: styleCls })
        }

        // ①b 标题行级装饰（★ 审查修复：live 模式标题层级视觉区分）。
        //    ATXHeading1..6 / SetextHeading1..2 → 行首位置加
        //    `cm-live-heading cm-live-h{level}` 的**零长度** line 装饰规格
        //    （CM6 LineDecoration 是 point 装饰，强制 to==from；加在行首位置，
        //    该行 DOM 获得 class）。级别解析复用 nodes.ts 的 headingLevelFromName
        //    （与 headingLevelAtPos 同一正则）。
        //    ★ from==to==line.from 同时保证排序契约：sortDecoSpecs 按 (from,to)
        //    升序时零长度 line 必排在同行 hide/style 之前 → buildDecoSet 的
        //    RangeSetBuilder.add 满足 startSide 有序要求。
        //    行装饰不受 cursor reveal 影响（# 标记的显隐仍由 HeaderMark 的 hide
        //    规格控制，标记隐藏行为保持不变）；SetextHeading 只装饰标题文本行。
        const headingLevel = headingLevelFromName(name)
        if (headingLevel > 0) {
          const lineFrom = doc.lineAt(node.from).from
          specs.push({
            from: lineFrom,
            to: lineFrom,
            action: 'line',
            cls: `cm-live-heading cm-live-h${headingLevel}`,
          })
        }

        // ② fence 的语言标签（```js 的 js）：随围栏一起隐藏。
        //    代码块内容目前与正文**无视觉区分**（未实现行级样式；M1 对抗审查订正：
        //    原注释「代码块边界靠行样式标识」与实现不符，登记为遗留项）
        if (name === 'CodeInfo') {
          if (parent === 'FencedCode') {
            specs.push({ from: node.from, to: node.to, action: 'hide', cls: '', revealed: isRevealed(node.from, node.to) })
          }
          return
        }

        // ③ 标记本体隐藏
        if (HIDE_MARK_NAMES.has(name)) {
          let to = node.to
          if (BLOCK_MARK_NAMES.has(name)) {
            // 块级标记后紧跟一个空白 → 一并隐藏（`# ` / `- ` / `> ` → 内容顶头）
            const ch = doc.sliceString(node.to, node.to + 1)
            if (ch === ' ' || ch === '\t') to += 1
          }
          specs.push({
            from: node.from,
            to,
            action: 'hide',
            cls: '',
            revealed: isRevealed(node.from, node.to),
          })
        }
      },
      leave: () => {
        stack.pop()
      },
    })
  }

  return specs
}

/**
 * 排序装饰规格，供 RangeSetBuilder 消费（from 升序，同 from 按 to 升序）。
 * 单独抽出便于单测排序契约。
 */
export function sortDecoSpecs(specs: MarkDecoSpec[]): MarkDecoSpec[] {
  return [...specs].sort((a, b) => a.from - b.from || a.to - b.to)
}

/**
 * 光标所在逻辑行范围（cursor reveal 的输入）。
 * 无选区/无光标语义时由调用方决定 hasCursor；此处只算行范围。
 */
export function cursorLineRange(state: EditorState): { from: number; to: number } {
  const line = state.doc.lineAt(state.selection.main.head)
  return { from: line.from, to: line.to }
}

// ---------------------------------------------------------------------------
// U6 选区跨标记边界归一化（设计书 §4.4 / M1 §7.5 U6 / plan v2 §三 U6）
// ---------------------------------------------------------------------------

/** 选区两端点（doc 位置；anchor = 固定端，head = 活动端） */
export interface SelectionEndpoints {
  anchor: number
  head: number
}

/**
 * 从装饰规格中提取「被隐藏（hide 且未 reveal）的标记区间」，供选区归一化消费。
 * live-preview.ts 每轮重建装饰后调用，保证归一化用的区间与实际 replace 装饰一致。
 */
export function hiddenMarkRangesOf(specs: readonly MarkDecoSpec[]): DocRange[] {
  const ranges: DocRange[] = []
  for (const s of specs) {
    if (s.action === 'hide' && !s.revealed) ranges.push({ from: s.from, to: s.to })
  }
  return ranges
}

/**
 * U6 选区跨标记边界归一化（设计书 §4.4「选区跨标记落回源码把 `**` 包进去 →
 * 选区边界归一化到内容节点内」）。
 *
 * 问题：live preview 下被隐藏标记（hide 且未 reveal）视觉不可见，但键盘扩选 /
 * 鼠标拖选可让选区端点落进被隐藏标记内部，选中文本因此把标记字符包进去，
 * 视觉与逻辑不一致。
 *
 * 对策：端点**严格**落在某隐藏区间 [from, to) 内部（from < pos < to）时，把它
 * 贴到内容侧边界（from 或 to），使边界落在标记与内容的交接处；端点在边界上
 * （pos == from / pos == to）或区间外一律不动；选区中段整体跨过某标记属用户
 * 有意扩选，不在此处理（只归一化边界）。
 *
 * 贴边规则（确定性）：
 * 1. 就近：pos - from < to - pos → 贴 from；to - pos < pos - from → 贴 to。
 * 2. 平距（长度 2 的 `**`/`~~` 标记内部端点必平距）按选区另一端定向：
 *    - 另一端在标记左侧（other < from）→ 贴 from（本端是选区尾，向左出标记）；
 *    - 另一端在标记右侧（other > to）→ 贴 to（本端是选区首，向右出标记）；
 *    - 其余（折叠光标 / 另一端也在标记内）→ 默认贴 from。
 * 3. 折叠光标（anchor == head）两端点以同一 pos 与同一 other 计算 → 结果仍折叠。
 * 4. 反向选区（head < anchor）两端点各自独立归一化，方向保持不变。
 * 5. 多区间按输入顺序取**第一个**严格包含 pos 的区间（markdown 标记互不重叠，
 *    实测见 preview-model.normalize.test.ts；首个命中即确定性结果）。
 *
 * 幂等：归一化后端点必在边界上或区间外，再归一化不变（live-preview.ts 防循环
 * 守卫依赖此性质）。
 *
 * 纯度：不修改输入、不依赖 DOM / EditorView / 语法树，node 环境可单测。
 */
export function normalizeSelectionToContent(
  hiddenRanges: ReadonlyArray<DocRange>,
  selection: SelectionEndpoints,
): SelectionEndpoints {
  const snap = (pos: number, other: number): number => {
    for (const r of hiddenRanges) {
      if (r.from < pos && pos < r.to) {
        const dFrom = pos - r.from
        const dTo = r.to - pos
        if (dFrom < dTo) return r.from
        if (dTo < dFrom) return r.to
        // 平距：按选区另一端定向；折叠/歧义默认贴 from
        if (other < r.from) return r.from
        if (other > r.to) return r.to
        return r.from
      }
    }
    return pos
  }
  // 两端点都基于**原始**选区计算（other 取 snap 前的对端，避免级联偏移）
  return {
    anchor: snap(selection.anchor, selection.head),
    head: snap(selection.head, selection.anchor),
  }
}