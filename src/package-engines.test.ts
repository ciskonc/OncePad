// ============================================================================
// package-engines.test.ts —— 根 package.json `engines` 声明守护（Batch 4 路 F2 / V6）
//
// 背景：scripts/gen-scheme-css.mjs 经 scripts/lib/scheme-css.mjs 用 Node 原生
// 类型剥离直接 import .ts（schemes.ts / semantic.ts），运行要求 Node ≥ 23.6。
// 此前 package.json 未声明 engines，低版本 Node 跑 check:arch / 配色生成会失败
// 且无明确提示。本测试锁定 engines.node 已声明且下界 ≥ 23.6。
//
// 变异自检：删掉 package.json 的 engines 字段（或把下界改低）→ 本测试变红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

interface PkgJson {
  engines?: { node?: string }
}

// 测试文件位于 <root>/src/，package.json 在 <root>/。
const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8'),
) as PkgJson

describe('package.json engines（V6：配色生成脚本依赖 Node ≥ 23.6）', () => {
  it('声明了 engines.node 字段', () => {
    expect(pkg.engines, 'package.json 应声明 engines 字段').toBeTruthy()
    expect(typeof pkg.engines!.node).toBe('string')
  })

  it('engines.node 下界不低于 23.6（gen-scheme-css.mjs 原生类型剥离要求）', () => {
    const range = pkg.engines?.node ?? ''
    // 提取 range 中的主.次下界（形如 >=23.6 / ^23.6.0 / 23.6.x），逐项比较。
    const nums = range.match(/(\d+)(?:\.(\d+))?/g) ?? []
    expect(nums.length, `engines.node="${range}" 应含版本号`).toBeGreaterThan(0)
    const first = nums[0]!.split('.').map((n) => parseInt(n, 10))
    const major = first[0] ?? 0
    const minor = first[1] ?? 0
    const atLeast236 = major > 23 || (major === 23 && minor >= 6)
    expect(
      atLeast236,
      `engines.node="${range}" 下界应 ≥ 23.6（Node 原生类型剥离最低要求）`,
    ).toBe(true)
  })
})