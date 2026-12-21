// ============================================================================
// core/syntax/inline-start.ts —— M5 行内规则「终止符起始」校验期判定（席 B P1-3）
//
// 机制（静默失效根因）：markdown-it 的 text 规则（rules_inline/text.mjs
// isTerminatorChar）贪婪消费连续**非终止符**字符成一个 text run；
// op_syntax_inline 经 ruler.before('text') 注册，只在 state.pos 处查表
// （findMatchAt 要求 match.start === pos）。因此一条行内规则只有当其匹配
// 恰位于 text run 起点（内容开头，或某终止符之后的新 run 起点）才可能命中；
// 纯字母/中文/数字起始的模式（TODO、BUG-123、CVE-…、\d+）在正文 run 中部
// 永不被访问——校验却报「通过」，用户以为生效、实则静默无效。
//
// 判定：提取模式「首个被消耗字符」的可能集合，与 SAFE_START（markdown-it
// isTerminatorChar 全集 ∪ 空白）求交——
//   有交集（如 #123、反引号、星号、lookbehind 后的 #、leadGuard 核心 #）
//     → 模式可在 run 起点命中，安全；
//   无交集（只能以普通文本字符开头）→ 可能静默失效 → 校验期警告。
//
// 不误伤（方案 §9 合法集合 + 席 B 指定）：#123 / `#(\d+)`、标准 lookbehind
// `(?<![\w/&#])#(\d+)\b`、N-3 leadGuard 回退 `(?:^|[^\w/&#])(#(\d+))\b`、
// 反引号/星号起始、`.`、`\w`/`\s` 及其否定类、否定字符类 `[^…]`、含终止符
// 分支的交替。TODO / CVE / 中文 / `\d` / `[a-z]` 起始被标。
//
// 解析器为校验期启发式（非完整正则解析）：覆盖代表性合法/危险集合；不确定的
// 边缘形态（仅锚点、未闭合组等）保守判「安全」，宁可漏报不可误伤。
//
// 纯 ES2020：不 import electron/node/platform/ui。
// ============================================================================

import { deriveLeadGuard } from './regex-scan'

// ---------------------------------------------------------------------------
// SAFE_START：markdown-it isTerminatorChar 全集（text.mjs 0x0A/0x21/0x23/0x24/
// 0x25/0x26/0x2A/0x2B/0x2D/0x3A/0x3C/0x3D/0x3E/0x40/0x5B/0x5C/0x5D/0x5E/0x5F/
// 0x60/0x7B/0x7D/0x7E）∪ 空白（0x09-0x0D、0x20；0x0A 已含）。
// ---------------------------------------------------------------------------
const SAFE_START = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, // whitespace（\n 亦为终止符）
  0x21, // !
  0x23, // #
  0x24, // $
  0x25, // %
  0x26, // &
  0x2a, // *
  0x2b, // +
  0x2d, // -
  0x3a, // :
  0x3c, // <
  0x3d, // =
  0x3e, // >
  0x40, // @
  0x5b, // [
  0x5c, // backslash
  0x5d, // ]
  0x5e, // ^
  0x5f, // _
  0x60, // `
  0x7b, // {
  0x7d, // }
  0x7e, // ~
])

/** 转义类（\d \w \s）在字符类内展开的码点范围；'SAFE' = 否定类必含终止符 */
type ClassEscape = Array<[number, number]> | 'SAFE' | null

