// ============================================================================
// migration.test.ts —— history.json → notes/ 迁移的单元覆盖（M1 收尾）
//
// 背景：migrateHistoryToNotes 自 2026-07-10 起因引用未定义的 `config` 变量而
// 从未成功执行（ReferenceError 被外层 catch 吞掉）。修复后它第一次真正运行，
// 故按主 agent 裁决补测试：用临时 userData 目录 + 伪造的 history.json，驱动
// REAL 文件系统（oracle = 磁盘字节，直接读回笔记文件断言），验证：
//   1. 笔记文件确实生成，内容（content/title/type/format/...）与过期时间符合预期；
//   2. history.json 被消费（重命名为 .bak）；
//   3. 幂等 —— 第二次启动（notes/ 已存在）不会重复迁移；
//   4. 边界：history.json 缺失 / 非数组 / createdAt 缺省 / title 60 字符截断 /
//      draftTtlDays 非法值回退。
//
// 迁移核心已提取至 ./migration.ts（依赖注入，日志经事件回调上报），本测试用
// 临时目录 + 替身记录回调，用固定 createdAt 让过期时间可精确断言。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { migrateHistoryToNotes, type MigrateHistoryDeps } from './migration'
import { VALID_DRAFT_TTL_DAYS, DEFAULT_DRAFT_TTL_DAYS } from './settings/config-normalize'
import type { Note, NoteIndexEntry } from '../../core/model'

