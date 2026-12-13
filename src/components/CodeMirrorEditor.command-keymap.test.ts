// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.command-keymap.test.ts —— ★ 架构审查 P2：UI 注册
//   命令的键位优先级（registerCommand 带 binding 者必须先于自定义链与官方键位匹配）
//
// 契约（kernel.ts buildBaseExtensions 注释 / registerCommand JSDoc）声称：界面经
// registerCommand 注册的带按键命令「置于内建键位之前，优先匹配」。但 5eb94bb 上
// commandKeymapCompartment 以**默认优先级**注册，而 oncepad 自定义 Enter/Backspace/Tab
// 链以 Prec.highest 注册 —— 契约与实现不符：UI 若注册 Enter/Tab/Backspace 类绑定，
// 会被自定义链静默截停。本文件用真实按键派发锁定修复后的契约：
//
//   (1) UI 命令绑定 Enter：空列表项 / 普通段落按 Enter，命令被调用且截停
//       （文档不走自定义链 / 默认键位的行为）；
//   (2) UI 命令 run 显式返回 false：放行，后续自定义链照常工作（空项续下一项）；
//   (3) UI 命令绑定未占用键（F9）：可触发。
//
// 反自证：本文件先在未改实现的 5eb94bb（仅加 EditorHandle.registerCommand 测试接线）
// 上跑出红 —— (1) 两用例红（Enter 被 Prec.highest 自定义链截停，UI 命令轮不到）；
// (2) 红（同上）；(3) 绿（F9 无竞争绑定，默认优先级也能匹配，不构成反证）。
//
// 夹具与受控同步方式参照 CodeMirrorEditor.keydispatch.test.ts：真实组件 + React act +
// 受控同步，对 .cm-content 派发 KeyboardEvent('keydown', …)，由 CM6 自己跑 keymap 分发。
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

function render(initialText: string): void {
  text = initialText
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'note-cmd-keymap',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta: null,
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
// (1) UI 命令绑定 Enter：先于自定义链与官方键位被匹配（返回 true 截停）
// ---------------------------------------------------------------------------

describe('架构审查 P2 · UI 注册命令的键位优先级（真实按键派发）', () => {
  it('空列表项按 Enter：UI 命令被调用并截停，文档不走自定义链的续项行为', async () => {
    render('- a\n- ')
    let calls = 0
    act(() => {
      ref.current!.registerCommand(
        'test.enter',
        () => {
          calls++
        },
        { key: 'Enter' },
      )
    })
    setCaret(6) // 第二行 "- " 行尾
    await pressKey('Enter')
    expect(calls).toBe(1)
    // 截停：文档与光标都不变（未截停时自定义链 continueEmptyListItemOnEnter 会续出 "- "）
    expect(doc()).toBe('- a\n- ')
    expect(head()).toBe(6)
  })

  it('普通段落按 Enter：UI 命令被调用并截停，文档不走默认换行行为', async () => {
    render('hello')
    let calls = 0
    act(() => {
      ref.current!.registerCommand(
        'test.enter',
        () => {
          calls++
        },
        { key: 'Enter' },
      )
    })
    setCaret(5) // 段落末尾
    await pressKey('Enter')
    expect(calls).toBe(1)
    // 截停：未截停时 defaultKeymap 的 insertNewlineAndIndent 会插入 \n
    expect(doc()).toBe('hello')
    expect(head()).toBe(5)
  })

  // -------------------------------------------------------------------------
  // (2) run 显式返回 false：放行，后续链照常工作
  // -------------------------------------------------------------------------

  it('UI 命令返回 false：放行，空列表项按 Enter 仍由自定义链续出下一项', async () => {
    render('- a\n- ')
    let calls = 0
    act(() => {
      // 返回 boolean 的函数可赋给契约的 () => void；显式 false = 不截停
      const run = (): boolean => {
        calls++
        return false
      }
      ref.current!.registerCommand('test.enter-passthrough', run, { key: 'Enter' })
    })
    setCaret(6)
    await pressKey('Enter')
    expect(calls).toBe(1)
    // 放行后自定义链 continueEmptyListItemOnEnter 生效：续出下一项 "- "
    expect(doc()).toBe('- a\n- \n- ')
    expect(head()).toBe(9)
  })

  // -------------------------------------------------------------------------
  // (3) 未占用键：可触发
  // -------------------------------------------------------------------------

  it('UI 命令绑定未占用键 F9：按 F9 可触发', async () => {
    render('hello')
    let calls = 0
    act(() => {
      ref.current!.registerCommand(
        'test.f9',
        () => {
          calls++
        },
        { key: 'F9' },
      )
    })
    setCaret(0)
    await pressKey('F9')
    expect(calls).toBe(1)
    // 命令不改文档
    expect(doc()).toBe('hello')
  })
})