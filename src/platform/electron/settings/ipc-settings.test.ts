// ============================================================================
// ipc-settings.test.ts -- settings-domain IPC handler behavior (M1 close).
//
// registerSettingsIpc() is dependency-injected: we hand it a fake registerIpc
// that captures each channel's handler plus spies for the cross-domain side
// effects, and a REAL file-backed ConfigStore in a temp dir. Each test invokes
// a captured handler exactly as ipcMain would and asserts:
//   1. the returned value (true / false / undefined / normalized value),
//   2. the on-disk result via a direct file read (independent oracle),
//   3. whether/with what args the injected side-effect callback fired.
//
// This locks in the user-visible behavior of every converged settings handler
// so a future refactor cannot silently change a default, a range fallback, or
// a return shape.
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConfigStore, type ConfigStore } from './config-store'
import { registerSettingsIpc, type SettingsHandler } from './ipc-settings'
import { DEFAULT_SHORTCUT } from './config-normalize'

let tmpDir: string
let configPath: string
let store: ConfigStore
let handlers: Map<string, SettingsHandler>
let applyShortcut: ReturnType<typeof vi.fn>
let applyAlwaysOnTop: ReturnType<typeof vi.fn>
let rebuildWindow: ReturnType<typeof vi.fn>
let applyLoginItem: ReturnType<typeof vi.fn>
let recalcDraftExpiry: ReturnType<typeof vi.fn>

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-ipc-'))
  configPath = path.join(tmpDir, 'config.json')
  store = createConfigStore({ configPath })
  handlers = new Map()
  applyShortcut = vi.fn()
  applyAlwaysOnTop = vi.fn()
  rebuildWindow = vi.fn()
  applyLoginItem = vi.fn()
  recalcDraftExpiry = vi.fn()
  registerSettingsIpc({
    store,
    registerIpc: (channel, handler) => {
      handlers.set(channel, handler)
    },
    applyShortcut,
    applyAlwaysOnTop,
    rebuildWindow,
    applyLoginItem,
    recalcDraftExpiry,
  })
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function readDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
}

async function call(channel: string, ...args: unknown[]): Promise<unknown> {
  const h = handlers.get(channel)
  if (!h) throw new Error(`handler not registered: ${channel}`)
  return await h({}, ...args)
}

describe('ipc-settings: registration', () => {
  it('registers all 28 converged settings channels', () => {
    const expected = [
      'get-config', 'set-shortcut', 'set-local-shortcut', 'set-always-on-top',
      'set-close-last-window-behavior', 'set-indent', 'set-font-en', 'set-font-cn',
      'set-font-size', 'set-font-split', 'set-ui-scale', 'set-language',
      'set-draft-ttl-days', 'set-auto-launch', 'set-blur-to-hide', 'set-show-system-window',
      'set-show-line-numbers', 'set-line-number-mode', 'set-typora-blank-line',
      'set-editor-line-height', 'set-editor-padding', 'set-show-minimap',
      'set-enable-sequence-suggestion', 'set-seq-accept-mode', 'set-link-click-behavior',
      'set-navbar-button', 'set-show-debug-tab', 'set-default-workspace',
    ]
    expect(handlers.size).toBe(28)
    for (const ch of expected) expect(handlers.has(ch), `missing ${ch}`).toBe(true)
  })

  it('get-config returns the full normalized config', async () => {
    const cfg = (await call('get-config')) as Record<string, unknown>
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(cfg.indentSize).toBe(2)
    expect(cfg.language).toBe('zh-CN')
  })
})

describe('ipc-settings: shortcuts', () => {
  it('set-shortcut accepts a valid shortcut, persists, and re-registers', async () => {
    const ok = await call('set-shortcut', 'Alt+W')
    expect(ok).toBe(true)
    expect(readDisk().shortcut).toBe('Alt+W')
    expect(applyShortcut).toHaveBeenCalledTimes(1)
    expect(applyShortcut).toHaveBeenCalledWith(expect.objectContaining({ shortcut: 'Alt+W' }))
  })

  it('set-shortcut accepts empty string (disable) and persists it', async () => {
    const ok = await call('set-shortcut', '')
    expect(ok).toBe(true)
    expect(readDisk().shortcut).toBe('')
    expect(applyShortcut).toHaveBeenCalledTimes(1)
  })

  it('set-shortcut rejects a malformed shortcut and does not persist', async () => {
    const ok = await call('set-shortcut', 'Ctrl+W!!')
    expect(ok).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
    expect(applyShortcut).not.toHaveBeenCalled()
  })

  it('set-local-shortcut writes new / copy / recentFiles respectively', async () => {
    expect(await call('set-local-shortcut', 'new', 'Alt+N')).toBe(true)
    expect(readDisk().newShortcut).toBe('Alt+N')
    expect(await call('set-local-shortcut', 'copy', 'Alt+C')).toBe(true)
    expect(readDisk().copyShortcut).toBe('Alt+C')
    expect(await call('set-local-shortcut', 'recentFiles', 'Alt+R')).toBe(true)
    expect(readDisk().recentFilesShortcut).toBe('Alt+R')
  })

  it('set-local-shortcut rejects unknown name and malformed shortcut', async () => {
    expect(await call('set-local-shortcut', 'bogus', 'Alt+X')).toBe(false)
    expect(await call('set-local-shortcut', 'new', 'bad!!')).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
  })
})

