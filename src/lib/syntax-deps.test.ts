// ============================================================================
// lib/syntax-deps.test.ts —— M5 safe-regex 依赖门禁（方案 v2.1 §9.1 / §11）
//
// 照 lib/katex-deps.test.ts / lib/mermaid-deps.test.ts 结构。M5 新增依赖审查
// （方案 §11 供应链行）要求：
//   - package.json dependencies 显式声明 safe-regex@2.1.1（精确版本，无 ^/~）；
//   - package-lock 根 packages[""].dependencies 同步声明；
//   - lock 解析版本精确（node_modules/safe-regex = 2.1.1），无版本漂移；
//   - 许可证字段 MIT（package.json.license 与 node_modules LICENSE 一致）；
//   - **渲染层静态 import 图不含 safe-regex**：仅被懒链（设置面板懒 chunk 经
//     lib/syntax-validate.ts 的 dynamic import）与主进程校验器（electron/main.ts）
//     引用；src/ 下非测试 .ts/.tsx 不得出现 `import … from 'safe-regex'` /
//     `import 'safe-regex'` / `require('safe-regex')` 静态形式。
//
// dynamic import('safe-regex')（懒加载）不在此列——它是 Vite 懒 chunk 边界，
// 不进静态图、不进首屏。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 仓库根 = 本文件（src/lib/）上溯两级；不依赖 vitest cwd
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const SRC = join(root, 'src')

interface PkgJson {
  dependencies?: Record<string, string>
}
interface LockJson {
  packages?: Record<string, { version?: string; dependencies?: Record<string, string> }>
}
interface DepPkgJson {
  version?: string
  license?: string
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as PkgJson
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf-8')) as LockJson

describe('M5 · safe-regex 依赖精确声明', () => {
  it('package.json 显式声明 safe-regex@2.1.1（精确版本，无范围符）', () => {
    expect(pkg.dependencies?.['safe-regex']).toBe('2.1.1')
  })

  it('package-lock 根 dependencies 同步 safe-regex 声明', () => {
    expect(lock.packages?.['']?.dependencies?.['safe-regex']).toBe('2.1.1')
  })

  it('lock 解析版本精确为 2.1.1（无漂移）', () => {
    expect(lock.packages?.['node_modules/safe-regex']?.version).toBe('2.1.1')
  })

  it('node_modules 安装态版本与许可证字段为 MIT', () => {
    const dep = JSON.parse(
      readFileSync(join(root, 'node_modules', 'safe-regex', 'package.json'), 'utf-8'),
    ) as DepPkgJson
    expect(dep.version).toBe('2.1.1')
    expect(dep.license).toBe('MIT')
  })

  it('node_modules LICENSE 文件存在且为 MIT 文本', () => {
    let text = ''
    for (const name of ['LICENSE', 'LICENSE.md', 'LICENCE']) {
      try {
        text = readFileSync(join(root, 'node_modules', 'safe-regex', name), 'utf-8')
        break
      } catch {
        /* try next */
      }
    }
    expect(text).toMatch(/MIT/i)
  })
})

describe('M5 · 渲染层静态 import 图不含 safe-regex', () => {
  // 静态形式（进静态图 / 首屏）；dynamic import('safe-regex') 不在此列
  const STATIC_PATTERNS: RegExp[] = [
    /import\s+[^;]*?from\s*['"]safe-regex['"]/g,
    /import\s*['"]safe-regex['"]/g,
    /require\s*\(\s*['"]safe-regex['"]\s*\)/g,
  ]

  function walk (dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        walk(full, out)
      } else if (
        /\.(ts|tsx)$/.test(e.name) &&
        !/\.test\.(ts|tsx)$/.test(e.name) &&
        !/\.d\.ts$/.test(e.name)
      ) {
        out.push(full)
      }
    }
    return out
  }

  it('src/ 非测试 .ts/.tsx 无静态 safe-regex import / require', () => {
    const files = walk(SRC)
    expect(files.length).toBeGreaterThan(0)
    const offenders: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf-8')
      for (const re of STATIC_PATTERNS) {
        re.lastIndex = 0
        if (re.test(text)) {
          offenders.push(file.slice(root.length + 1))
          break
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('校验适配器经 dynamic import 引用 safe-regex（懒 chunk 边界存在）', () => {
    // 反向保障：懒加载点确实存在（防止有人误改为静态后本门禁虽过但功能坏）
    const text = readFileSync(join(SRC, 'lib', 'syntax-validate.ts'), 'utf-8')
    expect(text).toMatch(/import\(\s*['"]safe-regex['"]\s*\)/)
  })
})