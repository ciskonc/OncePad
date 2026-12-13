// ============================================================================
// core/kernel/cm6/outline.ts —— 基于 Lezer tree 的大纲提取（设计书 §3.4 / §5.2）
//
// 替代 App.tsx:2143 的正则逐行解析（v1 漏解析 ~~~ 围栏 / 缩进代码块 / setext 标题）。
// 走 @lezer/markdown 语法树，标题节点实测为 ATXHeading1-6 / SetextHeading1-2（见 nodes.ts）。
//
// 契约：OutlineItem { line（0-based 逻辑行号）, level（1-6）, text（纯标题文本） }
// ============================================================================

import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { OutlineItem } from '../contracts'
import { isHeadingNode, headingLevelFromName } from './nodes'

/** 从标题节点 [from,to] 提取纯文本（去掉 # 标记 / setext 下划线） */
function headingText(state: EditorState, from: number, to: number): string {
  const raw = state.doc.sliceString(from, to)
  if (raw.includes('\n')) {
    // Setext：首行是文本，后续是 === / --- 下划线
    return raw.split('\n')[0].trim()
  }
  // ATX：去掉前导 #+ 空格与尾随 #+
  return raw.replace(/^#+\s*/, '').replace(/\s*#+\s*$/, '').trim()
}

/**
 * 提取大纲。遍历语法树收集所有标题节点。
 * line 为 0-based 逻辑行号（与 SearchMatch.line 基准一致）。
 */
export function extractOutline(state: EditorState): OutlineItem[] {
  const items: OutlineItem[] = []
  const tree = syntaxTree(state)
  tree.iterate({
    enter: (node) => {
      if (!isHeadingNode(node.name)) return
      const line = state.doc.lineAt(node.from).number - 1
      items.push({ line, level: headingLevelFromName(node.name), text: headingText(state, node.from, node.to) })
    },
  })
  return items
}