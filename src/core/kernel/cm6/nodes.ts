// ============================================================================
// core/kernel/cm6/nodes.ts —— Lezer markdown 语法树辅助（设计书 §5.2）
//
// ★ 事实修正（M0b 探针实测，2026-12-13）：设计书 §5.2 写的节点名 `ATXHeading` /
//   `SetextHeading` 不带级别数字，但 @lezer/markdown 实际产出的是**带级别**的节点：
//     ATXHeading1 ~ ATXHeading6（# … ######）
//     SetextHeading1 / SetextHeading2（Text 后跟 === / ---）
//   列表为 BulletList / OrderedList（子项 ListItem + ListMark），引用 Blockquote（QuoteMark），
//   代码块 FencedCode（CodeMark / CodeInfo / CodeText），段落 Paragraph。
//   本模块以实测节点名为准（正则前缀匹配级别数字）。
// ============================================================================

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

const HEADING_RE = /^(ATXHeading|SetextHeading)([1-6])$/

/** pos 所在逻辑行的标题级别（1-6）；非标题返回 0。 */
export function headingLevelAtPos(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(pos)
  const tree = syntaxTree(state)
  let level = 0
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      const m = HEADING_RE.exec(node.name)
      if (m) level = Math.max(level, parseInt(m[2], 10))
    },
  })
  return level
}

/** 节点名是否为标题（ATX/Setext，任意级别） */
export function isHeadingNode(name: string): boolean {
  return HEADING_RE.test(name)
}

/** 从标题节点名解析级别（1-6）；非标题返回 0 */
export function headingLevelFromName(name: string): number {
  const m = HEADING_RE.exec(name)
  return m ? parseInt(m[2], 10) : 0
}