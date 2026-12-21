// ============================================================================
// platform/electron/syntax/syntax-store.ts —— M5 L0 语法包存储（方案 v2.1 §4.4/§5.2）
//
// 单一 <userData>/syntax-packs.json；原子写（tmp → write → fsync → rename，
// 复用 config-store 配方）；写前过 core/syntax 校验器（注入 utf8ByteLength +
// safe-regex，N-5）；损坏/超限/高版本降级只读（storeError + 锁写，不静默丢数据，
// 显式 reset 解锁）；reset 前尽力备份 .bak-<epochMs>（N-7：备份含明文参数）；
// 单条目非法隔离为 invalid（强制停用，其余正常）；启用冲突名/上限判定；
// values 只接受已声明键 + 类型/长度/枚举校验（SETTING_VALUE）。
//
// 主进程独占 IO；渲染层不提供任何文件路径（导入导出由主进程对话框自选自读自写）。
// platform/ 允许 import node:fs（check-arch 仅约束 core/）；platform → core 合法。
// ============================================================================

import fs from 'node:fs'
import { validateSyntaxPackage } from '../../../core/syntax/validate'
import type { SafeRegexFn } from '../../../core/syntax/regex-scan'
import {
  MAX_STORE_BYTES,
  MAX_PACKAGES,
  MAX_ENABLED_BLOCKS,
  MAX_ENABLED_INLINE_RULES,
  SYNTAX_SCHEMA_VERSION,
} from '../../../core/syntax/limits'
import { SyntaxErrorCode, E_SYNTAX_VALIDATION, type SyntaxIssue } from '../../../core/syntax/errors'
import type {
  SyntaxEntry,
  SyntaxStoreFile,
  SyntaxPackageSource,
  SyntaxSettingValues,
  SettingDecl,
} from '../../../core/syntax/types'

export interface SyntaxStoreOptions {
  /** 绝对路径 <userData>/syntax-packs.json */
  filePath: string
  /** UTF-8 字节计量（主进程 Buffer.byteLength，N-5） */
  utf8ByteLength: (s: string) => number
  /** safe-regex 适配（仅校验期；运行时零调用） */
  safeRegex: SafeRegexFn
}

/** state()/read() 返回（storeError 存在时锁写） */
export interface SyntaxStoreState {
  schemaVersion: number
  packages: SyntaxEntry[]
  storeError?: string
}

export type StoreUpsertResult =
  | { ok: true; id: string }
  | { ok: false; code: 'E_SYNTAX_VALIDATION'; issues: SyntaxIssue[] }
  | { ok: false; code: string; detail?: string }

export type StoreOpResult = { ok: true } | { ok: false; code: string; detail?: string }

export interface SyntaxStore {
  readonly filePath: string
  /** 读盘 + 校验；整文件级错误返回 storeError 且 packages:[]（锁写） */
  read: () => SyntaxStoreState
  upsert: (source: unknown, replace?: boolean) => StoreUpsertResult
  update: (id: string, patch: { enabled?: boolean; values?: Record<string, string | boolean> }) => StoreOpResult
  remove: (id: string) => StoreOpResult
  /** 备份尽力 + 写空态；写空态失败**抛出**（P2-2：不假成功；IPC 层转 STORE_WRITE） */
  reset: () => { backupCreated: boolean }
}

