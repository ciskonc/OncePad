// ============================================================================
// platform/electron/settings/config-normalize.ts -- settings domain: config
// model + per-field normalization (design doc 3.4: settings IPC converge into
// StorePort; main-process side split by domain under platform/electron).
//
// The persisted config shape is the SINGLE shared model AppConfig
// (src/core/config, re-exported from src/core/model) -- the former local
// SettingsConfig interface was removed in the M1 close hardening round
// (review issue 3: two definitions had drifted on navbarButtons optionality).
// This module turns a raw config.json object (possibly legacy / partially
// missing / corrupted) into a fully normalized AppConfig. The normalization
// rules are MOVED VERBATIM from electron/main.ts loadConfig() (M1 close,
// StorePort convergence) so that user-visible behavior is byte-identical:
// same defaults, same ranges, same legacy migration (Control+J -> Alt+Q),
// same font-name quote stripping. The hardening round adds TYPE gates only
// (a wrong-typed value falls back to its default, never passes through), so
// normalizeConfig output always passes the core schema gate.
//
// Pure module: no node:*, no electron, no fs (the core/config import is
// type-only). IO lives in config-store.ts. This keeps the normalization
// unit-testable and keeps core/ untouched.
// ============================================================================

import type { AppConfig } from '../../../core/config'

// ----- default constants (verbatim from main.ts) -----

const DEFAULT_MOD = 'Control'
// v1.1.0: default toggle shortcut Alt+Q (one-hand reachable); new/copy default
// to empty string (user configures on demand).
export const DEFAULT_SHORTCUT = 'Alt+Q'
export const DEFAULT_NEW_SHORTCUT = ''
export const DEFAULT_COPY_SHORTCUT = ''
// v1.3.0 req 3: history panel shortcut (default Ctrl+Shift+O, user editable).
export const DEFAULT_RECENT_FILES_SHORTCUT = 'Control+Shift+O'

// Accepted global-shortcut syntax: one or more modifiers + a single key.
export const SHORTCUT_VALIDATOR =
  /^(Command|Control|Alt|Shift|Meta|Super)(\+(Command|Control|Alt|Shift|Meta|Super))*\+[A-Za-z0-9]$/

// v1.2.0 #6: valid draft TTL options (days). Default 3.
export const VALID_DRAFT_TTL_DAYS: readonly number[] = [1, 2, 3, 7, 30, 365]

// ★ M1 收尾：草稿 TTL 默认天数的单一真相源 —— normalizeConfig / defaultConfig /
//   history 迁移回退共用此常量（取代散落各处的魔法数字 3）。
export const DEFAULT_DRAFT_TTL_DAYS = 3

// v1.2.0 P0-A: supported UI languages.
export const VALID_LANGUAGES: readonly string[] = [
  'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru', 'it',
]

// ----- persisted config model -----
//
// ★ M1 收尾（统一配置模型）：持久化配置的形状 = 单一共享模型 AppConfig
//   （src/core/config/index.ts 再导出自 src/core/model）。本文件曾有一份
//   SettingsConfig 副本，与 AppConfig 在 navbarButtons.recentFiles / copyPath
//   的可选性上漂移（审查问题 3），已删除并统一复用 AppConfig。
//   AppConfig 里这两个键为可选，用以表达历史形态：「磁盘为空走缺省分支」
//   持久化的 navbarButtons 只有 6 键、旧版 config.json 也可能缺键
//   （config-store.test.ts 锁定）；normalizeConfig 输出时仍回填全部 8 键。
//   磁盘行为零变化：字段集、默认值、持久化键、2 空格缩进 JSON 均不变。

// ----- helpers (verbatim from main.ts) -----

// v1.2.0 #5: font-name quote normalization (mirrors src/lib/format.ts).
// Strips matched leading/trailing quote pairs (ASCII double/single, curly
// double/single) so CSS never receives double-quoted family names.
export function normalizeFontName(fontName: string): string {
  if (typeof fontName !== 'string') return ''
  let s = fontName.trim()
  while (s.length >= 2) {
    const first = s[0]
    const last = s[s.length - 1]
    const isQuoted =
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '\u201C' && last === '\u201D') ||
      (first === '\u2018' && last === '\u2019')
    if (!isQuoted) break
    s = s.slice(1, -1).trim()
  }
  return s
}

