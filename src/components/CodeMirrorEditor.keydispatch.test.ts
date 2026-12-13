// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.keydispatch.test.ts —— ★ M1-close 接线层：真实按键派发
//   （空列表项 Shift+Enter 退出 + Backspace 标题去标记，走真实 CM6 keymap 而非手工命令链）
//
// ★ D25 规则变更（2026-12-14 用户裁决）：空列表项的「退出列表」键位由 Enter 改为
//   Shift+Enter；空项 Enter 改为续下一项。本文件 (A) 组相应改为派发 Shift+Enter
//   （断言退出行为不变）；(B) 组「序号建议 + 空项 Enter」用例改为断言续行。新规则的
//   完整用例（空项 Enter 续项 / Shift+Enter 退出 / 非空项 Shift+Enter 项内换行）见
//   src/core/kernel/cm6/enter-shift-exit.test.ts。
//
// 为什么需要这个文件（反自证的核心）：
//   既有 enter-exit-list.test.ts 的 pressEnter() 是**手工拼的命令链**，它**不包含
//   markdown() 以 Prec.high(keymap.of(markdownKeymap)) 注册的高优先级键位**，也测不到
//   defaultKeymap 的 Shift+Enter 处理器（insertNewlineAndIndent）。真实 CM6 按键派发里，
//   官方命令与自定义键位的先后由 Prec 决定。本文件用真实 CodeMirrorEditor（持有
//   createCM6Kernel、扩展集单一来源 = 内核 buildBaseExtensions，markdown()/live-preview
//   扩展全部在场）创建 EditorView，对 .cm-content 派发真实 KeyboardEvent，让 CM6 自己跑
//   keymap 分发，断言最终 doc 与光标 —— 覆盖手工链测不到的优先级截停。
//
// 夹具与受控同步方式参照 CodeMirrorEditor.identity-upgrade.test.ts。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
  type EditorHandle,
} from './CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string

interface RenderOpts {
  /** 序号补全总开关 */
  enableSequenceSuggestion?: boolean
  /** Enter 接受序号续行 */
  seqAcceptOnEnter?: boolean
  /** Tab 接受序号续行 */
  seqAcceptOnTab?: boolean
  /** false=源码模式；缺省=live（组件默认） */
  livePreview?: boolean
  /** Typora 式空行（普通段落 Enter 插 \n\n） */
  typoraBlankLine?: boolean
}

function render(initialText: string, opts: RenderOpts = {}): void {
  text = initialText
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'note-u4-keydispatch',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta: null,
    enableSequenceSuggestion: opts.enableSequenceSuggestion,
    seqAcceptOnEnter: opts.seqAcceptOnEnter,
    seqAcceptOnTab: opts.seqAcceptOnTab,
    livePreview: opts.livePreview,
    typoraBlankLine: opts.typoraBlankLine,
  }
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

/** 摆光标（编程式 selection，不触发 docChanged） */
function setCaret(pos: number): void {
  act(() => {
    ref.current!.setSelection(pos)
  })
}

/**
 * 真实按键派发：向 EditorView 的 contentDOM（.cm-content）派发 keydown，
 * 由 CM6 的 keymap facet 自行分发（Prec 排序 → 同键命令队列 → 首个返回 true 截停）。
 * async act 以 flush CM6 在 updateState 非 Idle 时的异步 runHandlers。
 */
