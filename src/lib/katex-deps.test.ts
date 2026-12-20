// ============================================================================
// lib/katex-deps.test.ts —— KaTeX Batch 1 路 A2：katex 依赖声明检查
// （照 lib/mermaid-deps.test.ts 结构；方案 v3 §3.1 KaTeX-a #1 / §6 Batch 1）
//
// Batch 1 要求：
//   - package.json dependencies 显式声明 katex@0.19.1（精确版本，无 ^/~）；
//   - package-lock 根 packages[""].dependencies 同步声明；
//   - lock 解析版本精确（node_modules/katex = 0.19.1），无版本漂移。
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

describe('KaTeX Batch 1 · katex 依赖精确声明', () => {
  it('package.json 显式声明 katex@0.19.1（精确版本，无范围符）', () => {
    expect(pkg.dependencies?.katex).toBe('0.19.1')
  })

  it('package-lock 根 dependencies 同步 katex 声明', () => {
    expect(lock.packages?.['']?.dependencies?.katex).toBe('0.19.1')
  })

  it('lock 解析版本精确为 0.19.1（无漂移）', () => {
    expect(lock.packages?.['node_modules/katex']?.version).toBe('0.19.1')
  })
})