// ----- normalization -----

/**
 * Normalize a raw config.json object into a complete AppConfig.
 * This is the body of the old loadConfig() "file exists" branch, moved
 * verbatim: every field keeps its exact legacy tolerance (range checks,
 * enum membership, the Control+J -> Alt+Q shortcut migration, font-quote
 * stripping, navbar backfill). `saved` is the JSON.parse result and may be
 * any shape; corrupt/missing fields fall back to defaults exactly as before.
 *
 * ★ M1 收尾加固（审查问题 1）：wrong-typed values now fall back to defaults
 * instead of passing through -- notably the top-level `shortcut` (legacy
 * `saved.shortcut || DEFAULT` leaked 42 / true / {} onto the write path,
 * where the schema gate then rejected EVERY subsequent settings write) and
 * windowBounds x/y. Output always satisfies the core schema gate.
 */
export function normalizeConfig(saved: any): AppConfig {
  // v1.1.0 migration: old default Control+J -> new default Alt+Q.
  // ★ 加固：非字符串一律回落默认（类型闸）；字符串口径不变（迁移 + 空串回落）。
  const migratedShortcut =
    typeof saved.shortcut === 'string'
      ? saved.shortcut === `${DEFAULT_MOD}+J`
        ? DEFAULT_SHORTCUT
        : saved.shortcut || DEFAULT_SHORTCUT
      : DEFAULT_SHORTCUT
  return {
    shortcut: migratedShortcut,
    newShortcut:
      typeof saved.newShortcut === 'string' && saved.newShortcut === ''
        ? '' // empty allowed (v1.1.0 new/copy default to empty)
        : typeof saved.newShortcut === 'string' && SHORTCUT_VALIDATOR.test(saved.newShortcut)
          ? saved.newShortcut
          : DEFAULT_NEW_SHORTCUT,
    copyShortcut:
      typeof saved.copyShortcut === 'string' && saved.copyShortcut === ''
        ? '' // empty allowed (v1.1.0 new/copy default to empty)
        : typeof saved.copyShortcut === 'string' && SHORTCUT_VALIDATOR.test(saved.copyShortcut)
          ? saved.copyShortcut
          : DEFAULT_COPY_SHORTCUT,
    recentFilesShortcut:
      // Ported from upstream v1.3.2 fix: empty string is allowed (user
      // explicitly cleared = disabled), aligned with newShortcut / copyShortcut.
      // Before this, a cleared '' failed SHORTCUT_VALIDATOR and fell back to the
      // default, so the settings panel showed Control+Shift+O again after restart.
      typeof saved.recentFilesShortcut === 'string' && saved.recentFilesShortcut === ''
        ? '' // empty allowed (explicit clear = disable)
        : typeof saved.recentFilesShortcut === 'string' && SHORTCUT_VALIDATOR.test(saved.recentFilesShortcut)
          ? saved.recentFilesShortcut
          : DEFAULT_RECENT_FILES_SHORTCUT,
    alwaysOnTop: saved.alwaysOnTop === true,
    indentType: saved.indentType === 'tab' ? 'tab' : 'space',
    indentSize: [2, 4, 6, 8].includes(Number(saved.indentSize)) ? Number(saved.indentSize) : 2,
    // v1.2.0 #5: strip residual quotes from legacy font names
    fontEn: normalizeFontName(typeof saved.fontEn === 'string' && saved.fontEn ? saved.fontEn : 'SF Mono'),
    fontCn: normalizeFontName(
      typeof saved.fontCn === 'string' && saved.fontCn ? saved.fontCn : 'Microsoft YaHei',
    ),
    fontSize:
      Number.isFinite(Number(saved.fontSize)) && Number(saved.fontSize) >= 12 && Number(saved.fontSize) <= 24
        ? Number(saved.fontSize)
        : 14,
    fontSplit: saved.fontSplit === true,
    uiScale:
      Number.isFinite(Number(saved.uiScale)) && Number(saved.uiScale) >= 80 && Number(saved.uiScale) <= 200
        ? Number(saved.uiScale)
        : 100,
    language:
      typeof saved.language === 'string' && (VALID_LANGUAGES as readonly string[]).includes(saved.language)
        ? saved.language
        : 'zh-CN',
    // ★ 加固：x/y 也过有限数值闸（加固前透传 'abc' / null 等坏坐标，
    //   过不了补全后的 schema 闸）。坐标允许为负（多显示器 / 负偏移）。
    windowBounds:
      saved.windowBounds &&
      typeof saved.windowBounds === 'object' &&
      Number.isFinite(saved.windowBounds.x) &&
      Number.isFinite(saved.windowBounds.y) &&
      Number.isFinite(saved.windowBounds.width) &&
      saved.windowBounds.width >= 300 &&
      Number.isFinite(saved.windowBounds.height) &&
      saved.windowBounds.height >= 200
        ? { x: saved.windowBounds.x, y: saved.windowBounds.y, width: saved.windowBounds.width, height: saved.windowBounds.height }
        : undefined,
    closeLastWindowBehavior: ['hide', 'confirm', 'quit'].includes(saved.closeLastWindowBehavior)
      ? saved.closeLastWindowBehavior
      : 'hide',
    draftTtlDays: VALID_DRAFT_TTL_DAYS.includes(Number(saved.draftTtlDays)) ? Number(saved.draftTtlDays) : DEFAULT_DRAFT_TTL_DAYS,
    autoLaunch: saved.autoLaunch === true,
    autoLaunchHidden: saved.autoLaunchHidden === true,
    // v1.4.0: system title bar (default off = built-in WinUI 3 title bar)
    showSystemWindow: saved.showSystemWindow === true,
    // Must load blurToHide explicitly, otherwise newWin.on('blur') always sees undefined
    blurToHide: saved.blurToHide === true,
    // Ported from upstream v1.3.2: copy-on-hide switch (default ON, only an
    // explicit false disables). Lenient `!== false` so a missing key (legacy
    // config / default branch) keeps the feature enabled. See shouldCopyOnHide.
    copyOnHide: saved.copyOnHide !== false,
    // ★ M2-c（设计书 §7.3）：自动加载重内容开关（默认开，仅显式 false 关）。
    //   宽口径 `!== false`：缺键（旧 config / 缺省分支）保持开启。见 shouldAutoLoadHeavy。
    autoLoadHeavy: saved.autoLoadHeavy !== false,
    // Must load defaultWorkspaceId explicitly, otherwise new notes ignore it
    defaultWorkspaceId: typeof saved.defaultWorkspaceId === 'string' ? saved.defaultWorkspaceId : '',
    // Line numbers (default off)
    showLineNumbers: saved.showLineNumbers === true,
    // Line-number mode (default logical)
    lineNumberMode: saved.lineNumberMode === 'visual' ? 'visual' : 'logical',
    // M1 item 4: Typora-style blank line (default off, D11)
    typoraBlankLine: saved.typoraBlankLine === true,
    // Editor line height: default 1.7, range 1.2-2.4
    editorLineHeight:
      Number.isFinite(Number(saved.editorLineHeight)) &&
      Number(saved.editorLineHeight) >= 1.2 &&
      Number(saved.editorLineHeight) <= 2.4
        ? Number(saved.editorLineHeight)
        : 1.7,
    // Editor padding: default 24, range 8-48
    editorPadding:
      Number.isFinite(Number(saved.editorPadding)) &&
      Number(saved.editorPadding) >= 8 &&
      Number(saved.editorPadding) <= 48
        ? Number(saved.editorPadding)
        : 24,
    // Minimap (default off)
    showMinimap: saved.showMinimap === true,
    // Navbar buttons (legacy configs may miss keys; missing defaults to visible
    // except copyPath which defaults hidden)
    navbarButtons: {
      pin: saved.navbarButtons?.pin !== false,
      color: saved.navbarButtons?.color !== false,
      newBtn: saved.navbarButtons?.newBtn !== false,
      copy: saved.navbarButtons?.copy !== false,
      notes: saved.navbarButtons?.notes !== false,
      settings: saved.navbarButtons?.settings !== false,
      // v1.3.0 req 3: recent-files button (default visible)
      recentFiles: saved.navbarButtons?.recentFiles !== false,
      // v1.3.0 follow-up 3: copy-file-path button (default hidden)
      copyPath: saved.navbarButtons?.copyPath === true,
    },
    // v1.1.0: debug panel (default false)
    showDebugTab: saved.showDebugTab === true,
    // v1.1.0: sequence suggestion (default false, opt-in)
    enableSequenceSuggestion: saved.enableSequenceSuggestion === true,
    // v1.1.0: sequence accept modes (plan B: Tab/Enter only)
    seqAcceptOnTab: saved.seqAcceptOnTab !== false,
    seqAcceptOnEnter: saved.seqAcceptOnEnter === true,
    // v1.2.0 P0-A: link click (default direct)
    linkClickBehavior: saved.linkClickBehavior === 'ask' ? 'ask' : 'direct',
    // v1.2.0 P0-B: enabled file-association group ids (registry side effects live in OsPort)
    fileAssociationGroups: Array.isArray(saved.fileAssociationGroups)
      ? saved.fileAssociationGroups.filter((g: unknown) => typeof g === 'string')
      : [],
  }
}

