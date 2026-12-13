// ============================================================================
// gates.colorscan.test.ts —— lib/color-scan.mjs 色值扫描库的单元验证
// （M1 收尾：有界 rgba 修复 + transparent/currentcolor 非色值决策 的双向证明）
//
// 覆盖：
//   ① 耗时有界性（lead 安全审查发现①）：原 `[^)]*` 对「单条长行 + 大量未闭合 rgba(」
//      呈平方级回溯（实测 20 万未闭合 rgba( 达 141s）；有界 `[^)]{0,200}` 后实测
//      100 万字符仅 ~133ms（线性）。本文件用畸形长行断言耗时上界，防止回归。
//   ② 收集双向：真色值（hex / rgba / 命名色 + 值结束符）→ 收集；
//      transparent / currentcolor（非色值关键字）与引号包裹的领域枚举 → 不收集。
//   ③ 检测正则（buildDetectionRe，② core 严格检查用）与收集正则同口径。
//
// 注：color-scan.mjs 在 tsc include（["src"]）之外 → 动态 import（URL 变量）。
// ============================================================================

import { describe, it, expect } from 'vitest'

async function loadScan(): Promise<any> {
  return await import(new URL('../scripts/lib/color-scan.mjs', import.meta.url).href)
}

describe('① 耗时有界性（lead 安全审查发现①：畸形长行不得平方级回溯）', () => {
  it('10 万字符未闭合 rgba( → 数百毫秒内完成（有界前实测为平方级卡顿）', async () => {
    const { collectColorLiterals } = await loadScan()
    const line = 'rgba('.repeat(20000) // 100000 字符，全部未闭合
    expect(line.length).toBe(100000)
    const t0 = process.hrtime.bigint()
    const counts = collectColorLiterals(line)
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    // 上界 1000ms：原平方级实现同规模需数十秒乃至分钟级；有界实现实测 ~14ms
    expect(ms, `耗时 ${ms.toFixed(1)}ms 超过上界`).toBeLessThan(1000)
    // 未闭合 rgba( 不构成完整调用，不应被收集
    expect(Object.keys(counts).length).toBe(0)
  })

  it('100 万字符未闭合 rgba( → 仍线性（< 2000ms），证明非平方级', async () => {
    const { collectColorLiterals } = await loadScan()
    const line = 'rgba('.repeat(200000) // 1000000 字符
    const t0 = process.hrtime.bigint()
    collectColorLiterals(line)
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    expect(ms, `耗时 ${ms.toFixed(1)}ms 超过上界`).toBeLessThan(2000)
  })

  it('长行混入合法 rgba()（换行分隔）仍被正确收集（有界不误伤正常色值）', async () => {
    const { collectColorLiterals } = await loadScan()
    // 垃圾未闭合 rgba( 与合法色值分行：验证有界匹配不跨行干扰正常收集
    const line = 'rgba('.repeat(10000) + '\nbackground: rgba(255, 0, 0, 0.5);'
    const counts = collectColorLiterals(line)
    expect(counts['rgba(255, 0, 0, 0.5)']).toBe(1)
  })
})

describe('② 收集双向：真色值收集，非色值放行', () => {
  it('hex / rgba / 命名色（值结束符收尾）→ 收集', async () => {
    const { collectColorLiterals } = await loadScan()
    const counts = collectColorLiterals(
      ['color: #fff;', 'background: rgba(255, 0, 0, 0.5);', 'border: 1px solid red;', 'color: #ABCDEF;'].join('\n'),
    )
    expect(counts['#fff']).toBe(1)
    expect(counts['#abcdef']).toBe(1) // 小写归一
    expect(counts['rgba(255, 0, 0, 0.5)']).toBe(1)
    expect(counts['red']).toBe(1)
  })

  it('transparent / currentcolor（非色值关键字）→ 不收集', async () => {
    const { collectColorLiterals } = await loadScan()
    const counts = collectColorLiterals(
      ['background: transparent;', 'color: currentcolor;', 'border-bottom: 2px solid transparent;'].join('\n'),
    )
    expect(counts['transparent']).toBeUndefined()
    expect(counts['currentcolor']).toBeUndefined()
    expect(Object.keys(counts).length).toBe(0)
  })

  it('引号包裹的领域枚举（NoteColor = \'red\'）→ 不收集（命名色分支排除字符串字面量）', async () => {
    const { collectColorLiterals } = await loadScan()
    const counts = collectColorLiterals(["export type C = 'red' | 'blue'", "const a = 'green'"].join('\n'))
    expect(counts['red']).toBeUndefined()
    expect(counts['blue']).toBeUndefined()
    expect(counts['green']).toBeUndefined()
  })

  it('英文句 / Tailwind 类名中的颜色词 → 不收集（值结束前瞻）', async () => {
    const { collectColorLiterals } = await loadScan()
    const counts = collectColorLiterals([
      "export const hint = 'The flag is red.'",
      "export const cls = 'bg-red-500 text-blue-400'",
    ].join('\n'))
    expect(counts['red']).toBeUndefined()
    expect(counts['blue']).toBeUndefined()
  })
})

describe('③ 检测正则（buildDetectionRe）与收集口径一致', () => {
  it('真色值命中，transparent/引号枚举放行', async () => {
    const { buildDetectionRe } = await loadScan()
    const re = buildDetectionRe()
    expect(re.test('background: #fff')).toBe(true)
    expect(re.test('background: rgba(1, 2, 3, 0.4)')).toBe(true)
    expect(re.test('color: red;')).toBe(true)
    expect(re.test('background: transparent;')).toBe(false)
    expect(re.test('color: currentcolor')).toBe(false)
    expect(re.test("const x = 'red'")).toBe(false)
    expect(re.test('bg-red-500')).toBe(false)
  })
})