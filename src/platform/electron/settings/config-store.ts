// ============================================================================
// platform/electron/settings/config-store.ts -- StorePort implementation for
// the settings domain (design doc 3.2 / 3.4, M1 precondition 6).
//
// Converges the 30+ settings IPC handlers onto a single StorePort surface:
//   get('config')            -> full normalized config (old 'get-config')
//   get('config.<field>')    -> one normalized field
//   set('config', value)     -> whole-config write (schema-gated)
//   set('config.<field>, v)  -> single-field write (schema-gated)
//
// validateAppConfig (core/config/schema) is the read/write gate required by
// 3.3 ("external input goes through a schema validator"). Because the gate is
// enforced in writeConfig(), EVERY persistence path in the main process goes
// through it -- there is no way to bypass validation and still land on disk.
//
// Persistence format is unchanged: JSON.stringify(config, null, 2) via
// writeFileSync, exactly like the old saveConfig(). Reads re-read from disk on
// every call (no cache), matching the old loadConfig() semantics, so an
// externally edited config.json is still observed on the next read.
//
// Data-domain methods (setSync/remove/list/upsert) belong to notes/workspaces/
// tags/history/recent-files and are explicitly OUT of scope for this milestone
// (task boundary: non-settings IPC stay as-is). They throw a clear error so a
// mistaken call fails loudly instead of silently mis-storing.
//
// This file lives under platform/ -- allowed to import node:fs (check-arch
// restricts only core/). It imports the core schema validator (platform -> core
// is the sanctioned dependency direction).
// ============================================================================

import fs from 'node:fs'
import type { StorePort } from '../../../core/kernel/ports/store'
import { validateAppConfig } from '../../../core/config/schema'
import { normalizeConfig, defaultConfig, type SettingsConfig } from './config-normalize'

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
  'autoLaunchHidden', 'showSystemWindow', 'blurToHide', 'defaultWorkspaceId',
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
   */
  readConfig(): SettingsConfig
  /**
   * Synchronous write: validate the whole config against validateAppConfig,
   * then persist with JSON.stringify(config, null, 2). Throws when the gate
   * rejects -- on the normal path (normalized config + handler-validated field
   * edits) the gate always passes, so this only fires on a genuine bug or a
   * bypass attempt.
   */
  writeConfig(config: SettingsConfig): void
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

  function readConfig(): SettingsConfig {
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

  function writeConfig(config: SettingsConfig): void {
    // 3.3 schema gate: reject malformed config before it reaches disk.
    const result = validateAppConfig(config)
    if (!result.ok) {
      const detail = result.issues.map((i) => `${i.path}: ${i.message}`).join('; ')
      throw new Error(`config rejected by schema gate: ${detail}`)
    }
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2))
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
          writeConfig(value as SettingsConfig)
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