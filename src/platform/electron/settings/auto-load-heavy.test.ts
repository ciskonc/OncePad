// ============================================================================
// auto-load-heavy.test.ts -- M2-c "auto-load heavy content" switch (design §7.3).
//
// §7.3 keeps exactly two user-visible knobs for silent lazy loading: a settings
// switch to turn auto-loading OFF, and a manual load entry per capability. This
// file locks the settings-switch half. Semantics mirror the copyOnHide family
// (ported from upstream v1.3.2): persisted key `autoLoadHeavy`, DEFAULT ON,
// disabled ONLY by an explicit `false` (`saved.autoLoadHeavy !== false`).
// When off, useFeatureLazyLoad({ autoLoad: false }) only plans detected heavy
// features (planned) instead of loading them; explicit load() still works.
//
// Locked here:
//   1. normalizeConfig: missing key -> true, explicit false -> false,
//      non-boolean junk -> true (lenient `!== false`, same family as
//      copyOnHide / seqAcceptOnTab / navbarButtons.pin).
//   2. The pure decision function (shouldAutoLoadHeavy): no Electron
//      dependency, unit-testable in isolation.
//   3. Unified settings endpoint: settings:set('autoLoadHeavy', v) normalizes
//      via `v === true` (same shape as other boolean toggles), write only, no
//      side effects (the renderer hook reads the flag through settings:get).
//   4. Schema gate: strict mode accepts the new key, still rejects unknown
//      keys; non-boolean autoLoadHeavy is rejected in both modes.
//
// Anti-self-proof: on the unmodified 8cc93e6 tree these tests go red because
// autoLoadHeavy is absent from normalizeConfig output / APPLIERS /
// CONFIG_FIELDS / KNOWN_CONFIG_KEYS and shouldAutoLoadHeavy is not exported.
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-auto-load-heavy-'))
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
// 1. normalizeConfig: autoLoadHeavy (default ON, only explicit false disables)
// ============================================================================

describe('normalizeConfig: autoLoadHeavy (M2-c, default on)', () => {
  it('defaults to true when the key is missing (legacy config.json)', () => {
    expect(normalizeConfig({}).autoLoadHeavy).toBe(true)
    expect(normalizeConfig({ indentSize: 6 }).autoLoadHeavy).toBe(true)
  })

  it('keeps an explicit false verbatim (user disabled the switch)', () => {
    expect(normalizeConfig({ autoLoadHeavy: false }).autoLoadHeavy).toBe(false)
  })

  it('keeps an explicit true verbatim', () => {
    expect(normalizeConfig({ autoLoadHeavy: true }).autoLoadHeavy).toBe(true)
  })

  it('treats non-boolean junk as true (lenient !== false, not === true)', () => {
    // Same tolerance family as copyOnHide / seqAcceptOnTab / navbarButtons.pin:
    // anything that is not literally false keeps the feature on.
    expect(normalizeConfig({ autoLoadHeavy: 'false' }).autoLoadHeavy).toBe(true)
    expect(normalizeConfig({ autoLoadHeavy: 0 }).autoLoadHeavy).toBe(true)
    expect(normalizeConfig({ autoLoadHeavy: null }).autoLoadHeavy).toBe(true)
    expect(normalizeConfig({ autoLoadHeavy: {} }).autoLoadHeavy).toBe(true)
  })

  it('normalized output still passes the schema gate', () => {
    const gate = validateAppConfig(normalizeConfig({ autoLoadHeavy: false }))
    expect(gate.ok, JSON.stringify(gate.issues)).toBe(true)
    expect(validateAppConfig(normalizeConfig({})).ok).toBe(true)
  })
})

// ============================================================================
// 2. Pure decision function for the renderer-side lazy-load wiring
// ============================================================================

describe('shouldAutoLoadHeavy: pure auto-load decision (no Electron)', () => {
  const fn = () => (configNormalizeNs as { shouldAutoLoadHeavy?: (c: unknown) => boolean }).shouldAutoLoadHeavy

  it('is exported from config-normalize', () => {
    expect(typeof fn()).toBe('function')
  })

  it('returns true for undefined / null config (default branch has no key)', () => {
    expect(fn()?.(undefined)).toBe(true)
    expect(fn()?.(null)).toBe(true)
  })

  it('returns true when autoLoadHeavy is undefined (missing key => on)', () => {
    expect(fn()?.({})).toBe(true)
    expect(fn()?.({ someOther: 1 })).toBe(true)
  })

  it('returns true for any non-false value (lenient semantics)', () => {
    expect(fn()?.({ autoLoadHeavy: true })).toBe(true)
    expect(fn()?.({ autoLoadHeavy: 'false' })).toBe(true)
    expect(fn()?.({ autoLoadHeavy: 0 })).toBe(true)
    expect(fn()?.({ autoLoadHeavy: null })).toBe(true)
  })

  it('returns false ONLY for an explicit false', () => {
    expect(fn()?.({ autoLoadHeavy: false })).toBe(false)
  })
})

// ============================================================================
// 3. Unified settings endpoint: settings:set('autoLoadHeavy', v)
// ============================================================================

describe('settings:set autoLoadHeavy (unified endpoint)', () => {
  it('true -> true persists and returns true', async () => {
    expect(await set('autoLoadHeavy', true)).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(true)
  })

  it('false -> false persists and returns true', async () => {
    expect(await set('autoLoadHeavy', false)).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(false)
  })

  it('non-boolean input normalizes to false (v === true shape, like other toggles)', async () => {
    expect(await set('autoLoadHeavy', 'yes')).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(false)
    expect(await set('autoLoadHeavy', 1)).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(false)
  })

  it('has no side effects beyond the write', async () => {
    // The applier must not touch shortcuts / windows / login items: after a
    // write the rest of the disk config stays at normalized defaults.
    await set('autoLoadHeavy', false)
    const disk = readDisk()
    expect(disk.shortcut).toBe('Alt+Q')
    expect(disk.blurToHide).toBe(false)
    expect(disk.showSystemWindow).toBe(false)
  })
})

// ============================================================================
// 4. Schema gate: strict mode accepts the new key, still rejects unknown keys
// ============================================================================

describe('validateAppConfig: autoLoadHeavy', () => {
  it('accepts boolean autoLoadHeavy in strict mode (known key)', () => {
    expect(validateAppConfig({ autoLoadHeavy: true }, { strict: true }).ok).toBe(true)
    expect(validateAppConfig({ autoLoadHeavy: false }, { strict: true }).ok).toBe(true)
  })

  it('accepts a missing autoLoadHeavy (optional field) in strict mode', () => {
    expect(validateAppConfig({ shortcut: 'Alt+Q' }, { strict: true }).ok).toBe(true)
  })

  it('rejects non-boolean autoLoadHeavy in default mode', () => {
    expect(validateAppConfig({ autoLoadHeavy: 'yes' }).ok).toBe(false)
    expect(validateAppConfig({ autoLoadHeavy: 1 }).ok).toBe(false)
  })

  it('rejects non-boolean autoLoadHeavy in strict mode', () => {
    const r = validateAppConfig({ autoLoadHeavy: 'yes' }, { strict: true })
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'autoLoadHeavy')).toBe(true)
  })

  it('strict mode still rejects unknown keys alongside a valid autoLoadHeavy', () => {
    const r = validateAppConfig({ autoLoadHeavy: true, evilKey: 'x' }, { strict: true })
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'evilKey')).toBe(true)
    expect(r.issues.some((i) => i.path === 'autoLoadHeavy')).toBe(false)
  })
})