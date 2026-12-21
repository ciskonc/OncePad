// ============================================================================
// platform/electron/syntax/syntax-store.test.ts —— M5-3 存储契约（方案 §9.1）
//
// node 临时目录驱动真实文件系统：缺文件空态、upsert/update/remove/reset、
// 原子写、损坏/超限/高版本降级只读、单条目 invalid 隔离、values 校验、
// 启用冲突名/上限、N-7 备份逐字节、N-5 字节计量、hidden 敏感探针。
// safe-regex 注入 fake（真值见 P0-B）；utf8ByteLength 用 Buffer.byteLength。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSyntaxStore, type SyntaxStore } from './syntax-store'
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
    id: 'author.callouts',
    name: 'Callouts',
    version: '1.0.0',
    settings: { issueBase: { type: 'string', default: '', maxLength: 256 } },
    blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }],
    inline: [{ id: 'issue', pattern: 'TODO', flags: 'u', action: { type: 'openUrl', url: '{settings.issueBase}$1' } }],
    ...over,
  }
}

// P2-3：生成含 n 条 inline 规则（blocks 为空）的包，用于启用上限替换重校验
function inlinePack (id: string, n: number): Record<string, unknown> {
  return {
    schemaVersion: 1, id, name: id, version: '1.0.0',
    blocks: [],
    inline: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, pattern: 'x', flags: 'u' })),
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-syntax-'))
  filePath = path.join(dir, 'syntax-packs.json')
  store = makeStore()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('syntax-store —— 基本读写', () => {
  it('缺文件 → 空态', () => {
    const s = store.read()
    expect(s.schemaVersion).toBe(1)
    expect(s.packages).toHaveLength(0)
    expect(s.storeError).toBeUndefined()
  })

  it('upsert 新包 → 默认停用、values 空、文件落盘', () => {
    const r = store.upsert(pack())
    expect(r.ok).toBe(true)
    const s = store.read()
    expect(s.packages).toHaveLength(1)
    expect(s.packages[0].enabled).toBe(false) // U7：新包默认停用
    expect(s.packages[0].values).toEqual({})
    expect(s.packages[0].source.id).toBe('author.callouts')
    expect(fs.existsSync(filePath)).toBe(true)
  })

  it('同 id 无 replace → CONFLICT_ID', () => {
    store.upsert(pack())
    const r = store.upsert(pack({ name: 'Changed' }))
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_CONFLICT_ID')
  })

  it('同 id replace:true → 替换保留 enabled 与合法 values、清非法旧值', () => {
    store.upsert(pack())
    store.update('author.callouts', { enabled: true, values: { issueBase: 'https://a.com/' } })
    // 替换：新声明仍含 issueBase → 保留合法旧值；enabled 保留
    const r = store.upsert(pack({ version: '2.0.0' }), true)
    expect(r.ok).toBe(true)
    const e = store.read().packages[0]
    expect(e.source.version).toBe('2.0.0')
    expect(e.enabled).toBe(true)
    expect(e.values).toEqual({ issueBase: 'https://a.com/' })
  })

  it('remove → 删除；不存在 → NOT_FOUND', () => {
    store.upsert(pack())
    expect(store.remove('author.callouts')).toEqual({ ok: true })
    expect(store.read().packages).toHaveLength(0)
    const r = store.remove('nonexistent')
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_NOT_FOUND')
  })

  it('替换已启用包：容器名与他启用包冲突 → CONFLICT_NAME（不借替换绕过；P2-3）', () => {
    store.upsert(pack({ id: 'p1', blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }] }))
    store.upsert(pack({ id: 'p2', blocks: [{ kind: 'container', name: 'other', title: 'Other', tone: 'info' }] }))
    store.update('p1', { enabled: true })
    store.update('p2', { enabled: true })
    // 把 p2 替换为容器名 note（与已启用 p1 冲突）的新 source
    const r = store.upsert(pack({ id: 'p2', blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }] }), true)
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_CONFLICT_NAME')
    // 原 p2 保持不变（替换被拒，不落盘）
    const e = store.read().packages.find((x) => x.source.id === 'p2')
    expect(e?.source.blocks?.[0].name).toBe('other')
    expect(e?.enabled).toBe(true)
  })

  it('替换已启用包：新规则数超启用上限 → ENABLE_LIMIT（不借替换绕过；P2-3）', () => {
    // pa 启用 1 条 inline；pb..pe 启用合计 63 → 全局 64 满（MAX_ENABLED_INLINE_RULES=64）
    store.upsert(inlinePack('pa', 1))
    store.upsert(inlinePack('pb', 16))
    store.upsert(inlinePack('pc', 16))
    store.upsert(inlinePack('pd', 16))
    store.upsert(inlinePack('pe', 15))
    for (const id of ['pa', 'pb', 'pc', 'pd', 'pe']) {
      expect(store.update(id, { enabled: true }).ok).toBe(true)
    }
    // 替换 pa 为 16 条 inline：64 - 1 + 16 = 79 > 64 → 拒绝（不得借替换绕过上限）
    const r = store.upsert(inlinePack('pa', 16), true)
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_ENABLE_LIMIT')
    // pa 保持原状（1 条，仍启用）
    const e = store.read().packages.find((x) => x.source.id === 'pa')
    expect(e?.source.inline).toHaveLength(1)
    expect(e?.enabled).toBe(true)
  })
})

