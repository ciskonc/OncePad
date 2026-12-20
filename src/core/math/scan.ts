// ============================================================================
// core/math/scan.ts —— KaTeX Batch 1 路 A1：共享数学扫描规则与数量门禁（纯函数）
//
// 设计依据：方案 v3 §1.2（统一扫描规则）/ §1.4.1（公式数量门禁，安全 P1）/
// §1.4.2（detect.hasMath 对齐）。Batch 0 实测原型 helpers/math-scan.js 口径
// （compat-matrix-oncepad_20261220-1819）—— **阈值与计数口径以 Batch 0 实测为准**：
//   - MAX_MATH_TOKENS = 150（初值 200 经 Batch 0 真 Electron 45.7.0 实测定稿）：
//     最坏密集排布（短公式 $x^2$ 连排）200 tok 总耗时 211.7 ms 超 ~150 ms 软预算、
//     150 tok = 138.8 ms 在预算内（证据 out/20261221-004055/phaseA-results.json
//     exp7-supplement.exactTokenPipeline）。
//   - all-or-nothing 语义：整份文档超阈值 → live 与预览**全部**数学保持字面/源码、
//     一律不渲染（不渲前 N 个）。确定性（与扫描顺序/编辑重排无关）、与「katex 未
//     加载」表现一致；>150 公式的便签场景极端罕见。
//   - live 与预览共用本模块**同一函数/常量**（App.tsx 的 mathBudgetAllowed 与预览
//     renderMarkdown 的 isMathBudgetAllowed 同口径），保证同文档两模式行为一致。
//
// 规则顺序：**先 $$...$$（规则 A，单行 display），后 $...$（规则 B，行内）**。
// 线性扫描、无回溯正则、无新依赖（与方案 §1.4.1 一致）。
//
// 已知简化（登记，与 Batch 0 原型一致，保守方向安全）：
//   - 规则 B③「终止前非 \\」对偶数反斜杠结尾（$a\\$）一并拒绝 —— 真实 LaTeX 中
//     \\ 为换行命令、$ 应为合法闭定界，但此形态极罕见且拒绝即「不渲染显示字面」，
//     属安全降级，不引入与原型的口径漂移；
//   - countMathTokens 的围栏代码块跳过为**文本级**近似（行首 trim 后 ```/~~~ 判定），
//     不解析行内代码（`$x$`）；行内代码的跳过由 live 行内层（inline-math-deco）经
//     skipRanges 在渲染层保证，预览侧由 Batch 2 math-plugin 的 backticks 规则先行
//     消费保证。预算计数对行内代码内 $ 的高估是保守方向（更易触发 all-or-nothing）。
//
// 依赖方向：core/ 纯函数，**零 import**（不依赖 @codemirror / electron / node /
// platform / ui —— check:arch 规则①安全；node 与渲染层均可调用）。
// ============================================================================

/**
 * 单文档数学公式数量门禁上限（**定稿 150**，Batch 0 实测定稿，见文件头阈值依据）。
 * 调整只需改这一处（方案 §8 风险表回滚口径）。
 */
export const MAX_MATH_TOKENS = 150

/** 跳过区间（live 行内层传入：FencedCode / CodeBlock / InlineCode + 原子块/图片块区间） */
export interface MathSkipRange {
  from: number
  to: number
}

/** tryMatchMathAt 可选项 */
export interface MathScanOptions {
  /**
   * 跳过区间（升序或不序均可，线性查找）。pos 落在任一区间 [from, to)（右开）内时
   * 该位置不匹配 —— 供 live 层跳过代码区间与原子块/图片块区间（避免与 atomic-blocks
   * 双计 / 代码内 $ 误判）。预览侧纯文本计数不传（围栏由 countMathTokens 文本级跳过）。
   */
  skipRanges?: ReadonlyArray<MathSkipRange>
}

/** 命中的数学 token */
export interface MathMatch {
  /** TeX 源码（不含首尾定界符） */
  tex: string
  /** true = display（单行 $$...$$）；false = inline（$...$） */
  display: boolean
  /** 终止定界符之后的位置（继续扫描的起点） */
  end: number
}

/**
 * 位置 i 的字符前连续反斜杠为奇数 → 该字符被转义（`\$` = 字面 $）。
 * 偶数（含 0）不转义 —— 修 `\\$` 边界（审查 P2①：旧 detect 正则 (?<!\\) 只看前一
 * 字符，与本口径在 `\\$` 处不一致；本函数是共享真源）。
 */
function isEscaped(text: string, i: number): boolean {
  let n = 0
  let j = i - 1
  while (j >= 0 && text[j] === '\\') {
    n++
    j--
  }
  return n % 2 === 1
}

/** pos 是否落在任一跳过区间 [from, to)（右开）内 */
function inSkipRanges(pos: number, skipRanges: ReadonlyArray<MathSkipRange> | undefined): boolean {
  if (skipRanges === undefined) return false
  for (const r of skipRanges) {
    if (pos >= r.from && pos < r.to) return true
  }
  return false
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9'
}

/**
 * 在 text[pos] 处尝试匹配一个数学 token（§1.2 规则 A / B）。
 * 命中返回 MathMatch；不匹配返回 null（调用方逐位推进 pos）。
 *
 * 规则 A（单行 $$...$$，display=true）：不跨行、内容 trim 后非空、内侧允许空白、
 *   起始 $$ 前不得为未转义反斜杠、内容不含 $$、终止后非数字。
 * 规则 B（$...$，inline）：① 起始 $ 前奇数反斜杠 → 转义；② 起始后非空格/制表且非 $；
 *   ③ 终止前非空格/制表且非 \；④ 终止后非数字；⑤ 不跨行、非空、不含未转义 $$；
 *   ⑦ _ / * / \\ 等内容原样保留交 KaTeX。
 * ⑥ 代码/原子块区间跳过由 opts.skipRanges 承担（pos 落入区间 → null）。
 */
