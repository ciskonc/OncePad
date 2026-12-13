// @vitest-environment node
// ============================================================================
// core/kernel/cm6/kernel.test.ts —— CM6 内核单测（设计书 §5 语义 / §3.2 契约）
//
// 覆盖（M0b 验收）：Enter/Backspace 语义、序号补全、搜索替换、大纲、FileMeta、
// detectFeatures、dirty/applyPatch。headless（EditorState）驱动，无需 DOM。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState, type EditorState as ES, type StateCommand, type Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { undoDepth, undo } from '@codemirror/commands'
import {
  markdown,
  markdownLanguage,
  insertNewlineContinueMarkup,
  deleteMarkupBackward,
} from '@codemirror/lang-markdown'
import {
  createCM6Kernel,
  buildBaseExtensions,
  findMatches,
  createSearchSession,
  extractOutline,
  oncepadEnter,
  headingLevelAtPos,
  computeSequenceGhost,
  sequenceEnterCommand,
  sequenceOptionsFacet,
  sequenceOptionsField,
} from './index'
import { parseListPrefix, nextListPrefix } from '../../feature/sequence'
import type { FileMeta } from '../ports/fs'

/** 以 headless 方式执行一个 StateCommand，返回新 state 与是否处理。
 *  StateCommand.dispatch 接收 Transaction；Transaction.state 即应用后的新状态。 */
function runCommand(cmd: StateCommand, state: ES): { state: ES; handled: boolean } {
  let next = state
  const handled = cmd({
    state,
    dispatch: (tr: Transaction) => {
      next = tr.state
    },
  })
  return { state: next, handled }
}

function stateWith(doc: string, cursor?: number): ES {
  const s = EditorState.create({ doc, extensions: buildBaseExtensions() })
  if (cursor !== undefined) return s.update({ selection: { anchor: cursor } }).state
  return s
}

describe('CM6 kernel · 文档与保真元数据', () => {
  it('open 记录 FileMeta 并可取回', () => {
    const k = createCM6Kernel()
    const meta: FileMeta = { encoding: 'gbk', eol: 'crlf', bom: false }
    k.open({ text: 'hello', meta })
    expect(k.getText()).toBe('hello')
    expect(k.fileMeta).toEqual(meta)
    expect(k.dirty()).toBe(false)
  })

  it('dirty 在编辑后为 true，markSaved 后归 false', () => {
    const k = createCM6Kernel('abc')
    expect(k.dirty()).toBe(false)
    k.applyPatch([{ from: 3, to: 3, text: 'd' }])
    expect(k.getText()).toBe('abcd')
    expect(k.dirty()).toBe(true)
    k.markSaved()
    expect(k.dirty()).toBe(false)
  })

  it('applyPatch 批量应用为单事务', () => {
    const k = createCM6Kernel('hello world')
    k.applyPatch([
      { from: 0, to: 5, text: 'HELLO' },
      { from: 6, to: 11, text: 'WORLD' },
    ])
    expect(k.getText()).toBe('HELLO WORLD')
  })

  it('setMode("live") 在 M1 生效（装饰层落地，§4.3）', () => {
    // ★ M1 变更（主 agent 授权更新的**唯一一处既有测试**）：
    //   M0b 时期 live 装饰层未实现，setMode('live') 故意抛错防误用（过渡性护栏）。
    //   M1 的目标就是把 live preview 落地（设计书 §4.3 decoration, never transformation），
    //   该断言按设计到期失效 —— 不是规格冲突，是过渡状态结束。
    //   按纪律①「实施会话不得改既有测试」，此修改由主 agent 执行并单独记录在案。
    const k = createCM6Kernel('')
    expect(() => k.setMode('live')).not.toThrow()
    expect(k.getMode()).toBe('live')
    k.setMode('source')
    expect(k.getMode()).toBe('source')
  })
})

