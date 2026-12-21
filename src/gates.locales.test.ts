// ============================================================================
// gates.locales.test.ts —— check-locales.mjs 值非空门禁双向验证（M5 §7.2 / §9.1）
//
// CLI 子进程双向验证（不 import 脚本内部）：
//   - 现网 11 份 → 必须 PASS（exit 0）；
//   - 空串/纯空白/非字符串值夹具 → 必须 FAIL（exit 1，报出空值 key）。
// 经 CHECK_LOCALES_DIR 环境变量指向临时夹具目录（check-locales.mjs 支持）。
// ============================================================================

import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(__dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'check-locales.mjs')

const fixtureRoots: string[] = []
afterAll(() => {
  for (const r of fixtureRoots) rmSync(r, { recursive: true, force: true })
})

function makeLocaleFixture (locales: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'oncepad-locales-'))
  fixtureRoots.push(root)
  for (const [name, data] of Object.entries(locales)) {
    writeFileSync(join(root, `${name}.json`), JSON.stringify(data))
  }
  return root
}

function runCheck (dir?: string): { status: number; output: string } {
  try {
    const output = execFileSync('node', [SCRIPT], {
      encoding: 'utf-8',
      env: { ...process.env, ...(dir ? { CHECK_LOCALES_DIR: dir } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}

describe('check-locales —— 值非空门禁（M5 §7.2）', () => {
  it('现网 11 份语言包通过（exit 0）', () => {
    const r = runCheck()
    expect(r.status).toBe(0)
    expect(r.output).toContain('locale 校验通过')
  })

  it('空串 / 纯空白值夹具 → FAIL（exit 1，报出空值 key）', () => {
    const dir = makeLocaleFixture({
      de: { settings: { good: 'ok', empty: '', blank: '   ' } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(1)
    expect(r.output).toContain('空值')
    expect(r.output).toContain('empty')
    expect(r.output).toContain('blank')
  })

  it('非字符串值夹具 → FAIL', () => {
    const dir = makeLocaleFixture({
      de: { settings: { num: 123 } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(1)
    expect(r.output).toContain('空值')
  })

  it('全非空夹具 → PASS', () => {
    const dir = makeLocaleFixture({
      de: { settings: { a: 'x', b: 'y' } },
      en: { settings: { a: 'x', b: 'y' } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(0)
  })
})