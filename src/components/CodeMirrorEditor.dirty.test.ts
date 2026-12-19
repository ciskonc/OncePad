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

// ============================================================================
// M2-e 时序修复回归：handleExternalReload 的 markSaved 必须晚于内核文本对齐
// ============================================================================
// 缺陷（主 agent 审阅发现）：外部重载时 documentId 不变，同文档的文本同步在
// CodeMirrorEditor 的 effect 里做（view.dispatch 整体替换，不重置基线）。若
// markSaved 在内核文本对齐前同步执行，基线会被设成重载前的旧文本，随后内核换成
// 重载内容 → dirty() 误为 true（下次重渲染即误报未保存）。修复：先
// handle.setText(重载内容) 对齐内核，再 markSaved() 刷新基线。下面两例锁定该
// 顺序契约依赖的 EditorHandle.setText / markSaved 行为。
describe('M2-e 时序修复 · 先对齐文本、再 markSaved', () => {
  it('setText 对齐内核后 dirty()=true，紧接着 markSaved() 后 dirty()=false', () => {
    text = 'hello'
    render('file-a')
    expect(dirty()).toBe(false)
    // 第一步：handle.setText 把内核文本对齐到重载内容（写 lastTextRef + dispatch 整体替换）
    act(() => {
      ref.current!.setText('hello world')
    })
    expect(doc()).toBe('hello world')
    expect(dirty(), '文本已对齐但基线未刷新 → dirty=true').toBe(true)
    // 第二步：markSaved 把基线设为对齐后的内容
    act(() => {
      ref.current!.markSaved()
    })
    expect(dirty(), '基线刷新到对齐后内容 → dirty=false').toBe(false)
  })

  it('缺陷对照：markSaved 早于文本对齐（基线=旧文本）→ 内核换内容后 dirty() 误为 true', () => {
    text = 'old'
    render('file-a')
    expect(dirty()).toBe(false)
    // 缺陷顺序：内核还是 'old' 时就 markSaved（基线=old），随后内核被换成 'new'
    act(() => {
      ref.current!.markSaved()
    })
    act(() => {
      ref.current!.setText('new')
    })
    // 'new' !== 基线 'old' → dirty 误为 true（这正是修复要消除的误报路径）
    expect(dirty()).toBe(true)
  })
})

// ============================================================================
// P1-1 保存竞态修复回归：markSaved(savedText) 基线 = 实际落盘文本
// ============================================================================
// 缺陷（三路对抗审查 P1-1）：旧 markSaved() 无参数，把基线设为内核「此刻」文本。
// 三个保存路径（handleSaveToFile / handleUnsavedDialogSave / handleSaveAs）都在
// await saveFile(...) 返回之后才调 markSaved() —— 等待期间用户继续输入时，基线被
// 设成含未落盘新输入的文本 → dirty() 误判 false → 关窗 / 切换文档不弹「未保存」
// → 静默丢数据（文件模式无自动保存兜底）。
// 修复：markSaved(savedText?) —— 传参时基线 = 传参值（发起保存时捕获、实际落盘的
// 文本）；不传参时基线 = 当前文本（与旧行为完全一致）。
describe('P1-1 保存竞态修复 · markSaved(savedText) 基线 = 落盘文本', () => {
  it('保存期间继续输入仍判 dirty（修复前：基线=当前文本 → 误判已保存）', () => {
    text = 'T1'
    render('file-a')
    expect(dirty()).toBe(false)
    // 模拟保存 await 期间用户继续输入：内核文本变为 NEWT1（React text 经 onChange 同步）
    act(() => {
      ref.current!.setText('NEWT1')
    })
    render('file-a')
    expect(doc()).toBe('NEWT1')
    expect(dirty(), '前置：输入后应为 dirty').toBe(true)
    // 保存返回：传入实际落盘文本（'T1' = 发起保存时捕获的 React 文本）
    act(() => {
      ref.current!.markSaved('T1')
    })
    // 修复后：基线='T1' ≠ 当前 'NEWT1' → dirty 保持 true（未落盘部分不被吞掉）
    // 修复前：markSaved 忽略参数 → 基线='NEWT1' → dirty=false → 静默丢数据
    expect(dirty()).toBe(true)
  })

  it('对照：无并发输入时 markSaved(落盘文本) 后 dirty() = false', () => {
    text = 'T1'
    render('file-a')
    act(() => {
      ref.current!.markSaved('T1')
    })
    expect(dirty()).toBe(false)
  })

  it('EditorHandle.markSaved 透传：传参基线=传参值，不传参基线=当前文本', () => {
    text = 'cur'
    render('file-a')
    act(() => {
      ref.current!.setText('cur-edited')
    })
    render('file-a')
    expect(dirty()).toBe(true)
    // 传参：基线='saved' ≠ 当前 'cur-edited' → 仍 dirty
    act(() => {
      ref.current!.markSaved('saved')
    })
    expect(dirty(), '传参时基线=传参值，与当前文本不同则仍 dirty').toBe(true)
    // 不传参：基线=当前文本 → dirty 归 false（旧行为）
    act(() => {
      ref.current!.markSaved()
    })
    expect(dirty(), '不传参时基线=当前文本 → dirty 归 false').toBe(false)
  })
})