let tmpDir: string
let notesDir: string
let historyPath: string
let backupPath: string
let savedIndexes: NoteIndexEntry[][]
let initCalls: number
let migratedCounts: number[]
let indexErrors: Array<[string, unknown]>
let migrationErrors: unknown[]

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-migration-'))
  notesDir = path.join(tmpDir, 'notes')
  historyPath = path.join(tmpDir, 'history.json')
  backupPath = path.join(tmpDir, 'history.json.bak')
  savedIndexes = []
  initCalls = 0
  migratedCounts = []
  indexErrors = []
  migrationErrors = []
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// 与 main.ts 的 getDraftTtlMs 逻辑一致（main.ts 中为私有函数无法导入，故在此用
// 配置数据源导出的常量复现同一换算：合法天数原样、非法回退 DEFAULT_DRAFT_TTL_DAYS）。
const getDraftTtlMs = (days: number): number => {
  const d = VALID_DRAFT_TTL_DAYS.includes(days) ? days : DEFAULT_DRAFT_TTL_DAYS
  return d * 24 * 60 * 60 * 1000
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function makeDeps(): MigrateHistoryDeps {
  return {
    notesDir,
    historyPath,
    backupPath,
    readDraftTtlDays: () => DEFAULT_DRAFT_TTL_DAYS,
    getDraftTtlMs,
    saveNoteIndex: (index) => { savedIndexes.push(index) },
    initNotesDir: () => { initCalls += 1 },
    onMigrated: (count) => { migratedCounts.push(count) },
    onIndexRebuildItemFailed: (file, err) => { indexErrors.push([file, err]) },
    onMigrationFailed: (err) => { migrationErrors.push(err) },
  }
}

function readNotes(): Note[] {
  const files = fs.readdirSync(notesDir).filter(f => f.endsWith('.json') && f !== 'index.json')
  return files.map(f => JSON.parse(fs.readFileSync(path.join(notesDir, f), 'utf-8')) as Note)
}

describe('migrateHistoryToNotes（history.json → notes/ 迁移）', () => {
  it('生成笔记文件，内容与过期时间符合预期，并消费 history.json', () => {
    const createdAt = '2026-01-01T00:00:00.000Z'
    const longFirstLine = 'x'.repeat(80)
    const history = [
      { id: 'h1', text: '第一条草稿\n第二行内容', createdAt },
      { id: 'h2', text: longFirstLine, createdAt },
    ]
    fs.writeFileSync(historyPath, JSON.stringify(history))

    const outcome = migrateHistoryToNotes(makeDeps())

    expect(outcome.migrated).toBe(true)
    expect(outcome.count).toBe(2)
    expect(migrationErrors).toHaveLength(0)
    expect(indexErrors).toHaveLength(0)

    // notes/ 生成 2 个笔记文件（迁移阶段不写 index.json）
    expect(fs.existsSync(notesDir)).toBe(true)
    const notes = readNotes()
    expect(notes).toHaveLength(2)

    const byContent = new Map(notes.map(n => [n.content, n]))

    // 第一条：多行文本 → title 取首行；过期时间 = createdAt + getDraftTtlMs(3)
    const n1 = byContent.get('第一条草稿\n第二行内容')
    expect(n1).toBeDefined()
    expect(n1!.title).toBe('第一条草稿')
    expect(n1!.type).toBe('draft')
    expect(n1!.format).toBe('plain')
    expect(n1!.workspace).toBe('')
    expect(n1!.tags).toEqual([])
    expect(n1!.color).toBe('default')
    expect(n1!.createdAt).toBe(createdAt)
    expect(n1!.updatedAt).toBe(createdAt)
    // 2026-01-01 + 3 天 = 2026-01-04
    expect(n1!.expiresAt).toBe('2026-01-04T00:00:00.000Z')
    expect(n1!.id).toMatch(UUID_V4)

    // 第二条：首行 80 字符 → title 截断为前 60 字符
    const n2 = byContent.get(longFirstLine)
    expect(n2).toBeDefined()
    expect(n2!.title).toBe('x'.repeat(60))
    expect(n2!.expiresAt).toBe('2026-01-04T00:00:00.000Z')

    // history.json 被消费（重命名为 .bak）
    expect(fs.existsSync(historyPath)).toBe(false)
    expect(fs.existsSync(backupPath)).toBe(true)
    expect(JSON.parse(fs.readFileSync(backupPath, 'utf-8'))).toEqual(history)

    // 索引重建（2 条）+ initNotesDir 被调用 + 迁移完成事件（count=2）
    expect(savedIndexes).toHaveLength(1)
    expect(savedIndexes[0]).toHaveLength(2)
    expect(savedIndexes[0].map(e => e.id).sort()).toEqual(notes.map(n => n.id).sort())
    expect(initCalls).toBe(1)
    expect(migratedCounts).toEqual([2])
  })

  it('幂等：notes/ 已存在时第二次启动不重复迁移', () => {
    const createdAt = '2026-01-01T00:00:00.000Z'
    fs.writeFileSync(historyPath, JSON.stringify([{ id: 'h1', text: '第一次', createdAt }]))

    const first = migrateHistoryToNotes(makeDeps())
    expect(first.migrated).toBe(true)
    expect(readNotes()).toHaveLength(1)

    // 模拟第二次启动：仍有一份 history.json（新内容），但 notes/ 已存在
    fs.writeFileSync(historyPath, JSON.stringify([{ id: 'h2', text: '第二次', createdAt }]))
    const second = migrateHistoryToNotes(makeDeps())

    expect(second.migrated).toBe(false)
    expect(second.count).toBe(0)
    // 笔记文件数不变（未新增第二条）
    expect(readNotes()).toHaveLength(1)
    // 第二份 history.json 未被消费（仍存在），备份保持第一次的内容
    expect(fs.existsSync(historyPath)).toBe(true)
    expect(JSON.parse(fs.readFileSync(backupPath, 'utf-8'))).toEqual([{ id: 'h1', text: '第一次', createdAt }])
    // 第二次未触发索引重建 / initNotesDir / 迁移完成事件
    expect(savedIndexes).toHaveLength(1)
    expect(initCalls).toBe(1)
    expect(migratedCounts).toEqual([1])
  })

  it('history.json 不存在 → 跳过，不生成 notes/', () => {
    const outcome = migrateHistoryToNotes(makeDeps())
    expect(outcome.migrated).toBe(false)
    expect(outcome.count).toBe(0)
    expect(fs.existsSync(notesDir)).toBe(false)
    expect(savedIndexes).toHaveLength(0)
    expect(migratedCounts).toHaveLength(0)
  })

  it('history.json 非数组 → 跳过，不生成 notes/', () => {
    fs.writeFileSync(historyPath, JSON.stringify({ not: 'an-array' }))
    const outcome = migrateHistoryToNotes(makeDeps())
    expect(outcome.migrated).toBe(false)
    expect(fs.existsSync(notesDir)).toBe(false)
  })

  it('createdAt 缺省 → 回退当前时间（落在调用区间内的合法 ISO）', () => {
    fs.writeFileSync(historyPath, JSON.stringify([{ id: 'h1', text: 'no-createdAt' }]))
    const before = Date.now()
    const outcome = migrateHistoryToNotes(makeDeps())
    const after = Date.now()

    expect(outcome.migrated).toBe(true)
    const note = readNotes()[0]
    const t = new Date(note.createdAt).getTime()
    expect(Number.isNaN(t)).toBe(false)
    expect(t).toBeGreaterThanOrEqual(before)
    expect(t).toBeLessThanOrEqual(after)
    // updatedAt 与 createdAt 同源
    expect(note.updatedAt).toBe(note.createdAt)
  })

  it('draftTtlDays 非法值（不在合法集合）→ getDraftTtlMs 回退默认 3 天', () => {
    // 通过注入 readDraftTtlDays 返回非法值 99，验证回退路径与真实换算一致
    const createdAt = '2026-01-01T00:00:00.000Z'
    fs.writeFileSync(historyPath, JSON.stringify([{ id: 'h1', text: 'ttl', createdAt }]))
    const deps = makeDeps()
    deps.readDraftTtlDays = () => 99
    const outcome = migrateHistoryToNotes(deps)
    expect(outcome.migrated).toBe(true)
    // getDraftTtlMs(99)：99 不在合法集合 → 回退 DEFAULT_DRAFT_TTL_DAYS(3) → 2026-01-04
    expect(readNotes()[0].expiresAt).toBe('2026-01-04T00:00:00.000Z')
  })
})