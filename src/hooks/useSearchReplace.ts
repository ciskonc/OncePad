// ============================================================================
// hooks/useSearchReplace.ts —— 搜索替换核心 hook（v2 · CM6 适配版）
//
// ★ M0b：textarea → CM6 EditorHandle（CodeMirrorEditor 命令式句柄）。
//   - 高亮渲染移交 CodeMirrorEditor 的 CM6 Decoration（EditorArea 传入 matches）；
//   - 删除 mark.js 与手写 overlay（EditorArea 已移除）。
//
// ★ M2-e：匹配 / 导航 / 替换全面经内核契约接线（消除 M1 §7.4 登记的 UI 零消费）：
//   - 匹配来源 = editor.search() 创建的 SearchSession（会话 matches），不再 hook 自拼；
//   - 导航 = session.setAnchor + next()/prev()（navAnchor 语义在会话内，回卷不变）；
//   - 替换 = editor.applyPatch 单事务（replaceCurrent 单 patch / replaceAll 多 patch，
//     undo 天然支持、replaceAll 可一次整体撤销），不再走 replaceRange / setText 拼字符串；
//   - regexError 仍由 core findMatches 补（会话契约不暴露 error，同一正则结果一致）。
//
// ★ 对抗审查 P0-2：匹配算法的**单一来源** = core/kernel/cm6/search.ts（会话内部与
//   findMatches 纯函数同源），仅做 Match 形状适配（SearchMatch{from,to,line} ↔
//   Match{start,end,text,line}）。
// ============================================================================

import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react'
import type { RefObject } from 'react'
import type { EditorHandle } from '../components/CodeMirrorEditor'
import {
  findMatches as coreFindMatches,
  nextIndexByAnchor,
} from '../core/kernel/cm6/search'
import type { SearchMatch, SearchSession } from '../core/kernel/contracts'

