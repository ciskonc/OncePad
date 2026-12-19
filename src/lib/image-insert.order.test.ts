// @vitest-environment jsdom
// ============================================================================
// lib/image-insert.order.test.ts —— ★ P2-1 多张图片拖拽顺序：真实 EditorView 回归
//
// 缺陷（M3 第 2 路对抗审查 P2-1，审查员用真实 EditorView 探针证实）：
//   CM6 dispatch({ changes }) 不带 selection 时，中性光标经 mapPos 后停在插入点
//   起始位置而非插入文本末尾。App.handleImageDrop 逐张循环 insertImageRef 时，
//   每次都 getSelection() 拿到同一位置（停在插入点），全部落在同一锚点 →
//   后插入的排到前面（拖 3 张 → 文档顺序与拖入顺序完全相反）。
//
// 修复：insertImageRefs 收集成功落盘的引用后一次性插入（单事务 + 顺序天然正确
// + 一次撤销）。本文件在真实 CodeMirrorEditor（真实 EditorView + EditorHandle）
// 里锁定修复后的顺序契约，并用「逐张插入」对照复现根因。
//
// ★ 纪律：新增文件，不改既有测试。锁定的契约：
//   (1) insertImageRefs 一次插入 3 张 → state.doc 中 3 个引用按输入顺序排列
//       （修复主体）；非空文档光标处置入 → 在光标处按输入顺序拼接；
//   (2) 对照：逐张 insertImageRef（旧路径）在 CM6 真实行为下顺序颠倒 ——
//       复现根因，证明「一次性批量插入」是必要修复；insertImageRef 薄封装不改变
//       单张语义（逐张调用仍各自独立事务，光标仍停在插入点，仍会颠倒）。
//
// oracle：只读 EditorHandle.getText() / getState().doc.toString()，不读组件内部。
// 夹具参照 components/CodeMirrorEditor.dirty.test.ts（真实组件 + act 受控回传）。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
  type EditorHandle,
} from '../components/CodeMirrorEditor'
import { insertImageRefs, insertImageRef } from './image-insert'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string

function render(): void {
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'order-test',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta: null,
  }
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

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

const doc = () => ref.current!.getText()

describe('P2-1 · insertImageRefs 真实 EditorView 顺序', () => {
  it('(1) 一次插入 3 张 → 文档顺序 = 输入顺序（修复主体）', () => {
    text = ''
    render()
    act(() => {
      const ok = insertImageRefs(ref.current, [
        { ref: '1.png', alt: 'a' },
        { ref: '2.png', alt: 'b' },
        { ref: '3.png', alt: 'c' },
      ])
      expect(ok).toBe(true)
    })
    render()
    expect(doc()).toBe('![a](1.png)![b](2.png)![c](3.png)')
  })

  it('(1b) 非空文档光标处置入 → 在光标处按输入顺序拼接', () => {
    text = 'hello world'
    render()
    act(() => {
      ref.current!.setSelection(5, 5)
    })
    act(() => {
      insertImageRefs(ref.current, [
        { ref: '1.png', alt: 'a' },
        { ref: '2.png', alt: 'b' },
      ])
    })
    render()
    expect(doc()).toBe('hello![a](1.png)![b](2.png) world')
  })

  it('(2) 对照：逐张 insertImageRef（旧路径）→ CM6 真实行为下顺序颠倒（复现根因）', () => {
    text = ''
    render()
    act(() => {
      insertImageRef(ref.current, '1.png', 'a')
      insertImageRef(ref.current, '2.png', 'b')
      insertImageRef(ref.current, '3.png', 'c')
    })
    render()
    // CM6 dispatch({changes}) 不带 selection：光标停在插入点起始位置（0），每次
    // 插入都落在 0 → 后插入的排前面 → 与拖入顺序相反（P2-1 根因，探针实测）。
    // 此对照锁定 CM6 真实行为，证明「一次性批量插入」是必要修复。
    expect(doc()).toBe('![c](3.png)![b](2.png)![a](1.png)')
  })
})