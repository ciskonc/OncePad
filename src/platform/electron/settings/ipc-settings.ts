// ============================================================================
// platform/electron/settings/ipc-settings.ts -- settings-domain 统一 IPC 端点
// (design doc 3.2 / 3.4: settings IPC converge onto StorePort; M1 close).
//
// ★ M1 收尾（设置类通道合并）：合并前这里注册 28 个通道（get-config + 27 个
//   set-*），preload / types / 渲染层为每个通道各写一个方法。现在收敛为 2 个
//   统一通道：
//     settings:get            -> store.readConfig()（全量归一配置）
//     settings:set(key, value)-> 按 key 分发到 SETTINGS 执行器（单设置项写）
//   旧 27 个 set-* 通道名与对应 preload 方法全部移除；渲染层经统一端口
//   electronAPI.settings.get / settings.set 读写（类型派生自
//   core/config/settings-fields.ts 的统一模型）。
//
// 每个设置项的输入校验、范围回落、返回形状、副作用「先写盘后执行」的顺序都
// 从 737a506 的旧 handler 逐字搬入 APPLIERS 执行器表，用户可见行为零变化；
// 唯一的替换仍是存储读写走 configStore（StorePort + validateAppConfig 门禁）：
//   loadConfig()      -> store.readConfig()
//   saveConfig(config)-> store.writeConfig(config)
//
// 属于其他域的副作用（全局快捷键、窗口列表、窗口重建、登录项、草稿过期重算）
// 仍由 main.ts 以回调注入，本模块不 import 任何 Electron 运行时（可在纯
// node/vitest 下单测）。
//
// 未收敛到这里的 handler（其他域，留在 main.ts）：
//   window domain : hide-window / close-window / minimize-window /
//                   toggle-maximize-window / is-maximized / set-title-bar-overlay
//   os domain     : get-system-fonts / get-file-association-groups /
//                   set-file-association-group（注册表副作用）
// ============================================================================

import type { ConfigStore } from './config-store'
// ★ M1 收尾（统一配置模型）：复用 core 的单一 AppConfig；设置项键 / 值类型
//   派生自 core/config/settings-fields（单一真相源）。
import type { AppConfig } from '../../../core/config'
import type { SettingsKey } from '../../../core/config/settings-fields'
import { SHORTCUT_VALIDATOR, VALID_LANGUAGES, VALID_DRAFT_TTL_DAYS } from './config-normalize'

/** Minimal IPC event shape; the runtime value is Electron.IpcMainInvokeEvent. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SettingsHandler = (event: any, ...args: any[]) => unknown

export interface SettingsIpcDeps {
  /** Settings-domain store (StorePort + synchronous read/write). */
  store: ConfigStore
  /** ipcMain.handle equivalent; main.ts wires the real ipcMain here. */
  registerIpc: (channel: string, handler: SettingsHandler) => void
  /** settings:set('shortcut'): re-register the global toggle shortcut. */
  applyShortcut: (config: AppConfig) => void
  /** settings:set('alwaysOnTop'): apply to every open window. */
  applyAlwaysOnTop: (value: boolean) => void
  /** settings:set('showSystemWindow'): rebuild the sender window with the new config. */
  rebuildWindow: (event: any, config: AppConfig) => void
  /** settings:set('autoLaunch'): register/unregister the OS login item. */
  applyLoginItem: (enabled: boolean, hidden: boolean) => void
  /** settings:set('draftTtlDays'): recompute expiresAt for every existing draft. */
  recalcDraftExpiry: (days: number) => void
}

/** 执行器上下文：事件 + 存储 + 注入的副作用回调。 */
interface SettingContext {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  event: any
  store: ConfigStore
  deps: SettingsIpcDeps
}

// IPC 入参本质是 unknown，执行器内部按设置项语义收窄；统一用 any 承接以便
// 29 个异构执行器共享一张分发表（值类型的精确约束在 SettingsPort 泛型层）。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Applier = (ctx: SettingContext, value: any) => unknown

/**
 * 29 个设置项执行器表（M2-c 加 autoLoadHeavy）：校验 / 回落 / 返回形状 / 副作用顺序逐字搬自 737a506
 * 的旧 handler。副作用一律在 store.writeConfig 之后执行（先写盘、后副作用）。
 * 键集合 = SettingsKey（core/config/settings-fields 的单一真相源）。
 */
