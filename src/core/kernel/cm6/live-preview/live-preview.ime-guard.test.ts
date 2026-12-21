// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/live-preview.ime-guard.test.ts —— U7：IME
//   composing 守卫的行为契约测试（设计书 §4.4 坑表第 1 条 / M1 §7.5 U7）
//
// ★ 背景：守卫已实现（live-preview.ts —— update 入口 view.composing 期间整体跳过
//   装饰重建、仅记 pendingRebuild，compositionend 后由后续 update 追上重建；U6 选区
//   纠正亦在 composing 期间整体跳过），但此前**无测试锁定**：删掉守卫现有测试仍
//   全绿（M1 §7.5 U7「IME composing 守卫有实现、无测试」）。本文件用真实 EditorView
//   （jsdom）+ 经 view.plugin 直查 LivePreviewPlugin 实例，使断言对守卫移除敏感。
//
// ★ composing 状态注入说明：EditorView.composing getter = inputState.composing > 0
//   （@codemirror/view）。jsdom 无法走真实 IME 事件链——compositionstart 仅把
//   inputState.composing 置 0，>0 需 composition 期间的 DOM change 经 applyDOMChange
//   递增（依赖 MutationObserver + beforeinput 真实输入路径）——故此处直接注入底层
//   inputState.composing（CM6 版本由 package-lock.json 锁定，getter 契约稳定）。
//   ★ 真实中文输入法真机验收仍属人工（M1 §7.6 / U7「需真机 IME 验收」）；本测试
//   锁定的是守卫的**行为契约**（composing 期间不重建 / 之后追上），不替代真机实测。
//
// ★ 变异自检（先红后绿，三组变异均已在隔离副本实测变红后恢复，提交中无变异残留）：
//   - 删 update 入口 `if (u.view.composing) {...}` 守卫 → 用例 1/2/3 红（deco 被重建）；
//   - 再叠加删 correctSelectionIfNeeded 微任务内的 view.composing 复查 → 用例 4 亦红
//     （U6 选区纠正为**双重 IME 保护**，单独删任一层另一层仍拦截，故用例 4 仅在两层
//     同时删除时红）；
//   - 仅删守卫内 `if (u.docChanged) this.pendingRebuild = true` 记录 → 用例 1/2 红
//     （pendingRebuild 不再置位）。
//   用例 5 为对照（非 composing 期间纠正正常触发），不受上述变异影响、始终绿。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewOptionsFacet } from './options'
import { livePreviewExtension, LivePreviewPlugin } from './live-preview'

let host: HTMLDivElement
let view: EditorView | null = null

/** livePreviewExtension 中的 ViewPlugin 元素（ViewPlugin.fromClass 产物） */
const previewPluginSpec = livePreviewExtension.find(
  (e) => e instanceof ViewPlugin,
) as ViewPlugin<LivePreviewPlugin> | undefined

function makeView(doc: string, mode: 'live' | 'source' = 'live'): EditorView {
  const state = EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode, cursorReveal: false }),
      ...livePreviewExtension,
    ],
  })
  return new EditorView({ state, parent: host })
}

function getPlugin(v: EditorView): LivePreviewPlugin {
  const inst = v.plugin(previewPluginSpec!)
  expect(inst, '前置：LivePreviewPlugin 实例应可经 view.plugin 取得').toBeTruthy()
  return inst!
}

/**
 * 注入 / 解除 IME 组合态。CM6 底层：inputState.composing = -1（非组合）/ 0（组合开始）
 * / >0（组合中）；EditorView.composing getter 仅在 >0 时为 true。这里直接置 1 模拟
 * 「组合中」（见文件头注入说明）。
 */
function setComposing(v: EditorView, on: boolean): void {
  ;(v as unknown as { inputState: { composing: number } }).inputState.composing = on ? 1 : -1
}

/** 插件私有字段直查（仅测试用；TS private 不改运行时可见性） */
function pendingRebuildOf(inst: LivePreviewPlugin): boolean {
  return (inst as unknown as { pendingRebuild: boolean }).pendingRebuild
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  view?.destroy()
  view = null
  host.remove()
})

