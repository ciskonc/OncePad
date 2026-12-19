// @vitest-environment node
// ============================================================================
// core/kernel/cm6/outline.parse-tree.test.ts —— 语法树未解析完时大纲漏检的回归测试
//
// 根因（与 atomic-blocks.parse-tree.test.ts 同源，@codemirror/language 6.13.1 实测）：
//   - EditorState.create 的初始视口只覆盖 min(3000, doc.length) 字符（Work.InitViewport），
//     且每次事务只给 20ms 解析工作片（Work.Apply），work() 内 stopAt 硬截断；
//   - syntaxTree(state) 返回的是「解析到当前为止」的树（LanguageState 构造时快照）；
//   - headless（无 EditorView → 无 parseWorker）或高负载 / 大文档时，树长期不完整。
//   extractOutline 原先直接读 syntaxTree(state) → 未解析区域的标题节点不存在 → 尾部标题漏检。
//   App 侧把大纲结果按 [text] 缓存进 state，树解析完不会重触发 → 漏检持续到下次编辑。
//
// 复现手段（确定性，不赌时间片竞态）：标题放在 3000 字符之后，EditorState.create 后
// 树必然只覆盖前 ~3000 字符。
//
// 修复契约（outline.ts extractOutline）：
//   ensureSyntaxTree(state, doc.length, T) ?? syntaxTree(state)
//   - 树已完整：isDone 短路，返回与 syntaxTree 同一棵树（零额外开销）；
//   - 树不完整但 T 内解析完：返回最新完整树；
//   - 仍解析不完 / 无语言：返回 null → 回退 syntaxTree（不抛错、不死等）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { syntaxTree } from '@codemirror/language'
import { extractOutline } from './outline'

const FILLER = 'filler paragraph line with some plain text content here\n\n'

/** 大文档：首部一个标题，尾部（>3000 字符）一个标题 —— 尾部在 CM6 初始视口上限之外 */
function bigDocWithTrailingHeading(): string {
  let doc = '# First Heading\n\n'
  while (doc.length < 3500) doc += FILLER
  doc += '## Last Heading\n'
  return doc
}

function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

describe('语法树未解析完 · extractOutline 漏检回归（ensureSyntaxTree 修复）', () => {
  it('复现条件：大文档 headless 初始树不完整，尾部标题在视口上限之外', () => {
    const s = stateWith(bigDocWithTrailingHeading())
    expect(syntaxTree(s).length).toBeLessThan(s.doc.length)
  })

  it('★ 核心回归：树未解析完时尾部标题仍被识别（修复前漏检）', () => {
    const items = extractOutline(stateWith(bigDocWithTrailingHeading()))
    const texts = items.map((i) => i.text)
    expect(texts).toContain('First Heading')
    expect(texts).toContain('Last Heading')
  })

  it('树已完整的小文档行为不变（行号 0-based、level、纯文本）', () => {
    const items = extractOutline(stateWith('# A\n\ntext\n\n## B\n'))
    expect(items).toEqual([
      { line: 0, level: 1, text: 'A' },
      { line: 4, level: 2, text: 'B' },
    ])
  })

  it('无标题文档返回空数组', () => {
    expect(extractOutline(stateWith('plain text\n\nno headings here\n'))).toEqual([])
  })
})
