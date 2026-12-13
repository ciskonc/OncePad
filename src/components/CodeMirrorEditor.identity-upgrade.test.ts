// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.identity-upgrade.test.ts —— 文档切换 vs 草稿身份升级
//   （接线层回归：真实 CodeMirrorEditor + 真实 CM6 headless）
//
// ★ 来源：M1 对抗审查（回归与体验路）P1 —— 新建便签后输入，停笔 ≥2 秒触发自动保存
//   建笔记，App 把 documentId 从草稿会话 id 换成真实笔记 id；组件把它当成「切换
//   文档」调用 kernel.open（EditorState.create）→ 光标归 0、撤销栈清空，继续输入的
//   字符插到文档开头。v1 是 textarea，没有这个行为（迁移回归）。
//
// 锁定的接线契约：
//   (1) draft:N → 真实 id，且文本、元数据都未变 = 身份升级：不重建（光标 / 撤销栈保留）；
//   (2) 除此之外任何 documentId 变化 = 文档切换：重建（保住 M0b P1-10 的跨文件撤销隔离）。
//
// 独立 oracle：读 CM6 的真实 EditorState（doc / selection.main.head / undoDepth），
//   并真实执行 undo / redo 观察文档变化；不读组件的任何返回值。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { undo, redo, undoDepth } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'
import type { FileMeta } from '../core/kernel/ports/fs'
import {
  CodeMirrorEditor,
  createDraftDocumentId,
  DRAFT_DOCUMENT_ID_PREFIX,
  type CodeMirrorEditorProps,
  type EditorHandle,
} from './CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string
let cur: { id: string; fileMeta?: FileMeta | null }

function render(id: string, fileMeta?: FileMeta | null): void {
  cur = { id, fileMeta }
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: id,
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta,
  }
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

/** 受控编辑：改文档后组件经 onChange 回传新文本，再重渲染把新 text 传回去（同 App） */
function edit(from: number, to: number, insert: string, caretAfter: number): void {
  const before = text
  act(() => {
    ref.current!.replaceRange(from, to, insert)
    // 编程式 dispatch 不会像用户敲键那样把光标带到插入内容之后，这里显式摆到输入后的位置
    ref.current!.setSelection(caretAfter)
  })
  expect(text, 'onChange 应回传新文本').not.toBe(before)
  render(cur.id, cur.fileMeta)
}

/** 真实执行一个 CM6 StateCommand（undo / redo），并受控同步 */
function run(cmd: (target: { state: EditorState; dispatch: (tr: Transaction) => void }) => boolean): boolean {
  let ran = false
  act(() => {
    ran = cmd({
      state: ref.current!.getState(),
      dispatch: (tr: Transaction) => ref.current!.dispatch(tr),
    })
  })
  render(cur.id, cur.fileMeta)
  return ran
}

const state = () => ref.current!.getState()
const doc = () => state().doc.toString()
const head = () => state().selection.main.head

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ref = createRef<EditorHandle>()
  text = ''
  cur = { id: '' }
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('草稿会话 id', () => {
  it('带 draft: 前缀，且每次生成的新值互不相同', () => {
    const a = createDraftDocumentId()
    const b = createDraftDocumentId()
    expect(a.startsWith(DRAFT_DOCUMENT_ID_PREFIX)).toBe(true)
    expect(b.startsWith(DRAFT_DOCUMENT_ID_PREFIX)).toBe(true)
    expect(a).not.toBe(b)
  })
})

describe('(1) 草稿身份升级：draft:N → 真实 id，文本与元数据未变 → 不重建', () => {
  it('光标位置、撤销栈、文档内容全部保留；升级后 Ctrl+Z / Ctrl+Y 仍有效', () => {
    text = 'hello'
    render(`${DRAFT_DOCUMENT_ID_PREFIX}1`)
    edit(5, 5, ' world', 11) // 文档 'hello world'，光标 11，撤销深度 1
    expect(doc()).toBe('hello world')
    expect(head()).toBe(11)
    const depthBefore = undoDepth(state())
    expect(depthBefore, '前置：应已有一笔可撤销的输入').toBeGreaterThan(0)

    // 首次自动保存：documentId 换成真实笔记 id，text 与元数据都没变
    render('note-uuid-0001')

    expect(doc()).toBe('hello world')
    expect(head(), '光标不得跳回开头').toBe(11)
    expect(undoDepth(state()), '撤销栈不得被清空').toBe(depthBefore)

    // 真实执行 undo / redo：撤销栈不只是深度没变，内容也确实可回退、可重做
    expect(run(undo)).toBe(true)
    expect(doc()).toBe('hello')
    expect(run(redo)).toBe(true)
    expect(doc()).toBe('hello world')
  })
})

describe('(2) 其余 documentId 变化 = 文档切换 → 重建（光标归 0、撤销栈清空）', () => {
  it('真实 id → 另一真实 id，即使内容完全相同（守住「旧 id 必须是草稿」这一条件）', () => {
    text = 'same'
    render('note-A')
    edit(4, 4, '!', 5) // 'same!'，撤销深度 1，光标 5
    render('note-B')
    expect(doc()).toBe('same!')
    expect(head()).toBe(0)
    expect(undoDepth(state())).toBe(0)
    expect(run(undo), '切换文档后 Ctrl+Z 不得回退上一篇文档的内容').toBe(false)
    expect(doc()).toBe('same!')
  })

  it('草稿 → 新草稿（「未保存草稿」上点新建）', () => {
    text = 'abc'
    render(`${DRAFT_DOCUMENT_ID_PREFIX}1`)
    edit(3, 3, 'd', 4)
    text = ''
    render(createDraftDocumentId())
    expect(doc()).toBe('')
    expect(head()).toBe(0)
    expect(undoDepth(state())).toBe(0)
  })

  it('草稿 → 真实 id，但文本同时变了（保险规则：内容不同就不是身份升级）', () => {
    text = 'abc'
    render(`${DRAFT_DOCUMENT_ID_PREFIX}1`)
    edit(3, 3, 'd', 4)
    text = 'different'
    render('note-X')
    expect(doc()).toBe('different')
    expect(undoDepth(state())).toBe(0)
  })

  it('草稿 → 真实 id，但元数据同时变了（保险规则）', () => {
    text = 'abc'
    render(`${DRAFT_DOCUMENT_ID_PREFIX}1`)
    edit(3, 3, 'd', 4)
    render('note-Y', { encoding: 'utf-8', eol: 'crlf', bom: false })
    expect(doc()).toBe('abcd')
    expect(head()).toBe(0)
    expect(undoDepth(state())).toBe(0)
  })
})
