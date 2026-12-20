// ============================================================================
// core/math/scan.test.ts —— KaTeX Batch 1 路 A1：共享数学扫描核心单测
// （方案 v3 §1.2 规则 / §1.4.1 数量门禁 / §5.1 scan.test.ts）
//
// 覆盖：
//   - countMathTokens：独占行 $$ 块（成对 / 未闭计 1）+ 行内 $...$ + 单行 $$...$$
//     + 围栏代码块跳过 + 转义跳过 + 一行多 token；
//   - MAX_MATH_TOKENS = 150（Batch 0 实测定稿）与 isMathBudgetAllowed 阈值边界
//     （150 允许 / 151 拒绝，all-or-nothing 语义的计数基础）；
//   - hasMathSyntax 早退口径（与 countMathTokens > 0 等价；供 detect.hasMath 对齐）；
//   - tryMatchMathAt 基础成功路径与 end 语义。
//
// 细粒度规则向量（转义奇偶 / 代码区间 skipRanges / 中文 / $a*b*c$ 等）见
// scan.scan-vectors.test.ts。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  MAX_MATH_TOKENS,
  countMathTokens,
  hasMathSyntax,
  isMathBudgetAllowed,
  tryMatchMathAt,
} from './scan'

describe('MAX_MATH_TOKENS（Batch 0 实测定稿）', () => {
  it('常量为 150（200 tok 实测 211.7ms 超预算、150 tok 138.8ms 在预算内）', () => {
    expect(MAX_MATH_TOKENS).toBe(150)
  })
})

describe('countMathTokens · 计数口径（§1.4.1）', () => {
  it('空文本 / 纯文本 / 孤立 $ → 0', () => {
    expect(countMathTokens('')).toBe(0)
    expect(countMathTokens('just some plain text')).toBe(0)
    // 孤立 $ 不构成定界（tryMatchMathAt 无闭合 → null）
    expect(countMathTokens('$')).toBe(0)
  })

  it('行内 $...$ → 1', () => {
    expect(countMathTokens('$x^2$')).toBe(1)
    expect(countMathTokens('文本 $a^2+b^2=c^2$ 文本')).toBe(1)
  })

  it('一行多个行内 token → 逐个计', () => {
    expect(countMathTokens('$a$ and $b$')).toBe(2)
    expect(countMathTokens('$a$ $b$ $c$')).toBe(3)
  })

  it('单行 $$...$$（display）→ 1', () => {
    expect(countMathTokens('$$x$$')).toBe(1)
    expect(countMathTokens('前 $$x^2$$ 后')).toBe(1)
  })

  it('独占行 $$ 块（成对）→ 1', () => {
    expect(countMathTokens('$$\nx^2\n$$')).toBe(1)
    expect(countMathTokens('para\n$$\n\\frac{a}{b}\n$$\npara')).toBe(1)
  })

  it('独占行 $$ 块（未闭合到文尾）→ 仍计 1', () => {
    expect(countMathTokens('$$\nx^2')).toBe(1)
    expect(countMathTokens('$$\n\\sum_{i=1}^n')).toBe(1)
    // 孤立 $$ 行 = 未闭合块（与 atomic-blocks「未闭延伸到文尾」配对语义一致）
    expect(countMathTokens('$$')).toBe(1)
  })

  it('多个独占行 $$ 块 → 各计 1', () => {
    expect(countMathTokens('$$\na\n$$\n$$\nb\n$$')).toBe(2)
  })

  it('奇数个 $$ 行：最后一块未闭到文尾计 1（与 atomic-blocks 配对语义一致）', () => {
    // $$ a $$ 成对（1），第三个 $$ 未闭（1）→ 共 2
    expect(countMathTokens('$$\na\n$$\n$$\nb')).toBe(2)
  })

  it('围栏代码块内的 $ 不计（``` 与 ~~~）', () => {
    expect(countMathTokens('```\n$x$\n```')).toBe(0)
    expect(countMathTokens('```js\n$$y$$\n```')).toBe(0)
    expect(countMathTokens('~~~\n$x$\n~~~')).toBe(0)
    expect(countMathTokens('围栏外 $z$')).toBe(1)
  })

  it('围栏代码块与行内/块混合 → 只计围栏外', () => {
    const text = '$a$\n```\n$b$\n```\n$$\nc\n$$\n$d$'
    expect(countMathTokens(text)).toBe(3)
  })

  it('转义 \\$ 不计', () => {
    expect(countMathTokens('\\$x\\$')).toBe(0)
    expect(countMathTokens('价格 \\$5 与 \\$10')).toBe(0)
  })

  it('合法开定界（偶数反斜杠后）计入：\\\\$x$ → 1（P2① 边界）', () => {
    // 文本 = \\$x$（两个反斜杠 + $x$）：起始 $ 前连续反斜杠为偶数 → 合法
    expect(countMathTokens('\\\\$x$')).toBe(1)
  })

  it('货币形态 $5 and $10 不计（终止前空格 / 终止后数字）', () => {
    expect(countMathTokens('$5 and $10')).toBe(0)
    expect(countMathTokens('$ 100')).toBe(0)
  })

  it('150 个行内公式 → 150（阈值边界样本）', () => {
    const text = Array.from({ length: 150 }, () => '$x$').join(' ')
    expect(countMathTokens(text)).toBe(150)
  })

  it('151 个行内公式 → 151', () => {
    const text = Array.from({ length: 151 }, () => '$x$').join(' ')
    expect(countMathTokens(text)).toBe(151)
  })
})

