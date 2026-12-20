// ============================================================================
// lib/mermaid-deps.test.ts —— M4 路 C：mermaid / @lezer/markdown 依赖声明检查
// （方案 §2.3 M4-a #1 / M4-d 单测项「@lezer/markdown 已显式声明」）
//
// M4-a 要求：
//   - package.json dependencies 显式声明 mermaid@11.17.2（精确版本，无 ^/~）；
//   - package.json dependencies 显式声明 @lezer/markdown@1.8.3（精确版本；M1 U9
//     把原传递依赖并入显式声明，版本与 package-lock 传递解析一致）；
//   - package-lock 根 packages[""].dependencies 同步两条声明；
//   - lock 解析版本精确（node_modules/mermaid = 11.17.2、
//     node_modules/@lezer/markdown = 1.8.3），无版本漂移。
//
// 本测试为纯声明检查（读仓库根 JSON），不触碰 node_modules 安装态。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仓库根 = 本文件（src/lib/）上溯两级；不依赖 vitest cwd
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')

interface PkgJson {
  dependencies?: Record<string, string>
}
interface LockJson {
  packages?: Record<string, { version?: string; dependencies?: Record<string, string> }>
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as PkgJson
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf-8')) as LockJson

describe('M4-a · mermaid 依赖精确声明', () => {
  it('package.json 显式声明 mermaid@11.17.2（精确版本，无范围符）', () => {
    expect(pkg.dependencies?.mermaid).toBe('11.17.2')
  })

  it('package-lock 根 dependencies 同步 mermaid 声明', () => {
    expect(lock.packages?.['']?.dependencies?.mermaid).toBe('11.17.2')
  })

  it('lock 解析版本精确为 11.17.2（无漂移）', () => {
    expect(lock.packages?.['node_modules/mermaid']?.version).toBe('11.17.2')
  })
})

describe('M4-a · @lezer/markdown 显式声明（M1 U9 并入）', () => {
  it('package.json 显式声明 @lezer/markdown@1.8.3（精确版本）', () => {
    expect(pkg.dependencies?.['@lezer/markdown']).toBe('1.8.3')
  })

  it('package-lock 根 dependencies 同步 @lezer/markdown 声明', () => {
    expect(lock.packages?.['']?.dependencies?.['@lezer/markdown']).toBe('1.8.3')
  })

  it('lock 解析版本精确为 1.8.3（与原传递解析一致，无漂移）', () => {
    expect(lock.packages?.['node_modules/@lezer/markdown']?.version).toBe('1.8.3')
  })
})