describe('U7 · IME composing 守卫（装饰重建跳过 + pendingRebuild 追上）', () => {
  it('composing 期间 docChanged → 装饰不重建（deco 引用不变）且记 pendingRebuild', () => {
    view = makeView('**bold**')
    const inst = getPlugin(view)
    const decoBefore = inst.deco
    expect(decoBefore.size, '前置：live 模式 **bold** 应产生装饰').toBeGreaterThan(0)

    setComposing(view, true)
    expect(view.composing, '前置：注入后 view.composing 应为 true').toBe(true)

    // 模拟 IME 组合期间的输入（docChanged 事务）
    view.dispatch({ changes: { from: 7, to: 7, insert: ' tail' } })

    // ★ 守卫核心断言：composing 期间不得重建装饰（同一引用）；待重建已记录。
    //   变异（删守卫）：buildFromView 会被调用 → deco 变为新引用 → 本断言红。
    expect(inst.deco, 'composing 期间不得重建装饰').toBe(decoBefore)
    expect(pendingRebuildOf(inst), 'composing 期间的 docChanged 应记为待重建').toBe(true)
  })

  it('compositionend 后下一次 update → pendingRebuild 消费、装饰追上重建', () => {
    view = makeView('**bold**')
    const inst = getPlugin(view)
    const decoBefore = inst.deco

    setComposing(view, true)
    view.dispatch({ changes: { from: 7, to: 7, insert: ' tail' } })
    expect(inst.deco, '前置：composing 期间装饰未重建').toBe(decoBefore)
    expect(pendingRebuildOf(inst)).toBe(true)

    // compositionend：组合态解除
    setComposing(view, false)
    expect(view.composing).toBe(false)
    // 任意触发 update 的事务（selection-only 亦足以让守卫放行并消费 pendingRebuild）
    view.dispatch({ selection: { anchor: 0, head: 0 } })

    // ★ 追上断言：pendingRebuild 消费 → deco 重建（新引用）、标志复位。
    //   变异（删 pendingRebuild 追上逻辑）：deco 保持旧引用 → 本断言红。
    expect(inst.deco, 'compositionend 后应重建装饰（pendingRebuild 追上）').not.toBe(decoBefore)
    expect(pendingRebuildOf(inst), '重建后待重建标志应复位').toBe(false)
  })

  it('composing 期间纯 selectionSet（非 docChanged）→ 不记 pendingRebuild、装饰仍不重建', () => {
    view = makeView('**bold**')
    const inst = getPlugin(view)
    const decoBefore = inst.deco

    setComposing(view, true)
    // 纯选区事务（docChanged=false）：守卫整体跳过，且不置 pendingRebuild
    view.dispatch({ selection: { anchor: 2, head: 2 } })

    expect(inst.deco, 'composing 期间装饰仍不重建').toBe(decoBefore)
    expect(
      pendingRebuildOf(inst),
      '纯 selectionSet 不应记为待重建（仅 docChanged 才记）',
    ).toBe(false)
  })
})

describe('U7 · composing 守卫对 U6 选区纠正的保护', () => {
  it('composing 期间脏选区 → U6 纠正整体跳过（零纠正事务）', async () => {
    let selTxnCount = 0
    const listener = EditorView.updateListener.of((u) => {
      if (u.selectionSet && !u.docChanged) selTxnCount++
    })
    const state = EditorState.create({
      doc: '**bold**',
      selection: { anchor: 2, head: 2 },
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM] }),
        livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: false }),
        listener,
        ...livePreviewExtension,
      ],
    })
    view = new EditorView({ state, parent: host })
    const inst = getPlugin(view)
    expect(inst.deco.size, '前置：live 模式应有装饰').toBeGreaterThan(0)

    setComposing(view, true)
    // 脏选区：head=7 落在第二个 ** [6,8) 内部（同 live-preview.normalize.test.ts）
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    // 排空微任务 + 宏任务（U6 纠正经 Promise.resolve().then 异步落地）
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))

    // ★ 守卫保护断言：composing 期间 correctSelectionIfNeeded 被整体跳过 →
    //   无纠正事务（仅用户自己的 1 次 selection dispatch）。
    //   ★ U6 纠正有**双重 IME 保护**：update 入口守卫（composing 期间整体跳过）+
    //   微任务落地前的 view.composing 复查。单独删除任一层，另一层仍拦截（本断言
    //   仍绿）；两层同时删除 → composing 期间调度纠正 → selTxnCount=2 → 本断言红
    //   （已实测：变异「删入口守卫 + 删微任务复查」时本用例红，见实施记录）。
    expect(
      selTxnCount,
      'composing 期间不得派发 U6 选区纠正事务（仅用户的 1 次 dispatch）',
    ).toBe(1)
    // 选区原样保留（未被纠正贴到内容侧边界 6）
    expect(view.state.selection.main.head).toBe(7)
  })

  it('对照：非 composing 期间相同脏选区 → U6 纠正正常触发（1 次纠正事务）', async () => {
    let selTxnCount = 0
    const listener = EditorView.updateListener.of((u) => {
      if (u.selectionSet && !u.docChanged) selTxnCount++
    })
    const state = EditorState.create({
      doc: '**bold**',
      selection: { anchor: 2, head: 2 },
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM] }),
        livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: false }),
        listener,
        ...livePreviewExtension,
      ],
    })
    view = new EditorView({ state, parent: host })
    getPlugin(view)

    // 非 composing（默认 inputState.composing=-1）
    view.dispatch({ selection: { anchor: 2, head: 7 } })
    await Promise.resolve()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))

    // 用户 1 次 + 插件纠正 1 次 = 2（与 live-preview.normalize.test.ts 口径一致）
    expect(selTxnCount, '非 composing 期间 U6 纠正应正常触发').toBe(2)
    expect(view.state.selection.main.head, '纠正后 head 贴到内容侧边界 6').toBe(6)
  })
})