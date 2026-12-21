// ============================================================================
// platform/electron/syntax/syntax-store-limits.test.ts —— M8 缺口补测：总包数上限
//
// M5-4 变异验证发现：「短路 MAX_PACKAGES 比较」变异仍绿（无测试锁定总包数上限）。
// 本文件验证：达到 MAX_PACKAGES 后 upsert 拒绝（E_SYNTAX_ENABLE_LIMIT）且已有
// 状态保持不变（被拒包不入库）。使 M8 变异变红。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSyntaxStore, type SyntaxStore } from './syntax-store'
import { MAX_PACKAGES } from '../../../core/syntax/limits'
import type { SafeRegexFn } from '../../../core/syntax/regex-scan'

const fakeSafe: SafeRegexFn = () => true

let dir: string
let filePath: string
let store: SyntaxStore

function makeStore (): SyntaxStore {
  return createSyntaxStore({
    filePath,
    utf8ByteLength: (s) => Buffer.byteLength(s, 'utf8'),
    safeRegex: fakeSafe,
  })
}

function pack (over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'author.p',
    name: 'P',
    version: '1.0.0',
    blocks: [{ kind: 'container', name: 'note' }],
    ...over,
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-syntax-limits-'))
  filePath = path.join(dir, 'syntax-packs.json')
  store = makeStore()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('M8 · 总包数上限 MAX_PACKAGES', () => {
  it(`达到 MAX_PACKAGES(${MAX_PACKAGES}) 后 upsert 拒绝 ENABLE_LIMIT 且保持原状态`, () => {
    for (let i = 0; i < MAX_PACKAGES; i++) {
      const r = store.upsert(pack({ id: `author.p${i}`, name: `P${i}` }))
      expect(r.ok, `upsert #${i} should succeed`).toBe(true)
    }
    expect(store.read().packages).toHaveLength(MAX_PACKAGES)
    // 第 MAX_PACKAGES+1 个拒绝
    const r = store.upsert(pack({ id: 'author.extra', name: 'Extra' }))
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_ENABLE_LIMIT')
    // 状态保持：仍 MAX_PACKAGES 个，被拒包未入库
    const s = store.read()
    expect(s.packages).toHaveLength(MAX_PACKAGES)
    expect(s.packages.some((p) => p.source.id === 'author.extra')).toBe(false)
  })

  it('replace 已存在包不增加总数（不触发上限）', () => {
    store.upsert(pack({ id: 'author.a', name: 'A' }))
    const r = store.upsert(pack({ id: 'author.a', name: 'A2', version: '1.0.1' }), true)
    expect(r.ok).toBe(true)
    expect(store.read().packages).toHaveLength(1)
    expect(store.read().packages[0].source.version).toBe('1.0.1')
  })
})