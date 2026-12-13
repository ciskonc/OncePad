// ============================================================================
// core/kernel/cm6/commands.ts —— 自定义编辑命令（设计书 §5 块级编辑语义）
//
// §5.1 语义表中需要 oncepad 自定义的部分：
//   - 标题行 Enter → 转正文（各家一致：新行不带 #）。官方 insertNewlineContinueMarkup
//     只对列表/引用续行有意义，对标题行为未定义 → 显式拦截：插入换行、新行为干净正文。
//   - 普通段落 Enter → 只插一个 \n（v1 习惯，D11）：本命令返回 false 放行，
//     由 markdownKeymap / CM6 默认的"插入单个换行"承接（Typora 式插空行是默认关闭的设置项，M1）。
// Backspace 语义（#/-/> 去标记、空列表项退出）直接用 @codemirror/lang-markdown 的
// deleteMarkupBackward（markdownKeymap 已绑），无需自定义。
// ============================================================================

import type { StateCommand } from '@codemirror/state'
import { headingLevelAtPos } from './nodes'

/**
 * oncepad 的 Enter 处理（置于 markdownKeymap 之前，优先匹配）。
 * 标题行（ATX/Setext）→ 显式插入换行并返回 true（新行为无标记正文）；
 * 其余（列表/引用/普通段落/代码块）→ 返回 false，交后续 keymap 或 CM6 默认行为。
 */
export const oncepadEnter: StateCommand = ({ state, dispatch }) => {
  const pos = state.selection.main.head
  if (headingLevelAtPos(state, pos) === 0) return false
  // StateCommand.dispatch 接收 Transaction（与官方 insertNewlineContinueMarkup /
  // deleteMarkupBackward 一致），故用 state.update(...) 构造 Transaction 再 dispatch。
  dispatch(
    state.update({
      changes: { from: pos, to: pos, insert: '\n' },
      selection: { anchor: pos + 1 },
      scrollIntoView: true,
    }),
  )
  return true
}