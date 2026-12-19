// @vitest-environment node
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.parse-tree.test.ts —— 语法树
//   未解析完时原子块识别的回归测试（根因修复配套，★ 只加测试）
//
// 根因（实测，@codemirror/language 6.13.1 源码 + 探针）：
//   - LanguageState.init / LanguageState.apply 每次只给解析 20ms 工作片
//     （源码常量 Work.Apply = 20）；EditorState.create 的初始视口只覆盖
//     min(3000, doc.length) 字符（Work.InitViewport = 3000），且 work() 内
//     parse.stopAt(upto) 硬性截断 —— 树永远只到视口上限，与机器快慢无关。
//   - 有 EditorView 时 parseWorker 会在空闲时（requestIdleCallback）继续解析；
//     headless（无 view）或高负载 / 大文档时，树长期停在「只解析了一部分」。
//   - findAtomicBlocks 原先直接读 syntaxTree(state)（LanguageState 构造时快照
//     的、可能不完整的树）→ 未解析区域的 Table / FencedCode 节点不存在 → 漏检
//     原子块。生产后果：慢机器 / 大文档上某块在下次编辑前一直不被识别。
//
// 复现手段（★ 确定性，不赌时间片竞态）：利用 CM6 初始视口硬上限 3000 ——
//   表格放在 3000 字符之后，EditorState.create 后树必然只覆盖前 ~3000 字符，
//   表格区域必不在树中。这与「20ms 工作片没跑完」是同一类「树不完整」状态，
//   但完全确定性（stopAt 硬截断，任何机器都一样）。
//
// 修复契约（atomic-blocks.ts findAtomicBlocks）：
//   ensureSyntaxTree(state, doc.length, T) ?? syntaxTree(state)
//   - 树已完整：isDone 短路，返回与 syntaxTree 同一棵树（零额外开销）；
//   - 树不完整但 T 内解析完：返回最新完整树；
//   - 仍解析不完 / 无语言：返回 null → 回退 syntaxTree（不抛错、不死等）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import { findAtomicBlocks, atomicBlockField } from './atomic-blocks'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'

const TABLE = '| A | B |\n| --- | --- |\n| 1 | 2 |'
const FILLER_LINE = 'filler paragraph line with some plain text content here\n\n'

/** 大文档：表格 from >= 3000（CM6 初始视口硬上限之上）→ 树必不含表格区域 */
function bigDocWithTrailingTable(): { doc: string; tableFrom: number } {
  let doc = ''
  while (doc.length < 3500) doc += FILLER_LINE
  doc += TABLE
  return { doc, tableFrom: doc.length - TABLE.length }
}

function stateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [GFM] })],
  })
}

function liveStateWith(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true }),
      livePreviewOptionsField,
      atomicBlockField,
    ],
  })
}

