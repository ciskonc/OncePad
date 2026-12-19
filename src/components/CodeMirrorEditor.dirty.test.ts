// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.dirty.test.ts —— M2-e dirty 契约接线（U 系列前置 5）
//
// ★ 锁定 dirty 的「真相源 = 内核」契约：App 侧 isFileDirty 改读
//   editorRef.current?.dirty()（内核 kernel.dirty() = 当前文本 !== 保存基线）。
//   本文件用真实 CodeMirrorEditor + 真实 EditorHandle 验证 dirty() 的三条语义：
//     (1) 编辑（replaceRange / applyPatch）后 dirty() = true；
//     (2) markSaved() 后 dirty() = false（保存基线刷新）；
//     (3) 打开新文档（documentId 变化 → kernel.open 重建）后 dirty() = false
//         （基线随 open 重置，杜绝「打开 A 未保存 → 打开 B 仍显示 dirty」）。
//
// 独立 oracle：只读 EditorHandle.dirty() / getText()，不读组件内部状态。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { FileMeta } from '../core/kernel/ports/fs'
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

const dirty = () => ref.current!.dirty()
const doc = () => ref.current!.getText()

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

describe('dirty 契约接线（真相源 = 内核 kernel.dirty()）', () => {
  it('打开文档后初始 dirty() = false（基线 = 打开文本）', () => {
    text = 'hello world'
    render('file-a')
    expect(doc()).toBe('hello world')
    expect(dirty()).toBe(false)
  })

  it('replaceRange 编辑后 dirty() = true', () => {
    text = 'hello'
    render('file-a')
    act(() => {
      ref.current!.replaceRange(5, 5, ' world')
    })
    render('file-a') // 受控回传后重渲染（同 App）
    expect(doc()).toBe('hello world')
    expect(dirty()).toBe(true)
  })

  it('applyPatch 编辑后 dirty() = true（契约接线：替换落内核单事务）', () => {
    text = 'cat cat cat'
    render('file-a')
    act(() => {
      ref.current!.applyPatch([
        { from: 0, to: 3, text: 'dog' },
        { from: 8, to: 11, text: 'dog' },
      ])
    })
    render('file-a')
    expect(doc()).toBe('dog cat dog')
    expect(dirty()).toBe(true)
  })

  it('markSaved() 后 dirty() = false（保存基线刷新）', () => {
    text = 'hello'
    render('file-a')
    act(() => {
      ref.current!.replaceRange(5, 5, '!')
    })
    render('file-a')
    expect(dirty()).toBe(true)
    act(() => {
      ref.current!.markSaved()
    })
    expect(dirty()).toBe(false)
  })

  it('打开新文档（documentId 变化 → kernel.open）后 dirty() = false', () => {
    text = 'draft content'
    render('file-a')
    act(() => {
      ref.current!.replaceRange(0, 0, 'X')
    })
    render('file-a')
    expect(dirty(), '前置：编辑 A 后应为 dirty').toBe(true)

    // 切换到新文档：documentId 变化触发 kernel.open，基线随新文本重置
    text = 'fresh note'
    render('file-b')
    expect(doc()).toBe('fresh note')
    expect(dirty(), '打开新文档后基线重置，不得残留上一篇的 dirty').toBe(false)
  })
})