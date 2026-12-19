// ============================================================================
// platform/electron/settings/config-store.ts -- StorePort implementation for
// the settings domain (design doc 3.2 / 3.4, M1 precondition 6).
//
// Converges the 30+ settings IPC handlers onto a single StorePort surface:
//   get('config')            -> full normalized config (old 'get-config')
//   get('config.<field>')    -> one normalized field
//   set('config', value)     -> whole-config write (normalize + strict gate)
//   set('config.<field>, v)  -> single-field write (whitelist + strict gate)
//
// validateAppConfig (core/config/schema) is the read/write gate required by
// 3.3 ("external input goes through a schema validator"). As of the M1 close
// hardening round the gate is COMPLETE and STRICT (review issues 1-3):
//   - writeConfig() validates with { strict: true }: all 36 persisted fields
//     (type / enum / range / nested structure) plus unknown-key rejection,
//     and persists ATOMICALLY -- temp file -> fsync -> rename, the same
//     recipe as M0b's FsPort.writeAtomic. A crash mid-write leaves the
//     previous config.json intact and no *.tmp residue in the directory.
//   - set('config', whole) normalizes FIRST (normalizeConfig strips unknown
//     keys and falls back wrong-typed / out-of-range values to defaults), so
//     a smuggled key or rogue number can never land on disk; the normalized
//     output then still has to pass the strict gate.
//   - set('config.<field>') is whitelist-gated (CONFIG_FIELDS) and its
//     merged result still passes the strict gate via writeConfig.
// On the normal path (readConfig output + handler-validated field edits) the
// gate always passes, so a rejection means a genuine bug or a bypass attempt.
//
// Persistence format is unchanged: JSON.stringify(config, null, 2) -- same
// field set, same defaults, same 2-space indentation as the old saveConfig().
// Reads re-read from disk on every call (no cache), matching the old
// loadConfig() semantics, so an externally edited config.json is still
// observed on the next read.
//
// Data-domain methods (setSync/remove/list/upsert) belong to notes/workspaces/
// tags/history/recent-files and are explicitly OUT of scope for this milestone
// (task boundary: non-settings IPC stay as-is). They throw a clear error so a
// mistaken call fails loudly instead of silently mis-storing.
//
// This file lives under platform/ -- allowed to import node:fs (check-arch
// restricts only core/). It imports the core schema validator and the shared
// AppConfig model (platform -> core is the sanctioned dependency direction).
// ============================================================================

import fs from 'node:fs'
import type { StorePort } from '../../../core/kernel/ports/store'
import { validateAppConfig } from '../../../core/config/schema'
import type { AppConfig } from '../../../core/config'
import { normalizeConfig, defaultConfig } from './config-normalize'

/** Key prefix for the settings namespace ('config.indentSize' -> field 'indentSize'). */
const CONFIG_PREFIX = 'config.'

/**
 * Whitelist of writable settings fields. set('config.<field>') rejects any
 * field outside this set so an unknown key can never be smuggled onto disk
 * (the on-disk field set stays exactly the documented config shape).
 */
const CONFIG_FIELDS: ReadonlySet<string> = new Set([
  'shortcut', 'newShortcut', 'copyShortcut', 'recentFilesShortcut', 'alwaysOnTop',
  'indentType', 'indentSize', 'fontEn', 'fontCn', 'fontSize', 'fontSplit', 'uiScale',
  'language', 'windowBounds', 'closeLastWindowBehavior', 'draftTtlDays', 'autoLaunch',
  'autoLaunchHidden', 'showSystemWindow', 'blurToHide', 'copyOnHide', 'autoLoadHeavy',
  'defaultWorkspaceId',
  'showLineNumbers', 'lineNumberMode', 'typoraBlankLine', 'editorLineHeight',
  'editorPadding', 'showMinimap', 'navbarButtons', 'showDebugTab',
  'enableSequenceSuggestion', 'seqAcceptOnTab', 'seqAcceptOnEnter',
  'linkClickBehavior', 'fileAssociationGroups',
])

/** Settings-domain store: StorePort contract plus synchronous read/write helpers. */
export interface ConfigStore extends StorePort {
  /** Absolute path of the persisted config.json. */
  readonly configPath: string
  /**
   * Synchronous read: parse config.json and normalize. Missing file or
   * unparseable content yields the full default config (verbatim old
   * loadConfig() tolerance). Re-reads from disk every call.
   * The normalized output always passes the (strict) schema gate, so a
   * corrupt config.json can never make a later writeConfig() throw.
   */
  readConfig(): AppConfig
  /**
   * Synchronous write: validate the whole config against validateAppConfig in
   * STRICT mode (all 36 fields + unknown-key rejection), then persist with
   * JSON.stringify(config, null, 2) atomically (temp file -> fsync -> rename).
   * Throws when the gate rejects -- on the normal path (normalized config +
   * handler-validated field edits) the gate always passes, so this only fires
   * on a genuine bug or a bypass attempt. On any write failure the previous
   * config.json stays intact and no temp file is left behind.
   */
  writeConfig(config: AppConfig): void
}

