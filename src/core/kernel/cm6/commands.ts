// ============================================================================
// core/kernel/cm6/commands.ts —— 自定义编辑命令（设计书 §5 块级编辑语义）
//
// §5.1 语义表中需要 oncepad 自定义的部分：
//   - 标题行 Enter → 转正文（各家一致：新行不带 #）。官方 insertNewlineContinueMarkup
//     只对列表/引用续行有意义，对标题行为未定义 → 显式拦截：插入换行、新行为干净正文。
//   - ★ M1 ②：标题 `#` 的 Backspace 去标记。官方 deleteMarkupBackward 的 getContext
//     仅收集 ListItem / Blockquote，**不处理 ATX 标题的 `#`**（§5.1 实测回写）→
//     deleteHeadingMarkupBackward 自定义命令补齐（v1 行为：去掉 # 与其后的空格）。
//   - ★ M1 ④：Typora 式空行（默认关，D11 / §5.2）。普通段落 Enter 默认只插一个 \n
//     （v1 习惯）；开启后插空行（\n\n = 真·新段落）。该开关同时影响 markdown-it 的
//     breaks 配置（见 core/markdown/index.ts），避免"Enter 插什么"与"渲染怎么断"不一致。
// Backspace 语义（-/> 去标记、空列表项退出）用 @codemirror/lang-markdown 的
// deleteMarkupBackward（markdownKeymap 已绑），无需自定义；仅标题 # 需本文件补齐。
// ============================================================================

import { Facet, type StateCommand, type EditorState } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import { headingLevelAtPos } from './nodes'
import { parseListPrefix, nextListPrefix } from '../../feature/sequence'

// ---------------------------------------------------------------------------
// ★ M1 ④：Typora 式空行配置（facet 驱动，kernel 用 Compartment 注入，设置切换即时生效）
// ---------------------------------------------------------------------------

export interface TyporaBlankLineOptions {
  /** true=普通段落 Enter 插空行（\n\n，真·新段落）；false=只插一个 \n（v1 习惯，默认） */
  enabled: boolean
}

export const DEFAULT_TYPORA_BLANK_LINE: TyporaBlankLineOptions = { enabled: false }

export const typoraBlankLineFacet = Facet.define<TyporaBlankLineOptions, TyporaBlankLineOptions>({
  combine: (values) => (values.length ? values[values.length - 1] : DEFAULT_TYPORA_BLANK_LINE),
})

// ---------------------------------------------------------------------------
// 普通段落判定（Typora 空行只作用于普通段落）
// ---------------------------------------------------------------------------

/**
 * pos 是否落在"普通段落"（非标题 / 非列表项 / 非引用 / 非代码块 / 非表格）。
 * 列表/引用/代码块的 Enter 各有语义（续行/续 > / 字面换行），不插空行。
 */
export function isPlainParagraphAt(state: EditorState, pos: number): boolean {
  if (headingLevelAtPos(state, pos) > 0) return false
  const line = state.doc.lineAt(pos)
  const t = line.text
  // 列表项行首（- / * / + / 1. / 1)）
  if (/^\s*([-*+]|\d+[.)])\s/.test(t)) return false
  // 引用行首 >
  if (/^\s*>/.test(t)) return false
  // 代码块 / 表格 / HTML 块内（语法树判定）
  const tree = syntaxTree(state)
  let blocked = false
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if (node.name === 'FencedCode' || node.name === 'Table' || node.name === 'HTMLBlock') {
        blocked = true
        return false
      }
    },
  })
  return !blocked
}

// ---------------------------------------------------------------------------
// Enter：标题转正文 + Typora 式空行
// ---------------------------------------------------------------------------

/**
 * oncepad 的 Enter 处理（置于 markdownKeymap 之前，优先匹配）。
 * 标题行（ATX/Setext）→ 显式插入换行并返回 true（新行为无标记正文）；
 * ★ M1 ④：普通段落 + Typora 空行开启 → 插入 \n\n（真·新段落）并返回 true；
 * 其余（列表/引用/代码块/普通段落默认）→ 返回 false，交后续 keymap 或 CM6 默认行为。
 */
export const oncepadEnter: StateCommand = ({ state, dispatch }) => {
  const pos = state.selection.main.head
  if (headingLevelAtPos(state, pos) > 0) {
    // 标题行 Enter → 转正文：插入换行，新行为干净正文（不带 #）
    dispatch(
      state.update({
        changes: { from: pos, to: pos, insert: '\n' },
        selection: { anchor: pos + 1 },
        scrollIntoView: true,
      }),
    )
    return true
  }
  // ★ M1 ④：Typora 式空行（默认关）。仅普通段落生效。
  const opts = state.facet(typoraBlankLineFacet)
  if (opts.enabled && isPlainParagraphAt(state, pos)) {
    dispatch(
      state.update({
        changes: { from: pos, to: pos, insert: '\n\n' },
        selection: { anchor: pos + 2 },
        scrollIntoView: true,
        userEvent: 'input',
      }),
    )
    return true
  }
  return false
}

// ---------------------------------------------------------------------------
// ★ M1 ②：标题 # 的 Backspace 去标记（官方 deleteMarkupBackward 不覆盖 ATX 标题）
// ---------------------------------------------------------------------------

/**
 * 标题行首 Backspace 去掉 `#` 与其后的空格（v1 行为）。
 *
 * 触发条件（全部满足）：
 *   - 空选区；
 *   - 光标在 ATX/Setext 标题行（headingLevelAtPos > 0）；
 *   - 行首匹配 `#{1,6}` + 可选空白（markLen = # 数 + 空白数）；
 *   - 光标 head 满足 line.from < head <= line.from + markLen
 *     （即光标在 # 序列内、# 后空白内、或恰在标记结束处；行首之前与内容区不触发）。
 * 动作：删除 [line.from, line.from + markLen)（# + 其后空格），光标回到行首。
 * 其余情况返回 false（交 markdownKeymap 的 deleteMarkupBackward 或默认 Backspace）。
 */
