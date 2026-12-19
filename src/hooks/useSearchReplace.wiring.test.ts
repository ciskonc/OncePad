// @vitest-environment jsdom
// ============================================================================
// hooks/useSearchReplace.wiring.test.ts —— 搜索导航「接线层」回归测试
//
// ★ 本层测的是 hook / 组件之间的**状态接线**（state 字段之间的初始化与对齐），
//   纯函数测试覆盖不到此类缺陷：nextIndexByAnchor / prevIndexByAnchor 的单测
//   本身全绿，错的是 useSearchReplace 的状态接线 —— navAnchor 未随首次搜索
//   定位初始化（initialState=-1），导致第一次 next 走 caret 回退路径 →
//   findNextByAnchor 找不到 from>caret → 回卷到 0 → 匹配计数空转（1/3 不变）。
//
// ★ 缺陷来源：M1 审查 + v1↔v2 E2E 差分实测。v1 靠「搜索定位时把 caret 移到
//   当前匹配」规避；CM6 迁移丢失该行为 → 本文件锁死「首次搜索定位后 navAnchor
//   与 currentIndex 对齐到同一匹配起点」的接线契约，以及 resetNavAnchor 语义。
//
// 驱动方式：最小 stub EditorHandle（getSelection/setSelection/focus 可观测）
// + React act 渲染 useSearchReplace；不依赖真实 CM6 / DOM 编辑器。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, useEffect } from 'react'
import type { RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useSearchReplace } from './useSearchReplace'
import type { EditorHandle } from '../components/CodeMirrorEditor'
// ★ M2-e：stub 补 search 契约方法所需 —— useSearchReplace 改经 editor.search 建会话
import { createSearchSession } from '../core/kernel/cm6/search'

type SearchApi = ReturnType<typeof useSearchReplace>

// ---------------------------------------------------------------------------
// 最小 stub editor：只实现 hook 实际调用的方法。若 hook 未来新依赖了未 stub
// 的接口，调用 undefined 会立即抛错 → 测试即暴露，而非静默通过。
// ---------------------------------------------------------------------------

function makeStubEditor(doc: string, caret: number) {
  let text = doc
  let sel = { from: caret, to: caret }
  const observed = {
    setSelectionCalls: [] as Array<{ anchor: number; head?: number }>,
    focusCalls: 0,
  }
  const stub = {
    getText: () => text,
    getSelection: () => ({ ...sel }),
    setSelection: (anchor: number, head?: number) => {
      sel = { from: anchor, to: head ?? anchor }
      observed.setSelectionCalls.push({ anchor, head })
    },
    focus: () => {
      observed.focusCalls++
    },
    // ★ M2-e：补 search 契约方法 —— useSearchReplace 改经 editor.search 建会话驱动
    //   匹配/导航/替换。stub 用 core createSearchSession 提供真实会话语义
    //   （仅补契约方法，不改动本文件任何断言）。
    search: (q: string, o: { caseSensitive: boolean; wholeWord: boolean; regex: boolean }) =>
      createSearchSession(
        {
          getText: () => text,
          replaceRange: (from: number, to: number, txt: string) => {
            text = text.slice(0, from) + txt + text.slice(to)
            return true
          },
        },
        q,
        o,
      ),
    /** 模拟用户手动移动光标（非 hook 触发，区别于 setSelection 的导航定位） */
    userMoveTo: (pos: number) => {
      sel = { from: pos, to: pos }
    },
  }
  return {
    handle: stub as unknown as EditorHandle,
    observed,
    getCaret: () => sel.from,
    userMoveTo: stub.userMoveTo,
  }
}

// ---------------------------------------------------------------------------
// React 驱动 harness（无 JSX：vitest include 只收 *.test.ts，用 createElement）
// ---------------------------------------------------------------------------

