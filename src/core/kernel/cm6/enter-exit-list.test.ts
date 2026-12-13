// @vitest-environment node
// ============================================================================
// core/kernel/cm6/enter-exit-list.test.ts —— D25：空列表项键位语义（手工命令链）
//
// ★ 规则变更（2026-12-14 用户裁决，设计书 §5.1 / D25）：
//   - 空列表项 + Enter       → 仍续下一项（continueEmptyListItemOnEnter）；
//   - 空列表项 + Shift+Enter  → 退出列表（exitEmptyListItemOnShiftEnter）；
//   - 非空列表项 + Shift+Enter → 项内软换行（defaultKeymap 的 insertNewlineAndIndent）。
//   取代 a92f8d4 / 0d08229 的「空项 Enter 一次退出」旧规则。
//
// 为什么还需要本文件（手工命令链）+ enter-shift-exit.test.ts（真实按键派发）两者：
//   手工链（本文件）在 node 环境快速验证「命令级」语义与放行顺序；但它测不到
//   markdown() 以 Prec.high 注册的官方键位、defaultKeymap 的 Shift+Enter 处理器，
//   也测不到自定义链 Prec.highest 在真实分发下是否先生效 —— 那是上一轮真实 Electron
//   验收的教训（手工拼命令链测不到键位优先级）。真实按键派发的优先级截停由
//   enter-shift-exit.test.ts（真实组件 + KeyboardEvent）覆盖。
//
// pressEnter / pressShiftEnter 分别复刻 kernel.ts buildBaseExtensions 里 Enter 与
// Shift-Enter 的 keymap 绑定顺序，首个返回 true 者截停 —— 即一次真实按键在 CM6
// keymap 下的分发结果，再断言最终 doc 与 selection（不特判测试输入）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  EditorState,
  type EditorState as ES,
  type StateCommand,
  type Transaction,
} from '@codemirror/state'
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { insertNewlineAndIndent } from '@codemirror/commands'
import { buildBaseExtensions, type BaseExtensionOptions } from './kernel'
import {
  oncepadEnter,
  exitEmptyListItemOnShiftEnter,
  continueEmptyListItemOnEnter,
} from './commands'
import { sequenceEnterCommand } from './sequence-cm6'