export interface ConfigStoreOptions {
  /** Absolute path to config.json (normally <userData>/config.json). */
  configPath: string
}

/** Message shared by the not-yet-connected data-domain methods. */
const NOT_CONNECTED =
  'StorePort data-domain method is not connected in the settings-convergence milestone'

export function createConfigStore(options: ConfigStoreOptions): ConfigStore {
  const { configPath } = options

  function readConfig(): AppConfig {
    try {
      if (fs.existsSync(configPath)) {
        const saved = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
        return normalizeConfig(saved)
      }
    } catch {
      // Corrupt / unreadable file -> fall through to full defaults (old behavior)
    }
    return defaultConfig()
  }

  /**
   * ★ M1 收尾加固（审查问题 5）：原子写 —— 临时文件 -> 写入 -> fsync 落盘 ->
   * rename 覆盖目标（参照 M0b FsPort.writeAtomic 的配方）。rename 在文件系统
   * 层面是原子的：断电 / 崩溃时旧 config.json 完好（要么旧内容、要么新内容，
   * 不会半写损坏）；任何一步失败都清理临时文件，目录里不留 *.tmp 残留。
   * 临时名带 pid + 时间 + 随机后缀，避免并发写入互覆。
   */
  function writeFileAtomic(content: string): void {
    const tmp = `${configPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    try {
      const fd = fs.openSync(tmp, 'w')
      try {
        fs.writeFileSync(fd, content)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, configPath)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* tmp may never have been created */
      }
      throw e
    }
  }

  function writeConfig(config: AppConfig): void {
    // 3.3 schema gate (★ hardening: STRICT mode -- all 36 fields + unknown-key
    // rejection): malformed config never reaches disk; the smuggling surface
    // (unknown keys / out-of-range numbers) is blocked here.
    const result = validateAppConfig(config, { strict: true })
    if (!result.ok) {
      const detail = result.issues.map((i) => `${i.path}: ${i.message}`).join('; ')
      throw new Error(`config rejected by schema gate: ${detail}`)
    }
    writeFileAtomic(JSON.stringify(config, null, 2))
  }

  function fieldOf(key: string): string | null {
    return key.startsWith(CONFIG_PREFIX) ? key.slice(CONFIG_PREFIX.length) : null
  }

  const store: ConfigStore = {
    configPath,
    readConfig,
    writeConfig,

    async get<T>(key: string): Promise<T | null> {
      if (key === 'config') {
        return readConfig() as T
      }
      const field = fieldOf(key)
      if (field !== null) {
        if (!CONFIG_FIELDS.has(field)) return null
        const value = (readConfig() as unknown as Record<string, unknown>)[field]
        return (value === undefined ? null : value) as T
      }
      // Collection keys (notes/workspaces/tags/...) are out of scope here.
      return null
    },

    async set<T>(key: string, value: T): Promise<boolean> {
      if (key === 'config') {
        try {
          // ★ M1 收尾加固（审查问题 2）：整对象写先 normalizeConfig（剥未知键、
          // 类型不符 / 越界值回落默认），再过严格闸落盘 —— 夹带面被堵死。
          // normalizeConfig 对非对象输入（null 等）会抛错 -> 此处返回 false。
          writeConfig(normalizeConfig(value))
          return true
        } catch {
          return false
        }
      }
      const field = fieldOf(key)
      if (field !== null && CONFIG_FIELDS.has(field)) {
        const config = readConfig()
        ;(config as unknown as Record<string, unknown>)[field] = value
        try {
          writeConfig(config)
          return true
        } catch {
          return false
        }
      }
      // Unknown field or collection key: refuse rather than pollute disk.
      return false
    },

    setSync<T>(_key: string, _value: T): boolean {
      // Reserved for unload-path synchronous writes (old 'save-note-sync'),
      // which belong to the notes domain -- out of scope for this milestone.
      throw new Error(NOT_CONNECTED)
    },

    remove(_key: string): Promise<boolean> {
      throw new Error(NOT_CONNECTED)
    },

    list<T>(_collection: string, _filter?: Partial<T>): Promise<T[]> {
      throw new Error(NOT_CONNECTED)
    },

    upsert<T extends { id?: string }>(_collection: string, _item: T): Promise<T[]> {
      throw new Error(NOT_CONNECTED)
    },
  }

  return store
}