export function tryMatchMathAt(
  text: string,
  pos: number,
  opts?: MathScanOptions,
): MathMatch | null {
  if (pos < 0 || pos >= text.length) return null
  if (text[pos] !== '$') return null
  // ⑥ skipRanges（live 代码/原子块区间）
  if (inSkipRanges(pos, opts?.skipRanges)) return null
  // ① 起始定界符被转义（奇数反斜杠）
  if (isEscaped(text, pos)) return null

  // ---- 规则 A：单行 $$...$$（display） ----
  if (text[pos + 1] === '$') {
    let i = pos + 2
    while (i < text.length && text[i] !== '\n') {
      if (text[i] === '$' && text[i + 1] === '$') {
        const inner = text.slice(pos + 2, i)
        // 内容 trim 后非空、不含 $$
        if (inner.trim().length > 0 && !inner.includes('$$')) {
          // 终止后非数字
          if (isDigit(text[i + 2])) return null
          return { tex: inner, display: true, end: i + 2 }
        }
        return null
      }
      i++
    }
    // 未闭合单行 $$ → 不匹配（预览侧交回文本；live 行内层同样不替换）
    return null
  }

  // ---- 规则 B：$...$（inline） ----
  // ② 起始后非空格/制表且非 $（$ 后是 $ 已由规则 A 处理；此处 next 为 $ 不可能）
  const next = text[pos + 1]
  if (next === undefined || next === ' ' || next === '\t') return null

  let i = pos + 1
  while (i < text.length && text[i] !== '\n') {
    // 跳过转义对（\$ 不算闭合）
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '$') {
      const inner = text.slice(pos + 1, i)
      // ⑤ 非空、不含未转义 $$
      if (inner.length === 0) return null
      if (inner.includes('$$')) return null
      // ③ 终止前非空格/制表且非 \
      const lastCh = inner[inner.length - 1]
      if (lastCh === ' ' || lastCh === '\t' || lastCh === '\\') return null
      // ④ 终止后非数字
      if (isDigit(text[i + 1])) return null
      return { tex: inner, display: false, end: i + 1 }
    }
    i++
  }
  // 不跨行：到行尾未闭合
  return null
}

/**
 * 计数文档数学 token 至 limit 即早退（返回 <= limit；恰为 limit 表示「至少 limit 个」）。
 * 口径（§1.4.1）：独占行 $$ 块（成对计 1；未闭到文尾计 1）+ 行内 $...$ + 单行
 * $$...$$；围栏代码块（``` / ~~~）整段跳过；块内部行不重复计行内。
 *
 * 单一逻辑被 countMathTokens / hasMathSyntax / isMathBudgetAllowed 共用 —— 消除
 * 「计数 / 早退 / 门禁」三套口径漂移风险。
 */
function countMathTokensUpTo(text: string, limit: number): number {
  const lines = text.split('\n')
  let count = 0
  let inFence = false
  let fenceMarker: string | null = null
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    // 围栏代码块开关（文本级近似；与 atomic-blocks FENCE_INFO_RE 同认 ``` / ~~~）
    const fenceMatch = /^(```|~~~)/.exec(trimmed)
    if (fenceMatch !== null) {
      if (!inFence) {
        inFence = true
        fenceMarker = fenceMatch[1]
      } else if (fenceMarker !== null && trimmed.startsWith(fenceMarker)) {
        inFence = false
        fenceMarker = null
      }
      i++
      continue
    }
    if (inFence) {
      i++
      continue
    }
    // 独占行 $$ 块（成对；未闭到文尾）—— 整块计 1，内部行不重复计
    if (trimmed === '$$') {
      let j = i + 1
      let closed = false
      while (j < lines.length) {
        if (lines[j].trim() === '$$') {
          closed = true
          break
        }
        j++
      }
      count++
      if (count >= limit) return count
      i = closed ? j + 1 : lines.length
      continue
    }
    // 行内扫描（含单行 $$...$$，tryMatchMathAt 已按规则 A/B 处理）
    let pos = 0
    while (pos < line.length) {
      if (line[pos] === '$') {
        const m = tryMatchMathAt(line, pos)
        if (m !== null) {
          count++
          if (count >= limit) return count
          pos = m.end
          continue
        }
      }
      pos++
    }
    i++
  }
  return count
}

/**
 * 统计整份文档的数学公式数（独占行 $$ 块 + 行内 $...$ + 单行 $$...$$；围栏代码块
 * 跳过；块内部不重复计）。线性扫描，无回溯。
 */
export function countMathTokens(text: string): number {
  return countMathTokensUpTo(text, Number.POSITIVE_INFINITY)
}

/**
 * 是否存在任一数学 token（**早退**：找到第 1 个即停）。供 detect.hasMath 复用
 * （§1.4.2 对齐：消除旧正则 (?<!\\) 与「连续反斜杠奇偶」在 `\\$` 边界的口径分歧）。
 * 与 countMathTokens(text) > 0 等价。
 */
export function hasMathSyntax(text: string): boolean {
  return countMathTokensUpTo(text, 1) > 0
}

/**
 * 数量门禁判定（all-or-nothing 的计数基础）：countMathTokens(text) <= max 即允许。
 * 早退：计数到 max + 1 即停（超阈值无需精确总数）。max 缺省 = MAX_MATH_TOKENS。
 * 调用方语义：false → live 与预览**全部**数学保持字面/源码（不渲前 N 个）。
 */
export function isMathBudgetAllowed(text: string, max: number = MAX_MATH_TOKENS): boolean {
  return countMathTokensUpTo(text, max + 1) <= max
}