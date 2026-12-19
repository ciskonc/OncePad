// @vitest-environment jsdom
// ============================================================================
// hooks/useSearchReplace.contract.test.ts —— M2-e search/applyPatch 契约接线
//
// ★ 本层测的是 useSearchReplace 与「内核搜索会话」之间的**契约接线**（M2-e 核心）：
//   匹配 / 导航 / 替换全部经 editor.search() 返回的 SearchSession 与内核
//   applyPatch 落地，hook 不再自己拼字符串切片 + setText（M1 §7.4 登记的零消费项）。
//
// 锁定的契约：
//   (1) 搜索经 editor.search() 建会话（calls.search > 0），匹配来自会话；
//   (2) next / prev 经会话驱动，遵循 navAnchor 回卷语义（v1.3.2）；
//   (3) replaceCurrent 经内核替换（单事务）并定位下一个，可一次 undo 撤销；
//   (4) replaceAll 经 editor.applyPatch 单事务落地（calls.applyPatch > 0、
//       不走 setText 整文替换），计数正确且可一次 undo 整体撤销；
//   (5) U12：查询词由一个非空词改为另一个非空词，navAnchor 对齐到新匹配集合，
//       不残留旧锚点。
//
// 驱动方式：真实 CodeMirrorEditor（真实 CM6 内核 + EditorHandle）+ React act；
//   用 Proxy 包装 editorRef.current 记录 search / applyPatch / setText / replaceRange
//   的调用次数（接线 oracle），文档与 undo 用 CM6 真实状态做独立 oracle。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { undo, undoDepth } from '@codemirror/commands'
import { useSearchReplace } from './useSearchReplace'
import { CodeMirrorEditor, type EditorHandle } from '../components/CodeMirrorEditor'

type SearchApi = ReturnType<typeof useSearchReplace>

// 'foo bar foo baz foo' → foo @ 0, 8, 16；bar @ 4
const DOC_FOO = 'foo bar foo baz foo'

interface Ctx {
  api: () => SearchApi
  editorRef: MutableRefObject<EditorHandle | null>
  calls: { search: number; applyPatch: number; setText: number; replaceRange: number }
  realHandle: EditorHandle
}

function ContractHarness(props: {
  initialText: string
  documentId?: string
  onReady: (ctx: Omit<Ctx, 'calls' | 'realHandle'>) => void
}) {
  const editorRef = useRef<EditorHandle | null>(null)
  const [text, setText] = useState(props.initialText)
  const api = useSearchReplace({
    text,
    onTextChange: setText,
    setText,
    editorRef,
    editorMode: 'code',
  })
  const apiRef = useRef<SearchApi>(api)
  apiRef.current = api
  useEffect(() => {
    props.onReady({ api: () => apiRef.current, editorRef })
  })
  return createElement(CodeMirrorEditor, {
    text,
    onChange: setText,
    visible: true,
    documentId: props.documentId ?? 'doc-1',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    ref: editorRef,
  })
}

let root: Root | null = null
let container: HTMLDivElement | null = null

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
  container?.remove()
  container = null
  vi.useRealTimers()
})