function isPlainObject (v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function createSyntaxStore (options: SyntaxStoreOptions): SyntaxStore {
  const { filePath, utf8ByteLength, safeRegex } = options
  const validateOpts = { utf8ByteLength, safeRegex }

  // --- 原子写（复用 config-store 配方：tmp → write → fsync → rename）---------
  function writeFileAtomic (content: string): void {
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      const fd = fs.openSync(tmp, 'w')
      try {
        fs.writeFileSync(fd, content)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, filePath)
    } catch (e) {
      try { fs.unlinkSync(tmp) } catch { /* tmp may not exist */ }
      throw e
    }
  }

  function writeStore (packages: SyntaxEntry[]): void {
    writeFileAtomic(JSON.stringify({ schemaVersion: SYNTAX_SCHEMA_VERSION, packages }, null, 2))
  }

  // --- 单条目 source 校验（非法 → invalid 码，强制停用）---------------------
  function validateEntrySource (source: unknown): { valid: boolean; entry?: SyntaxEntry; invalidCode?: string } {
    // P1-2：非对象 source（缺失/null/字符串）提前判 invalid——避免 validateSyntaxPackage
    // 对 undefined 走 safeStringify→undefined→utf8ByteLength(undefined) 抛 TypeError 锁死存储
    if (!isPlainObject(source)) {
      return { valid: false, invalidCode: SyntaxErrorCode.TYPE }
    }
    const v = validateSyntaxPackage(source, validateOpts)
    if (!v.ok) {
      // 取首个问题的码作为 invalid 标识（结构化，不拼句子）
      return { valid: false, invalidCode: v.issues[0]?.code ?? SyntaxErrorCode.TYPE }
    }
    return { valid: true, entry: undefined }
  }

  /**
   * P1-2：缺 source / source 非对象条目的安全占位 source。
   * 保证 read() 产出的每个 SyntaxEntry.source 都是对象（含稳定 id/name/version），
   * 使 upsert/update/remove 的 `e.source.id` 与面板渲染全链路不抛 TypeError；
   * 占位 id 带索引保证唯一（remove 精确、面板 React key 不冲突），且正常包 id 格式
   * RE_ID（^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$）不含下划线，故 __invalid_N 不撞正常包。
   * 占位条目必带 invalid 码 + 强制停用（read() 调用处保证）。
   */
  function placeholderSource (index: number): SyntaxPackageSource {
    return {
      schemaVersion: SYNTAX_SCHEMA_VERSION,
      id: `__invalid_${index}`,
      name: '(invalid)',
      version: '0.0.0',
    }
  }

  // --- 整文件读取 + 校验 -----------------------------------------------------
  function read (): SyntaxStoreState {
    // 文件不存在 → 空态
    if (!fs.existsSync(filePath)) {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [] }
    }
    // 大小门禁（stat 字节；超 → STORE_TOO_LARGE，只读不覆盖）
    let stat: fs.Stats
    try {
      stat = fs.statSync(filePath)
    } catch {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [], storeError: SyntaxErrorCode.STORE_CORRUPT }
    }
    if (stat.size > MAX_STORE_BYTES) {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [], storeError: SyntaxErrorCode.STORE_TOO_LARGE }
    }
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    } catch {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [], storeError: SyntaxErrorCode.STORE_CORRUPT }
    }
    // 顶层结构校验
    if (!isPlainObject(raw) || !Array.isArray(raw.packages)) {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [], storeError: SyntaxErrorCode.STORE_CORRUPT }
    }
    const sv = raw.schemaVersion
    // P2-5（席 A/B）：<1 的异常旧版本与 >1 的高版本同样拒绝（只读降级锁写），
    // 不按 v1 静默处理——避免未知 schema 的条目被当作合法 v1 消费
    if (typeof sv !== 'number' || sv < 1 || sv > SYNTAX_SCHEMA_VERSION) {
      return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages: [], storeError: SyntaxErrorCode.STORE_VERSION }
    }
    // 逐条目校验（非法隔离为 invalid，强制停用）
    const packages: SyntaxEntry[] = []
    for (const item of raw.packages) {
      if (!isPlainObject(item)) continue
      const e = item as Record<string, unknown>
      // P1-2：source 缺失/非对象时用安全占位（保证全链路 e.source.id 访问不抛 TypeError）；
      // 占位索引取 packages.length（push 前单调递增 → 各占位 id 唯一，remove/key 不冲突）
      const safeSource: SyntaxPackageSource = isPlainObject(e.source)
        ? (e.source as unknown as SyntaxPackageSource)
        : placeholderSource(packages.length)
      const base: SyntaxEntry = {
        source: safeSource,
        enabled: e.enabled === true,
        values: isPlainObject(e.values) ? (e.values as SyntaxSettingValues) : {},
        installedAt: typeof e.installedAt === 'string' ? e.installedAt : '',
        updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : '',
      }
      const check = validateEntrySource(e.source)
      if (!check.valid) {
        packages.push({ ...base, enabled: false, invalid: check.invalidCode })
      } else {
        packages.push(base)
      }
    }
    return { schemaVersion: SYNTAX_SCHEMA_VERSION, packages }
  }

  function isWriteLocked (state: SyntaxStoreState): boolean {
    return state.storeError !== undefined
  }

  // --- values 校验（只接受已声明键 + 类型/长度/枚举）-------------------------
  function validateValues (source: SyntaxPackageSource, values: Record<string, string | boolean>): { ok: boolean; clean: SyntaxSettingValues } {
    const settings = source.settings ?? {}
    const clean: SyntaxSettingValues = {}
    for (const [key, val] of Object.entries(values)) {
      const decl: SettingDecl | undefined = settings[key]
      if (!decl) continue // 未声明键忽略（不入库）
      if (decl.type === 'string') {
        if (typeof val !== 'string') return { ok: false, clean: {} }
        const maxLen = Math.min(decl.maxLength ?? 256, 256)
        if (val.length > maxLen) return { ok: false, clean: {} }
        clean[key] = val
      } else if (decl.type === 'boolean') {
        if (typeof val !== 'boolean') return { ok: false, clean: {} }
        clean[key] = val
      } else {
        // enum：值必须 ∈ options 且非空
        if (typeof val !== 'string' || val === '' || !decl.options.includes(val)) {
          return { ok: false, clean: {} }
        }
        clean[key] = val
      }
    }
    return { ok: true, clean }
  }

  /** 替换时保留旧 values 中对新声明仍合法的部分（非法旧值丢弃回默认） */
  function filterValidValues (source: SyntaxPackageSource, oldValues: SyntaxSettingValues): SyntaxSettingValues {
    const r = validateValues(source, oldValues)
    return r.ok ? r.clean : {}
  }

  // --- 启用上限 / 冲突名判定 -------------------------------------------------
  function countEnabled (packages: SyntaxEntry[]): { blocks: number; inline: number } {
    let blocks = 0
    let inline = 0
    for (const e of packages) {
      if (!e.enabled || e.invalid) continue
      blocks += (e.source.blocks ?? []).length
      inline += (e.source.inline ?? []).length
    }
    return { blocks, inline }
  }

  function containerNamesOfEnabled (packages: SyntaxEntry[], exceptId: string): Set<string> {
    const names = new Set<string>()
    for (const e of packages) {
      if (!e.enabled || e.invalid || e.source.id === exceptId) continue
      for (const b of e.source.blocks ?? []) names.add(b.name)
    }
    return names
  }

  // --- upsert ----------------------------------------------------------------
  function upsert (source: unknown, replace = false): StoreUpsertResult {
    const state = read()
    if (isWriteLocked(state)) return { ok: false, code: state.storeError as string }

    const validation = validateSyntaxPackage(source, validateOpts)
    if (!validation.ok) {
      return { ok: false, code: E_SYNTAX_VALIDATION, issues: validation.issues }
    }
    const normalized = validation.source as SyntaxPackageSource

    const packages = state.packages
    const existingIdx = packages.findIndex((e) => e.source.id === normalized.id)
    const now = new Date().toISOString()

    if (existingIdx >= 0) {
      if (!replace) return { ok: false, code: SyntaxErrorCode.CONFLICT_ID }
      const old = packages[existingIdx]
      // P2-3（席 A/B）：替换保留 enabled 时重校验容器名冲突与启用上限——
      // 不得借「替换」绕过 update(enabled:true) 的同套检查（替换后语义等价于
      // 以新 source 保持启用）。冲突名集合排除自身（normalized.id）。
      if (old.enabled && !old.invalid) {
        const names = containerNamesOfEnabled(packages, normalized.id)
        for (const b of normalized.blocks ?? []) {
          if (names.has(b.name)) return { ok: false, code: SyntaxErrorCode.CONFLICT_NAME }
        }
        const cur = countEnabled(packages) // 含旧条目自身（仍 enabled）
        const oldBlocks = (old.source.blocks ?? []).length
        const oldInline = (old.source.inline ?? []).length
        const nextBlocks = (normalized.blocks ?? []).length
        const nextInline = (normalized.inline ?? []).length
        if (cur.blocks - oldBlocks + nextBlocks > MAX_ENABLED_BLOCKS
          || cur.inline - oldInline + nextInline > MAX_ENABLED_INLINE_RULES) {
          return { ok: false, code: SyntaxErrorCode.ENABLE_LIMIT }
        }
      }
      const keptValues = filterValidValues(normalized, old.values)
      // 替换保留 enabled 与仍合法的 values；invalid 状态清除（新 source 已校验）
      packages[existingIdx] = {
        source: normalized,
        enabled: old.enabled,
        values: keptValues,
        installedAt: old.installedAt || now,
        updatedAt: now,
      }
    } else {
      if (packages.length >= MAX_PACKAGES) return { ok: false, code: SyntaxErrorCode.ENABLE_LIMIT }
      // 新导入/新建一律默认停用、values 空（U7）
      packages.push({
        source: normalized,
        enabled: false,
        values: {},
        installedAt: now,
        updatedAt: now,
      })
    }

    try {
      writeStore(packages)
    } catch {
      return { ok: false, code: SyntaxErrorCode.STORE_WRITE }
    }
    return { ok: true, id: normalized.id }
  }

  // --- update（enabled / values）--------------------------------------------
  function update (id: string, patch: { enabled?: boolean; values?: Record<string, string | boolean> }): StoreOpResult {
    const state = read()
    if (isWriteLocked(state)) return { ok: false, code: state.storeError as string }
    const packages = state.packages
    const idx = packages.findIndex((e) => e.source.id === id)
    if (idx < 0) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
    const entry = packages[idx]

    // values 校验（只接受已声明键 + 类型/长度/枚举）
    // 语义（席 B P2-3 文档化）：patch.values 为**全量替换**——r.clean 仅含本次提交
    // 的合法键，未提交的其他已声明参数值会被丢弃（回默认空）。面板参数区每次
    // 提交全部已声明键的草稿值，与该语义一致；调用方若需保留未提交键须自行合并。
    if (patch.values !== undefined) {
      if (entry.invalid) return { ok: false, code: entry.invalid }
      const r = validateValues(entry.source, patch.values)
      if (!r.ok) return { ok: false, code: SyntaxErrorCode.SETTING_VALUE }
      entry.values = r.clean
    }

    // enabled 切换
    if (patch.enabled !== undefined) {
      if (patch.enabled === true) {
        // invalid 条目拒绝启用
        if (entry.invalid) return { ok: false, code: entry.invalid }
        // 容器名冲突（启用包间唯一）
        const names = containerNamesOfEnabled(packages, id)
        for (const b of entry.source.blocks ?? []) {
          if (names.has(b.name)) return { ok: false, code: SyntaxErrorCode.CONFLICT_NAME }
        }
        // 启用上限（全局启用包 blocks/inline 总数；含本包即将启用的量）
        const cur = countEnabled(packages)
        const addBlocks = (entry.source.blocks ?? []).length
        const addInline = (entry.source.inline ?? []).length
        if (cur.blocks + addBlocks > MAX_ENABLED_BLOCKS || cur.inline + addInline > MAX_ENABLED_INLINE_RULES) {
          return { ok: false, code: SyntaxErrorCode.ENABLE_LIMIT }
        }
        entry.enabled = true
      } else {
        entry.enabled = false // 停用恒允许
      }
    }

    entry.updatedAt = new Date().toISOString()
    try {
      writeStore(packages)
    } catch {
      return { ok: false, code: SyntaxErrorCode.STORE_WRITE }
    }
    return { ok: true }
  }

  // --- remove ----------------------------------------------------------------
  function remove (id: string): StoreOpResult {
    const state = read()
    if (isWriteLocked(state)) return { ok: false, code: state.storeError as string }
    const packages = state.packages
    const idx = packages.findIndex((e) => e.source.id === id)
    if (idx < 0) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
    packages.splice(idx, 1)
    try {
      writeStore(packages)
    } catch {
      return { ok: false, code: SyntaxErrorCode.STORE_WRITE }
    }
    return { ok: true }
  }

  // --- reset（先尽力备份 .bak-<epochMs>，再写空态；N-7 备份含明文参数）-------
  function reset (): { backupCreated: boolean } {
    let backupCreated = false
    if (fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, `${filePath}.bak-${Date.now()}`)
        backupCreated = true
      } catch {
        // 备份失败不阻止重置（仅 backupCreated:false）
        backupCreated = false
      }
    }
    // P2-2（席 A/B）：写空态失败必须向上抛出（syntax-ipc 捕获后回 STORE_WRITE），
    // 不得 catch 后假成功——磁盘满/只读 userData 时重置「成功」但 storeError 仍在，
    // 用户无从感知。备份失败仍不阻止重置（仅 backupCreated:false）。
    writeStore([])
    return { backupCreated }
  }

  return { filePath, read, upsert, update, remove, reset }
}