async function pressKey(key: string, opts: { shift?: boolean } = {}): Promise<void> {
  const content = host.querySelector('.cm-content') as HTMLElement | null
  if (!content) throw new Error('EditorView 未挂载 .cm-content')
  await act(async () => {
    content.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        shiftKey: opts.shift ?? false,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

const doc = (): string => ref.current!.getState().doc.toString()
const head = (): number => ref.current!.getState().selection.main.head

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ref = createRef<EditorHandle>()
  text = ''
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

// ---------------------------------------------------------------------------
// (A) 空列表项 Shift+Enter 退出列表（D25，2026-12-14 规则裁决；真实按键派发）
//     旧规则「空项 Enter 一次退出」已作废：Enter 改为续下一项（见 enter-shift-exit.test.ts），
//     退出改绑 Shift+Enter。本组断言退出行为本身不变（剥标记、保留缩进、不新建行）。
// ---------------------------------------------------------------------------

describe('D25 接线 · 空列表项 Shift+Enter 退出（真实按键派发）', () => {
  it('多项列表中的空无序项：剥掉当前行 "- "，前一行保留，不新建行', async () => {
    render('- a\n- ')
    setCaret(6) // 第二行 "- " 行尾
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('- a\n')
    expect(head()).toBe(4)
  })

  it('多项列表中的空有序项：剥掉 "2. "，前一行保留', async () => {
    render('1. a\n2. ')
    setCaret(8)
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('1. a\n')
    expect(head()).toBe(5)
  })

  it('嵌套列表里的空项：剥掉内层标记但保留行首缩进', async () => {
    render('- a\n  - ')
    setCaret(8)
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('- a\n  ')
    expect(head()).toBe(6)
  })

  it('Tab/空格缩进后的空项：保留缩进，光标停在缩进之后', async () => {
    render('    - ')
    setCaret(6)
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('    ')
    expect(head()).toBe(4)
  })

  it('仅有一个空无序项：剥掉 "- "，行变空，光标留行首', async () => {
    render('- ')
    setCaret(2)
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('')
    expect(head()).toBe(0)
  })

  it('源码模式（livePreview=false）下空项 Shift+Enter 同样退出（模式无关）', async () => {
    render('- a\n- ', { livePreview: false })
    setCaret(6)
    await pressKey('Enter', { shift: true })
    expect(doc()).toBe('- a\n')
    expect(head()).toBe(4)
  })
})

// ---------------------------------------------------------------------------
// (B) 既有 Enter 语义不被破坏（真实按键派发）
// ---------------------------------------------------------------------------

describe('U4 接线 · 既有 Enter 语义不回归（真实按键派发）', () => {
  it('非空无序项：仍由官方续行（产生 "- " 新项）', async () => {
    render('- a')
    setCaret(3)
    await pressKey('Enter')
    expect(doc()).toBe('- a\n- ')
    expect(head()).toBe(6)
  })

  it('非空有序项：官方续行且编号 +1', async () => {
    render('1. a')
    setCaret(4)
    await pressKey('Enter')
    expect(doc()).toBe('1. a\n2. ')
    expect(head()).toBe(8)
  })

  it('序号建议开启 + 非空项 Enter：sequenceEnterCommand 续行仍优先', async () => {
    render('1. a', { enableSequenceSuggestion: true, seqAcceptOnEnter: true })
    setCaret(4)
    await pressKey('Enter')
    expect(doc()).toBe('1. a\n2. ')
    expect(head()).toBe(8)
  })

  it('序号建议开启 + 空项 Enter：仍续下一项（空项分支不受序号建议影响，D25）', async () => {
    render('1. a\n2. ', { enableSequenceSuggestion: true, seqAcceptOnEnter: true })
    setCaret(8)
    await pressKey('Enter')
    expect(doc()).toBe('1. a\n2. \n3. ')
    expect(head()).toBe(12)
  })

  it('标题行 Enter → 转正文（新行不带 #，oncepadEnter 截停）', async () => {
    render('# t')
    setCaret(3)
    await pressKey('Enter')
    expect(doc()).toBe('# t\n')
    expect(head()).toBe(4)
  })

  it('Typora 空行开启 + 普通段落 Enter → 插空行（oncepadEnter dispatch \\n\\n）', async () => {
    render('hello', { typoraBlankLine: true })
    setCaret(5)
    await pressKey('Enter')
    expect(doc()).toBe('hello\n\n')
    expect(head()).toBe(7)
  })
})

// ---------------------------------------------------------------------------
// (C) 标题 # 的 Backspace 去标记（deleteHeadingMarkupBackward，真实按键派发）
// ---------------------------------------------------------------------------

describe('U4 接线 · 标题 # 的 Backspace 去标记（真实按键派发）', () => {
  it('光标在 "# " 标记区内：Backspace 去掉 "# "，行变正文，光标回行首', async () => {
    render('# hello')
    setCaret(2) // "# |hello"，恰在标记结束处
    await pressKey('Backspace')
    expect(doc()).toBe('hello')
    expect(head()).toBe(0)
  })

  it('光标紧贴 "#" 之后（标记内）：Backspace 同样去掉 "# "', async () => {
    render('## hello')
    setCaret(1) // "#| # hello" → 实际 "## hello" 光标 1
    await pressKey('Backspace')
    expect(doc()).toBe('hello')
    expect(head()).toBe(0)
  })
})