// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.image-drop.test.ts —— ★ M3-c 粘贴 / 拖拽图片接线
//   （m3-plan §2.1 / §2 M3-c；设计书 §9.2）
//
// 用真实 CodeMirrorEditor（持有 createCM6Kernel，扩展集单一来源 = 内核
// buildBaseExtensions + registerUIExtension 注入的 domEventHandlers）创建
// EditorView，向 .cm-content 派发**带假 clipboardData / dataTransfer 的
// paste / drop 事件**，断言：
//   - 纯图片粘贴 → onImagePaste 调一次（拿到 File）且 defaultPrevented；
//   - 带 text/plain 的粘贴（图片 + 文本共存）→ onImagePaste 不调（文本交 CM6 默认）；
//   - 纯文本粘贴 → onImagePaste 不调、文本正常插入（既有行为不回归）；
//   - 拖入图片 → onImageDrop 调一次（拿到 files）且 defaultPrevented，且事件
//     被 stopPropagation（不冒泡到祖先 —— 阻断 App「拖拽打开文件」误把图片当文件）；
//   - 拖入非图片 → onImageDrop 不调、事件正常冒泡（保留拖拽打开 .md 等文本文件）。
//
// 事件构造说明：jsdom 的 ClipboardEvent / DragEvent 构造器不支持 clipboardData /
// dataTransfer 选项，故用通用 Event + Object.defineProperty 注入（CM6 只读属性，
// 不 instanceof 检查）；dispatch 到 .cm-content（CM6 contentDOM），事件经
// eventBelongsToEditor（bubbles + target 在 contentDOM 内）后进入 runHandlers。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CodeMirrorEditor, type CodeMirrorEditorProps, type EditorHandle } from './CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string

interface RenderOpts {
  onImagePaste?: (file: File) => void
  onImageDrop?: (files: File[]) => void
}

function render(initialText: string, opts: RenderOpts = {}): void {
  text = initialText
  const props = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'note-u4-imagedrop',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta: null,
    onImagePaste: opts.onImagePaste,
    onImageDrop: opts.onImageDrop,
  } as CodeMirrorEditorProps
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

const doc = (): string => ref.current!.getState().doc.toString()

function contentEl(): HTMLElement {
  const c = host.querySelector('.cm-content') as HTMLElement | null
  if (!c) throw new Error('EditorView 未挂载 .cm-content')
  return c
}

/** 构造带假 clipboardData 的 paste 事件（items = 图片文件项；text = text/plain 内容） */
function makePasteEvent(files: File[], plainText: string): Event {
  // 模拟 DataTransferItemList：array-like（length + 数字索引；TS lib.dom 声明的是
  // 索引签名 [index: number]: DataTransferItem 而非 item() 方法，实现侧用 items[i]）
  const items = files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f }))
  const clipboardData = {
    items,
    files,
    getData: (type: string) => (type === 'text/plain' ? plainText : ''),
  }
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: clipboardData, configurable: true })
  return event
}

/** 构造带假 dataTransfer 的 drop 事件 */
function makeDropEvent(files: File[]): Event {
  const dataTransfer = { files, items: [], getData: () => '', types: [] }
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer, configurable: true })
  return event
}

function imageFile(name = 'shot.png', type = 'image/png'): File {
  // 最小合法 PNG 头字节（仅占位，内容不参与断言）
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], name, { type })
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

// ---------------------------------------------------------------------------
// (A) paste：图片项拦截 vs 文本放行
// ---------------------------------------------------------------------------

describe('M3-c · paste 图片拦截与文本放行', () => {
  it('纯图片粘贴：onImagePaste 调一次（拿到 File）且 defaultPrevented，文档不写入', async () => {
    const onImagePaste = vi.fn()
    render('', { onImagePaste })
    const file = imageFile('clip.png', 'image/png')
    const event = makePasteEvent([file], '')
    await act(async () => {
      contentEl().dispatchEvent(event)
    })
    expect(onImagePaste).toHaveBeenCalledTimes(1)
    expect(onImagePaste.mock.calls[0]![0]).toBe(file)
    expect(event.defaultPrevented).toBe(true)
    // CM6 内置 paste 未执行 → 文档保持原样（图片不以文本形式落入文档）
    expect(doc()).toBe('')
  })

  it('图片 + text/plain 共存：onImagePaste 不调（文本优先，交 CM6 默认粘贴）', async () => {
    const onImagePaste = vi.fn()
    render('', { onImagePaste })
    await act(async () => {
      contentEl().dispatchEvent(makePasteEvent([imageFile()], 'hello'))
    })
    expect(onImagePaste).not.toHaveBeenCalled()
    // 文本由 CM6 内置 paste 正常插入
    expect(doc()).toBe('hello')
  })

  it('纯文本粘贴（无图片项）：onImagePaste 不调、文本正常插入（既有行为不回归）', async () => {
    const onImagePaste = vi.fn()
    render('', { onImagePaste })
    await act(async () => {
      contentEl().dispatchEvent(makePasteEvent([], 'world'))
    })
    expect(onImagePaste).not.toHaveBeenCalled()
    expect(doc()).toBe('world')
  })
})

// ---------------------------------------------------------------------------
// (B) drop：图片拦截 + stopPropagation vs 非图片放行
// ---------------------------------------------------------------------------

describe('M3-c · drop 图片拦截与非图片放行', () => {
  it('拖入图片：onImageDrop 调一次（拿到 files）且 defaultPrevented，事件不冒泡到祖先', async () => {
    const onImageDrop = vi.fn()
    render('', { onImageDrop })
    let bubbledToHost = false
    host.addEventListener('drop', () => {
      bubbledToHost = true
    })
    const file = imageFile('drag.png', 'image/png')
    const event = makeDropEvent([file])
    await act(async () => {
      contentEl().dispatchEvent(event)
    })
    expect(onImageDrop).toHaveBeenCalledTimes(1)
    expect(onImageDrop.mock.calls[0]![0]).toEqual([file])
    expect(event.defaultPrevented).toBe(true)
    // stopPropagation：事件被拦在 contentDOM，不冒泡到 host（阻断 App 拖拽打开误判）
    expect(bubbledToHost).toBe(false)
  })

  it('拖入非图片（.md）：onImageDrop 不调，事件正常冒泡（保留拖拽打开文本文件）', async () => {
    const onImageDrop = vi.fn()
    render('', { onImageDrop })
    let bubbledToHost = false
    host.addEventListener('drop', () => {
      bubbledToHost = true
    })
    const md = new File(['# t'], 'note.md', { type: 'text/markdown' })
    await act(async () => {
      contentEl().dispatchEvent(makeDropEvent([md]))
    })
    expect(onImageDrop).not.toHaveBeenCalled()
    expect(bubbledToHost).toBe(true)
  })
})
