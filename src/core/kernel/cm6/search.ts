// ============================================================================
// core/kernel/cm6/search.ts —— 搜索匹配纯函数 + SearchSession（设计书 §3.2 / §3.4）
//
// 替代 v1 useSearchReplace 的字符偏移匹配（hooks/useSearchReplace.ts:85-124）。
// 设计书 §3.4 指出的 O(n²) 问题（:114 每个匹配都 text.slice(0,m.index).split('\n')）
// 在此修复：预计算行首偏移数组 + 二分查找，line 计算 O(log n)。
//
// 本模块平台无关（纯函数 + 抽象文档接口），可在 node 环境单测；
// CM6 内核（kernel.ts）用 EditorState 实现 SearchableDoc，渲染层高亮用
// @codemirror/search 的 Decoration（不在本文件）。
// ============================================================================

import type { SearchOptions, SearchMatch, SearchSession, Disposable } from '../contracts'

/** 可被搜索会话操作的文档抽象（内核用 EditorState 实现；单测用轻量对象） */
export interface SearchableDoc {
  getText(): string
  /** 替换 [from, to) 为 text；返回是否成功应用 */
  replaceRange(from: number, to: number, text: string): boolean
}

/** 预计算行首偏移（每个逻辑行起始的字符偏移），供 line 计算二分查找 */
function computeLineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1)
  }
  return starts
}

/** 二分查找：偏移 pos 所在逻辑行号（0-based） */
function lineOf(lineStarts: number[], pos: number): number {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lineStarts[mid] <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 把字面量查询转义为正则安全形式 */
function escapeLiteral(query: string): string {
  return query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 按搜索选项构造全局正则（字面量转义 / 正则直用 / 大小写 / 全词）。
 * ★ 对抗审查 P0-2：抽成导出纯函数，供 UI 侧复用 —— useSearchReplace 的匹配
 *   与「预览态搜索高亮」（CSS Custom Highlight API，按文本内容在 DOM 中定位）
 *   共用同一套正则构造，避免三处副本漂移。非法正则抛错（调用方捕获）。
 */
export function buildSearchRegExp(query: string, options: SearchOptions = {}): RegExp {
  if (options.regex) {
    const flags = `g${options.caseSensitive ? '' : 'i'}u`
    return new RegExp(query, flags)
  }
  const escaped = escapeLiteral(query)
  const flags = `g${options.caseSensitive ? '' : 'i'}u`
  const finalPattern = options.wholeWord ? `\\b${escaped}\\b` : escaped
  return new RegExp(finalPattern, flags)
}

export interface FindResult {
  matches: SearchMatch[]
  error: string | null
}

/**
 * 核心匹配（纯函数）：支持字面量 / 正则 / 大小写敏感 / 全词。
 * 零宽匹配过滤（避免 a* 等产生无意义匹配与死循环）。
 */
export function findMatches(text: string, query: string, options: SearchOptions = {}): FindResult {
  if (!query) return { matches: [], error: null }
  const matches: SearchMatch[] = []
  try {
    const pattern = buildSearchRegExp(query, options)
    const lineStarts = computeLineStarts(text)
    let m: RegExpExecArray | null
    let guard = 0
    const maxIter = text.length + 1
    while ((m = pattern.exec(text)) !== null) {
      if (++guard > maxIter) break
      if (m[0].length > 0) {
        matches.push({ from: m.index, to: m.index + m[0].length, line: lineOf(lineStarts, m.index) })
      } else {
        pattern.lastIndex++ // 零宽匹配手动推进，避免死循环
      }
    }
    return { matches, error: null }
  } catch (e) {
    return { matches: [], error: (e as Error).message }
  }
}

/** 基于 navAnchor 找下一个匹配起点（start > anchor 的第一个；无则回卷到第一个） */
export function nextIndexByAnchor(matches: SearchMatch[], anchor: number): number {
  if (matches.length === 0) return -1
  const idx = matches.findIndex((m) => m.from > anchor)
  return idx >= 0 ? idx : 0
}

/** 基于 navAnchor 找上一个匹配起点（start < anchor 的最后一个；无则回卷到最后一个） */
export function prevIndexByAnchor(matches: SearchMatch[], anchor: number): number {
  if (matches.length === 0) return -1
  for (let i = matches.length - 1; i >= 0; i--) {
    if (matches[i].from < anchor) return i
  }
  return matches.length - 1
}

/**
 * 创建搜索会话（navAnchor 语义，行为对齐 v1.3.2 的 VS Code/Sublime 风格）：
 *   next：找 from > anchor 的第一个；prev：找 from < anchor 的最后一个；均回卷。
 *   replaceCurrent：替换当前匹配并重算 matches；replaceAll：从后向前全量替换。
 */
export function createSearchSession(
  doc: SearchableDoc,
  query: string,
  options: SearchOptions = {},
  onMatches?: (matches: SearchMatch[], error: string | null) => void,
): SearchSession {
  let { matches, error } = findMatches(doc.getText(), query, options)
  let anchor = -1
  let current = matches.length > 0 ? 0 : -1
  let disposed = false

  const notify = () => onMatches?.(matches, error)

  const resync = () => {
    const r = findMatches(doc.getText(), query, options)
    matches = r.matches
    error = r.error
    notify()
  }

  return {
    get matches() {
      return matches
    },
    next(): SearchMatch | null {
      if (disposed || matches.length === 0) return null
      const idx = nextIndexByAnchor(matches, anchor)
      current = idx
      anchor = matches[idx].from
      notify()
      return matches[idx]
    },
    prev(): SearchMatch | null {
      if (disposed || matches.length === 0) return null
      const idx = prevIndexByAnchor(matches, anchor)
      current = idx
      anchor = matches[idx].from
      notify()
      return matches[idx]
    },
    replaceCurrent(text: string): boolean {
      if (disposed || current < 0 || current >= matches.length) return false
      const m = matches[current]
      const ok = doc.replaceRange(m.from, m.to, text)
      if (!ok) return false
      resync()
      // 替换后光标位置 = 原 from + text.length；据此重置 anchor 并定位下一个
      const replacedEnd = m.from + text.length
      const idx = nextIndexByAnchor(matches, replacedEnd - 1)
      current = idx
      anchor = matches.length > 0 ? matches[idx].from : replacedEnd
      return true
    },
    replaceAll(text: string): number {
      if (disposed) return 0
      // 用最新文本重算，避免陈旧 matches
      resync()
      if (matches.length === 0) return 0
      const count = matches.length
      // 从后向前替换，避免偏移失效
      const sorted = [...matches].sort((a, b) => b.from - a.from)
      for (const m of sorted) {
        doc.replaceRange(m.from, m.to, text)
      }
      resync()
      anchor = -1
      current = -1
      return count
    },
    // ★ M2-e：navAnchor 下沉通道（契约 setAnchor）。UI 侧 useSearchReplace 把
    //   navAnchor / caret 回退同步给会话，next/prev 即以该锚点为起点（语义不变）。
    setAnchor(pos: number): void {
      if (disposed) return
      anchor = pos
    },
    dispose() {
      disposed = true
      matches = []
      current = -1
    },
  }
}

/** Disposable 类型再导出（便于内核统一引用） */
export type { Disposable }