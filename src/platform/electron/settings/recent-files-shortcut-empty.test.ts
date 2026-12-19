// ============================================================================
// recent-files-shortcut-empty.test.ts -- v2 port of upstream v1.3.2 fix:
// "recent-files shortcut could not be cleared".
//
// Upstream bug (MagicalYuYu/OncePad 89b6732): a user who explicitly cleared
// the saved recent-files shortcut stored `''` (= disabled). On the next start
// the normalizer ran `''` through SHORTCUT_VALIDATOR, which rejects it, so the
// value fell back to the default Control+Shift+O and the settings panel showed
// the default again. Fix: allow the empty string (aligned with the existing
// newShortcut / copyShortcut handling, which already exempt '').
//
// Locked here:
//   1. normalizeConfig: '' is kept (disabled); a non-empty malformed string or
//      a non-string still falls back to DEFAULT_RECENT_FILES_SHORTCUT; a valid
//      shortcut is kept; a missing key falls back to the default.
//   2. Unified settings endpoint: settings:set('localShortcut',
//      { name: 'recentFiles', shortcut: '' }) is accepted and persisted as '';
//      an invalid non-empty syntax is still rejected.
//
// NOTE: v2's localShortcut applier already allowed '' (its guard is
// `shortcut !== '' && !SHORTCUT_VALIDATOR.test(...)`), so suite 2 is green on
// the unmodified tree as well -- it locks that pre-existing behavior. The RED
// on 3e75b40 comes from suite 1 (normalizeConfig falls '' back to default).
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig, DEFAULT_RECENT_FILES_SHORTCUT } from './config-normalize'
import { createConfigStore, type ConfigStore } from './config-store'
import { registerSettingsIpc, type SettingsHandler } from './ipc-settings'
import { validateAppConfig } from '../../../core/config/schema'

let tmpDir: string
let configPath: string
let store: ConfigStore
let handlers: Map<string, SettingsHandler>

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-rf-shortcut-'))
  configPath = path.join(tmpDir, 'config.json')
  store = createConfigStore({ configPath })
  handlers = new Map()
  registerSettingsIpc({
    store,
    registerIpc: (channel, handler) => {
      handlers.set(channel, handler)
    },
    applyShortcut: () => {},
    applyAlwaysOnTop: () => {},
    rebuildWindow: () => {},
    applyLoginItem: () => {},
    recalcDraftExpiry: () => {},
  })
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function readDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
}

async function set(key: string, value: unknown): Promise<unknown> {
  const h = handlers.get('settings:set')
  if (!h) throw new Error('settings:set handler not registered')
  return h({}, key, value)
}

// ============================================================================
// 1. normalizeConfig: recentFilesShortcut empty-string exemption (THE fix)
// ============================================================================

describe('normalizeConfig: recentFilesShortcut empty-string exemption', () => {
  it('keeps an explicit empty string (user cleared = disabled)', () => {
    expect(normalizeConfig({ recentFilesShortcut: '' }).recentFilesShortcut).toBe('')
  })

  it('keeps a validator-passing shortcut verbatim', () => {
    expect(normalizeConfig({ recentFilesShortcut: 'Control+Shift+P' }).recentFilesShortcut).toBe('Control+Shift+P')
    expect(normalizeConfig({ recentFilesShortcut: 'Alt+R' }).recentFilesShortcut).toBe('Alt+R')
  })

  it('still falls back to the default for a non-empty malformed string', () => {
    expect(normalizeConfig({ recentFilesShortcut: 'bogus' }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: 'no-modifier' }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: 'Ctrl+W!!' }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
  })

  it('still falls back to the default for a non-string value', () => {
    expect(normalizeConfig({ recentFilesShortcut: 42 }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: true }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: null }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: {} }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
  })

  it('falls back to the default when the key is missing (legacy config)', () => {
    expect(normalizeConfig({}).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
  })

  it('empty-string output still passes the schema gate', () => {
    const gate = validateAppConfig(normalizeConfig({ recentFilesShortcut: '' }), { strict: true })
    expect(gate.ok, JSON.stringify(gate.issues)).toBe(true)
  })
})

// ============================================================================
// 2. Unified settings endpoint: clearing via localShortcut / recentFiles
// ============================================================================

describe('settings:set localShortcut recentFiles empty-string handling', () => {
  it('accepts an empty string and persists it (clear = disable)', async () => {
    expect(await set('localShortcut', { name: 'recentFiles', shortcut: '' })).toBe(true)
    expect(readDisk().recentFilesShortcut).toBe('')
  })

  it('persists the empty value through a read-back (restart simulation)', async () => {
    await set('localShortcut', { name: 'recentFiles', shortcut: '' })
    // Simulate app restart: a fresh store over the same config.json must
    // still report '' (the upstream bug made this fall back to the default).
    const store2 = createConfigStore({ configPath })
    expect(store2.readConfig().recentFilesShortcut).toBe('')
  })

  it('still rejects an invalid non-empty syntax and leaves disk untouched', async () => {
    expect(await set('localShortcut', { name: 'recentFiles', shortcut: 'bad!!' })).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
  })

  it('still accepts a valid shortcut', async () => {
    expect(await set('localShortcut', { name: 'recentFiles', shortcut: 'Alt+R' })).toBe(true)
    expect(readDisk().recentFilesShortcut).toBe('Alt+R')
  })
})