function Harness(props: {
  params: Parameters<typeof useSearchReplace>[0]
  onApi: (api: SearchApi) => void
}) {
  const api = useSearchReplace(props.params)
  useEffect(() => {
    props.onApi(api)
  })
  return null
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

/** 渲染 harness，返回 api 引用容器（act 后总是最新）与 stub editor */
function setup(doc: string, caret: number) {
  const editor = makeStubEditor(doc, caret)
  const apiRef: { current: SearchApi | null } = { current: null }
  const params = {
    text: doc,
    onTextChange: () => {},
    editorRef: { current: editor.handle } as RefObject<EditorHandle | null>,
    editorMode: 'code' as const,
  }
  act(() => {
    root!.render(createElement(Harness, { params, onApi: (a) => (apiRef.current = a) }))
  })
  return { api: () => apiRef.current!, editor }
}

/**
 * 搜索词 'foo' 的匹配布局（对齐 E2E 差分实测场景）：
 *   matches.from = [0, 17, 28]，caret=34 停在文本末尾（输入框末尾语义）。
 */
const DOC_3_MATCHES = 'foo' + '-'.repeat(14) + 'foo' + '-'.repeat(8) + 'foo' + '-'.repeat(3)

/** 建立「搜索已定位」状态：openSearch → setQuery → 推进 200ms 防抖 */
function searchAndLocate(api: () => SearchApi, query = 'foo') {
  act(() => {
    api().openSearch(false)
  })
  act(() => {
    api().setQuery(query)
  })
  act(() => {
    vi.advanceTimersByTime(300)
  })
}

describe('搜索导航接线层 · navAnchor 初始化（缺陷一回归）', () => {
  it('首次搜索定位后 navAnchor 与 currentIndex 对齐到同一匹配起点', () => {
    const { api } = setup(DOC_3_MATCHES, 34)
    searchAndLocate(api)
    const s = api().state
    expect(s.matches.map((m) => m.start)).toEqual([0, 17, 28])
    expect(s.currentIndex).toBe(0)
    // ★ 缺陷一核心断言：navAnchor 必须是 0（matches[0].start），不能停留在
    //   initialState 的 -1。变异自检：删掉 useSearchReplace becameNonEmpty
    //   副作用里的 navAnchor 初始化行 → 此断言红。
    expect(s.navAnchor).toBe(0)
  })

  it('第一次点 ▼ 即前进到第 2 个匹配（修复前空转，计数停在 1/3）', () => {
    const { api } = setup(DOC_3_MATCHES, 34)
    searchAndLocate(api)
    expect(api().state.currentIndex).toBe(0)
    act(() => {
      api().navigateMatch('next')
    })
    // ★ 缺陷一：修复前 storedAnchor=-1 → caret=34 → findNextByAnchor 无 from>34
    //   → 回卷 index=0（计数不变）；修复后 storedAnchor=0 → from>0 第一个=17 → index=1。
    expect(api().state.currentIndex).toBe(1)
    expect(api().state.navAnchor).toBe(17)
  })

  it('连续 ▼ 逐个前进并回卷，caret 始终同步到目标匹配', () => {
    const { api, editor } = setup(DOC_3_MATCHES, 34)
    searchAndLocate(api)
    act(() => {
      api().navigateMatch('next')
    })
    expect(api().state.currentIndex).toBe(1)
    expect(editor.getCaret()).toBe(17)
    act(() => {
      api().navigateMatch('next')
    })
    expect(api().state.currentIndex).toBe(2)
    expect(editor.getCaret()).toBe(28)
    act(() => {
      api().navigateMatch('next')
    })
    // 回卷：storedAnchor=28，无 from>28 → 回到第一个（v1.3.2 语义）
    expect(api().state.currentIndex).toBe(0)
    expect(editor.getCaret()).toBe(0)
  })

  it('手动移动光标 → resetNavAnchor 后 next 基于新 caret（App.tsx:589 语义）', () => {
    const { api, editor } = setup(DOC_3_MATCHES, 34)
    searchAndLocate(api)
    act(() => {
      api().navigateMatch('next')
    })
    expect(api().state.currentIndex).toBe(1) // navAnchor=17，caret 同步到 17
    // 模拟用户手动把光标点到 20（App.tsx updateCursorLine 会调 resetNavAnchor）
    editor.userMoveTo(20)
    act(() => {
      api().resetNavAnchor()
    })
    expect(api().state.navAnchor).toBe(-1)
    act(() => {
      api().navigateMatch('next')
    })
    // storedAnchor=-1 → 回退 caret=20 → from>20 第一个=28 → index=2
    expect(api().state.currentIndex).toBe(2)
  })
})