describe('语法树未解析完 · findAtomicBlocks 漏检回归（ensureSyntaxTree 修复）', () => {
  it('复现条件：大文档 headless 初始树不完整，表格区域在视口上限之外', () => {
    const { doc, tableFrom } = bigDocWithTrailingTable()
    const s = stateWith(doc)
    // 表格在初始视口硬上限（3000）之外
    expect(tableFrom).toBeGreaterThanOrEqual(3000)
    // 树只解析到视口上限附近，必 < 文档长度（stopAt 硬截断，确定性）
    expect(syntaxTree(s).length).toBeLessThan(doc.length)
  })

  it('★ 核心回归：树未解析完时 findAtomicBlocks 仍识别表格（修复前红）', () => {
    const { doc, tableFrom } = bigDocWithTrailingTable()
    const s = stateWith(doc)
    // 锁定复现条件：此刻树确实不完整（修复前 findAtomicBlocks 读此快照 → 漏检）
    expect(syntaxTree(s).length).toBeLessThan(doc.length)
    const table = findAtomicBlocks(s).find((b) => b.kind === 'table')
    // 修复前：syntaxTree 快照不含表格区域 → undefined → 红
    // 修复后：ensureSyntaxTree 强制解析到 doc.length → 识别
    expect(table).toBeDefined()
    expect(table!.from).toBe(tableFrom)
    expect(table!.to).toBe(doc.length)
  })

  it('对照：ensureSyntaxTree 强制解析后树覆盖全文档且含 Table 节点', () => {
    const { doc } = bigDocWithTrailingTable()
    const s = stateWith(doc)
    expect(syntaxTree(s).length).toBeLessThan(doc.length) // 前提：不完整
    // 大超时确保在慢机器上也能解析完（对照用例不受实现 T 选择影响）
    const tree = ensureSyntaxTree(s, doc.length, 5000)
    expect(tree).not.toBeNull()
    expect(tree!.length).toBe(doc.length)
    let found = false
    tree!.iterate({
      enter: (node) => {
        if (node.name === 'Table') {
          found = true
          return false
        }
      },
    })
    expect(found).toBe(true)
  })

  it('树已完整（小文档）：行为不变 —— ensureSyntaxTree 走 isDone 短路返回同一棵树', () => {
    const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |'
    const s = stateWith(doc)
    const snap = syntaxTree(s)
    expect(snap.length).toBe(doc.length) // 小文档初始即解析完（< 视口上限）
    const tree = ensureSyntaxTree(s, doc.length, 5000)
    // 树完整时 isDone 短路：返回的就是当前树（同一引用），无任何额外解析
    expect(tree).toBe(snap)
    // findAtomicBlocks 行为与修复前完全一致
    const blocks = findAtomicBlocks(s)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('table')
    expect(blocks[0].from).toBe(0)
    expect(blocks[0].to).toBe(doc.length)
  })

  it('StateField 路径安全：live 大文档 create + docChanged 事务（tr.state）不抛错且识别表格', () => {
    const { doc } = bigDocWithTrailingTable()
    // create：atomicBlockField.create → computeAtomic → findAtomicBlocks(state)
    const s = liveStateWith(doc)
    expect(s.field(atomicBlockField).blocks.some((b) => b.kind === 'table')).toBe(true)
    // docChanged 事务：atomicBlockField.update → computeAtomic(tr.state) → findAtomicBlocks(tr.state)
    // （tr.state 的语法树同样只解析了一部分 —— 修复前此处也漏检）
    const s2 = s.update({ changes: { from: 0, to: 0, insert: 'head\n\n' } }).state
    expect(s2.field(atomicBlockField).blocks.some((b) => b.kind === 'table')).toBe(true)
    // 文档恢复后仍识别（红线①：装饰只读文档，源码不变）
    const s3 = s2.update({ changes: { from: 0, to: 6, insert: '' } }).state
    expect(s3.doc.toString()).toBe(doc)
    expect(s3.field(atomicBlockField).blocks.some((b) => b.kind === 'table')).toBe(true)
  })

  it('降级安全：超大文档 + 极小有界 T 解析不完 → 回退 syntaxTree，不抛错不死等', () => {
    // 100KB 文档：1ms 工作片内必然解析不完（Lezer 吞吐远低于 100MB/s）
    let filler = ''
    while (filler.length < 100_000) filler += FILLER_LINE
    const doc = filler + TABLE
    const s = stateWith(doc)
    expect(syntaxTree(s).length).toBeLessThan(doc.length) // 前提：树不完整
    // 实现用有界 T（findAtomicBlocks 内部），此处直接验证 ensureSyntaxTree 超时返回 null
    const tree = ensureSyntaxTree(s, doc.length, 1)
    expect(tree).toBeNull() // 1ms 解析不完 100KB → null
    // findAtomicBlocks 回退 syntaxTree：不抛错、返回数组（可能漏检，但降级可接受）
    let blocks: ReturnType<typeof findAtomicBlocks> | undefined
    expect(() => {
      blocks = findAtomicBlocks(s)
    }).not.toThrow()
    expect(Array.isArray(blocks)).toBe(true)
  })
})