/** 依次运行命令链，首个返回 true 者截停（与 CM6 keymap 的匹配语义一致） */
function runChain(chain: StateCommand[], state: ES): { state: ES; handled: boolean } {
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

/**
 * 模拟一次 Enter 按键：按 kernel.ts keymap 中 Enter 绑定的顺序依次运行。
 * ★ D25：Enter 链 = oncepadEnter → sequenceEnterCommand → continueEmptyListItemOnEnter
 *   → markdownKeymap 的 insertNewlineContinueMarkup（空项不再在 Enter 上退出）。
 */
function pressEnter(state: ES): { state: ES; handled: boolean } {
  return runChain(
    [
      oncepadEnter,
      sequenceEnterCommand,
      continueEmptyListItemOnEnter,
      insertNewlineContinueMarkup, // markdownKeymap 的 Enter 绑定
    ],
    state,
  )
}

/**
 * 模拟一次 Shift+Enter 按键：★ D25 新增。Shift-Enter 链 =
 * exitEmptyListItemOnShiftEnter（Prec.highest）→ defaultKeymap 的 insertNewlineAndIndent。
 * 空项被 exitEmptyListItemOnShiftEnter 截停（退出）；非空项放行给 insertNewlineAndIndent（软换行）。
 */
function pressShiftEnter(state: ES): { state: ES; handled: boolean } {
  return runChain([exitEmptyListItemOnShiftEnter, insertNewlineAndIndent], state)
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

describe('D25 · 空列表项 Shift+Enter 退出列表（手工命令链）', () => {
  it('仅有一个空无序项：按 Shift+Enter 剥掉 "- "，行变空，光标留行首', () => {
    const { state, handled } = pressShiftEnter(stateWith('- ', 2))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('')
    expect(state.selection.main.head).toBe(0)
  })

  it('多项列表中的空无序项：剥掉当前行标记，前一行保留', () => {
    const doc = '- a\n- '
    const { state, handled } = pressShiftEnter(stateWith(doc, 6))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n')
    expect(state.selection.main.head).toBe(4)
  })

  it('空有序项：剥掉 "2. "，前一行保留', () => {
    const doc = '1. a\n2. '
    const { state, handled } = pressShiftEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n')
    expect(state.selection.main.head).toBe(5)
  })

  it('嵌套列表里的空项：剥掉内层标记但保留行首缩进（对齐 v1.3.2）', () => {
    const doc = '- a\n  - '
    const { state, handled } = pressShiftEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    // 内层 "- " 被剥掉，保留两空格缩进，光标落在缩进后
    expect(state.doc.toString()).toBe('- a\n  ')
    expect(state.selection.main.head).toBe(6)
  })

  it('空格缩进后的空项：保留缩进，光标停在缩进之后', () => {
    const doc = '    - '
    const { state, handled } = pressShiftEnter(stateWith(doc, 6))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('    ')
    expect(state.selection.main.head).toBe(4)
  })

  it('源码模式（默认）与 live 模式行为一致：模式无关', () => {
    const inLive = pressShiftEnter(stateWith('- ', 2, LIVE))
    expect(inLive.state.doc.toString()).toBe('')
    expect(inLive.state.selection.main.head).toBe(0)
  })
})

describe('D25 · 空列表项 Enter 续下一项（手工命令链）', () => {
  it('单个空无序项：按 Enter 续出一个新的空项 "- "（继承符号）', () => {
    const { state, handled } = pressEnter(stateWith('- ', 2))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- \n- ')
    expect(state.selection.main.head).toBe(5)
  })

  it('多项列表中的空项：在当前空项后续出新项，前一行保留', () => {
    const doc = '- a\n- '
    const { state, handled } = pressEnter(stateWith(doc, 6))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n- \n- ')
    expect(state.selection.main.head).toBe(9)
  })

  it('空有序项：续出编号 +1 的新项（2. → 3.）', () => {
    const doc = '1. a\n2. '
    const { state, handled } = pressEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. \n3. ')
    expect(state.selection.main.head).toBe(12)
  })

  it('嵌套空项：续出新项继承行首缩进', () => {
    const doc = '- a\n  - '
    const { state, handled } = pressEnter(stateWith(doc, 8))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n  - \n  - ')
    expect(state.selection.main.head).toBe(13)
  })

  it('序号建议开启 + 空项 Enter：仍续下一项（空项分支不受序号建议开关影响）', () => {
    const doc = '1. a\n2. '
    const { state, handled } = pressEnter(stateWith(doc, 8, SEQ_ON))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. \n3. ')
    expect(state.selection.main.head).toBe(12)
  })

  it('光标在空项行首（标记前）按 Enter 也触发续行', () => {
    const { state, handled } = pressEnter(stateWith('- ', 0))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- \n- ')
    expect(state.selection.main.head).toBe(5)
  })
})

describe('D25 · 非空列表项 Shift+Enter 项内软换行（手工命令链）', () => {
  it('非空无序项：insertNewlineAndIndent 插入软换行，不续新项、不退出', () => {
    const { state, handled } = pressShiftEnter(stateWith('- a', 3))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n')
    expect(state.selection.main.head).toBe(4)
  })

  it('普通段落：软换行（块内换行，不分段）', () => {
    const { state, handled } = pressShiftEnter(stateWith('hello', 5))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('hello\n')
    expect(state.selection.main.head).toBe(6)
  })
})

describe('D25 · 既有 Enter 语义不回归（手工命令链）', () => {
  it('非空无序项：交官方 insertNewlineContinueMarkup 续行', () => {
    const { state, handled } = pressEnter(stateWith('- a', 3))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('- a\n- ')
    // 光标落在续行 "- " 之后（新项行尾）
    expect(state.selection.main.head).toBe(6)
  })

  it('非空有序项：官方续行且编号 +1', () => {
    const { state, handled } = pressEnter(stateWith('1. a', 4))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. ')
    expect(state.selection.main.head).toBe(8)
  })

  it('序号建议开启 + 非空项 Enter：sequenceEnterCommand 续行优先', () => {
    const { state, handled } = pressEnter(stateWith('1. a', 4, SEQ_ON))
    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('1. a\n2. ')
    expect(state.selection.main.head).toBe(8)
  })

  it('普通段落 Enter 不被续行命令拦截（交 oncepadEnter / 默认）', () => {
    // 普通段落无列表前缀 → continueEmptyListItemOnEnter 返回 false，insertNewlineContinueMarkup 亦不处理
    const { handled } = pressEnter(stateWith('hello', 5))
    expect(handled).toBe(false)
  })
})