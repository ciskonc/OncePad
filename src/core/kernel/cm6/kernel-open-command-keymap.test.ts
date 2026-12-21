// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/kernel-open-command-keymap.test.ts —— ★ K15 根因锁定：
//   registerCommand / onLinePrefixSuggestion 注册的动态状态，必须在 kernel.open()
//   重建 state 之后保持有效。
//
// 背景（L2 r2 K15 UNVERIFIED，唯一未验证断言）：Ctrl+/（oncepad.toggleLiveSource）
// 在真实 Electron 完整 EditorView + React 生命周期下不触发 live↔source 切换，而
// Ctrl+A 对照有效（排除键盘注入驱动限制）。code↔preview（.mode-toggle-btn，App 侧
// DOM 驱动）切换正常。
//
// 根因（M1 ⑤ 既有命令链路缺陷，非 KaTeX 引入）：App 打开 / 切换文件时 documentId
// 变化（App.tsx documentId = fileInfo?.filePath ?? currentNoteId ?? draftDocumentId）
// → CodeMirrorEditor 文档同步 effect 调 kernel.open() → open() 用 buildExtensions()
// 重建整套扩展集。其中 commandKeymapCompartment 初值硬编码 keymap.of([])、
// linePrefixResolverCompartment 初值硬编码 null（buildBaseExtensions）——
// open() 之前 registerCommand / onLinePrefixSuggestion 写入 compartment 的动态
// keymap / resolver 被重置，且 open() 后无任何路径重新 syncCommandKeymap /
// syncPrefixResolver（二者仅在 registerCommand / dispose / onLinePrefixSuggestion
// 自身调用时触发）。Ctrl+A 属 defaultKeymap（buildExtensions 静态包含），故不受
// 影响——与「Ctrl+A 有效、Ctrl+/ 失效」的 L2 证据完全吻合。
//
// 修复：open() 重建 state 后重新 syncCommandKeymap() + syncPrefixResolver()，把
// commands / prefixCallbacks 两个镜像重新装回 compartment。
//
// 反自证：本文件在未修复代码上跑出红——(1) open() 后 Ctrl+/ 不再触发（calls 停在
// 1）；(2) open() 后 resolver facet 变 null。修复后转绿。
// ============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { EditorView } from '@codemirror/view'
import { createCM6Kernel } from './kernel'
import { linePrefixResolverFacet } from './sequence-cm6'
import type { FileMeta } from '../ports/fs'

const META: FileMeta = { encoding: 'utf-8', eol: 'lf', bom: false }

let host: HTMLDivElement | null = null

afterEach(() => {
  if (host) {
    host.remove()
    host = null
  }
})

/** 用内核 state 挂真实 EditorView（模拟 CodeMirrorEditor 挂载：new EditorView + attachView） */
function mountKernel(kernel: ReturnType<typeof createCM6Kernel>): EditorView {
  host = document.createElement('div')
  document.body.appendChild(host)
  const view = new EditorView({ state: kernel.state, parent: host })
  kernel.attachView(view)
  return view
}

/** 真实按键派发：向 .cm-content 派发 keydown，由 CM6 keymap facet 自行分发 */
function pressKey(key: string, init: KeyboardEventInit = {}): void {
  const content = host!.querySelector('.cm-content') as HTMLElement | null
  if (!content) throw new Error('EditorView 未挂载 .cm-content')
  content.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
}

describe('K15 · open() 重建 state 后动态命令 keymap 保持有效', () => {
  it('registerCommand(Mod-/) 后 open()，真实 Ctrl+/ 按键派发仍触发命令', () => {
    const kernel = createCM6Kernel('hello')
    let calls = 0
    kernel.registerCommand(
      'oncepad.toggleLiveSource',
      () => {
        calls++
      },
      { key: 'Mod-/', preventDefault: true },
    )
    const view = mountKernel(kernel)
    // 对照：open() 之前 Ctrl+/ 可触发（证明 keymap 注册链路本身正确、jsdom 按键派发有效）
    pressKey('/', { ctrlKey: true, code: 'Slash' })
    expect(calls).toBe(1)
    // 模拟 App 打开 / 切换文件：kernel.open 重建 state（documentId 变化路径）
    kernel.open({ text: 'world', meta: META })
    // 根因锁定：open() 之后 Ctrl+/ 仍须触发（修复前 keymap 被重置为空 → calls 停在 1 → 红）
    pressKey('/', { ctrlKey: true, code: 'Slash' })
    expect(calls).toBe(2)
    view.destroy()
    kernel.dispose()
  })

  it('onLinePrefixSuggestion 后 open()，resolver facet 仍非 null（同根因：state 重建丢动态注册）', () => {
    const kernel = createCM6Kernel('')
    kernel.onLinePrefixSuggestion((line) =>
      line.startsWith('1.') ? { prefix: '99. ', kind: 'number' } : null,
    )
    const view = mountKernel(kernel)
    expect(kernel.state.facet(linePrefixResolverFacet)).not.toBeNull()
    kernel.open({ text: '1. hello', meta: META })
    // 修复前：resolverCompartment 初值硬编码 null → open() 后 resolver 丢失 → 红
    expect(kernel.state.facet(linePrefixResolverFacet)).not.toBeNull()
    view.destroy()
    kernel.dispose()
  })
})