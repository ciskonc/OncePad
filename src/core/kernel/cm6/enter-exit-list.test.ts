// @vitest-environment node
// ============================================================================
// core/kernel/cm6/enter-exit-list.test.ts —— U4：空列表项上 Enter 一次退出列表
//
// ★ M1-close 新增（纪律①）。锁定 §5.1「列表项 + Enter → 续下一项；空项再按 →
//   退出列表」中「空项一次退出」的语义，并对齐 v1.3.2 行为（EditorArea.
//   handleSequenceKeyDown：空列表项 Enter → 剥掉标记、保留前导空白、不新建行）。
//
// 为什么不是只断言命令返回值：任务要求「端到端断言最终文档文本与光标位置」。
// 这里用 pressEnter() 忠实复刻 kernel.ts buildBaseExtensions 里 Enter 的 keymap
// 绑定顺序（oncepadEnter → sequenceEnterCommand → exitEmptyListItemOnEnter →
// markdownKeymap 的 insertNewlineContinueMarkup），首个返回 true 者截停 —— 即一次
// 真实 Enter 按键在 CM6 keymap 下的分发结果，再断言最终 doc 与 selection。
//
// 既有行为不回归：非空项续行 / 有序编号 / 序号建议 Enter 接受 均由 pressEnter 链
// 走真实命令验证（不特判测试输入）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  EditorState,
  type EditorState as ES,
  type StateCommand,
  type Transaction,
} from '@codemirror/state'
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { buildBaseExtensions, type BaseExtensionOptions } from './kernel'
import { oncepadEnter, exitEmptyListItemOnEnter } from './commands'
import { sequenceEnterCommand } from './sequence-cm6'

/**
 * 模拟一次 Enter 按键：按 kernel.ts keymap 中 Enter 绑定的顺序依次运行，
 * 首个返回 true 的命令截停（与 CM6 keymap 的匹配语义一致）。
 */
function pressEnter(state: ES): { state: ES; handled: boolean } {
  const chain: StateCommand[] = [
    oncepadEnter,
    sequenceEnterCommand,
    exitEmptyListItemOnEnter,
    insertNewlineContinueMarkup, // markdownKeymap 的 Enter 绑定
  ]
  for (const cmd of chain) {
    let next = state
    const handled = cmd({
      state,
      dispatch: (tr: Transaction) => {
        next = tr.state
      },
    })
    if (handled) return { state: next, handled: true }
  }
  return { state, handled: false }
}

function stateWith(doc: string, cursor?: number, opts: BaseExtensionOptions = {}): ES {
  const s = EditorState.create({ doc, extensions: buildBaseExtensions(opts) })
  if (cursor !== undefined) return s.update({ selection: { anchor: cursor } }).state
  return s
}

const SEQ_ON: BaseExtensionOptions = {
  sequenceOptions: { enabled: true, acceptOnEnter: true, acceptOnTab: true },
}
const LIVE: BaseExtensionOptions = {
  livePreviewOptions: { mode: 'live', cursorReveal: true },
}

describe('U4 · 空列表项 Enter 一次退出（§5.1；端到端断言 doc + 光标）', () => {
  it('仅有一个空无序项：按 Enter 剥掉 "- "，行变空，光标留行首', () => {
    const { state, handled } = pressEnter(stateWith('- ', 2))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('')
    expect(state.selection.main.head).toBe(0)
  })

  it('多项列表中的空无序项：剥掉当前行标记，前一行保留', () => {
    // "1. a" 换行后第二行是空项 "- "（光标行尾 = doc 长度 6）
    const doc = '- a\n- '
    const { state, handled } = pressEnter(stateWith(doc, 6))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n')
    expect(state.selection.main.head).toBe(4)
  })

  it('空有序项：剥掉 "2. "，前一行保留', () => {
    const doc = '1. a\n2. '
    const { state, handled } = pressEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n')
    expect(state.selection.main.head).toBe(5)
  })

  it('嵌套列表里的空项：剥掉内层标记但保留行首缩进（对齐 v1.3.2）', () => {
    const doc = '- a\n  - '
    const { state, handled } = pressEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    // 内层 "- " 被剥掉，保留两空格缩进，光标落在缩进后
    expect(state.doc.toString()).toBe('- a\n  ')
    expect(state.selection.main.head).toBe(6)
  })

  it('Tab/空格缩进后的空项：保留缩进，光标停在缩进之后', () => {
    const doc = '    - '
    const { state, handled } = pressEnter(stateWith(doc, 6))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('    ')
    expect(state.selection.main.head).toBe(4)
  })

  it('源码模式（默认）与 live 模式行为一致：模式无关', () => {
    const inLive = pressEnter(stateWith('- ', 2, LIVE))
    expect(inLive.state.doc.toString()).toBe('')
    expect(inLive.state.selection.main.head).toBe(0)
  })
})

describe('U4 · 非空列表项与既有行为不受影响', () => {
  it('非空无序项：不退出，交官方 insertNewlineContinueMarkup 续行', () => {
    const { state, handled } = pressEnter(stateWith('- a', 3))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n- ')
    // 光标落在续行 "- " 之后（新项行尾）
    expect(state.selection.main.head).toBe(6)
  })

  it('非空有序项：官方续行且编号 +1（renumber 不受 U4 影响）', () => {
    const { state, handled } = pressEnter(stateWith('1. a', 4))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. ')
    expect(state.selection.main.head).toBe(8)
  })

  it('序号建议开启 + 非空项 Enter：sequenceEnterCommand 续行优先于退出命令', () => {
    const { state, handled } = pressEnter(stateWith('1. a', 4, SEQ_ON))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. ')
    expect(state.selection.main.head).toBe(8)
  })

  it('序号建议开启 + 空项 Enter：仍一次退出（空项分支优先于序号续行）', () => {
    const doc = '1. a\n2. '
    const { state, handled } = pressEnter(stateWith(doc, 8, SEQ_ON))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n')
    expect(state.selection.main.head).toBe(5)
  })

  it('光标在空项行首（标记前）也触发退出：剥掉整段标记', () => {
    const { state, handled } = pressEnter(stateWith('- ', 0))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('')
    expect(state.selection.main.head).toBe(0)
  })

  it('普通段落 Enter 不被退出命令拦截（交 oncepadEnter / 默认）', () => {
    // 普通段落无列表前缀 → exitEmptyListItemOnEnter 返回 false；此处验证 handled=false
    const { handled } = pressEnter(stateWith('hello', 5))
    expect(handled).toBe(false)
  })
})