/** 渲染 harness 并用 Proxy 包装 handle 记录契约方法调用 */
function setup(doc: string, documentId = 'doc-1'): Ctx {
  let ready: Omit<Ctx, 'calls' | 'realHandle'> | null = null
  act(() => {
    root!.render(
      createElement(ContractHarness, {
        initialText: doc,
        documentId,
        onReady: (c) => {
          ready = c
        },
      }),
    )
  })
  const editorRef = ready!.editorRef
  const realHandle = editorRef.current!
  // 初始光标摆到文末（对齐 useSearchReplace.wiring.test.ts 的 caret=34 场景）：
  // 新旧实现的首次搜索定位都是「caret 之后第一个匹配，无则回卷到第一个」（caret-based），
  // caret=文末 → 确定性回卷到第 1 个匹配（currentIndex=0），断言不依赖 CM6 默认光标 0。
  act(() => {
    realHandle.setSelection(doc.length)
  })
  const calls = { search: 0, applyPatch: 0, setText: 0, replaceRange: 0 }
  const spy = new Proxy(realHandle, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target)
      if (typeof v === 'function') {
        if (prop === 'search') return (...a: unknown[]) => { calls.search++; return (v as (...x: unknown[]) => unknown).apply(target, a) }
        if (prop === 'applyPatch') return (...a: unknown[]) => { calls.applyPatch++; return (v as (...x: unknown[]) => unknown).apply(target, a) }
        if (prop === 'setText') return (...a: unknown[]) => { calls.setText++; return (v as (...x: unknown[]) => unknown).apply(target, a) }
        if (prop === 'replaceRange') return (...a: unknown[]) => { calls.replaceRange++; return (v as (...x: unknown[]) => unknown).apply(target, a) }
        return (v as (...x: unknown[]) => unknown).bind(target)
      }
      return v
    },
  })
  editorRef.current = spy as EditorHandle
  return { api: () => ready!.api(), editorRef, calls, realHandle }
}

/** 建立「搜索已定位」状态：openSearch → setQuery → 推进防抖 */
function searchAndLocate(ctx: Ctx, query: string) {
  act(() => {
    ctx.api().openSearch(false)
  })
  act(() => {
    ctx.api().setQuery(query)
  })
  act(() => {
    vi.advanceTimersByTime(300)
  })
}

const docOf = (ctx: Ctx) => ctx.realHandle.getText()
const caretOf = (ctx: Ctx) => ctx.realHandle.getSelection().from

