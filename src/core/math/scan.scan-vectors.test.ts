// ============================================================================
// core/math/scan.scan-vectors.test.ts —— KaTeX Batch 1 路 A1：§1.2 扫描规则
//   细粒度向量（方案 v3 §1.2 / §5.1 scan.scan-vectors.test.ts / §5.2 变异自检锚点）
//
// 规则顺序：先 $$...$$（规则 A），后 $...$（规则 B）。
//   A. 单行 $$...$$（display=true）：不跨行、内容非空（trim）、内侧允许空白、
//      起始 $$ 前不得为未转义反斜杠（奇数反斜杠 = 转义）、终止后非数字。
//   B. $...$（inline）：① 起始 $ 前连续反斜杠奇数 → 转义跳过（偶数 → 合法，
//      修 \\$ 边界）；② 起始后非空格/制表且非 $；③ 终止前非空格/制表且非 \；
//      ④ 终止后非数字；⑤ 不跨行、非空、不含未转义 $$；⑥ 代码/原子块区间跳过
//      （skipRanges）；⑦ _ / * / \\ 等原样交 KaTeX。
//   C. 独占行 $$ 块由 atomic-blocks 负责（countMathTokens 仅计数口径覆盖）。
//
// 变异自检锚点（去掉转义奇偶判定 / 去掉终止后数字检查 / 去掉 skipRanges /
// 把规则顺序反过来 → 对应用例红）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { tryMatchMathAt, countMathTokens, hasMathSyntax } from './scan'

/** 取文本中第一个 $ 的位置（向量构造辅助） */
function firstDollar(text: string): number {
  return text.indexOf('$')
}