describe('isMathBudgetAllowed · 阈值边界（all-or-nothing 的计数基础）', () => {
  it('默认 max = MAX_MATH_TOKENS（150）', () => {
    const text150 = Array.from({ length: 150 }, () => '$x$').join(' ')
    const text151 = Array.from({ length: 151 }, () => '$x$').join(' ')
    expect(isMathBudgetAllowed(text150)).toBe(true)
    expect(isMathBudgetAllowed(text151)).toBe(false)
  })

  it('恰好等于阈值 → true；阈值 +1 → false', () => {
    expect(isMathBudgetAllowed('a'.repeat(0) + Array.from({ length: MAX_MATH_TOKENS }, () => '$x$').join(' '))).toBe(true)
    expect(isMathBudgetAllowed(Array.from({ length: MAX_MATH_TOKENS + 1 }, () => '$x$').join(' '))).toBe(false)
  })

  it('可传入自定义 max', () => {
    expect(isMathBudgetAllowed('$a$ $b$ $c$', 2)).toBe(false)
    expect(isMathBudgetAllowed('$a$ $b$', 2)).toBe(true)
  })

  it('超阈值时计数函数仍返回真实总数（all-or-nothing 判定由调用方做）', () => {
    const text = Array.from({ length: 250 }, () => '$x$').join(' ')
    expect(countMathTokens(text)).toBe(250)
    expect(isMathBudgetAllowed(text)).toBe(false)
  })
})

describe('hasMathSyntax · 早退口径（detect.hasMath 对齐用）', () => {
  it('存在任一 token → true', () => {
    expect(hasMathSyntax('$x$')).toBe(true)
    expect(hasMathSyntax('$$x^2$$')).toBe(true)
    expect(hasMathSyntax('$$\nx\n$$')).toBe(true)
    expect(hasMathSyntax('前 $a$ 后')).toBe(true)
  })

  it('纯文本 / 转义 / 围栏内 → false', () => {
    expect(hasMathSyntax('just text')).toBe(false)
    expect(hasMathSyntax('\\$x\\$')).toBe(false)
    expect(hasMathSyntax('```\n$x$\n```')).toBe(false)
  })

  it('\\\\$x$ → true（P2①：偶数反斜杠后的合法开定界）', () => {
    expect(hasMathSyntax('\\\\$x$')).toBe(true)
  })

  it('与 countMathTokens > 0 等价（抽样一致）', () => {
    const samples = [
      '',
      'plain',
      '$x$',
      '$$x$$',
      '$$\nx\n$$',
      '\\$x\\$',
      '```\n$x$\n```',
      '$5 and $10',
      '$a$ and $b$',
      '\\\\$x$',
    ]
    for (const s of samples) {
      expect(hasMathSyntax(s)).toBe(countMathTokens(s) > 0)
    }
  })
})

describe('tryMatchMathAt · 基础成功路径', () => {
  it('$x^2$ → { tex, display:false, end }', () => {
    const m = tryMatchMathAt('$x^2$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('x^2')
    expect(m!.display).toBe(false)
    expect(m!.end).toBe(5)
  })

  it('$$x$$ → display:true', () => {
    const m = tryMatchMathAt('$$x$$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('x')
    expect(m!.display).toBe(true)
    expect(m!.end).toBe(5)
  })

  it('非 $ 位置 → null', () => {
    expect(tryMatchMathAt('abc', 0)).toBeNull()
  })

  it('越界 pos → null', () => {
    expect(tryMatchMathAt('$x$', 99)).toBeNull()
  })

  it('skipRanges 覆盖 pos → null（live 代码/原子块区间跳过）', () => {
    const text = 'code $x$ more'
    // $ 在 index 5；skipRange [0, 9) 覆盖它 → null
    expect(tryMatchMathAt(text, 5, { skipRanges: [{ from: 0, to: 9 }] })).toBeNull()
    // skipRange 不覆盖 → 正常匹配
    expect(tryMatchMathAt(text, 5, { skipRanges: [{ from: 0, to: 4 }] })).not.toBeNull()
  })
})