describe('search 契约接线 · 会话驱动', () => {
  it('(1) 搜索经 editor.search() 建会话，匹配来自会话（calls.search > 0）', () => {
    const ctx = setup(DOC_FOO)
    searchAndLocate(ctx, 'foo')
    expect(ctx.calls.search, '匹配必须经内核 search 会话，而非 hook 自拼').toBeGreaterThan(0)
    expect(ctx.api().state.matches.map((m) => m.start)).toEqual([0, 8, 16])
    expect(ctx.api().state.currentIndex).toBe(0)
  })

  it('(2) next / prev 经会话驱动并回卷，caret 同步到目标匹配', () => {
    const ctx = setup(DOC_FOO)
    searchAndLocate(ctx, 'foo')
    act(() => { ctx.api().navigateMatch('next') })
    expect(ctx.api().state.currentIndex).toBe(1)
    expect(caretOf(ctx)).toBe(8)
    act(() => { ctx.api().navigateMatch('next') })
    expect(ctx.api().state.currentIndex).toBe(2)
    act(() => { ctx.api().navigateMatch('next') })
    // 回卷：最后一个之后回到第一个（v1.3.2 语义）
    expect(ctx.api().state.currentIndex).toBe(0)
    expect(caretOf(ctx)).toBe(0)
    act(() => { ctx.api().navigateMatch('prev') })
    // 回卷：第一个之前回到最后一个
    expect(ctx.api().state.currentIndex).toBe(2)
    expect(caretOf(ctx)).toBe(16)
  })

  it('(3) replaceCurrent 经内核替换（单事务）并定位下一个，可一次 undo 撤销', () => {
    const ctx = setup('cat cat cat')
    searchAndLocate(ctx, 'cat')
    act(() => { ctx.api().setReplace('dog') })
    const depthBefore = undoDepth(ctx.realHandle.getState())
    act(() => { ctx.api().replaceCurrent() })
    // 会话替换第一个 cat@0 → 'dog cat cat'，高亮定位到下一个 cat@4
    expect(docOf(ctx)).toBe('dog cat cat')
    expect(ctx.api().state.matches.map((m) => m.start)).toEqual([4, 8])
    expect(ctx.api().state.currentIndex).toBe(0)
    // 「定位下一个」由高亮 currentIndex 表达（matches[0]=@4）；光标不强制移动（保持 v1 行为）
    // 单事务：一次 undo 精确撤销这一笔替换
    expect(undoDepth(ctx.realHandle.getState())).toBe(depthBefore + 1)
    act(() => {
      undo({ state: ctx.realHandle.getState(), dispatch: (tr) => ctx.realHandle.dispatch(tr) })
    })
    expect(docOf(ctx)).toBe('cat cat cat')
  })

  it('(4) replaceAll 经 applyPatch 单事务落地（不走 setText），计数正确且可整体撤销', () => {
    const ctx = setup('cat cat cat')
    searchAndLocate(ctx, 'cat')
    act(() => { ctx.api().setReplace('Z') })
    let count = 0
    act(() => { count = ctx.api().replaceAll() ?? 0 })
    expect(count).toBe(3)
    expect(docOf(ctx)).toBe('Z Z Z')
    // ★ 接线断言：全部替换必须落内核 applyPatch 单事务，而不是 hook 拼字符串 + setText
    expect(ctx.calls.applyPatch, 'replaceAll 必须经内核 applyPatch').toBeGreaterThan(0)
    expect(ctx.calls.setText, 'replaceAll 不得再走 setText 整文替换').toBe(0)
    // 整体撤销：一次 undo 恢复全部 3 处
    act(() => {
      undo({ state: ctx.realHandle.getState(), dispatch: (tr) => ctx.realHandle.dispatch(tr) })
    })
    expect(docOf(ctx)).toBe('cat cat cat')
  })

  it('(5) U12：查询词 foo → bar 后 navAnchor 对齐新集合，不残留旧锚点', () => {
    const ctx = setup(DOC_FOO)
    searchAndLocate(ctx, 'foo')
    act(() => { ctx.api().navigateMatch('next') })
    // 此时 navAnchor = 8（foo@8 的锚点）
    expect(ctx.api().state.navAnchor).toBe(8)
    // 改为另一个非空词 bar（bar@4）
    act(() => { ctx.api().setQuery('bar') })
    act(() => { vi.advanceTimersByTime(300) })
    const s = ctx.api().state
    expect(s.matches.map((m) => m.start)).toEqual([4])
    // ★ U12 核心断言：navAnchor 必须对齐到新匹配集合（matches[currentIndex].start=4），
    //   不得残留旧词 foo 的锚点 8。变异自检：删掉重搜副作用里的 navAnchor 对齐 → 此断言红。
    expect(s.navAnchor, 'navAnchor 不得残留旧词锚点').toBe(4)
    expect(s.navAnchor).not.toBe(8)
  })

  it('(6) caret 回退：resetNavAnchor 后 next 基于 caret 而非残留 anchor（锁定 setAnchor 下沉）', () => {
    const ctx = setup(DOC_FOO) // foo@0,8,16；setup 把 caret 摆到文末 19
    searchAndLocate(ctx, 'foo') // caret=19 无 from>19 → 回卷第一个 → currentIndex=0, navAnchor=0
    act(() => { ctx.api().navigateMatch('next') }) // → foo@8
    act(() => { ctx.api().navigateMatch('next') }) // → foo@16, navAnchor=16
    expect(ctx.api().state.navAnchor).toBe(16)
    // 用户把光标点到 foo@0 之后（caret=1）并 resetNavAnchor（模拟 App.updateCursorLine）
    act(() => { ctx.realHandle.setSelection(1) })
    act(() => { ctx.api().resetNavAnchor() })
    expect(ctx.api().state.navAnchor).toBe(-1)
    // next：caret 回退 → setAnchor(1) 下沉 → 会话以 1 为起点 → from>1 第一个 = 8 → currentIndex=1。
    // 若 setAnchor 失效（anchor 残留 16）：next → from>16 无 → 回卷第一个 → currentIndex=0（错误）。
    // 变异自检：把 search.ts setAnchor 置空 → 此断言红。
    act(() => { ctx.api().navigateMatch('next') })
    expect(ctx.api().state.currentIndex).toBe(1)
    expect(caretOf(ctx)).toBe(8)
  })
})