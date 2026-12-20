// ============================================================================
// core/feature/detect.math-align.test.ts —— KaTeX Batch 1 路 A2（审查 P2①/安全
//   P2⑩）：detectFeaturesFromText 的 hasMath 对齐共享扫描 hasMathSyntax
//   （方案 v3 §1.4.2；消除旧正则 (?<!\\) 与「连续反斜杠奇偶」在 \\$ 边界的口径分歧）
//
// 锁定：
//   (1) ★ P2① 核心：`\\$x$`（偶数反斜杠后的合法开定界）→ hasMath true。旧正则
//       `(?<!\\)\$...` 只看前一字符（前一字符是 \ 即拒），在 `\\$` 边界漏判 false
//       → 文档只含该公式时漏触发 katex 自动加载；hasMathSyntax 按「连续反斜杠奇偶」
//       判偶数不转义 → true。
//   (2) `\$x$`（奇数反斜杠转义）→ false（字面 $ 不触发）。
//   (3) detect.hasMath 与 hasMathSyntax **逐样本等价**（同一真源，消除两套口径）。
//
// ★ 纪律①：新增文件，不改既有 detect.test.ts（其现有样本在新口径下预期全绿）。
// 已知行为差异（登记，合理方向）：围栏代码块内的 $ 不再触发 hasMath（旧正则不跳
// 围栏会误报）—— 围栏内数学本就不渲染（live 行内层/预览均跳过代码区间），不触发
// 加载避免无谓加载 katex；货币 `$5 and $10` 旧正则误报 true、新口径 false。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { detectFeaturesFromText } from './detect'
import { hasMathSyntax } from '../math/scan'

describe('P2① · detect.hasMath 对齐 hasMathSyntax', () => {
  it('★ \\\\$x$（偶数反斜杠开定界）→ hasMath true（旧正则漏判，P2① 修复）', () => {
    // 文本 = \\$x$（两个反斜杠 + $x$）：起始 $ 前连续反斜杠为偶数 → 合法开定界
    expect(detectFeaturesFromText('\\\\$x$').hasMath).toBe(true)
    expect(detectFeaturesFromText('\\\\$x$').hasMath).toBe(hasMathSyntax('\\\\$x$'))
  })

  it('\\$x$（奇数反斜杠转义）→ hasMath false', () => {
    expect(detectFeaturesFromText('\\$x$').hasMath).toBe(false)
    expect(detectFeaturesFromText('\\$x$').hasMath).toBe(hasMathSyntax('\\$x$'))
  })

  it('$x$ / $$x^2$$ / 独占行 $$ 块 → true', () => {
    expect(detectFeaturesFromText('$x$').hasMath).toBe(true)
    expect(detectFeaturesFromText('$$x^2$$').hasMath).toBe(true)
    expect(detectFeaturesFromText('$$\nx\n$$').hasMath).toBe(true)
  })

  it('纯文本 / 货币形态 → false', () => {
    expect(detectFeaturesFromText('just some plain text').hasMath).toBe(false)
    expect(detectFeaturesFromText('$5 and $10').hasMath).toBe(false)
  })

  it('与 hasMathSyntax 逐样本等价（同一真源，消除两套口径）', () => {
    const samples = [
      '$x$',
      '$$x$$',
      '\\$x\\$',
      '\\\\$x$',
      '```\n$x$\n```',
      'text with $ signs',
      '$5 and $10',
      '$$\nx\n$$',
      'pre $a$ mid $$b$$ post $c$',
    ]
    for (const s of samples) {
      expect(detectFeaturesFromText(s).hasMath, `sample=${JSON.stringify(s)}`).toBe(hasMathSyntax(s))
    }
  })

  it('其他特性位不受影响（hasMath 对齐不扰动 hasImage/hasDiagram/hasTable）', () => {
    const f = detectFeaturesFromText('![img](./a.png)\n```mermaid\ngraph TD\n```\n$$x^2$$\n')
    expect(f.hasImage).toBe(true)
    expect(f.hasDiagram).toBe(true)
    expect(f.hasMath).toBe(true)
  })
})