const APPLIERS: Record<SettingsKey, Applier> = {
  // ----- 快捷键（旧 set-shortcut）-----
  // v1.1.0: allow empty string (disable) or a valid shortcut syntax.
  shortcut: (ctx, value) => {
    const shortcut = value as string
    if (shortcut !== '' && !SHORTCUT_VALIDATOR.test(shortcut)) return false
    const config = ctx.store.readConfig()
    config.shortcut = shortcut
    ctx.store.writeConfig(config)
    ctx.deps.applyShortcut(config)
    return true
  },

  // ----- 本地快捷键（旧 set-local-shortcut）-----
  // v1.3.0 req 3: also supports 'recentFiles' history-panel shortcut.
  localShortcut: (ctx, value) => {
    const { name, shortcut } = value as { name: string; shortcut: string }
    if (name !== 'new' && name !== 'copy' && name !== 'recentFiles') return false
    // v1.1.0: allow empty string (disable) or a valid shortcut syntax.
    if (shortcut !== '' && !SHORTCUT_VALIDATOR.test(shortcut)) return false
    const config = ctx.store.readConfig()
    if (name === 'new') {
      config.newShortcut = shortcut
    } else if (name === 'copy') {
      config.copyShortcut = shortcut
    } else if (name === 'recentFiles') {
      config.recentFilesShortcut = shortcut
    }
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 窗口行为（旧 set-always-on-top）-----
  alwaysOnTop: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.alwaysOnTop = value === true
    ctx.store.writeConfig(config)
    // Apply to all windows (window domain, injected).
    ctx.deps.applyAlwaysOnTop(config.alwaysOnTop)
    return config.alwaysOnTop
  },

  // ----- 关窗行为（旧 set-close-last-window-behavior）-----
  closeLastWindowBehavior: (ctx, value) => {
    const behavior = value as string
    const valid: string[] = ['hide', 'confirm', 'quit']
    if (!valid.includes(behavior)) return false
    const config = ctx.store.readConfig()
    config.closeLastWindowBehavior = behavior as 'hide' | 'confirm' | 'quit'
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 缩进（旧 set-indent；无返回值）-----
  indent: (ctx, value) => {
    const { indentType, indentSize } = value as { indentType: string; indentSize: number }
    const config = ctx.store.readConfig()
    config.indentType = indentType === 'tab' ? 'tab' : 'space'
    config.indentSize = [2, 4, 6, 8].includes(indentSize) ? indentSize : 2
    ctx.store.writeConfig(config)
  },

  // ----- 字体（旧 set-font-en / set-font-cn；v1.2.0 #5: reject empty names）-----
  fontEn: (ctx, value) => {
    const fontEn = value as string
    if (typeof fontEn !== 'string' || !fontEn) return false
    const config = ctx.store.readConfig()
    config.fontEn = fontEn
    ctx.store.writeConfig(config)
    return true
  },
  fontCn: (ctx, value) => {
    const fontCn = value as string
    if (typeof fontCn !== 'string' || !fontCn) return false
    const config = ctx.store.readConfig()
    config.fontCn = fontCn
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 字号（旧 set-font-size）-----
  fontSize: (ctx, value) => {
    const size = Number(value)
    if (!Number.isFinite(size) || size < 12 || size > 24) return false
    const config = ctx.store.readConfig()
    config.fontSize = size
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 字体拆分（旧 set-font-split）-----
  fontSplit: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.fontSplit = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- UI 缩放（旧 set-ui-scale）-----
  uiScale: (ctx, value) => {
    const scale = Number(value)
    if (!Number.isFinite(scale) || scale < 80 || scale > 200) return false
    const config = ctx.store.readConfig()
    config.uiScale = scale
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 语言（旧 set-language）-----
  language: (ctx, value) => {
    const language = value as string
    if (typeof language !== 'string' || !(VALID_LANGUAGES as readonly string[]).includes(language))
      return false
    const config = ctx.store.readConfig()
    config.language = language
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 草稿 TTL（旧 set-draft-ttl-days）-----
  // v1.2.0 #6: TTL options 1/2/3/7/30/365 days. After persisting, recompute
  // expiresAt for all existing drafts (notes domain, injected callback).
  draftTtlDays: (ctx, value) => {
    const days = Number(value)
    if (!VALID_DRAFT_TTL_DAYS.includes(days)) return false
    const config = ctx.store.readConfig()
    config.draftTtlDays = days
    ctx.store.writeConfig(config)
    ctx.deps.recalcDraftExpiry(days)
    return true
  },

  // ----- 开机自启（旧 set-auto-launch）-----
  // Launch at login: persist the two flags, then register the OS login item
  // (os domain, injected). hidden=true passes --hidden so startup can hide.
  autoLaunch: (ctx, value) => {
    const { enabled, hidden } = value as { enabled: boolean; hidden: boolean }
    const config = ctx.store.readConfig()
    config.autoLaunch = enabled === true
    config.autoLaunchHidden = hidden === true
    ctx.store.writeConfig(config)
    ctx.deps.applyLoginItem(enabled === true, hidden === true)
    return true
  },

  // ----- 失焦隐藏（旧 set-blur-to-hide）-----
  blurToHide: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.blurToHide = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- Copy-on-hide (ported from upstream v1.3.2) -----
  // Default ON; only an explicit false disables (see shouldCopyOnHide in
  // config-normalize). Normalized via `value === true`, the same shape as the
  // other boolean toggles; no side effects beyond the write (the hide path in
  // main.ts reads the flag at hide time, so nothing has to be pushed here).
  // ★ Batch 4 路 F1（M2 遗留 §四.6 口径差，仅注释 + 测试锁定，不改行为）：
  //   写盘端严格 `=== true`（任何非 true 入参归一 false 落盘）与读盘端容错
  //   `!== false`（config-normalize：缺键 / undefined / 坏值一律视为开启）是
  //   **有意组合**——渲染层只会显式传布尔；「缺键 = 默认开」由读盘端兜底
  //   （旧 config / 缺省分支不落该键）。settings-ipc.test.ts（写盘严格）与
  //   config-normalize.test.ts（读盘容错）各有一条测试锁定两侧口径。
  //   autoLoadHeavy 与其余 `=== true` 布尔执行器同型。
  copyOnHide: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.copyOnHide = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- Auto-load heavy content (M2-c, design §7.3) -----
  // Default ON; only an explicit false disables. The renderer reads the flag
  // with the inline `config.autoLoadHeavy !== false` in App.tsx (M2 修复 C4:
  // the zero-consumption shouldAutoLoadHeavy helper was removed to keep a
  // single decision site). Normalized via `value === true`, the same shape as
  // the other boolean toggles; no side effects beyond the write (the renderer
  // hook reads the flag through settings:get, so nothing has to be pushed here).
  autoLoadHeavy: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.autoLoadHeavy = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 系统标题栏（旧 set-show-system-window）-----
  // v1.4.0: native title bar switch (persisted; window rebuilt immediately).
  showSystemWindow: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.showSystemWindow = value === true
    ctx.store.writeConfig(config)
    // v1.4.2: rebuild the window right away so the new button mode takes effect.
    ctx.deps.rebuildWindow(ctx.event, config)
    return true
  },

  // ----- 行号（旧 set-show-line-numbers / set-line-number-mode）-----
  showLineNumbers: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.showLineNumbers = value === true
    ctx.store.writeConfig(config)
    return true
  },
  lineNumberMode: (ctx, value) => {
    const mode = value as string
    const config = ctx.store.readConfig()
    config.lineNumberMode = mode === 'visual' ? 'visual' : 'logical'
    ctx.store.writeConfig(config)
    return true
  },

  // ----- Typora 空行（旧 set-typora-blank-line；M1 item 4, D11 / 5.2）-----
  typoraBlankLine: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.typoraBlankLine = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 编辑器行高 / 内边距（旧 set-editor-line-height / set-editor-padding）-----
  editorLineHeight: (ctx, value) => {
    const v = value as number
    const config = ctx.store.readConfig()
    config.editorLineHeight =
      Number.isFinite(v) && v >= 1.2 && v <= 2.4 ? v : 1.7
    ctx.store.writeConfig(config)
    return true
  },
  editorPadding: (ctx, value) => {
    const v = value as number
    const config = ctx.store.readConfig()
    config.editorPadding =
      Number.isFinite(v) && v >= 8 && v <= 48 ? v : 24
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 缩略图（旧 set-show-minimap）-----
  showMinimap: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.showMinimap = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 序号补全（旧 set-enable-sequence-suggestion / set-seq-accept-mode）-----
  // v1.1.0: VS Code style inline suggestion switch (default off).
  enableSequenceSuggestion: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.enableSequenceSuggestion = value === true
    ctx.store.writeConfig(config)
    return true
  },
  // v1.1.0: accept modes (plan B: Tab/Enter only).
  seqAcceptMode: (ctx, value) => {
    const { mode, enabled } = value as { mode: string; enabled: boolean }
    const config = ctx.store.readConfig()
    if (mode === 'tab') config.seqAcceptOnTab = enabled === true
    else if (mode === 'enter') config.seqAcceptOnEnter = enabled === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 链接点击（旧 set-link-click-behavior；v1.2.0 P0-A）-----
  linkClickBehavior: (ctx, value) => {
    const behavior = value as string
    const config = ctx.store.readConfig()
    config.linkClickBehavior = behavior === 'ask' ? 'ask' : 'direct'
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 导航栏按钮（旧 set-navbar-button）-----
  // The settings button can never be hidden (guard against locking the user
  // out of the settings panel).
  navbarButton: (ctx, value) => {
    const { key, enabled } = value as { key: string; enabled: boolean }
    if (key === 'settings') {
      return false
    }
    const config = ctx.store.readConfig()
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
      ctx.store.writeConfig(config)
      return true
    }
    return false
  },

  // ----- 调试面板（旧 set-show-debug-tab；v1.1.0）-----
  showDebugTab: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.showDebugTab = value === true
    ctx.store.writeConfig(config)
    return true
  },

  // ----- 默认工作区（旧 set-default-workspace）-----
  defaultWorkspaceId: (ctx, value) => {
    const config = ctx.store.readConfig()
    config.defaultWorkspaceId = typeof value === 'string' ? value : ''
    ctx.store.writeConfig(config)
    return true
  },
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
  const { store, registerIpc } = deps

  // ===== 统一读取：全量归一配置（取代旧 get-config；启动时单次批量读取）=====
  registerIpc('settings:get', () => {
    return store.readConfig()
  })

  // ===== 统一写入：按设置项 key 分发（取代旧 27 个 set-* 通道）=====
  // 未知设置项：拒绝并返回 false，不写盘、不触发任何副作用。
  registerIpc('settings:set', (event, key: string, value: unknown) => {
    const applier = (APPLIERS as Record<string, Applier | undefined>)[key]
    if (!applier) return false
    return applier({ event, store, deps }, value)
  })
}