// ============================================================================
// platform/electron/settings/ipc-settings.ts -- settings-domain IPC handlers
// (design doc 3.4: main.ts handlers split by domain under platform/electron;
// settings IPC converge onto StorePort). M1 close, precondition 6.
//
// These 28 handlers replace the settings-class ipcMain.handle blocks that used
// to live inline in electron/main.ts. The per-handler input validation, range
// fallbacks, return shapes and side-effect ORDER are moved VERBATIM so that
// user-visible behavior is unchanged; the only substitution is
//   loadConfig()      -> store.readConfig()
//   saveConfig(config)-> store.writeConfig(config)   (schema-gated)
//
// Side effects that belong to OTHER domains (global shortcuts, window list,
// window rebuild, login item, draft-expiry recalculation) are injected as
// callbacks by main.ts, keeping this module free of any Electron runtime
// import (and therefore fully unit-testable under plain node/vitest).
//
// Handlers intentionally NOT converged here (other domains, stay in main.ts):
//   window domain   : hide-window / close-window / minimize-window /
//                     toggle-maximize-window / is-maximized /
//                     set-title-bar-overlay
//   os domain       : get-system-fonts / get-file-association-groups /
//                     set-file-association-group (registry side effects;
//                     see ports/store.ts note P2-7)
// ============================================================================

import type { ConfigStore } from './config-store'
// ★ M1 收尾（统一配置模型）：SettingsConfig 已删除，复用 core 的单一 AppConfig
//   （仅类型引用替换，handler 的校验 / 回落 / 副作用逻辑零变化）。
import type { AppConfig } from '../../../core/config'
import { SHORTCUT_VALIDATOR, VALID_LANGUAGES, VALID_DRAFT_TTL_DAYS } from './config-normalize'

