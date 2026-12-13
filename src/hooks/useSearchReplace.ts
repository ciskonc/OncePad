// ============================================================================
// hooks/useSearchReplace.ts —— 搜索替换核心 hook（v2 · CM6 适配版）
//
// ★ M0b：textarea → CM6 EditorHandle（CodeMirrorEditor 命令式句柄）。
//   - 高亮渲染移交 CodeMirrorEditor 的 CM6 Decoration（EditorArea 传入 matches）；
//   - 替换走 EditorHandle.replaceRange / setText（CM6 单事务，undo 天然支持，
//     不再需要 v1 的 document.execCommand('insertText') 技巧）；
//   - 删除 mark.js 与手写 overlay（EditorArea 已移除）。
//
// ★ 对抗审查 P0-2：匹配算法的**单一来源** = core/kernel/cm6/search.ts 的
//   findMatches（初版此处有一份逐行复制的副本，与 core 漂移风险）。现本 hook
//   委托 core 的 findMatches / nextIndexByAnchor / prevIndexByAnchor，仅做
//   Match 形状适配（core SearchMatch{from,to,line} ↔ hook Match{start,end,text,line}）。
// ============================================================================

import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react'
import type { RefObject } from 'react'
import type { EditorHandle } from '../components/CodeMirrorEditor'
import {
  findMatches as coreFindMatches,
  nextIndexByAnchor,
  prevIndexByAnchor,
} from '../core/kernel/cm6/search'
import type { SearchMatch } from '../core/kernel/contracts'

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

  /** 当前编辑器最新文本（CM6 真相；React state 可能异步滞后） */
  const currentText = useCallback((): string => {
    const editor = params.editorRef.current
    return editor ? editor.getText() : params.text
  }, [params.editorRef, params.text])

  /** 当前 caret 偏移（优先 navAnchor，回退 caret） */
  const caretPos = useCallback((): number | null => {
    const editor = params.editorRef.current
    if (!editor) return null
    return editor.getSelection().from
  }, [params.editorRef])

  /**
   * 核心匹配（★ P0-2：委托 core/kernel/cm6/search.ts 的 findMatches，
   * 删除本文件的副本）。仅做形状适配：core SearchMatch{from,to,line} →
   * hook Match{start,end,text,line}（text 从源文本切片补回）。
   */
  const findMatches = useCallback((text: string, query: string, options: SearchOptions): { matches: Match[]; error: string | null } => {
    const r = coreFindMatches(text, query, {
      caseSensitive: options.caseSensitive,
      wholeWord: options.wholeWord,
      regex: options.regex,
    })
    const matches = r.matches.map((m) => ({ start: m.from, end: m.to, text: text.slice(m.from, m.to), line: m.line }))
    return { matches, error: r.error }
  }, [])

  /** 下一个匹配索引（★ P0-2：委托 core nextIndexByAnchor，navAnchor 回卷语义单一来源） */
  const findNextByAnchor = useCallback((matches: Match[], anchor: number): { index: number; anchor: number } => {
    if (matches.length === 0) return { index: -1, anchor: -1 }
    const idx = nextIndexByAnchor(matches.map((m): SearchMatch => ({ from: m.start, to: m.end, line: m.line })), anchor)
    return { index: idx, anchor: matches[idx].start }
  }, [])

  /** 上一个匹配索引（★ P0-2：委托 core prevIndexByAnchor） */
  const findPrevByAnchor = useCallback((matches: Match[], anchor: number): { index: number; anchor: number } => {
    if (matches.length === 0) return { index: -1, anchor: -1 }
    const idx = prevIndexByAnchor(matches.map((m): SearchMatch => ({ from: m.start, to: m.end, line: m.line })), anchor)
    return { index: idx, anchor: matches[idx].start }
  }, [])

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

  /** 导航到上/下一个匹配（navAnchor 语义，v1.3.2） */
  const navigateMatch = useCallback((direction: 'next' | 'prev') => {
    const matches = stateRef.current.matches
    if (matches.length === 0) return
    let anchor: number
    const storedAnchor = stateRef.current.navAnchor
    if (storedAnchor >= 0) {
      anchor = storedAnchor
    } else if (params.editorMode === 'preview') {
      anchor = -1
    } else {
      const caret = caretPos()
      if (caret === null) return
      anchor = caret
    }
    const result = direction === 'next'
      ? findNextByAnchor(matches, anchor)
      : findPrevByAnchor(matches, anchor)
    setState(s => ({ ...s, currentIndex: result.index, navTick: s.navTick + 1, navAnchor: result.anchor }))
    stateRef.current = { ...stateRef.current, currentIndex: result.index, navTick: stateRef.current.navTick + 1, navAnchor: result.anchor }
    // ★ M0b：导航后把选区移到目标匹配（CM6）
    const editor = params.editorRef.current
    const target = matches[result.index]
    if (editor && target) {
      editor.setSelection(target.start, target.end)
      editor.focus()
    }
  }, [findNextByAnchor, findPrevByAnchor, params.editorRef, params.editorMode, caretPos])

  const resetNavAnchor = useCallback(() => {
    stateRef.current = { ...stateRef.current, navAnchor: -1 }
    setState(s => (s.navAnchor === -1 ? s : { ...s, navAnchor: -1 }))
  }, [])

  /**
   * 替换当前匹配（★ M0b：EditorHandle.replaceRange，CM6 单事务可撤销）。
   * 替换后用 CM6 最新文本重算 matches（P0-2 语义保留）。
   */
  const replaceCurrent = useCallback(() => {
    const s = stateRef.current
    if (s.currentIndex < 0 || s.currentIndex >= s.matches.length) return
    const match = s.matches[s.currentIndex]
    const editor = params.editorRef.current
    if (!editor) return
    editor.focus()
    editor.replaceRange(match.start, match.end, s.replace)
    const newText = editor.getText()
    setText(newText)
    const { matches: freshMatches, error } = findMatches(newText, s.query, s.options)
    const replaceEndPos = match.start + s.replace.length
    let newCurrentIndex = -1
    if (freshMatches.length > 0) {
      const nextIdx = freshMatches.findIndex(m => m.start >= replaceEndPos)
      newCurrentIndex = nextIdx !== -1 ? nextIdx : 0
    }
    const newAnchor = newCurrentIndex >= 0 ? freshMatches[newCurrentIndex].start : replaceEndPos
    const nextState = { ...s, matches: freshMatches, currentIndex: newCurrentIndex, regexError: error, navTick: s.navTick + 1, navAnchor: newAnchor }
    setState(nextState)
    stateRef.current = nextState
  }, [params.editorRef, findMatches, setText])

  /**
   * 全部替换（★ M0b：EditorHandle.setText 单事务替换，CM6 undo 可整体撤销；
   * 不再需要 v1 的 execCommand + scrollTop 还原技巧）。
   */
  const replaceAll = useCallback(() => {
    const s = stateRef.current
    if (!s.query) return
    const baseText = currentText()
    const { matches: freshMatches } = findMatches(baseText, s.query, s.options)
    if (freshMatches.length === 0) return
    const sortedMatches = [...freshMatches].sort((a, b) => b.start - a.start)
    let newText = baseText
    for (const match of sortedMatches) {
      newText = newText.slice(0, match.start) + s.replace + newText.slice(match.end)
    }
    const editor = params.editorRef.current
    if (editor) {
      editor.setText(newText)
    } else {
      setText(newText)
    }
    const { matches: matchesAfter, error: errorAfter } = findMatches(newText, s.query, s.options)
    const newIndexAfter = matchesAfter.length > 0 ? 0 : -1
    const nextState = { ...s, matches: matchesAfter, currentIndex: newIndexAfter, regexError: errorAfter, navAnchor: -1 }
    setState(nextState)
    stateRef.current = nextState
    return freshMatches.length
  }, [params.editorRef, findMatches, setText, currentText])

  // 副作用：query/options/text 变化时重新搜索（防抖 200ms）
  useEffect(() => {
    if (!state.isActive || !state.query) {
      setState(s => (s.matches.length === 0 && s.currentIndex === -1 && s.regexError === null
        ? s
        : { ...s, matches: [], currentIndex: -1, regexError: null }))
      return
    }
    const timer = setTimeout(() => {
      const { matches, error } = findMatches(currentText(), state.query, state.options)
      setState(s => {
        if (matches.length === 0) {
          return { ...s, matches, currentIndex: -1, regexError: error }
        }
        let newIndex: number
        const becameNonEmpty = s.matches.length === 0 && matches.length > 0
        if (becameNonEmpty) {
          const caret = caretPos()
          newIndex = caret !== null ? findNextByAnchor(matches, caret).index : 0
        } else if (s.currentIndex >= 0 && s.currentIndex < matches.length) {
          newIndex = s.currentIndex
        } else {
          newIndex = 0
        }
        return {
          ...s,
          matches,
          currentIndex: newIndex,
          regexError: error,
          navTick: becameNonEmpty ? s.navTick + 1 : s.navTick,
          // ★ 审查修复（缺陷一）：首次搜索定位后 navAnchor 必须与 currentIndex 对齐到
          //   同一匹配起点。否则 navAnchor 停留在 initialState 的 -1，第一次 next 会走
          //   caret 回退路径（caret 停在输入末尾 → findNextByAnchor 找不到 → 回卷到 0 →
          //   计数空转）。v1 靠「搜索定位时把 caret 移到当前匹配」规避，CM6 迁移丢失。
          navAnchor: becameNonEmpty && matches[newIndex] ? matches[newIndex].start : s.navAnchor,
        }
      })
    }, 200)
    return () => clearTimeout(timer)
  }, [state.isActive, state.query, state.options, params.text, findMatches, findNextByAnchor, params.editorRef, caretPos, currentText])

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