/**
 * Pure decision function for the main-process hide path (ported from upstream
 * v1.3.2): should the editor text be copied to the clipboard when the window is
 * hidden? Enabled by default; disabled ONLY by an explicit `false`. Extracted so
 * the hide path in electron/main.ts has a single unit-testable predicate with no
 * Electron dependency (the main process just calls this).
 *
 * Tolerates undefined / null config and a missing copyOnHide key (the default
 * branch of defaultConfig() does not persist the key) -- both mean "on".
 */
export function shouldCopyOnHide(config: Pick<AppConfig, 'copyOnHide'> | undefined | null): boolean {
  return config?.copyOnHide !== false
}

/**
 * Pure decision function for the renderer-side lazy-load wiring (design §7.3,
 * M2-c): should heavy content (images / diagrams / math) be auto-loaded when a
 * document is detected to contain it? Enabled by default; disabled ONLY by an
 * explicit `false`. Same lenient semantics as shouldCopyOnHide -- tolerates
 * undefined / null config and a missing autoLoadHeavy key (the default branch
 * of defaultConfig() does not persist the key) -- both mean "on".
 */
export function shouldAutoLoadHeavy(config: Pick<AppConfig, 'autoLoadHeavy'> | undefined | null): boolean {
  return config?.autoLoadHeavy !== false
}

