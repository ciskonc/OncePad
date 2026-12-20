// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/live-preview.normalize.test.ts —— U6：ViewPlugin
//   选区跨标记边界归一化的**集成**测试（设计书 §4.4 / M1 §7.5 U6 / plan v2 §三 U6）
//
// ★ Batch 4 路 E 新增（纪律①：不改既有测试）。用真实 EditorView（jsdom）验证
//   LivePreviewPlugin.update 的选区纠正事务：
//   - 端点落在被隐藏标记内部 → 异步（微任务）纠正到内容侧边界；
//   - 反向选区 / 折叠光标各自正确；
//   - 内容内选区零纠正（不误伤）；
//   - source 模式不纠正；
//   - 防循环：纠正一次后选区稳定，不产生连锁事务。
//
// ★ CM6 禁止在 ViewPlugin.update 内同步 dispatch，纠正经微任务落地；本测试用
//   flush() 等待微任务 + 宏任务后排空，再断言最终选区。
// ★ 事务计数用 EditorView.updateListener 统计 selection-only 事务，锁定
//   「脏选区恰好一次纠正 / 干净选区零纠正」。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewOptionsFacet } from './options'
import { livePreviewExtension } from './live-preview'

let host: HTMLDivElement
let view: EditorView | null = null
/** selection-only 事务计数（updateListener 统计；含用户 dispatch 与插件纠正事务） */
let selTxnCount = 0

const listener = EditorView.updateListener.of((u) => {
  if (u.selectionSet && !u.docChanged) selTxnCount++
})

function makeView(doc: string, mode: 'live' | 'source', selection: { anchor: number; head: number }): EditorView {
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode, cursorReveal: true }),
      listener,
      ...livePreviewExtension,
    ],
  })
  return new EditorView({ state, parent: host })
}

/** 排空微任务 + 一个宏任务，确保 U6 纠正事务（经 Promise.resolve().then）落地 */
async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

const main = () => view!.state.selection.main

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  selTxnCount = 0
})

afterEach(() => {
  view?.destroy()
  view = null
  host.remove()
})

describe('U6 · ViewPlugin 选区纠正（真实 EditorView 集成）', () => {
  it('head 落在第二个 ** 内 → 异步纠正贴到内容侧，选中文本 = bold', async () => {
    view = makeView('**bold**', 'live', { anchor: 2, head: 2 })
    // 模拟键盘扩选：head 移到 7（落在第二个 ** [6,8) 内部）
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    await flush()
    expect(main().anchor).toBe(2)
    // 变异自检锚点：未纠正时 head 停在 7；纠正后贴到 6（内容侧边界）
    expect(main().head).toBe(6)
    const text = view!.state.sliceDoc(Math.min(main().anchor, main().head), Math.max(main().anchor, main().head))
    expect(text).toBe('bold')
    expect(text).not.toContain('*')
    // 用户 dispatch 1 次 + 插件纠正 1 次 = 2 个 selection 事务
    expect(selTxnCount).toBe(2)
  })

  it('anchor 落在第一个 ** 内 → 纠正贴到内容侧（平距 + 另一端在右 → 贴 to）', async () => {
    view = makeView('**bold**', 'live', { anchor: 4, head: 4 })
    view.dispatch({ selection: { anchor: 1, head: 4 } })
    await flush()
    // anchor=1 在 [0,2) 正中，other=head=4 > 2 → 贴 to=2
    expect(main().anchor).toBe(2)
    expect(main().head).toBe(4)
    expect(selTxnCount).toBe(2)
  })

  it('反向选区（head < anchor）：anchor 落在 ** 内 → 纠正且方向保持', async () => {
    view = makeView('**bold**', 'live', { anchor: 2, head: 2 })
    view.dispatch({ selection: { anchor: 7, head: 2 } })
    await flush()
    // anchor=7 在 [6,8) 正中，other=head=2 < 6 → 贴 from=6；head=2 不动
    expect(main().anchor).toBe(6)
    expect(main().head).toBe(2)
    expect(main().head).toBeLessThan(main().anchor) // 仍反向
    expect(selTxnCount).toBe(2)
  })

  it('折叠光标落在 ** 内 → 纠正后仍折叠（不展开成选区）', async () => {
    view = makeView('**bold**', 'live', { anchor: 0, head: 0 })
    view.dispatch({ selection: { anchor: 1, head: 1 } })
    await flush()
    // anchor=1 在 [0,2) 正中，other=head=1（折叠，既不小于 0 也不大于 2）→ 默认贴 from=0
    expect(main().anchor).toBe(main().head) // 仍折叠
    expect(main().anchor).toBe(0)
    expect(selTxnCount).toBe(2)
  })

  it('选区完全在内容内 → 零纠正（不误伤正常选区）', async () => {
    view = makeView('**bold**', 'live', { anchor: 0, head: 0 })
    view.dispatch({ selection: { anchor: 2, head: 6 } })
    await flush()
    expect(main().anchor).toBe(2)
    expect(main().head).toBe(6)
    // 只有用户的 1 次 dispatch，无纠正事务
    expect(selTxnCount).toBe(1)
  })

  it('source 模式：脏选区不纠正（装饰层停用，hiddenRanges 为空）', async () => {
    view = makeView('**bold**', 'source', { anchor: 0, head: 0 })
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    await flush()
    expect(main().anchor).toBe(2)
    expect(main().head).toBe(7) // 原样保留
    expect(selTxnCount).toBe(1)
  })

  it('防循环：纠正一次后选区稳定，重复 flush 不产生连锁事务', async () => {
    view = makeView('**bold**', 'live', { anchor: 2, head: 2 })
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    await flush()
    const settled = { anchor: main().anchor, head: main().head }
    const settledTxns = selTxnCount
    // 再排空若干轮：选区与事务数都不应再变（归一化幂等 + selectionFixScheduled 去重）
    await flush()
    await flush()
    expect(main().anchor).toBe(settled.anchor)
    expect(main().head).toBe(settled.head)
    expect(selTxnCount).toBe(settledTxns)
  })

  it('红线①：纠正选区不修改文档源码', async () => {
    const doc = '**bold**'
    view = makeView(doc, 'live', { anchor: 2, head: 2 })
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    await flush()
    expect(view!.state.doc.toString()).toBe(doc)
  })
})