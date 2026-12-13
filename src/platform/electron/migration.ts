// ============================================================================
// platform/electron/migration.ts —— 旧数据迁移：history.json → notes/（Task 2）
//
// ★ M1 收尾：从 electron/main.ts 提取 migrateHistoryToNotes 的核心逻辑为独立、
//   可测试的纯函数（依赖注入）。提取动机：
//   - main.ts 顶层含大量 Electron 副作用（模块级 app.getPath('userData')、
//     app.whenReady().then(...) 等），无法在 vitest 中安全导入；
//   - 该迁移函数自 2026-07-10 起因引用未定义的 `config` 变量而从未成功执行
//     （ReferenceError 被外层 catch 吞掉），修复后等于第一次真正运行，故补
//     单元测试覆盖（见 migration.test.ts）。
//
// 行为零变化：迁移逻辑逐字保留（读 history.json → 转 Note 写盘 → 重命名
//   .bak → 重建索引 → initNotesDir），仅把原先的模块级常量（notesDir /
//   historyPath / bakPath）与全局依赖（configStore / getDraftTtlMs /
//   saveNoteIndex / initNotesDir）改为通过 MigrateHistoryDeps 注入。
//   main.ts 的 migrateHistoryToNotes 现在是薄包装，调用点与函数签名（无参 void）不变。
//
// 日志委托：迁移核心不产生任何日志文案（platform/ 层保持零硬编码中文，遵循
//   架构门禁 ③）；三类事件（迁移完成 / 索引重建单条失败 / 整体迁移失败）经回调
//   上报，中文文案由调用方（main.ts）提供，运行时日志输出逐字不变。
//
// 本文件位于 platform/ —— 允许 import node:*（check-arch 门禁只限 core/）。
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Note, NoteIndexEntry, HistoryEntry } from '../../core/model'
import { DEFAULT_DRAFT_TTL_DAYS } from './settings/config-normalize'

/** 迁移所需的外部依赖（由调用方装配；便于测试注入临时目录与替身） */
export interface MigrateHistoryDeps {
  /** notes/ 目录绝对路径 */
  notesDir: string
  /** 旧 history.json 绝对路径 */
  historyPath: string
  /** history.json 迁移后的备份路径（history.json.bak） */
  backupPath: string
  /** 读取用户配置的草稿 TTL 天数（main.ts 传 configStore.readConfig().draftTtlDays） */
  readDraftTtlDays: () => number | undefined
  /** 天数 → 毫秒（main.ts 传 getDraftTtlMs，含合法值校验） */
  getDraftTtlMs: (days: number) => number
  /** 写回重建后的笔记索引（main.ts 传 saveNoteIndex） */
  saveNoteIndex: (index: NoteIndexEntry[]) => void
  /** 补全 notes/ 目录附属文件（main.ts 传 initNotesDir） */
  initNotesDir: () => void
  /** 事件：迁移完成（count = 迁移条数）；main.ts 打成功日志 */
  onMigrated: (count: number) => void
  /** 事件：索引重建时单条笔记读取失败；main.ts 打错误日志 */
  onIndexRebuildItemFailed: (file: string, err: unknown) => void
  /** 事件：整体迁移失败（catch 到异常）；main.ts 打错误日志 */
  onMigrationFailed: (err: unknown) => void
}

/** 迁移结果（便于测试断言；main.ts 忽略返回值，保持原 void 调用语义） */
export interface MigrateHistoryOutcome {
  /** 是否实际执行了迁移（false = 跳过或失败） */
  migrated: boolean
  /** 迁移的历史记录条数（migrated=false 时为 0） */
  count: number
}

/**
 * 把旧版 history.json 迁移为 notes/ 下的草稿笔记。
 * 幂等：notes/ 目录已存在时直接跳过（第二次启动不会重复迁移）。
 */
export function migrateHistoryToNotes(deps: MigrateHistoryDeps): MigrateHistoryOutcome {
  try {
    // notes/ 目录已存在则不迁移
    if (fs.existsSync(deps.notesDir)) {
      return { migrated: false, count: 0 }
    }
    // history.json 不存在则不迁移
    if (!fs.existsSync(deps.historyPath)) {
      return { migrated: false, count: 0 }
    }
    // 读取旧 history.json
    const history: HistoryEntry[] = JSON.parse(fs.readFileSync(deps.historyPath, 'utf-8'))
    if (!Array.isArray(history)) {
      return { migrated: false, count: 0 }
    }
    // 创建 notes/ 目录
    fs.mkdirSync(deps.notesDir, { recursive: true })
    // 将每条记录转为 Note 对象并保存
    for (const entry of history) {
      const createdAt = entry.createdAt || new Date().toISOString()
      // 草稿过期时间 = 创建时间 + draftTtlDays 天（v1.2.0 #6：使用 getDraftTtlMs 统一计算）；
      // draftTtlDays 缺省时回退配置数据源的默认常量（非魔法数字）
      const ttlMs = deps.getDraftTtlMs(deps.readDraftTtlDays() || DEFAULT_DRAFT_TTL_DAYS)
      const expiresAt = new Date(new Date(createdAt).getTime() + ttlMs).toISOString()
      // title = text 首行截取前60字符
      const firstLine = (entry.text || '').split('\n')[0] || ''
      const title = firstLine.slice(0, 60)
      const note: Note = {
        id: randomUUID(),
        title,
        content: entry.text || '',
        type: 'draft',
        tags: [],
        color: 'default',
        workspace: '', // 默认区
        createdAt,
        updatedAt: createdAt,
        expiresAt,
        format: 'plain',
      }
      // 直接写入文件，避免 saveNote 触发 index.json 重复读写
      const notePath = path.join(deps.notesDir, `${note.id}.json`)
      fs.writeFileSync(notePath, JSON.stringify(note, null, 2))
    }
    // 将原 history.json 重命名为 history.json.bak（已存在的备份先删除）
    if (fs.existsSync(deps.backupPath)) {
      fs.unlinkSync(deps.backupPath)
    }
    fs.renameSync(deps.historyPath, deps.backupPath)
    // 迁移完成后扫描 notes/ 目录下所有 .json 文件（排除 index.json），读取并构建索引
    const rebuiltIndex: NoteIndexEntry[] = []
    const files = fs.readdirSync(deps.notesDir).filter(f => f.endsWith('.json') && f !== 'index.json')
    for (const file of files) {
      try {
        const notePath = path.join(deps.notesDir, file)
        const note: Note = JSON.parse(fs.readFileSync(notePath, 'utf-8'))
        rebuiltIndex.push({
          id: note.id,
          title: note.title,
          type: note.type,
          color: note.color,
          tags: note.tags,
          workspace: note.workspace,
          updatedAt: note.updatedAt,
          expiresAt: note.expiresAt,
        })
      } catch (e) {
        deps.onIndexRebuildItemFailed(file, e)
      }
    }
    deps.saveNoteIndex(rebuiltIndex)
    // 补全 workspaces.json 和 tags.json（initNotesDir 内部对已存在文件跳过）
    deps.initNotesDir()
    deps.onMigrated(history.length)
    return { migrated: true, count: history.length }
  } catch (e) {
    deps.onMigrationFailed(e)
    return { migrated: false, count: 0 }
  }
}