describe('CM6 kernel · Enter / Backspace 语义（设计书 §5）', () => {
  it('标题行 Enter → 转正文（新行无 #），命令拦截', () => {
    const s = stateWith('# Title', 7) // 光标在行尾
    expect(headingLevelAtPos(s, 7)).toBe(1)
    const { state: s2, handled } = runCommand(oncepadEnter, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('# Title\n')
  })

  it('setext 标题行 Enter → 转正文', () => {
    const s = stateWith('Title\n=====')
    // 光标放在下划线行尾
    const underlineLine = s.doc.line(2)
    const s2 = s.update({ selection: { anchor: underlineLine.to } }).state
    expect(headingLevelAtPos(s2, underlineLine.to)).toBeGreaterThanOrEqual(1)
    const { handled } = runCommand(oncepadEnter, s2)
    expect(handled).toBe(true)
  })

  it('普通段落 Enter → oncepadEnter 放行（返回 false，交默认插单个 \\n）', () => {
    const s = stateWith('hello world', 5)
    expect(headingLevelAtPos(s, 5)).toBe(0)
    const { handled } = runCommand(oncepadEnter, s)
    expect(handled).toBe(false)
  })

  it('列表项 Enter → 官方 insertNewlineContinueMarkup 续行', () => {
    const s = stateWith('- item', 6) // 光标在行尾
    const { state: s2, handled } = runCommand(insertNewlineContinueMarkup, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('- item\n- ')
  })

  it('Backspace 在列表标记 "- " 之后 → deleteMarkupBackward 去标记', () => {
    const s = stateWith('- item', 2) // 光标在 "- " 之后
    const { state: s2, handled } = runCommand(deleteMarkupBackward, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('item')
  })

  it('Backspace 在引用标记 "> " 之后 → deleteMarkupBackward 去标记', () => {
    const s = stateWith('> quote', 2) // 光标在 "> " 之后
    const { state: s2, handled } = runCommand(deleteMarkupBackward, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('quote')
  })

  // ★ 事实修正（M0b 源码实测）：设计书 §5.1 假设 deleteMarkupBackward 处理 "#/-/>"，
  //   但 @codemirror/lang-markdown 的 getContext 只收集 ListItem/Blockquote 节点 ——
  //   ATX 标题的 "#" 不在其覆盖范围（对 "# Title" 返回 false）。该行为诚实固化在此，
  //   标题 # 的 Backspace 删除如需实现留 M1 自定义命令（见 M0B-IMPLEMENTATION.md）。
  it('ATX 标题 "#" 不被 deleteMarkupBackward 处理（官方仅覆盖列表/引用）', () => {
    const s = stateWith('# Title', 2)
    const { handled } = runCommand(deleteMarkupBackward, s)
    expect(handled).toBe(false)
  })
})

describe('CM6 kernel · 搜索替换（§3.2 / §3.4）', () => {
  it('findMatches 字面量 / 大小写 / 全词 / 正则', () => {
    const text = 'Hello hello HELLO world'
    expect(findMatches(text, 'hello').matches).toHaveLength(3) // 默认不敏感
    expect(findMatches(text, 'hello', { caseSensitive: true }).matches).toHaveLength(1)
    expect(findMatches(text, 'hello', { wholeWord: true }).matches).toHaveLength(3)
    expect(findMatches(text, 'H\\w+o', { regex: true }).matches.length).toBeGreaterThanOrEqual(2)
    // 行号正确
    const m = findMatches('aaa\nbbb\nccc', 'bbb').matches
    expect(m[0].line).toBe(1)
  })

  it('findMatches 过滤零宽匹配（a* 不死循环）', () => {
    const { matches } = findMatches('aaa', 'a*')
    expect(matches.every((m) => m.to > m.from)).toBe(true)
  })

  it('SearchSession next/prev 遵循 navAnchor 语义（含回卷）', () => {
    const k = createCM6Kernel('foo bar foo baz foo') // foo @ 0, 8, 16
    const session = k.search('foo', {})
    expect(session.matches).toHaveLength(3)
    // next：anchor=-1 起步，逐个向后；到尾后回卷到第一个
    expect(session.next()?.from).toBe(0) // anchor=0
    expect(session.next()?.from).toBe(8) // anchor=8
    expect(session.next()?.from).toBe(16) // anchor=16
    expect(session.next()?.from).toBe(0) // 回卷 → 第一个
    // prev：从 anchor=0 找 from<0 无 → 回卷到最后；再逐个向前
    expect(session.prev()?.from).toBe(16) // anchor=16
    expect(session.prev()?.from).toBe(8) // anchor=8
  })

  it('replaceCurrent 替换当前匹配并重算', () => {
    const k = createCM6Kernel('cat cat cat')
    const session = k.search('cat', {})
    session.next() // 定位第一个
    const ok = session.replaceCurrent('dog')
    expect(ok).toBe(true)
    expect(k.getText()).toBe('dog cat cat')
  })

  it('replaceAll 全量替换并返回数量', () => {
    const k = createCM6Kernel('a b a b a')
    const session = k.search('a', {})
    const count = session.replaceAll('z')
    expect(count).toBe(3)
    expect(k.getText()).toBe('z b z b z')
  })
})

describe('CM6 kernel · 大纲（Lezer tree，§3.4）', () => {
  it('提取 ATX 与 setext 标题，级别与行号正确', () => {
    const k = createCM6Kernel('# H1\ntext\n## H2\n\nSetext\n======\n')
    const outline = extractOutline(k.state)
    expect(outline.map((o) => [o.level, o.text])).toEqual([
      [1, 'H1'],
      [2, 'H2'],
      [1, 'Setext'],
    ])
    expect(outline[0].line).toBe(0)
    expect(outline[2].line).toBe(4)
  })

  it('围栏代码块内的 # 不误判为标题', () => {
    const k = createCM6Kernel('```md\n# not a heading\n```\n# real')
    const outline = extractOutline(k.state)
    expect(outline).toHaveLength(1)
    expect(outline[0].text).toBe('real')
  })
})

describe('CM6 kernel · 序号补全（sequence.ts 9 模式接入）', () => {
  it('computeLinePrefix 经注册回调产出下一序号', () => {
    const k = createCM6Kernel('')
    k.onLinePrefixSuggestion((line) => {
      const cur = parseListPrefix(line)
      if (!cur) return null
      const next = nextListPrefix(cur)
      return next ? { prefix: next, kind: 'number' } : null
    })
    expect(k.computeLinePrefix('1. hello')?.prefix).toBe('2. ')
    expect(k.computeLinePrefix('- item')?.prefix).toBe('- ')
    expect(k.computeLinePrefix('plain text')).toBeNull()
  })

  it('dispose 回调后不再产出建议', () => {
    const k = createCM6Kernel('')
    const d = k.onLinePrefixSuggestion((line) => {
      const cur = parseListPrefix(line)
      const next = cur ? nextListPrefix(cur) : null
      return next ? { prefix: next, kind: 'number' } : null
    })
    d.dispose()
    expect(k.computeLinePrefix('1. x')).toBeNull()
  })
})

describe('CM6 kernel · 特性探测（§7 懒加载接缝）', () => {
  it('detectFeatures 识别图片/图表/数学/表格/本地资源', () => {
    const k = createCM6Kernel('')
    k.open({ text: '![img](./a.png)\n```mermaid\ngraph TD\n```\n$$x^2$$\n', meta: { encoding: 'utf-8', eol: 'lf', bom: false } })
    const f = k.detectFeatures()
    expect(f.hasImage).toBe(true)
    expect(f.hasDiagram).toBe(true)
    expect(f.hasMath).toBe(true)
    expect(f.hasLocalAsset).toBe(true)
    expect(f.hasPluginSyntax).toBe(false)
  })

  it('纯文本无重特征', () => {
    const k = createCM6Kernel('just some plain text')
    const f = k.detectFeatures()
    expect(f.hasImage).toBe(false)
    expect(f.hasDiagram).toBe(false)
    expect(f.hasMath).toBe(false)
  })
})

describe('CM6 kernel · markdown 语言装载', () => {
  it('buildBaseExtensions 含 markdown 语法，syntaxTree 可用', () => {
    const s = stateWith('# a\n- b')
    expect(headingLevelAtPos(s, 1)).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// ★ 对抗审查修复回归（P0-1 / P0-2 / P1-5 / P1-10）
// ---------------------------------------------------------------------------

describe('P0-1 · 软换行（lineWrapping）', () => {
  it('buildBaseExtensions 启用 EditorView.lineWrapping（扩展单一来源含软换行）', () => {
    const exts = buildBaseExtensions()
    // CM6 默认不软换行；中文便签的无空格长段落会水平滚动。lineWrapping 必须在
    // 基础扩展集内（UI 不再另配），否则 .cm-content 度量错乱。
    expect(exts).toContain(EditorView.lineWrapping)
  })

  it('逻辑行数按 \\n 计算，不受软换行影响', () => {
    // 软换行只影响视觉折行，doc.lines 始终是逻辑行数
    const k = createCM6Kernel('a\nb\nc')
    expect(k.state.doc.lines).toBe(3)
  })
})

describe('P0-2 · 大纲委托内核契约', () => {
  it('kernel.getOutline 返回 Lezer tree 大纲（含 setext，替代正则）', () => {
    const k = createCM6Kernel('# H1\ntext\n## H2\n\nSetext\n======\n')
    const outline = k.getOutline()
    expect(outline.map((o) => [o.level, o.text])).toEqual([
      [1, 'H1'],
      [2, 'H2'],
      [1, 'Setext'],
    ])
  })

  it('~~~ 围栏代码块内的 # 不误判（正则版漏解析，Lezer 版修复）', () => {
    const k = createCM6Kernel('~~~md\n# not a heading\n~~~\n# real')
    const outline = k.getOutline()
    expect(outline).toHaveLength(1)
    expect(outline[0].text).toBe('real')
  })
})

describe('P1-5 · 序号补全幽灵预览 + 空项退出列表', () => {
  const opts = { enabled: true, acceptOnEnter: true, acceptOnTab: true }
  const seqState = (doc: string, cursor: number): ES =>
    EditorState.create({
      doc,
      extensions: [sequenceOptionsFacet.of(opts), sequenceOptionsField],
    }).update({ selection: { anchor: cursor } }).state

  it('computeSequenceGhost：行尾有序号 → 幽灵为下一序号', () => {
    const s = seqState('1. hello', 8) // '1. hello' 长度 8，光标在行尾
    const ghost = computeSequenceGhost(s, opts)
    expect(ghost).not.toBeNull()
    expect(ghost?.next).toBe('2. ')
    expect(ghost?.lineTo).toBe(8)
  })

  it('computeSequenceGhost：空列表项 → 无幽灵（Enter 应退出列表）', () => {
    const s = seqState('1. ', 3)
    expect(computeSequenceGhost(s, opts)).toBeNull()
  })

  it('computeSequenceGhost：未启用 / 光标不在行尾 → 无幽灵', () => {
    const s = seqState('1. hello', 8)
    expect(computeSequenceGhost(s, { ...opts, enabled: false })).toBeNull()
    const mid = seqState('1. hello', 4) // 光标在行中
    expect(computeSequenceGhost(mid, opts)).toBeNull()
  })

  it('sequenceEnterCommand：非空项行尾 Enter → 续下一序号', () => {
    const s = seqState('1. hello', 8)
    const { state: s2, handled } = runCommand(sequenceEnterCommand, s)
    expect(handled).toBe(true)
    expect(s2.doc.toString()).toBe('1. hello\n2. ')
  })

  it('sequenceEnterCommand：空列表项 Enter → 放行（交官方命令退出列表）', () => {
    const s = seqState('1. ', 3)
    const { handled } = runCommand(sequenceEnterCommand, s)
    // 返回 false → markdownKeymap 的 insertNewlineContinueMarkup 删标记退出列表
    expect(handled).toBe(false)
  })

  it('sequenceEnterCommand：acceptOnEnter=false → 放行（Tab 才接受）', () => {
    const s = EditorState.create({
      doc: '1. hello',
      extensions: [
        sequenceOptionsFacet.of({ enabled: true, acceptOnEnter: false, acceptOnTab: true }),
        sequenceOptionsField,
      ],
    }).update({ selection: { anchor: 8 } }).state
    const { handled } = runCommand(sequenceEnterCommand, s)
    expect(handled).toBe(false)
  })
})

describe('P1-10 · 跨文件撤销隔离', () => {
  const meta: FileMeta = { encoding: 'utf-8', eol: 'lf', bom: false }

  it('open 重建 state → history 清空，旧文档编辑不可撤销进新文档', () => {
    const k = createCM6Kernel('AAA')
    k.applyPatch([{ from: 3, to: 3, text: 'BBB' }])
    expect(k.getText()).toBe('AAABBB')
    expect(undoDepth(k.state)).toBeGreaterThan(0) // 有撤销栈

    // 切换到新文档（打开 B）：kernel.open 重建 state，history 随之清空
    k.open({ text: 'B', meta })
    expect(k.getText()).toBe('B')
    expect(undoDepth(k.state)).toBe(0) // ★ history 已清空

    // 此时 undo 不应把旧文档（AAA/AAABBB）回退进来
    const r = runCommand(undo, k.state)
    expect(r.state.doc.toString()).toBe('B')
  })

  it('同文档编辑仍可撤销（隔离不误伤正常 undo）', () => {
    const k = createCM6Kernel('hello')
    k.applyPatch([{ from: 5, to: 5, text: ' world' }])
    expect(k.getText()).toBe('hello world')
    const r = runCommand(undo, k.state)
    expect(r.state.doc.toString()).toBe('hello')
  })
})