// ============================================================================
// config-store.test.ts -- StorePort settings-domain contract + legacy-format
// compatibility (M1 close, StorePort convergence / design doc 3.2, 3.4).
//
// These tests drive the REAL file-backed store against a throwaway temp
// directory. The oracle is the DISK itself: after every write we re-read
// config.json with fs directly and assert on the parsed bytes, never on the
// store's own get() echo. That way a bug in get() cannot mask a bug in the
// persistence path (and vice versa).
//
// Coverage required by the task: get / set / defaults / invalid-value rejection
// / unknown-field handling, plus legacy config.json read-back compatibility.
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConfigStore, type ConfigStore } from './config-store'
import { DEFAULT_SHORTCUT, DEFAULT_RECENT_FILES_SHORTCUT } from './config-normalize'

let tmpDir: string
let configPath: string
let store: ConfigStore

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-store-'))
  configPath = path.join(tmpDir, 'config.json')
  store = createConfigStore({ configPath })
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

// ----- independent oracle: read the disk directly, never the store echo -----

function diskExists(): boolean {
  return fs.existsSync(configPath)
}

function readDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
}

function writeDiskRaw(obj: unknown): void {
  fs.writeFileSync(configPath, JSON.stringify(obj, null, 2))
}

describe('config-store: defaults (no config.json on disk)', () => {
  it('readConfig() yields the full default config verbatim', () => {
    const cfg = store.readConfig()
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT) // 'Alt+Q'
    expect(cfg.newShortcut).toBe('')
    expect(cfg.copyShortcut).toBe('')
    expect(cfg.alwaysOnTop).toBe(false)
    expect(cfg.indentType).toBe('space')
    expect(cfg.indentSize).toBe(2)
    expect(cfg.fontEn).toBe('SF Mono')
    expect(cfg.fontCn).toBe('Microsoft YaHei')
    expect(cfg.fontSize).toBe(14)
    expect(cfg.fontSplit).toBe(false)
    expect(cfg.uiScale).toBe(100)
    expect(cfg.language).toBe('zh-CN')
    expect(cfg.closeLastWindowBehavior).toBe('hide')
    expect(cfg.draftTtlDays).toBe(3)
    expect(cfg.autoLaunch).toBe(false)
    expect(cfg.autoLaunchHidden).toBe(false)
    expect(cfg.showSystemWindow).toBe(false)
    expect(cfg.blurToHide).toBe(false)
    expect(cfg.defaultWorkspaceId).toBe('')
    expect(cfg.showLineNumbers).toBe(false)
    expect(cfg.lineNumberMode).toBe('logical')
    expect(cfg.typoraBlankLine).toBe(false)
    expect(cfg.editorLineHeight).toBe(1.7)
    expect(cfg.editorPadding).toBe(24)
    expect(cfg.showMinimap).toBe(false)
    expect(cfg.linkClickBehavior).toBe('direct')
    expect(cfg.fileAssociationGroups).toEqual([])
    // Historical default branch persists only the six original navbar keys.
    expect(cfg.navbarButtons).toEqual({
      pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true,
    })
  })

  it('does not create config.json merely by reading', () => {
    store.readConfig()
    expect(diskExists()).toBe(false)
  })

  it('get("config") resolves to the same normalized default config', async () => {
    const viaGet = await store.get<Record<string, unknown>>('config')
    expect(viaGet).not.toBeNull()
    expect(viaGet!.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(viaGet!.indentSize).toBe(2)
  })
})

describe('config-store: get single field & unknown keys', () => {
  beforeEach(() => {
    writeDiskRaw({ indentSize: 6, language: 'en' })
  })

  it('get("config.<field>") returns that normalized field', async () => {
    expect(await store.get('config.indentSize')).toBe(6)
    expect(await store.get('config.language')).toBe('en')
  })

  it('get of an unknown field resolves to null', async () => {
    expect(await store.get('config.doesNotExist')).toBeNull()
  })

  it('get of a collection key resolves to null (data domain out of scope)', async () => {
    expect(await store.get('notes')).toBeNull()
    expect(await store.get('workspaces')).toBeNull()
  })
})

