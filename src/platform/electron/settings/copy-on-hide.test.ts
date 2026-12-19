// ============================================================================
// copy-on-hide.test.ts -- v2 port of upstream v1.3.2 "copy on hide" switch.
//
// Upstream semantics (MagicalYuYu/OncePad 89b6732): the persisted key is
// `copyOnHide`, DEFAULT ON, disabled ONLY by an explicit `false`
// (`saved.copyOnHide !== false`). When the window is hidden via the toggle
// shortcut (Alt+Q), the editor text is copied to the clipboard only while the
// switch is on; once off, hiding no longer overwrites the clipboard.
//
// Locked here:
//   1. normalizeConfig: missing key -> true, explicit false -> false,
//      non-boolean junk -> true (lenient `!== false`, same family as
//      seqAcceptOnTab / navbarButtons.pin).
//   2. The pure decision function used by the main-process hide path
//      (shouldCopyOnHide): no Electron dependency, unit-testable in isolation.
//   3. Unified settings endpoint: settings:set('copyOnHide', v) normalizes via
//      `v === true` (same shape as other boolean toggles), no side effects.
//   4. Schema gate: strict mode accepts the new key, still rejects unknown
//      keys; non-boolean copyOnHide is rejected in both modes.
//
// Anti-self-proof: on the unmodified 3e75b40 tree these tests go red because
// copyOnHide is absent from normalizeConfig output / APPLIERS / KNOWN_CONFIG_KEYS
// and shouldCopyOnHide is not exported yet.
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from './config-normalize'
// Namespace import so the "pure decision function" suite fails granularly
// (missing export) instead of breaking the whole file at load time.
import * as configNormalizeNs from './config-normalize'
import { createConfigStore, type ConfigStore } from './config-store'
import { registerSettingsIpc, type SettingsHandler } from './ipc-settings'
import { validateAppConfig } from '../../../core/config/schema'

let tmpDir: string
let configPath: string
let store: ConfigStore
let handlers: Map<string, SettingsHandler>

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-copy-on-hide-'))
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
// 1. normalizeConfig: copyOnHide (default ON, only explicit false disables)
// ============================================================================

describe('normalizeConfig: copyOnHide (v1.3.2 port, default on)', () => {
  it('defaults to true when the key is missing (legacy config.json)', () => {
    expect(normalizeConfig({}).copyOnHide).toBe(true)
    expect(normalizeConfig({ indentSize: 6 }).copyOnHide).toBe(true)
  })

  it('keeps an explicit false verbatim (user disabled the switch)', () => {
    expect(normalizeConfig({ copyOnHide: false }).copyOnHide).toBe(false)
  })

  it('keeps an explicit true verbatim', () => {
    expect(normalizeConfig({ copyOnHide: true }).copyOnHide).toBe(true)
  })

  it('treats non-boolean junk as true (lenient !== false, not === true)', () => {
    // Same tolerance family as seqAcceptOnTab / navbarButtons.pin: anything
    // that is not literally false keeps the feature on.
    expect(normalizeConfig({ copyOnHide: 'false' }).copyOnHide).toBe(true)
    expect(normalizeConfig({ copyOnHide: 0 }).copyOnHide).toBe(true)
    expect(normalizeConfig({ copyOnHide: null }).copyOnHide).toBe(true)
    expect(normalizeConfig({ copyOnHide: {} }).copyOnHide).toBe(true)
  })

  it('normalized output still passes the schema gate', () => {
    const gate = validateAppConfig(normalizeConfig({ copyOnHide: false }))
    expect(gate.ok, JSON.stringify(gate.issues)).toBe(true)
    expect(validateAppConfig(normalizeConfig({})).ok).toBe(true)
  })
})

// ============================================================================
// 2. Pure decision function for the main-process hide path
// ============================================================================

describe('shouldCopyOnHide: pure hide-path decision (no Electron)', () => {
  const fn = () => (configNormalizeNs as { shouldCopyOnHide?: (c: unknown) => boolean }).shouldCopyOnHide

  it('is exported from config-normalize', () => {
    expect(typeof fn()).toBe('function')
  })

  it('returns true for undefined / null config (default branch has no key)', () => {
    expect(fn()?.(undefined)).toBe(true)
    expect(fn()?.(null)).toBe(true)
  })

  it('returns true when copyOnHide is undefined (missing key => on)', () => {
    expect(fn()?.({})).toBe(true)
    expect(fn()?.({ someOther: 1 })).toBe(true)
  })

  it('returns true for any non-false value (lenient semantics)', () => {
    expect(fn()?.({ copyOnHide: true })).toBe(true)
    expect(fn()?.({ copyOnHide: 'false' })).toBe(true)
    expect(fn()?.({ copyOnHide: 0 })).toBe(true)
    expect(fn()?.({ copyOnHide: null })).toBe(true)
  })

  it('returns false ONLY for an explicit false', () => {
    expect(fn()?.({ copyOnHide: false })).toBe(false)
  })
})

// ============================================================================
// 3. Unified settings endpoint: settings:set('copyOnHide', v)
// ============================================================================

describe('settings:set copyOnHide (unified endpoint)', () => {
  it('true -> true persists and returns true', async () => {
    expect(await set('copyOnHide', true)).toBe(true)
    expect(readDisk().copyOnHide).toBe(true)
  })

  it('false -> false persists and returns true', async () => {
    expect(await set('copyOnHide', false)).toBe(true)
    expect(readDisk().copyOnHide).toBe(false)
  })

  it('non-boolean input normalizes to false (v === true shape, like other toggles)', async () => {
    expect(await set('copyOnHide', 'yes')).toBe(true)
    expect(readDisk().copyOnHide).toBe(false)
    expect(await set('copyOnHide', 1)).toBe(true)
    expect(readDisk().copyOnHide).toBe(false)
  })

  it('has no side effects beyond the write', async () => {
    // The applier must not touch shortcuts / windows / login items: after a
    // write the rest of the disk config stays at normalized defaults.
    await set('copyOnHide', false)
    const disk = readDisk()
    expect(disk.shortcut).toBe('Alt+Q')
    expect(disk.blurToHide).toBe(false)
    expect(disk.showSystemWindow).toBe(false)
  })
})

// ============================================================================
// 4. Schema gate: strict mode accepts the new key, still rejects unknown keys
// ============================================================================

describe('validateAppConfig: copyOnHide', () => {
  it('accepts boolean copyOnHide in strict mode (known key)', () => {
    expect(validateAppConfig({ copyOnHide: true }, { strict: true }).ok).toBe(true)
    expect(validateAppConfig({ copyOnHide: false }, { strict: true }).ok).toBe(true)
  })

  it('accepts a missing copyOnHide (optional field) in strict mode', () => {
    expect(validateAppConfig({ shortcut: 'Alt+Q' }, { strict: true }).ok).toBe(true)
  })

  it('rejects non-boolean copyOnHide in default mode', () => {
    expect(validateAppConfig({ copyOnHide: 'yes' }).ok).toBe(false)
    expect(validateAppConfig({ copyOnHide: 1 }).ok).toBe(false)
  })

  it('rejects non-boolean copyOnHide in strict mode', () => {
    const r = validateAppConfig({ copyOnHide: 'yes' }, { strict: true })
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'copyOnHide')).toBe(true)
  })

  it('strict mode still rejects unknown keys alongside a valid copyOnHide', () => {
    const r = validateAppConfig({ copyOnHide: true, evilKey: 'x' }, { strict: true })
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'evilKey')).toBe(true)
    expect(r.issues.some((i) => i.path === 'copyOnHide')).toBe(false)
  })
})