function classEscapeRanges (next: string | undefined): ClassEscape {
  switch (next) {
    case 'd': return [[0x30, 0x39]]
    case 'w': return [[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]
    case 's': return [[0x09, 0x0d], [0x20, 0x20]]
    case 'D': case 'W': case 'S': return 'SAFE' // 补集必含终止符（终止符非纯数字/单词/空白）
    default: return null
  }
}

/** 顶层转义（非字符类内）的首字符安全性 */
function escapeSafe (s: string, i: number): boolean {
  const next = s[i + 1]
  const r = classEscapeRanges(next)
  if (r === 'SAFE') return true
  if (r) return rangesIntersectSafe(r)
  // \uXXXX / \u{…} / \xXX：解析实际码点（如 \u0023 = #）
  if (next === 'u') {
    if (s[i + 2] === '{') {
      const end = s.indexOf('}', i + 2)
      if (end !== -1) {
        const cp = Number.parseInt(s.slice(i + 3, end), 16)
        return Number.isFinite(cp) && SAFE_START.has(cp)
      }
    }
    const cp = Number.parseInt(s.slice(i + 2, i + 6), 16)
    return Number.isFinite(cp) && SAFE_START.has(cp)
  }
  if (next === 'x') {
    const cp = Number.parseInt(s.slice(i + 2, i + 4), 16)
    return Number.isFinite(cp) && SAFE_START.has(cp)
  }
  const cp = s.codePointAt(i + 1) ?? 0
  return SAFE_START.has(cp)
}

function rangesIntersectSafe (ranges: Array<[number, number]>): boolean {
  for (const [lo, hi] of ranges) {
    for (const c of SAFE_START) {
      if (c >= lo && c <= hi) return true
    }
  }
  return false
}

function cpLen (s: string, i: number): number {
  const cp = s.codePointAt(i) ?? 0
  return cp > 0xffff ? 2 : 1
}

/** 转义序列长度（\uXXXX=6、\u{…}=至 }、\xXX=4、其余 \X=2） */
function escapeLen (s: string, i: number): number {
  const next = s[i + 1]
  if (next === 'u') {
    if (s[i + 2] === '{') {
      const end = s.indexOf('}', i + 2)
      if (end !== -1) return end + 1 - i
    }
    return 6
  }
  if (next === 'x') return 4
  return 2
}

interface Quant { len: number; canEmpty: boolean }

/** s[i] 处量词（* + ? {n,m}；惰性后缀 ? 留待下轮按字面处理，不影响判定主体） */
function quantifierAt (s: string, i: number): Quant | null {
  const ch = s[i]
  if (ch === '*') return { len: 1, canEmpty: true }
  if (ch === '?') return { len: 1, canEmpty: true }
  if (ch === '+') return { len: 1, canEmpty: false }
  if (ch === '{') {
    const m = /^\{(\d+)(,(\d*))?\}/.exec(s.slice(i))
    if (m) return { len: m[0].length, canEmpty: m[1] === '0' }
  }
  return null
}

/** 从 open 处 '(' 找匹配 ')' 的位置（嵌套/字符类/转义感知）；未闭合返回 length */
function findMatchParen (s: string, open: number): number {
  let depth = 0
  let inClass = false
  let i = open
  while (i < s.length) {
    const ch = s[i]
    if (ch === '\\') { i += 2; continue }
    if (inClass) {
      if (ch === ']') inClass = false
      i++
      continue
    }
    if (ch === '[') { inClass = true; i++; continue }
    if (ch === '(') { depth++; i++; continue }
    if (ch === ')') {
      depth--
      if (depth === 0) return i
      i++
      continue
    }
    i++
  }
  return s.length
}

function skipGroup (s: string, i: number): number {
  return Math.min(findMatchParen(s, i) + 1, s.length)
}

function skipCharClass (s: string, i: number): number {
  let j = i + 1
  if (s[j] === '^') j++
  if (s[j] === ']') j++ // 类首 ']' 为字面（POSIX 边缘）
  while (j < s.length && s[j] !== ']') {
    if (s[j] === '\\') j += 2
    else j++
  }
  return Math.min(j + 1, s.length)
}

/** 字符类 [start='['] 是否可能匹配 SAFE_START 字符；否定类保守 true */
function charClassSafe (s: string, i: number): boolean {
  let j = i + 1
  let negated = false
  if (s[j] === '^') { negated = true; j++ }
  const ranges: Array<[number, number]> = []
  let first = true
  while (j < s.length) {
    const ch = s[j]
    if (ch === ']' && !first) break
    first = false
    if (ch === '\\') {
      const r = classEscapeRanges(s[j + 1])
      if (r === 'SAFE') return true
      if (r) { ranges.push(...r); j += 2; continue }
      const cp = s.codePointAt(j + 1) ?? 0
      ranges.push([cp, cp])
      j += 1 + cpLen(s, j + 1)
      continue
    }
    const cp = s.codePointAt(j) ?? 0
    if (s[j + 1] === '-' && j + 2 < s.length && s[j + 2] !== ']') {
      const cp2 = s.codePointAt(j + 2) ?? 0
      ranges.push([cp, cp2])
      j += 3
      continue
    }
    ranges.push([cp, cp])
    j += 1
  }
  if (negated) return true // 补集几乎必含终止符（枚举排除全部不现实）
  return rangesIntersectSafe(ranges)
}

/** 顶层 '|' 分割（括号/字符类/转义感知）；交替各分支首字符集取并 */
function splitTopLevel (s: string): string[] {
  const parts: string[] = []
  let cur = ''
  let depth = 0
  let inClass = false
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '\\') { cur += s.slice(i, i + 2); i += 2; continue }
    if (inClass) {
      cur += ch
      if (ch === ']') inClass = false
      i++
      continue
    }
    if (ch === '[') { inClass = true; cur += ch; i++; continue }
    if (ch === '(') { depth++; cur += ch; i++; continue }
    if (ch === ')') { depth--; cur += ch; i++; continue }
    if (ch === '|' && depth === 0) { parts.push(cur); cur = ''; i++; continue }
    cur += ch
    i++
  }
  parts.push(cur)
  return parts
}