describe('ipc-settings: window-behavior settings', () => {
  it('set-always-on-top normalizes, persists, applies to windows, returns the value', async () => {
    expect(await call('set-always-on-top', true)).toBe(true)
    expect(readDisk().alwaysOnTop).toBe(true)
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(true)

    expect(await call('set-always-on-top', false)).toBe(false)
    expect(readDisk().alwaysOnTop).toBe(false)
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(false)
  })

  it('set-close-last-window-behavior accepts hide/confirm/quit only', async () => {
    expect(await call('set-close-last-window-behavior', 'confirm')).toBe(true)
    expect(readDisk().closeLastWindowBehavior).toBe('confirm')
    expect(await call('set-close-last-window-behavior', 'explode')).toBe(false)
    expect(readDisk().closeLastWindowBehavior).toBe('confirm') // unchanged
  })

  it('set-show-system-window persists and triggers a window rebuild', async () => {
    expect(await call('set-show-system-window', true)).toBe(true)
    expect(readDisk().showSystemWindow).toBe(true)
    expect(rebuildWindow).toHaveBeenCalledTimes(1)
    expect(rebuildWindow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ showSystemWindow: true }))
  })
})

describe('ipc-settings: editor basics with range fallbacks', () => {
  it('set-indent normalizes indentType and falls back invalid indentSize to 2', async () => {
    expect(await call('set-indent', 'tab', 4)).toBeUndefined()
    expect(readDisk().indentType).toBe('tab')
    expect(readDisk().indentSize).toBe(4)

    expect(await call('set-indent', 'bogus', 3)).toBeUndefined()
    expect(readDisk().indentType).toBe('space') // non-'tab' -> space
    expect(readDisk().indentSize).toBe(2) // invalid size -> 2
  })

  it('set-font-size accepts 12..24 and rejects out-of-range', async () => {
    expect(await call('set-font-size', 12)).toBe(true)
    expect(await call('set-font-size', 24)).toBe(true)
    expect(await call('set-font-size', 11)).toBe(false)
    expect(await call('set-font-size', 25)).toBe(false)
    expect(readDisk().fontSize).toBe(24) // last valid write wins
  })

  it('set-ui-scale accepts 80..200 and rejects out-of-range', async () => {
    expect(await call('set-ui-scale', 80)).toBe(true)
    expect(await call('set-ui-scale', 200)).toBe(true)
    expect(await call('set-ui-scale', 79)).toBe(false)
    expect(await call('set-ui-scale', 201)).toBe(false)
    expect(readDisk().uiScale).toBe(200)
  })

  it('set-font-en / set-font-cn reject empty names', async () => {
    expect(await call('set-font-en', 'Arial')).toBe(true)
    expect(readDisk().fontEn).toBe('Arial')
    expect(await call('set-font-en', '')).toBe(false)
    expect(await call('set-font-cn', '宋体')).toBe(true)
    expect(readDisk().fontCn).toBe('宋体')
    expect(await call('set-font-cn', '')).toBe(false)
  })

  it('set-language accepts supported codes only', async () => {
    expect(await call('set-language', 'en')).toBe(true)
    expect(readDisk().language).toBe('en')
    expect(await call('set-language', 'kl-kl')).toBe(false)
    expect(readDisk().language).toBe('en')
  })

  it('set-editor-line-height falls back to 1.7 when out of 1.2..2.4', async () => {
    expect(await call('set-editor-line-height', 1.5)).toBe(true)
    expect(readDisk().editorLineHeight).toBe(1.5)
    expect(await call('set-editor-line-height', 99)).toBe(true) // fallback, not reject
    expect(readDisk().editorLineHeight).toBe(1.7)
  })

  it('set-editor-padding falls back to 24 when out of 8..48', async () => {
    expect(await call('set-editor-padding', 30)).toBe(true)
    expect(readDisk().editorPadding).toBe(30)
    expect(await call('set-editor-padding', 99)).toBe(true)
    expect(readDisk().editorPadding).toBe(24)
  })
})