/** 搜索选项 */
export interface SearchOptions {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

/** 匹配结果 */
export interface Match {
  start: number
  end: number
  text: string
  line: number
}

/** 搜索状态 */
export interface SearchState {
  query: string
  replace: string
  options: SearchOptions
  matches: Match[]
  currentIndex: number
  isActive: boolean
  showReplace: boolean
  regexError: string | null
  focusTick: number
  navTick: number
  /** 导航锚点：上次定位的字符偏移，作为下次 next/prev 的搜索起点（v1.3.2 语义） */
  navAnchor: number
}

const initialState: SearchState = {
  query: '',
  replace: '',
  options: { caseSensitive: false, wholeWord: false, regex: false },
  matches: [],
  currentIndex: -1,
  isActive: false,
  showReplace: false,
  regexError: null,
  focusTick: 0,
  navTick: 0,
  navAnchor: -1,
}

/**
 * 搜索替换功能核心 hook
 * 职责：状态管理 + 匹配算法 + 替换逻辑（经 EditorHandle 操作 CM6）。
 * 高亮渲染由 EditorArea → CodeMirrorEditor 的 CM6 Decoration 承接。
 */
export function useSearchReplace(params: {
  text: string
  onTextChange: (text: string) => void
  /** ★ M0b：CM6 编辑器句柄（替代 v1 的 textareaRef） */
  editorRef: RefObject<EditorHandle | null>
  setText?: (text: string) => void
  editorMode?: 'code' | 'preview'
}) {
  const [state, setState] = useState<SearchState>(initialState)
  const stateRef = useRef(state)

  useLayoutEffect(() => {
    stateRef.current = state
  }, [state])

  const setText = params.setText || params.onTextChange

  /** 当前 caret 偏移（优先 navAnchor，回退 caret） */
  const caretPos = useCallback((): number | null => {
    const editor = params.editorRef.current
    if (!editor) return null
    return editor.getSelection().from
  }, [params.editorRef])

  // ★ M2-e：搜索会话句柄（经内核契约 editor.search 创建；query/options/text
  //   变化时重建，closeSearch 时销毁）。匹配 / 导航 / 替换的唯一真相源 = 会话。
  const sessionRef = useRef<SearchSession | null>(null)

  // ★ M2-e：hook 卸载时销毁搜索会话（防泄漏）。closeSearch / createSession 重建时
  //   已 dispose 旧会话，此处兜底组件卸载路径。
  useEffect(() => {
    return () => {
      sessionRef.current?.dispose()
      sessionRef.current = null
    }
  }, [])

  /** ★ M2-e：经内核契约 search 创建/重建会话（先 dispose 旧会话） */
  const createSession = useCallback((query: string, options: SearchOptions): SearchSession | null => {
    const editor = params.editorRef.current
    if (!editor || !query) return null
    sessionRef.current?.dispose()
    const session = editor.search(query, {
      caseSensitive: options.caseSensitive,
      wholeWord: options.wholeWord,
      regex: options.regex,
    })
    sessionRef.current = session
    return session
  }, [params.editorRef])

  /** 形状适配：core SearchMatch{from,to,line} → hook Match{start,end,text,line}（text 从源文本切片补回） */
  const adaptMatches = useCallback((coreMatches: ReadonlyArray<SearchMatch>, text: string): Match[] => {
    return coreMatches.map((m) => ({ start: m.from, end: m.to, text: text.slice(m.from, m.to), line: m.line }))
  }, [])

  /** 形状适配：hook Match → core SearchMatch（供 core nextIndexByAnchor 复用回卷语义） */
  const toCoreMatch = useCallback((m: Match): SearchMatch => ({ from: m.start, to: m.end, line: m.line }), [])

  /** 打开搜索面板；★ M0b：选中编辑器文本自动填入搜索框 */
  const openSearch = useCallback((showReplace: boolean) => {
    setState(s => {
      if (s.isActive) {
        return { ...s, showReplace, focusTick: s.focusTick + 1 }
      }
      const editor = params.editorRef.current
      let query = s.query
      if (editor) {
        const sel = editor.getSelection()
        if (sel.from !== sel.to) query = editor.getText().slice(sel.from, sel.to)
      }
      return { ...s, isActive: true, showReplace, query, focusTick: s.focusTick + 1, navTick: s.navTick + 1 }
    })
  }, [params.editorRef])

  const closeSearch = useCallback(() => {
    // ★ M2-e：关闭面板时销毁搜索会话
    sessionRef.current?.dispose()
    sessionRef.current = null
    setState(s => ({ ...s, isActive: false, matches: [], currentIndex: -1, navAnchor: -1 }))
    stateRef.current = { ...stateRef.current, matches: [], currentIndex: -1, navAnchor: -1 }
  }, [])

  const setQuery = useCallback((query: string) => {
    setState(s => ({ ...s, query }))
  }, [])

  const setReplace = useCallback((replace: string) => {
    setState(s => ({ ...s, replace }))
  }, [])

  const toggleReplace = useCallback(() => {
    setState(s => ({ ...s, showReplace: !s.showReplace }))
  }, [])

  const setOption = useCallback((key: keyof SearchOptions, value: boolean) => {
    setState(s => ({ ...s, options: { ...s.options, [key]: value } }))
  }, [])

  /**
   * 导航到上/下一个匹配
   * ★ M2-e：会话驱动 —— 锚点下沉到会话（navAnchor 或 caret 回退），会话
   *   next()/prev() 以之为起点查找（v1.3.2 回卷语义在会话内），同步 currentIndex/navAnchor/选区。
   */
  const navigateMatch = useCallback((direction: 'next' | 'prev') => {
    const editor = params.editorRef.current
    const session = sessionRef.current
    if (!editor || !session) return
    const s = stateRef.current
    if (s.matches.length === 0) return
    // 锚点选择：navAnchor>=0 用之；否则 caret 回退（preview 用 -1 = 从头）
    let anchor: number
    if (s.navAnchor >= 0) {
      anchor = s.navAnchor
    } else if (params.editorMode === 'preview') {
      anchor = -1
    } else {
      const caret = caretPos()
      if (caret === null) return
      anchor = caret
    }
    // ★ 会话驱动：锚点下沉，next/prev 以之为起点（回卷语义在会话内保持）
    session.setAnchor(anchor)
    const match = direction === 'next' ? session.next() : session.prev()
    if (!match) return
    const matches = s.matches
    const idx = matches.findIndex((m) => m.start === match.from)
    const newIndex = idx >= 0 ? idx : 0
    const nextState = { ...s, currentIndex: newIndex, navTick: s.navTick + 1, navAnchor: match.from }
    setState(nextState)
    stateRef.current = nextState
    // ★ M0b：导航后把选区移到目标匹配（CM6）
    editor.setSelection(match.from, match.to)
    editor.focus()
  }, [params.editorRef, params.editorMode, caretPos])

  const resetNavAnchor = useCallback(() => {
    stateRef.current = { ...stateRef.current, navAnchor: -1 }
    setState(s => (s.navAnchor === -1 ? s : { ...s, navAnchor: -1 }))
  }, [])

  /**
   * 替换当前匹配
   * ★ M2-e：替换落内核 applyPatch（单事务，undo 天然支持）；替换后经内核会话
   *   重算 matches（匹配来源 = 会话），并定位到下一个（回卷语义复用 core nextIndexByAnchor）。
   */
  const replaceCurrent = useCallback(() => {
    const s = stateRef.current
    const editor = params.editorRef.current
    if (!editor) return
    if (s.currentIndex < 0 || s.currentIndex >= s.matches.length) return
    const match = s.matches[s.currentIndex]
    editor.focus()
    // ★ M2-e：单事务替换落内核 applyPatch（不再 hook 拼字符串 + replaceRange）
    editor.applyPatch([{ from: match.start, to: match.end, text: s.replace }])
    // 替换后基于最新文本重建会话（matches 来源 = 会话）
    const session = createSession(s.query, s.options)
    const text = editor.getText()
    const matches = session ? adaptMatches(session.matches, text) : []
    // 定位下一个：replacedEnd = 原 from + 替换文本长度；找 >= replacedEnd 的第一个（回卷）
    const replacedEnd = match.start + s.replace.length
    let newCurrentIndex = -1
    if (matches.length > 0) {
      newCurrentIndex = nextIndexByAnchor(matches.map(toCoreMatch), replacedEnd - 1)
    }
    const newAnchor = newCurrentIndex >= 0 ? matches[newCurrentIndex].start : replacedEnd
    // 会话锚点对齐到新定位（下次 next/prev 起点）
    session?.setAnchor(newAnchor)
    const nextState = { ...s, matches, currentIndex: newCurrentIndex, navTick: s.navTick + 1, navAnchor: newAnchor }
    setState(nextState)
    stateRef.current = nextState
  }, [params.editorRef, createSession, adaptMatches, toCoreMatch])

  /**
   * 全部替换
   * ★ M2-e：全部替换落内核 applyPatch（单事务多 patch，一次 undo 整体撤销）；
   *   matches 取自基于最新文本重算的会话（避免陈旧偏移），不再 hook 拼字符串 + setText。
   */
  const replaceAll = useCallback((): number => {
    const s = stateRef.current
    const editor = params.editorRef.current
    if (!editor || !s.query) return 0
    // ★ 基于最新文本经会话重算 matches（不信任可能陈旧的 state.matches）
    const session = createSession(s.query, s.options)
    if (!session) return 0
    const coreMatches = session.matches
    if (coreMatches.length === 0) {
      const nextState = { ...s, matches: [], currentIndex: -1, navAnchor: -1 }
      setState(nextState)
      stateRef.current = nextState
      return 0
    }
    const count = coreMatches.length
    // ★ M2-e：全部替换落内核 applyPatch（单事务，一次 undo 整体撤销）
    editor.applyPatch(coreMatches.map((m) => ({ from: m.from, to: m.to, text: s.replace })))
    // 替换后重建会话重算 matches + 重置定位
    const newSession = createSession(s.query, s.options)
    const text = editor.getText()
    const matches = newSession ? adaptMatches(newSession.matches, text) : []
    const nextState = { ...s, matches, currentIndex: matches.length > 0 ? 0 : -1, navTick: s.navTick + 1, navAnchor: -1 }
    setState(nextState)
    stateRef.current = nextState
    return count
  }, [params.editorRef, createSession, adaptMatches])

  // 副作用：query/options/text 变化时重新搜索（防抖 200ms）
  // ★ M2-e：匹配来源 = 内核会话（editor.search）；U12 修复 —— navAnchor 始终
  //   对齐到当前定位的匹配起点，换词 / 文本变化后不再残留旧锚点。
  useEffect(() => {
    if (!state.isActive || !state.query) {
      // ★ M2-e：面板关闭或空查询时销毁会话
      sessionRef.current?.dispose()
      sessionRef.current = null
      setState(s => (s.matches.length === 0 && s.currentIndex === -1 && s.regexError === null
        ? s
        : { ...s, matches: [], currentIndex: -1, regexError: null }))
      return
    }
    const timer = setTimeout(() => {
      const editor = params.editorRef.current
      if (!editor) return
      // ★ M2-e：经内核会话重算匹配（匹配来源 = 会话）
      const session = createSession(state.query, state.options)
      if (!session) return
      const text = editor.getText()
      const matches = adaptMatches(session.matches, text)
      // regexError：会话契约不暴露 error，用 core findMatches 补（同一正则，error 一致）
      const { error } = coreFindMatches(text, state.query, {
        caseSensitive: state.options.caseSensitive,
        wholeWord: state.options.wholeWord,
        regex: state.options.regex,
      })
      const s = stateRef.current
      let newIndex: number
      let navTick = s.navTick
      if (matches.length === 0) {
        newIndex = -1
      } else {
        const becameNonEmpty = s.matches.length === 0 && matches.length > 0
        if (becameNonEmpty) {
          // ★ caret-based 定位（会话驱动）：caret 下沉为锚点，next 找 caret 后第一个（回卷）
          const caret = caretPos()
          if (caret !== null) {
            session.setAnchor(caret)
            const match = session.next()
            newIndex = match ? matches.findIndex((m) => m.start === match.from) : 0
          } else {
            newIndex = 0
          }
          if (newIndex < 0) newIndex = 0
          navTick = s.navTick + 1
        } else if (s.currentIndex >= 0 && s.currentIndex < matches.length) {
          newIndex = s.currentIndex
        } else {
          newIndex = 0
        }
      }
      // ★ U12 修复：navAnchor 对齐到当前定位的匹配起点。修复前 becameNonEmpty=false
      //   时保留 s.navAnchor，换词（非空→非空）或文本变化后锚点停留在旧集合，导航
      //   起点与新匹配集合错位。-1 仅在无匹配时出现。
      const navAnchor = matches.length > 0 && newIndex >= 0 && matches[newIndex]
        ? matches[newIndex].start
        : -1
      // 会话锚点对齐到当前定位（下次 next/prev 起点）
      session.setAnchor(navAnchor)
      const nextState = { ...s, matches, currentIndex: newIndex, regexError: error, navTick, navAnchor }
      setState(nextState)
      stateRef.current = nextState
    }, 200)
    return () => clearTimeout(timer)
  }, [state.isActive, state.query, state.options, params.text, createSession, adaptMatches, caretPos, params.editorRef])

  return {
    state,
    openSearch,
    closeSearch,
    setQuery,
    setReplace,
    toggleReplace,
    setOption,
    navigateMatch,
    replaceCurrent,
    replaceAll,
    resetNavAnchor,
  }
}