describe('syntax-store —— update（enabled/values 校验）', () => {
  it('values 非法（超长 string）→ SETTING_VALUE', () => {
    store.upsert(pack())
    const r = store.update('author.callouts', { values: { issueBase: 'x'.repeat(300) } })
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_SETTING_VALUE')
  })

  it('values 未声明键被忽略（不入库）', () => {
    store.upsert(pack())
    store.update('author.callouts', { values: { unknownKey: 'v', issueBase: 'https://a.com/' } })
    const e = store.read().packages[0]
    expect(e.values).toEqual({ issueBase: 'https://a.com/' })
  })

  it('启用冲突名 → CONFLICT_NAME', () => {
    store.upsert(pack({ id: 'p1' }))
    store.upsert(pack({ id: 'p2', blocks: [{ kind: 'container', name: 'note' }] }))
    store.update('p1', { enabled: true })
    const r = store.update('p2', { enabled: true })
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_CONFLICT_NAME')
  })

  it('invalid 条目拒绝启用（手改坏 source → read 重校验标 invalid）', () => {
    store.upsert(pack())
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    // 手改坏 source（schemaVersion 非法）；read() 不信任文件 invalid 字段、重校验 source
    raw.packages[0].source = { schemaVersion: 99, id: 'author.callouts', name: 'Callouts', version: '1.0.0' }
    fs.writeFileSync(filePath, JSON.stringify(raw))
    const r = store.update('author.callouts', { enabled: true })
    expect(r.ok).toBe(false)
  })
})

describe('syntax-store —— reset 与备份（N-7）', () => {
  it('reset → 备份 .bak-<ts> 逐字节相同 + backupCreated:true + 空态', () => {
    store.upsert(pack())
    store.update('author.callouts', { values: { issueBase: 'https://secret.example/' } })
    const before = fs.readFileSync(filePath, 'utf-8')
    const r = store.reset()
    expect(r.backupCreated).toBe(true)
    expect(store.read().packages).toHaveLength(0)
    // 备份文件存在且逐字节相同（含明文 values）
    const baks = fs.readdirSync(dir).filter((f) => f.startsWith('syntax-packs.json.bak-'))
    expect(baks).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, baks[0]), 'utf-8')).toBe(before)
    expect(before).toContain('https://secret.example/') // N-7：备份含明文参数
  })

  it('reset 无旧文件 → backupCreated:false', () => {
    const r = store.reset()
    expect(r.backupCreated).toBe(false)
    expect(store.read().packages).toHaveLength(0)
  })

  it('reset 写空态失败 → 抛出（不假成功；P2-2 席 A/B）', () => {
    store.upsert(pack())
    // 原子写最后一步 rename 失败（模拟磁盘满/只读）；writeStore 异常必须向上传播
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    try {
      expect(() => store.reset()).toThrow(/ENOSPC/)
    } finally {
      spy.mockRestore()
    }
    // 原子写失败不损坏旧数据（tmp 已清、原文件完好）
    expect(store.read().packages).toHaveLength(1)
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toHaveLength(0)
  })
})