describe('config-store: set single field (disk oracle)', () => {
  it('set("config.indentSize", 4) persists 4 and leaves other fields at defaults', async () => {
    const ok = await store.set('config.indentSize', 4)
    expect(ok).toBe(true)
    const disk = readDisk()
    expect(disk.indentSize).toBe(4)
    // untouched fields keep their normalized defaults on disk
    expect(disk.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(disk.fontEn).toBe('SF Mono')
    expect(disk.language).toBe('zh-CN')
  })

  it('set("config.language", "ja") persists and is re-readable', async () => {
    await store.set('config.language', 'ja')
    expect(readDisk().language).toBe('ja')
    expect(await store.get('config.language')).toBe('ja')
  })

  it('set("config", wholeConfig) replaces the whole document', async () => {
    const whole = store.readConfig()
    whole.fontSize = 20
    const ok = await store.set('config', whole)
    expect(ok).toBe(true)
    expect(readDisk().fontSize).toBe(20)
    expect(readDisk().shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('persists with 2-space JSON indentation (format unchanged)', async () => {
    await store.set('config.indentSize', 8)
    const raw = fs.readFileSync(configPath, 'utf-8')
    expect(raw).toBe(JSON.stringify(readDisk(), null, 2))
    expect(raw).toContain('\n  "indentSize": 8')
  })
})

describe('config-store: invalid values are rejected by the schema gate', () => {
  beforeEach(() => {
    // Seed a known-good config so we can prove a rejected write leaves it intact.
    writeDiskRaw({ indentSize: 4, language: 'en', indentType: 'tab' })
  })

  it('rejects indentSize outside {2,4,6,8} and leaves disk untouched', async () => {
    const ok = await store.set('config.indentSize', 3)
    expect(ok).toBe(false)
    expect(readDisk().indentSize).toBe(4) // unchanged
  })

  it('rejects an unsupported language and leaves disk untouched', async () => {
    const ok = await store.set('config.language', 'xx-XX')
    expect(ok).toBe(false)
    expect(readDisk().language).toBe('en')
  })

  it('rejects indentType outside {space,tab} and leaves disk untouched', async () => {
    const ok = await store.set('config.indentType', 'diamonds')
    expect(ok).toBe(false)
    expect(readDisk().indentType).toBe('tab')
  })

  it('rejects a non-string where a string is required', async () => {
    const ok = await store.set('config.fontEn', 123)
    expect(ok).toBe(false)
    expect(readDisk().fontEn).toBeUndefined() // was never written
  })

  it('writeConfig throws and does not overwrite on a schema-invalid config', () => {
    const bad = { ...store.readConfig(), indentSize: 3 }
    expect(() => store.writeConfig(bad)).toThrow(/schema gate/)
    // The config seeded by beforeEach must remain untouched (bad never written).
    expect(readDisk().indentSize).toBe(4)
  })
})

describe('config-store: unknown-field handling', () => {
  it('set of an unknown field is refused and never pollutes disk', async () => {
    const ok = await store.set('config.totallyUnknown', 'x')
    expect(ok).toBe(false)
    expect(diskExists()).toBe(false)
  })

  it('set of an unknown field on an existing file leaves it byte-identical', async () => {
    writeDiskRaw({ indentSize: 4 })
    const before = fs.readFileSync(configPath, 'utf-8')
    const ok = await store.set('config.anotherUnknown', 1)
    expect(ok).toBe(false)
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(before)
  })
})

describe('config-store: legacy config.json compatibility', () => {
  it('migrates the old default Control+J shortcut to Alt+Q', () => {
    writeDiskRaw({ shortcut: 'Control+J' })
    expect(store.readConfig().shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('keeps a user-changed shortcut that is not the legacy default', () => {
    writeDiskRaw({ shortcut: 'Alt+W' })
    expect(store.readConfig().shortcut).toBe('Alt+W')
  })

  it('keeps a non-empty top-level shortcut verbatim; only empty falls back', () => {
    // Verbatim loadConfig behavior: the top-level `shortcut` is NOT format-gated
    // on read (only new/copy/recentFiles shortcuts are). It migrates from the
    // legacy Control+J default and falls back to the default only when empty.
    writeDiskRaw({ shortcut: 'Alt+W' })
    expect(store.readConfig().shortcut).toBe('Alt+W')
    writeDiskRaw({ shortcut: '' })
    expect(store.readConfig().shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('strips residual quotes from legacy font names', () => {
    writeDiskRaw({ fontEn: '"SF Mono"', fontCn: '\u2018Microsoft YaHei\u2019' })
    const cfg = store.readConfig()
    expect(cfg.fontEn).toBe('SF Mono')
    expect(cfg.fontCn).toBe('Microsoft YaHei')
  })

  it('backfills navbarButtons keys missing from an old file', () => {
    writeDiskRaw({
      navbarButtons: { pin: false, color: true, newBtn: true, copy: true, notes: true, settings: true },
    })
    const nb = store.readConfig().navbarButtons!
    expect(nb.pin).toBe(false)
    expect(nb.recentFiles).toBe(true) // backfilled default visible
    expect(nb.copyPath).toBe(false) // backfilled default hidden
  })

  it('fills every missing field with its default (partial legacy file)', () => {
    writeDiskRaw({ onlyLegacyField: true, indentSize: 8 })
    const cfg = store.readConfig()
    expect(cfg.indentSize).toBe(8)
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(cfg.recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(cfg.lineNumberMode).toBe('logical')
  })

  it('keeps a valid windowBounds and drops an invalid one', () => {
    writeDiskRaw({ windowBounds: { x: 10, y: 20, width: 800, height: 600 } })
    expect(store.readConfig().windowBounds).toEqual({ x: 10, y: 20, width: 800, height: 600 })

    writeDiskRaw({ windowBounds: { x: 0, y: 0, width: 10, height: 10 } }) // too small
    expect(store.readConfig().windowBounds).toBeUndefined()
  })

  it('falls back to full defaults when config.json is corrupt JSON', () => {
    fs.writeFileSync(configPath, '{ this is not valid json ')
    const cfg = store.readConfig()
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(cfg.indentSize).toBe(2)
  })

  it('falls back to full defaults when config.json is not an object', () => {
    writeDiskRaw([1, 2, 3])
    const cfg = store.readConfig()
    // Array is not a plain object; normalizeConfig tolerates it and defaults kick in.
    expect(cfg.indentType).toBe('space')
    expect(cfg.language).toBe('zh-CN')
  })

  it('round-trips: read legacy -> write -> disk holds the full normalized shape', () => {
    writeDiskRaw({ shortcut: 'Control+J', indentSize: 6 })
    const cfg = store.readConfig()
    store.writeConfig(cfg)
    const disk = readDisk()
    expect(disk.shortcut).toBe(DEFAULT_SHORTCUT) // migrated on write
    expect(disk.indentSize).toBe(6)
    // The normalized shape now carries the fields a fresh write would carry.
    expect(disk.lineNumberMode).toBe('logical')
    expect(disk.linkClickBehavior).toBe('direct')
  })
})

describe('config-store: data-domain methods are not connected', () => {
  it('setSync / remove / list / upsert throw a clear not-connected error', () => {
    expect(() => store.setSync('config.indentSize', 4)).toThrow(/not connected/)
    expect(() => store.remove('config')).toThrow(/not connected/)
    expect(() => store.list('notes')).toThrow(/not connected/)
    expect(() => store.upsert('notes', { id: 'x' })).toThrow(/not connected/)
  })
})