/**
 * Full default config used when config.json is missing or unparseable.
 * Verbatim from the old loadConfig() fallback branch. Note: the historical
 * fallback persists only the original six navbarButtons keys -- kept as-is so
 * the on-disk shape is unchanged for fresh installs.
 */
export function defaultConfig(): AppConfig {
  return {
    shortcut: DEFAULT_SHORTCUT,
    newShortcut: DEFAULT_NEW_SHORTCUT,
    copyShortcut: DEFAULT_COPY_SHORTCUT,
    alwaysOnTop: false,
    indentType: 'space',
    indentSize: 2,
    fontEn: 'SF Mono',
    fontCn: 'Microsoft YaHei',
    fontSize: 14,
    fontSplit: false,
    uiScale: 100,
    language: 'zh-CN',
    closeLastWindowBehavior: 'hide',
    draftTtlDays: DEFAULT_DRAFT_TTL_DAYS,
    autoLaunch: false,
    autoLaunchHidden: false,
    // v1.4.0: default to built-in WinUI 3 style title bar
    showSystemWindow: false,
    // Default off (user opts in)
    blurToHide: false,
    // Empty string = default workspace
    defaultWorkspaceId: '',
    // Line numbers off by default
    showLineNumbers: false,
    // Logical line numbers by default
    lineNumberMode: 'logical',
    // M1 item 4: Typora-style blank line off by default (D11 / v1 habit)
    typoraBlankLine: false,
    // Default line height 1.7
    editorLineHeight: 1.7,
    // Default padding 24px
    editorPadding: 24,
    // Minimap off by default
    showMinimap: false,
    // All navbar buttons visible by default
    navbarButtons: {
      pin: true,
      color: true,
      newBtn: true,
      copy: true,
      notes: true,
      settings: true,
    },
    // v1.2.0 P0-A: open links in the system browser by default
    linkClickBehavior: 'direct',
    // v1.2.0 P0-B: no file-association groups enabled by default
    fileAssociationGroups: [],
  }
}