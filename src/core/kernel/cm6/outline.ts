// ============================================================================
// core/kernel/cm6/outline.ts —— 基于 Lezer tree 的大纲提取（设计书 §3.4 / §5.2）
//
// 替代 App.tsx:2143 的正则逐行解析（v1 漏解析 ~~~ 围栏 / 缩进代码块 / setext 标题）。
// 走 @lezer/markdown 语法树，标题节点实测为 ATXHeading1-6 / SetextHeading1-2（见 nodes.ts）。
//
// 契约：OutlineItem { line（0-based 逻辑行号）, level（1-6）, text（纯标题文本） }
// ============================================================================

import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { OutlineItem } from '../contracts'
import { isHeadingNode, headingLevelFromName } from './nodes'

/**
 * extractOutline 强制解析的有界超时（毫秒）。与 atomic-blocks.ts 的同名常量同值：
 * @codemirror/language `ensureSyntaxTree` 的默认超时（源码 `timeout = 50`）。
 * 树已完整时 isDone 短路（零解析开销）；树不完整时至多同步解析 50ms；仍解析不完回退
 * syntaxTree，行为不劣于修复前。
 */
const ENSURE_PARSE_TIMEOUT_MS = 50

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
  // ★ 修复（语法树未解析完漏检，回归见 outline.parse-tree.test.ts）：syntaxTree(state)
  //   返回「解析到当前为止」的树（初始视口只覆盖 min(3000, doc.length)，每次事务只给 20ms
  //   解析工作片；headless / 高负载 / 大文档下树长期不完整）→ 尾部标题节点不存在 → 漏检，
  //   且 App 侧按 [text] 缓存大纲结果，解析完成后不会重触发，漏检持续到下次编辑。
  //   改用 ensureSyntaxTree 强制解析到文档尾（有界 T 毫秒）并取其**返回值**（它不是
  //   LanguageState.tree 快照，故不能再读 syntaxTree）；返回 null 时回退 syntaxTree。
  const tree = ensureSyntaxTree(state, state.doc.length, ENSURE_PARSE_TIMEOUT_MS) ?? syntaxTree(state)
  tree.iterate({
    enter: (node) => {
      if (!isHeadingNode(node.name)) return
      const line = state.doc.lineAt(node.from).number - 1
      items.push({ line, level: headingLevelFromName(node.name), text: headingText(state, node.from, node.to) })
    },
  })
  return items
}