/** Minimal IPC event shape; the runtime value is Electron.IpcMainInvokeEvent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SettingsHandler = (event: any, ...args: any[]) => unknown

export interface SettingsIpcDeps {
  /** Settings-domain store (StorePort + synchronous read/write). */
  store: ConfigStore
  /** ipcMain.handle equivalent; main.ts wires the real ipcMain here. */
  registerIpc: (channel: string, handler: SettingsHandler) => void
  /** set-shortcut: re-register the global toggle shortcut. */
  applyShortcut: (config: AppConfig) => void
  /** set-always-on-top: apply to every open window. */
  applyAlwaysOnTop: (value: boolean) => void
  /** set-show-system-window: rebuild the sender window with the new config. */
  rebuildWindow: (event: any, config: AppConfig) => void
  /** set-auto-launch: register/unregister the OS login item. */
  applyLoginItem: (enabled: boolean, hidden: boolean) => void
  /** set-draft-ttl-days: recompute expiresAt for every existing draft. */
  recalcDraftExpiry: (days: number) => void
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
  const { store, registerIpc } = deps

  // ===== core config read =====

  registerIpc('get-config', () => {
    return store.readConfig()
  })

  // ===== shortcuts =====

  // v1.1.0: allow empty string (disable) or a valid shortcut syntax.
  registerIpc('set-shortcut', (_event, shortcut: string) => {
    if (shortcut !== '' && !SHORTCUT_VALIDATOR.test(shortcut)) return false
    const config = store.readConfig()
    config.shortcut = shortcut
    store.writeConfig(config)
    deps.applyShortcut(config)
    return true
  })

  // v1.3.0 req 3: also supports 'recentFiles' history-panel shortcut.
  registerIpc('set-local-shortcut', (_event, name: string, shortcut: string) => {
    if (name !== 'new' && name !== 'copy' && name !== 'recentFiles') return false
    // v1.1.0: allow empty string (disable) or a valid shortcut syntax.
    if (shortcut !== '' && !SHORTCUT_VALIDATOR.test(shortcut)) return false
    const config = store.readConfig()
    if (name === 'new') {
      config.newShortcut = shortcut
    } else if (name === 'copy') {
      config.copyShortcut = shortcut
    } else if (name === 'recentFiles') {
      config.recentFilesShortcut = shortcut
    }
    store.writeConfig(config)
    return true
  })

  // ===== window behavior persisted as settings =====

  registerIpc('set-always-on-top', (_event, alwaysOnTop: boolean) => {
    const config = store.readConfig()
    config.alwaysOnTop = alwaysOnTop === true
    store.writeConfig(config)
    // Apply to all windows (window domain, injected).
    deps.applyAlwaysOnTop(config.alwaysOnTop)
    return config.alwaysOnTop
  })

  registerIpc('set-close-last-window-behavior', (_event, behavior: string) => {
    const valid: string[] = ['hide', 'confirm', 'quit']
    if (!valid.includes(behavior)) return false
    const config = store.readConfig()
    config.closeLastWindowBehavior = behavior as 'hide' | 'confirm' | 'quit'
    store.writeConfig(config)
    return true
  })

  // ===== editor basics =====

  registerIpc('set-indent', (_event, indentType: string, indentSize: number) => {
    const config = store.readConfig()
    config.indentType = indentType === 'tab' ? 'tab' : 'space'
    config.indentSize = [2, 4, 6, 8].includes(indentSize) ? indentSize : 2
    store.writeConfig(config)
  })

  // v1.2.0 #5: reject empty font names.
  registerIpc('set-font-en', (_event, fontEn: string) => {
    if (typeof fontEn !== 'string' || !fontEn) return false
    const config = store.readConfig()
    config.fontEn = fontEn
    store.writeConfig(config)
    return true
  })

  registerIpc('set-font-cn', (_event, fontCn: string) => {
    if (typeof fontCn !== 'string' || !fontCn) return false
    const config = store.readConfig()
    config.fontCn = fontCn
    store.writeConfig(config)
    return true
  })

  registerIpc('set-font-size', (_event, fontSize: number) => {
    const size = Number(fontSize)
    if (!Number.isFinite(size) || size < 12 || size > 24) return false
    const config = store.readConfig()
    config.fontSize = size
    store.writeConfig(config)
    return true
  })

  registerIpc('set-font-split', (_event, fontSplit: boolean) => {
    const config = store.readConfig()
    config.fontSplit = fontSplit === true
    store.writeConfig(config)
    return true
  })

  registerIpc('set-ui-scale', (_event, uiScale: number) => {
    const scale = Number(uiScale)
    if (!Number.isFinite(scale) || scale < 80 || scale > 200) return false
    const config = store.readConfig()
    config.uiScale = scale
    store.writeConfig(config)
    return true
  })

  registerIpc('set-language', (_event, language: string) => {
    if (typeof language !== 'string' || !(VALID_LANGUAGES as readonly string[]).includes(language))
      return false
    const config = store.readConfig()
    config.language = language
    store.writeConfig(config)
    return true
  })

  // ===== drafts / auto-launch / focus =====

  // v1.2.0 #6: TTL options 1/2/3/7/30/365 days. After persisting, recompute
  // expiresAt for all existing drafts (notes domain, injected callback).
  registerIpc('set-draft-ttl-days', (_event, days: number) => {
    if (!VALID_DRAFT_TTL_DAYS.includes(Number(days))) return false
    const config = store.readConfig()
    config.draftTtlDays = Number(days)
    store.writeConfig(config)
    deps.recalcDraftExpiry(Number(days))
    return true
  })

  // Launch at login: persist the two flags, then register the OS login item
  // (os domain, injected). hidden=true passes --hidden so startup can hide.
  registerIpc('set-auto-launch', (_event, enabled: boolean, hidden: boolean) => {
    const config = store.readConfig()
    config.autoLaunch = enabled === true
    config.autoLaunchHidden = hidden === true
    store.writeConfig(config)
    deps.applyLoginItem(enabled === true, hidden === true)
    return true
  })

  registerIpc('set-blur-to-hide', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.blurToHide = enabled === true
    store.writeConfig(config)
    return true
  })

  // v1.4.0: native title bar switch (persisted; window rebuilt immediately).
  registerIpc('set-show-system-window', (event, enabled: boolean) => {
    const config = store.readConfig()
    config.showSystemWindow = enabled === true
    store.writeConfig(config)
    // v1.4.2: rebuild the window right away so the new button mode takes effect.
    deps.rebuildWindow(event, config)
    return true
  })

  // ===== editor appearance =====

  registerIpc('set-show-line-numbers', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.showLineNumbers = enabled === true
    store.writeConfig(config)
    return true
  })

  registerIpc('set-line-number-mode', (_event, mode: 'logical' | 'visual') => {
    const config = store.readConfig()
    config.lineNumberMode = mode === 'visual' ? 'visual' : 'logical'
    store.writeConfig(config)
    return true
  })

  // M1 item 4: Typora-style blank line (default off, D11 / 5.2).
  registerIpc('set-typora-blank-line', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.typoraBlankLine = enabled === true
    store.writeConfig(config)
    return true
  })

  registerIpc('set-editor-line-height', (_event, value: number) => {
    const config = store.readConfig()
    config.editorLineHeight =
      Number.isFinite(value) && value >= 1.2 && value <= 2.4 ? value : 1.7
    store.writeConfig(config)
    return true
  })

  registerIpc('set-editor-padding', (_event, value: number) => {
    const config = store.readConfig()
    config.editorPadding =
      Number.isFinite(value) && value >= 8 && value <= 48 ? value : 24
    store.writeConfig(config)
    return true
  })

  registerIpc('set-show-minimap', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.showMinimap = enabled === true
    store.writeConfig(config)
    return true
  })

  // ===== sequence suggestion =====

  // v1.1.0: VS Code style inline suggestion switch (default off).
  registerIpc('set-enable-sequence-suggestion', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.enableSequenceSuggestion = enabled === true
    store.writeConfig(config)
    return true
  })

  // v1.1.0: accept modes (plan B: Tab/Enter only).
  registerIpc('set-seq-accept-mode', (_event, mode: string, enabled: boolean) => {
    const config = store.readConfig()
    if (mode === 'tab') config.seqAcceptOnTab = enabled === true
    else if (mode === 'enter') config.seqAcceptOnEnter = enabled === true
    store.writeConfig(config)
    return true
  })

  // ===== links / navbar / debug / workspace =====

  // v1.2.0 P0-A: link click behavior (direct=open, ask=confirm).
  registerIpc('set-link-click-behavior', (_event, behavior: string) => {
    const config = store.readConfig()
    config.linkClickBehavior = behavior === 'ask' ? 'ask' : 'direct'
    store.writeConfig(config)
    return true
  })

  // Navbar button visibility. The settings button can never be hidden (guard
  // against locking the user out of the settings panel).
  registerIpc('set-navbar-button', (_event, key: string, enabled: boolean) => {
    if (key === 'settings') {
      return false
    }
    const config = store.readConfig()
    if (!config.navbarButtons) {
      config.navbarButtons = {
        pin: true, color: true, newBtn: true,
        copy: true, notes: true, settings: true,
        recentFiles: true, copyPath: false,
      }
    } else {
      // Backfill newer keys for legacy config files.
      if (config.navbarButtons.recentFiles === undefined) config.navbarButtons.recentFiles = true
      if (config.navbarButtons.copyPath === undefined) config.navbarButtons.copyPath = false
    }
    if (key in config.navbarButtons) {
      ;(config.navbarButtons as Record<string, boolean>)[key] = enabled === true
      store.writeConfig(config)
      return true
    }
    return false
  })

  // v1.1.0: debug panel visibility.
  registerIpc('set-show-debug-tab', (_event, enabled: boolean) => {
    const config = store.readConfig()
    config.showDebugTab = enabled === true
    store.writeConfig(config)
    return true
  })

  // Default workspace for new notes.
  registerIpc('set-default-workspace', (_event, workspaceId: string) => {
    const config = store.readConfig()
    config.defaultWorkspaceId = typeof workspaceId === 'string' ? workspaceId : ''
    store.writeConfig(config)
    return true
  })
}