export const deleteHeadingMarkupBackward: StateCommand = ({ state, dispatch }) => {
  const sel = state.selection.main
  if (!sel.empty) return false
  const pos = sel.head
  if (headingLevelAtPos(state, pos) === 0) return false
  const line = state.doc.lineAt(pos)
  const m = /^(#{1,6})[ \t]*/.exec(line.text)
  if (!m) return false
  const markEnd = line.from + m[0].length
  // 光标必须在行首标记区域内或标记结束处（> line.from 且 <= markEnd）
  if (pos <= line.from || pos > markEnd) return false
  dispatch(
    state.update({
      changes: { from: line.from, to: markEnd, insert: '' },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: 'delete',
    }),
  )
  return true
}

// ---------------------------------------------------------------------------
// ★ D25（2026-12-14 用户裁决）：空列表项上 Shift+Enter 退出列表
//   取代 a92f8d4 / 0d08229 的「空项 Enter 一次退出」旧规则（设计书 §5.1 / D25）。
// ---------------------------------------------------------------------------

/**
 * 空列表项上按 Shift+Enter → 退出列表：剥掉列表标记（保留行首缩进），
 * 光标停在缩进之后，**不新建行**。
 *
 * ★ 规则裁决（2026-12-14，设计书 D25）：退出键位由 Enter 改为 Shift+Enter。空项上
 *   按 Enter 不再退出，而是续下一项（见 continueEmptyListItemOnEnter）；Shift+Enter 才退出。
 *   退出动作为旧 exitEmptyListItemOnEnter 同款（剥标记、保留缩进、不新建行），对齐
 *   v1.3.2 的一次完成。
 *
 * 触发条件（全部满足）：
 *   - 空选区；
 *   - 当前行能被 parseListPrefix 解析出列表前缀（9 种模式，允许前导缩进）；
 *   - **空项**：整行 trim 等于前缀 trim（前缀后无实际内容）。
 * 动作：删除 [行首空白后, 行尾)，光标落在行首空白后。
 * 非空列表项返回 false（交 defaultKeymap 的 insertNewlineAndIndent 做项内软换行）。
 * 源码模式同样适用（本命令只读文档与行文本，与 live/source 模式无关）。
 */
export const exitEmptyListItemOnShiftEnter: StateCommand = ({ state, dispatch }) => {
  const sel = state.selection.main
  if (!sel.empty) return false
  const line = state.doc.lineAt(sel.head)
  const prefix = parseListPrefix(line.text)
  if (!prefix) return false
  // 空项判定（v1.3.2 同款）：整行 trim == 前缀 trim（前缀后无实际内容）
  if (line.text.trim() !== prefix.trim()) return false
  const leadingLen = /^\s*/.exec(line.text)![0].length
  const caret = line.from + leadingLen
  dispatch(
    state.update({
      changes: { from: caret, to: line.to, insert: '' },
      selection: { anchor: caret },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

// ---------------------------------------------------------------------------
// ★ D25（2026-12-14 用户裁决）：空列表项上 Enter 仍续下一项
// ---------------------------------------------------------------------------

/**
 * 空列表项上按 Enter → 续下一项（继承缩进与编号），与有内容的列表项一致。
 *
 * ★ 规则裁决（2026-12-14，设计书 D25 / §5.1）：「空项上按 Enter 仍续下一项」。
 *   实测依据：官方 insertNewlineContinueMarkup 对空列表项只有「剥标记退出」与
 *   「下移变非紧凑」两个分支，**从不续行**（实测 `- a\n- ` 按 Enter → `- a\n\n- `；
 *   单项 `- ` → ``）。故「空项续行」不能交给官方命令，必须由本自定义命令补齐
 *   （挂 Prec.highest 链，先于 markdown() 的官方键位）。非空列表项返回 false，
 *   仍交官方 insertNewlineContinueMarkup 续行（含 renumber）。
 *
 * 触发条件（全部满足）：
 *   - 空选区；
 *   - 当前行能被 parseListPrefix 解析出列表前缀；
 *   - **空项**：整行 trim 等于前缀 trim（与 exitEmptyListItemOnShiftEnter 同判定）；
 *   - nextListPrefix 能生成下一前缀（不能则返回 false，交官方命令兜底）。
 * 动作：在行尾插入 \n + 行首缩进 + 下一前缀，光标落在新前缀之后。
 *   （行首缩进取当前行前导空白，保证嵌套空项续行时继承缩进。）
 * 源码模式同样适用（本命令只读文档与行文本，与 live/source 模式无关）。
 */
export const continueEmptyListItemOnEnter: StateCommand = ({ state, dispatch }) => {
  const sel = state.selection.main
  if (!sel.empty) return false
  const line = state.doc.lineAt(sel.head)
  const prefix = parseListPrefix(line.text)
  if (!prefix) return false
  // 空项判定（与 exitEmptyListItemOnShiftEnter 同款）：整行 trim == 前缀 trim
  if (line.text.trim() !== prefix.trim()) return false
  const next = nextListPrefix(prefix)
  if (!next) return false
  const leading = /^\s*/.exec(line.text)![0]
  const insertText = '\n' + leading + next
  dispatch(
    state.update({
      changes: { from: line.to, to: line.to, insert: insertText },
      selection: { anchor: line.to + insertText.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}