describe('ipc-settings: boolean toggles persist as normalized booleans', () => {
  const toggles: Array<[string, string]> = [
    ['set-font-split', 'fontSplit'],
    ['set-blur-to-hide', 'blurToHide'],
    ['set-show-line-numbers', 'showLineNumbers'],
    ['set-typora-blank-line', 'typoraBlankLine'],
    ['set-show-minimap', 'showMinimap'],
    ['set-enable-sequence-suggestion', 'enableSequenceSuggestion'],
    ['set-show-debug-tab', 'showDebugTab'],
  ]
  for (const [channel, field] of toggles) {
    it(`${channel} true->true and false->false on disk`, async () => {
      expect(await call(channel, true)).toBe(true)
      expect(readDisk()[field]).toBe(true)
      expect(await call(channel, false)).toBe(true)
      expect(readDisk()[field]).toBe(false)
    })
  }

  it('set-line-number-mode maps only "visual" to visual, else logical', async () => {
    expect(await call('set-line-number-mode', 'visual')).toBe(true)
    expect(readDisk().lineNumberMode).toBe('visual')
    expect(await call('set-line-number-mode', 'bogus')).toBe(true)
    expect(readDisk().lineNumberMode).toBe('logical')
  })
})

describe('ipc-settings: sequence / links / navbar / workspace', () => {
  it('set-seq-accept-mode routes tab/enter and ignores other modes', async () => {
    expect(await call('set-seq-accept-mode', 'tab', true)).toBe(true)
    expect(readDisk().seqAcceptOnTab).toBe(true)
    expect(await call('set-seq-accept-mode', 'enter', false)).toBe(true)
    expect(readDisk().seqAcceptOnEnter).toBe(false)
    // unknown mode changes neither but still returns true (verbatim behavior)
    await call('set-seq-accept-mode', 'type', true)
    expect(readDisk().seqAcceptOnTab).toBe(true)
    expect(readDisk().seqAcceptOnEnter).toBe(false)
  })

  it('set-link-click-behavior maps only "ask" to ask, else direct', async () => {
    expect(await call('set-link-click-behavior', 'ask')).toBe(true)
    expect(readDisk().linkClickBehavior).toBe('ask')
    expect(await call('set-link-click-behavior', 'anything')).toBe(true)
    expect(readDisk().linkClickBehavior).toBe('direct')
  })

  it('set-navbar-button guards the settings key, accepts known keys, rejects unknown', async () => {
    expect(await call('set-navbar-button', 'settings', false)).toBe(false) // guarded
    expect(await call('set-navbar-button', 'pin', false)).toBe(true)
    expect((readDisk().navbarButtons as Record<string, unknown>).pin).toBe(false)
    expect(await call('set-navbar-button', 'notAButton', true)).toBe(false)
  })

  it('set-default-workspace coerces non-string to empty', async () => {
    expect(await call('set-default-workspace', 'ws-1')).toBe(true)
    expect(readDisk().defaultWorkspaceId).toBe('ws-1')
    expect(await call('set-default-workspace', 42)).toBe(true)
    expect(readDisk().defaultWorkspaceId).toBe('')
  })
})

describe('ipc-settings: draft TTL & auto-launch side effects', () => {
  it('set-draft-ttl-days persists valid TTL and recalculates draft expiry', async () => {
    expect(await call('set-draft-ttl-days', 7)).toBe(true)
    expect(readDisk().draftTtlDays).toBe(7)
    expect(recalcDraftExpiry).toHaveBeenCalledWith(7)
  })

  it('set-draft-ttl-days rejects values outside {1,2,3,7,30,365}', async () => {
    expect(await call('set-draft-ttl-days', 5)).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
    expect(recalcDraftExpiry).not.toHaveBeenCalled()
  })

  it('set-auto-launch persists normalized flags and registers the login item', async () => {
    expect(await call('set-auto-launch', true, true)).toBe(true)
    expect(readDisk().autoLaunch).toBe(true)
    expect(readDisk().autoLaunchHidden).toBe(true)
    expect(applyLoginItem).toHaveBeenCalledWith(true, true)

    expect(await call('set-auto-launch', false, false)).toBe(true)
    expect(readDisk().autoLaunch).toBe(false)
    expect(applyLoginItem).toHaveBeenCalledWith(false, false)
  })
})