/** 单分支（无顶层交替）：扫描至首个被消耗 token，判定其首字符是否可能安全 */
function branchSafe (s: string): boolean {
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    // 不消耗元素：锚点、lookbehind、lookahead、零宽断言 \b \B
    if (ch === '^' || ch === '$') { i++; continue }
    if (ch === '(' && (s.startsWith('(?<=', i) || s.startsWith('(?<!', i))) { i = skipGroup(s, i); continue }
    if (ch === '(' && (s.startsWith('(?=', i) || s.startsWith('(?!', i))) { i = skipGroup(s, i); continue }
    if (ch === '\\' && (s[i + 1] === 'b' || s[i + 1] === 'B')) { i += 2; continue }

    let tokenSafe: boolean
    let next: number
    if (ch === '(') {
      // 捕获/非捕获组：组首字符 = 内容首字符（递归，含组内交替）
      const contentStart = s.startsWith('(?:', i) ? i + 3 : i + 1
      const contentEnd = findMatchParen(s, i)
      tokenSafe = mayMatchStartSafe(s.slice(contentStart, contentEnd))
      next = contentEnd + 1
    } else if (ch === '[') {
      tokenSafe = charClassSafe(s, i)
      next = skipCharClass(s, i)
    } else if (ch === '.') {
      tokenSafe = true // . 匹配任意字符（含终止符；s flag 亦含 \n）
      next = i + 1
    } else if (ch === '\\') {
      tokenSafe = escapeSafe(s, i)
      next = i + escapeLen(s, i)
    } else if (ch === ')') {
      i++ // 防御（splitTopLevel 保证顶层无多余 ')'）
      continue
    } else {
      tokenSafe = SAFE_START.has(s.codePointAt(i) ?? 0)
      next = i + cpLen(s, i)
    }
    const q = quantifierAt(s, next)
    if (q) {
      if (!q.canEmpty) return tokenSafe // 不可空量词：首字符由本 token 决定
      if (tokenSafe) return true // 可空且本 token 安全：可能以安全字符开头
      i = next + q.len // 可空且不安全：继续看后续 token（如 a*TODO 的 T）
      continue
    }
    return tokenSafe
  }
  return true // 仅锚点/断言/空 → 保守安全（不误伤）
}

/** 模式首个被消耗字符是否可能 ∈ SAFE_START（组/交替/量词/lookaround 感知） */
export function mayMatchStartSafe (pattern: string): boolean {
  let p = pattern
  // N-3 leadGuard 回退形态：守卫前缀 (?:^|X) 不进入装饰核心，核心为首捕获组
  if (deriveLeadGuard(p)) {
    const m = /^\(\?:\^\|(\[\^[^\]]*\]|.)\)\(/.exec(p)
    if (m) p = p.slice(m[0].length - 1) // 从核心捕获组的 '(' 起
  }
  return splitTopLevel(p).some((b) => branchSafe(b))
}

/**
 * 席 B P1-3：行内规则是否「可能静默失效」——模式核心首字符集与
 * markdown-it 终止符/空白集无交集（正文 run 中部永不命中）。
 * 校验器据此发**非阻断警告**（方案 §9 锁定 TODO/CVE/中文起始为合法模式，
 * 不拒绝导入；仅提示用户该模式建议以 # 等终止符起始）。
 */
export function inlinePatternMayBeInert (pattern: string): boolean {
  return !mayMatchStartSafe(pattern)
}