describe('syntax-store —— 损坏/超限/高版本降级只读', () => {
  it('损坏 JSON → STORE_CORRUPT + 锁写', () => {
    fs.writeFileSync(filePath, '{ not valid json')
    const s = store.read()
    expect(s.storeError).toBe('E_SYNTAX_STORE_CORRUPT')
    expect(s.packages).toHaveLength(0)
    // 锁写：upsert 拒绝
    const r = store.upsert(pack())
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_STORE_CORRUPT')
  })

  it('超 1 MiB → STORE_TOO_LARGE', () => {
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 1, packages: [], pad: 'x'.repeat(1100000) }))
    const s = store.read()
    expect(s.storeError).toBe('E_SYNTAX_STORE_TOO_LARGE')
  })

  it('高版本 schemaVersion>1 → STORE_VERSION', () => {
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 2, packages: [] }))
    const s = store.read()
    expect(s.storeError).toBe('E_SYNTAX_STORE_VERSION')
  })

  it('异常低版本 schemaVersion<1 → STORE_VERSION + 锁写（P2-5 席 A/B）', () => {
    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 0, packages: [] }))
    const s = store.read()
    expect(s.storeError).toBe('E_SYNTAX_STORE_VERSION')
    expect(s.packages).toHaveLength(0)
    // 锁写：upsert 拒绝（不按 v1 静默消费未知 schema）
    const r = store.upsert(pack())
    expect(r.ok).toBe(false)
    expect((r as { code: string }).code).toBe('E_SYNTAX_STORE_VERSION')
  })

  it('单条目 invalid 隔离（其余正常）', () => {
    store.upsert(pack({ id: 'good' }))
    store.upsert(pack({ id: 'bad' }))
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    // 手改坏 bad 的 source（保留 id 以便 find；schemaVersion 非法）
    raw.packages[1].source = { schemaVersion: 99, id: 'bad', name: 'bad', version: '1.0.0' }
    fs.writeFileSync(filePath, JSON.stringify(raw))
    const s = store.read()
    expect(s.packages).toHaveLength(2)
    const bad = s.packages.find((e) => e.source.id === 'bad')
    expect(bad?.invalid).toBeDefined()
    expect(bad?.enabled).toBe(false) // 强制停用
    const good = s.packages.find((e) => e.source.id === 'good')
    expect(good?.invalid).toBeUndefined()
  })
})

describe('syntax-store —— 原子写', () => {
  it('写后无 tmp 残留', () => {
    store.upsert(pack())
    const tmps = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))
    expect(tmps).toHaveLength(0)
  })
})

describe('syntax-store —— hidden 敏感探针', () => {
  it('明文 values 仅落盘文件，不出现在 read() 返回的 storeError/异常路径', () => {
    store.upsert(pack())
    store.update('author.callouts', { values: { issueBase: 'https://token.example/SECRET' } })
    // read() 正常返回（values 在 packages 内是预期的——本机明文存储）；
    // 但 storeError 与错误码不泄露 values
    const s = store.read()
    expect(s.storeError).toBeUndefined()
    // 制造损坏后 storeError 仅是错误码，不含文件内容
    fs.writeFileSync(filePath, 'corrupt')
    const broken = store.read()
    expect(broken.storeError).toBe('E_SYNTAX_STORE_CORRUPT')
    expect(JSON.stringify(broken)).not.toContain('SECRET')
  })
})