describe('规则 A · 单行 $$...$$（display）', () => {
  it('$$x$$ → 匹配，tex 不含定界符', () => {
    const m = tryMatchMathAt('$$x$$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('x')
    expect(m!.display).toBe(true)
  })

  it('内侧允许空白（$$ x $$ 与 $$\\t x\\t$$）', () => {
    const m1 = tryMatchMathAt('$$ x $$', 0)
    expect(m1).not.toBeNull()
    expect(m1!.tex).toBe(' x ')
    expect(m1!.display).toBe(true)
    const m2 = tryMatchMathAt('$$\tx\t$$', 0)
    expect(m2).not.toBeNull()
    expect(m2!.display).toBe(true)
  })

  it('全空白内容（$$ $$）→ null（内容非空）', () => {
    expect(tryMatchMathAt('$$ $$', 0)).toBeNull()
    expect(tryMatchMathAt('$$\t$$', 0)).toBeNull()
  })

  it('空 $$ → null', () => {
    expect(tryMatchMathAt('$$', 0)).toBeNull()
  })

  it('不跨行（$$ 后到行尾无闭合）→ null', () => {
    expect(tryMatchMathAt('$$x\ny$$', 0)).toBeNull()
  })

  it('在第一个 $$ 闭合处匹配（$$a$$b$$ → tex=a；后续 b$$ 交调用方续扫）', () => {
    // 规则 A 从 pos+2 扫描，遇第一个 $$ 即闭合 —— inner 不可能再含完整 $$
    // （实现中 inner.includes('$$') 为防御性死代码，与 Batch 0 原型一致保留）。
    const m = tryMatchMathAt('$$a$$b$$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('a')
    expect(m!.display).toBe(true)
    expect(m!.end).toBe(5)
  })

  it('$$$ → null（找不到成对闭合 $$）', () => {
    expect(tryMatchMathAt('$$$', 0)).toBeNull()
  })

  it('起始 $$ 前奇数反斜杠 → 转义，null', () => {
    // 文本 \$$x$$：$ 在 index 1，前一个字符是 \（奇数）→ 转义
    expect(tryMatchMathAt('\\$$x$$', 1)).toBeNull()
  })

  it('起始 $$ 前偶数反斜杠 → 合法匹配（修 \\\\$$ 边界）', () => {
    // 文本 \\$$x$$（两个反斜杠）：$ 在 index 2，前两个字符是 \\（偶数）→ 合法
    const m = tryMatchMathAt('\\\\$$x$$', 2)
    expect(m).not.toBeNull()
    expect(m!.display).toBe(true)
    expect(m!.tex).toBe('x')
  })

  it('终止后数字 → null（$$x$$2）', () => {
    expect(tryMatchMathAt('$$x$$2', 0)).toBeNull()
  })

  it('skipRanges 覆盖 → null', () => {
    expect(tryMatchMathAt('$$x$$', 0, { skipRanges: [{ from: 0, to: 5 }] })).toBeNull()
  })
})

describe('规则 B① · 起始 $ 转义奇偶（修 \\$ 边界，P2①）', () => {
  it('\\$ → 奇数反斜杠，转义，null', () => {
    expect(tryMatchMathAt('\\$x$', 1)).toBeNull()
  })

  it('\\\\$ → 偶数反斜杠，合法匹配（\\$x$ 中 $ 在 index 2）', () => {
    const m = tryMatchMathAt('\\\\$x$', 2)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('x')
    expect(m!.display).toBe(false)
    expect(hasMathSyntax('\\\\$x$')).toBe(true)
  })

  it('\\\\\\$ → 三个反斜杠（奇数），转义，null', () => {
    expect(tryMatchMathAt('\\\\\\$x$', 3)).toBeNull()
  })

  it('行首 $ 无前导字符 → 合法', () => {
    expect(tryMatchMathAt('$x$', 0)).not.toBeNull()
  })
})

describe('规则 B② · 起始后非空格/制表且非 $', () => {
  it('$ 后空格 → null（$ x $）', () => {
    expect(tryMatchMathAt('$ x $', 0)).toBeNull()
  })

  it('$ 后制表 → null', () => {
    expect(tryMatchMathAt('$\tx$', 0)).toBeNull()
  })

  it('$ 后 $ → 转规则 A（非空内容才匹配）', () => {
    // $$x$$ 走规则 A
    const m = tryMatchMathAt('$$x$$', 0)
    expect(m).not.toBeNull()
    expect(m!.display).toBe(true)
  })

  it('$ 后紧跟合法内容 → 匹配（$x$、$-x$、$(x)$）', () => {
    expect(tryMatchMathAt('$x$', 0)).not.toBeNull()
    expect(tryMatchMathAt('$-x$', 0)).not.toBeNull()
    expect(tryMatchMathAt('$(x)$', 0)).not.toBeNull()
  })
})

describe('规则 B③ · 终止前非空格/制表且非 \\', () => {
  it('终止前空格 → null（$x $）', () => {
    expect(tryMatchMathAt('$x $', 0)).toBeNull()
  })

  it('终止前制表 → null', () => {
    expect(tryMatchMathAt('$x\t$', 0)).toBeNull()
  })

  it('终止前反斜杠 → null（$x\\$：\\ 被当转义对跳过，无闭合 → null）', () => {
    expect(tryMatchMathAt('$x\\$', 0)).toBeNull()
  })

  it('内容含转义 \\$ 不算闭合（$a\\$b$ → tex = a\\$b）', () => {
    const m = tryMatchMathAt('$a\\$b$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('a\\$b')
  })
})

describe('规则 B④ · 终止后非数字（$5 and $10 口径）', () => {
  it('$x$2 → null（终止 $ 后是数字）', () => {
    expect(tryMatchMathAt('$x$2', 0)).toBeNull()
  })

  it('$5 and $10 → 无匹配（首个 $ 后扫描到的 $ 终止前是空格）', () => {
    expect(tryMatchMathAt('$5 and $10', 0)).toBeNull()
    expect(countMathTokens('$5 and $10')).toBe(0)
  })

  it('终止后非数字 → 匹配（$x$ y）', () => {
    const m = tryMatchMathAt('$x$ y', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('x')
  })
})

describe('规则 B⑤ · 不跨行 / 非空 / 不含未转义 $$', () => {
  it('不跨行：$x\ny$ → null', () => {
    expect(tryMatchMathAt('$x\ny$', 0)).toBeNull()
  })

  it('空内容 $$ → null（$ 后紧跟 $ 转规则 A，规则 A 空内容 null）', () => {
    expect(tryMatchMathAt('$$', 0)).toBeNull()
  })

  it('行尾无闭合 → null（$x）', () => {
    expect(tryMatchMathAt('$x', 0)).toBeNull()
  })
})

describe('规则 B⑥ · skipRanges（代码区间 / 原子块区间跳过）', () => {
  it('InlineCode 区间覆盖 $ → null', () => {
    // 文本：`$x$`（反引号包裹），$ 在 index 1
    const text = '`$x$`'
    expect(tryMatchMathAt(text, 1, { skipRanges: [{ from: 0, to: 5 }] })).toBeNull()
  })

  it('skipRanges 不覆盖 → 匹配', () => {
    const text = 'a $x$ b'
    expect(tryMatchMathAt(text, 2, { skipRanges: [{ from: 0, to: 1 }] })).not.toBeNull()
  })

  it('多个 skipRanges：仅命中区间内 → null', () => {
    const text = '$a$ and $b$'
    // 第二个 $（index 8）落在 [5, 12) → null；第一个（index 0）不落在任何区间
    expect(tryMatchMathAt(text, 8, { skipRanges: [{ from: 5, to: 12 }] })).toBeNull()
    expect(tryMatchMathAt(text, 0, { skipRanges: [{ from: 5, to: 12 }] })).not.toBeNull()
  })

  it('边界：pos === to（区间右开）→ 不跳过', () => {
    const text = '$x$'
    // 区间 [0, 0) 空区间不覆盖 pos 0？to=0 → from<=pos<to 为 0<=0<0 false → 不跳过
    expect(tryMatchMathAt(text, 0, { skipRanges: [{ from: 0, to: 0 }] })).not.toBeNull()
  })
})

describe('规则 B⑦ · 内容原样交 KaTeX（_ / * / \\ 等）', () => {
  it('$a*b*c$ → tex 原样保留 *', () => {
    const m = tryMatchMathAt('$a*b*c$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('a*b*c')
    expect(m!.display).toBe(false)
  })

  it('$a_b_c$ → tex 原样保留 _', () => {
    const m = tryMatchMathAt('$a_b_c$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('a_b_c')
  })

  it('$\\frac{a}{b}$ → tex 原样保留反斜杠命令', () => {
    const m = tryMatchMathAt('$\\frac{a}{b}$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('\\frac{a}{b}')
  })

  it('中文内容保留', () => {
    const m = tryMatchMathAt('$\\text{中文}$', 0)
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('\\text{中文}')
    expect(countMathTokens('$中文$')).toBe(1)
  })
})

describe('end 语义 · 命中后下一扫描起点', () => {
  it('end 指向终止定界符之后（可继续扫描后续 token）', () => {
    const text = '$a$ and $b$'
    const m1 = tryMatchMathAt(text, 0)
    expect(m1).not.toBeNull()
    expect(m1!.end).toBe(3) // '$a$' 长度 3
    const m2 = tryMatchMathAt(text, m1!.end)
    // end=3 处是空格，逐位推进到 8 命中第二个
    let pos = m1!.end
    let m: ReturnType<typeof tryMatchMathAt> = null
    while (pos < text.length && m === null) {
      m = tryMatchMathAt(text, pos)
      if (m === null) pos++
    }
    expect(m).not.toBeNull()
    expect(m!.tex).toBe('b')
  })
})

describe('countMathTokens 与向量一致性（live/预览同口径基础）', () => {
  it('单行 $$ 与行内混合计数', () => {
    expect(countMathTokens('$$x$$ $y$')).toBe(2)
    expect(countMathTokens('文本 $a$ 与 $$b$$ 与 $c$')).toBe(3)
  })

  it('转义不计入（\\$x\\$ 与 \\$\\$y\\$\\$）', () => {
    expect(countMathTokens('\\$x\\$')).toBe(0)
    expect(countMathTokens('\\$\\$y\\$\\$')).toBe(0)
  })

  it('偶数反斜杠开定界计入（\\\\$x$ → 1）', () => {
    expect(countMathTokens('\\\\$x$')).toBe(1)
  })

  it('代码围栏整段跳过（含单行 $$ 与独占行 $$）', () => {
    expect(countMathTokens('```\n$$x$$\n```')).toBe(0)
    expect(countMathTokens('```\n$$\nx\n$$\n```')).toBe(0)
    expect(countMathTokens('~~~md\n$a$\n~~~')).toBe(0)
  })

  it('独占行 $$ 块内部行不再重复计行内（块整体计 1）', () => {
    // 块内 $a$ 不应被行内扫描二次计数（块跳过内部行）
    expect(countMathTokens('$$\n$a$\n$$')).toBe(1)
  })
})