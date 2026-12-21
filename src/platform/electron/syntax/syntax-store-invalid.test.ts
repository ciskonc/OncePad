// ============================================================================
// platform/electron/syntax/syntax-store-invalid.test.ts —— P1-2 缺口补测
//
// 席 B P1-2：存储条目缺 source / source 非对象时，read() 原样 cast 会让
// upsert/update/remove 的 `e.source.id` 抛 TypeError → IPC E_SYNTAX_IO 锁死，
// 面板渲染抛错 → ErrorBoundary 只显示 errIo 无恢复出口。
// 修复：read() 对缺 source/非对象条目给出安全占位 source（__invalid_N，强制停用）。
// 本文件验证：坏条目可列出（invalid 徽标）、可删除、可重置、upsert 仍可用、不误删正常包。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSyntaxStore } from './syntax-store'
import type { SafeRegexFn } from '../../../core/syntax/regex-scan'

const fakeSafe: SafeRegexFn = () => true

let dir: string
let filePath: string
let store: ReturnType<typeof createSyntaxStore>

function makeStore (): ReturnType<typeof createSyntaxStore> {
  return createSyntaxStore({
    filePath,
    utf8ByteLength: (s) => Buffer.byteLength(s, 'utf8'),
    safeRegex: fakeSafe,
  })
}

// 最小有效包：须含至少一种规则（空包 → E_SYNTAX_EMPTY_PACK 被拒）
const GOOD = { schemaVersion: 1, id: 'author.good', name: 'Good', version: '1.0.0', blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }] }

function writeCorrupt (packages: unknown[]): void {
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, packages }))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-syntax-invalid-'))
  filePath = path.join(dir, 'syntax-packs.json')
  store = makeStore()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('P1-2 · 缺 source/非法条目安全占位', () => {
  it('条目缺 source → read 不抛、invalid 徽标、强制停用、占位 id 稳定不撞正常包', () => {
    writeCorrupt([
      { source: GOOD, enabled: false, values: {}, installedAt: '', updatedAt: '' },
      { enabled: true, values: {}, installedAt: '', updatedAt: '' }, // 缺 source
    ])
    const s = store.read()
    expect(s.packages).toHaveLength(2)
    // 正常包不受影响
    expect(s.packages[0].source.id).toBe('author.good')
    expect(s.packages[0].invalid).toBeUndefined()
    // 坏条目：invalid 码 + 强制停用 + 占位 source（对象，id 前缀稳定）
    const bad = s.packages[1]
    expect(bad.invalid).toBeTruthy()
    expect(bad.enabled).toBe(false)
    expect(bad.source).toBeTruthy()
    expect(typeof bad.source.id).toBe('string')
    expect(bad.source.id).toMatch(/^__invalid_/)
    expect(bad.source.id).not.toBe('author.good')
  })

  it('source 为非对象（字符串/null）→ 同样安全占位，read 不抛', () => {
    writeCorrupt([
      { source: 'not-an-object', enabled: true, values: {}, installedAt: '', updatedAt: '' },
      { source: null, enabled: true, values: {}, installedAt: '', updatedAt: '' },
    ])
    const s = store.read()
    expect(s.packages).toHaveLength(2)
    for (const p of s.packages) {
      expect(p.invalid).toBeTruthy()
      expect(p.enabled).toBe(false)
      expect(p.source.id).toMatch(/^__invalid_/)
    }
    // 两个占位 id 唯一（remove/key 不冲突）
    expect(s.packages[0].source.id).not.toBe(s.packages[1].source.id)
  })

  it('坏条目可删除且不误删正常包；remove 全链路不抛 TypeError', () => {
    writeCorrupt([
      { source: GOOD, enabled: false, values: {}, installedAt: '', updatedAt: '' },
      { enabled: true, values: {}, installedAt: '', updatedAt: '' },
    ])
    const before = store.read()
    const badId = before.packages[1].source.id
    expect(() => store.remove(badId)).not.toThrow()
    const after = store.read()
    expect(after.packages).toHaveLength(1)
    expect(after.packages[0].source.id).toBe('author.good')
  })

  it('坏条目存在时 upsert 新包仍可用（不被坏条目锁死）', () => {
    writeCorrupt([
      { enabled: true, values: {}, installedAt: '', updatedAt: '' }, // 缺 source
    ])
    const r = store.upsert({ schemaVersion: 1, id: 'author.new', name: 'New', version: '1.0.0', blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }] })
    expect(r.ok).toBe(true)
    const s = store.read()
    expect(s.packages.some((p) => p.source.id === 'author.new')).toBe(true)
  })

  it('update（enabled/values）对坏条目 id 不抛（占位 id 可被定位）', () => {
    writeCorrupt([
      { enabled: true, values: {}, installedAt: '', updatedAt: '' },
    ])
    const badId = store.read().packages[0].source.id
    expect(() => store.update(badId, { enabled: false })).not.toThrow()
  })
})