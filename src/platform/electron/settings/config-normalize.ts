// ============================================================================
// platform/electron/settings/config-normalize.ts -- settings domain: config
// model + per-field normalization (design doc 3.4: settings IPC converge into
// StorePort; main-process side split by domain under platform/electron).
//
// Single source of truth for the persisted config shape and for turning a raw
// config.json object (possibly legacy / partially missing / corrupted) into a
// fully normalized SettingsConfig. The normalization rules are MOVED VERBATIM
// from electron/main.ts loadConfig() (M1 close, StorePort convergence) so that
// user-visible behavior is byte-identical: same defaults, same ranges, same
// legacy migration (Control+J -> Alt+Q), same font-name quote stripping.
//
// Pure module: no node:*, no electron, no fs. IO lives in config-store.ts.
// This keeps the normalization unit-testable and keeps core/ untouched.
// ============================================================================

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

// v1.2.0 P0-A: supported UI languages.
export const VALID_LANGUAGES: readonly string[] = [
  'zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru', 'it',
]

// ----- persisted config model -----

/**
 * Persisted application config (config.json). Field set is identical to the
 * pre-convergence `Config` interface in electron/main.ts; `navbarButtons`
 * marks recentFiles/copyPath optional because the no-file default branch
 * historically persists only the original six keys (legacy config files may
 * lack them too). Marking them optional here is a TYPE-level accommodation
 * only -- it does not change what is read or written on disk.
 */
export interface SettingsConfig {
  shortcut: string
  newShortcut: string
  copyShortcut: string
  // v1.3.0 req 3: history open-file panel shortcut (default Control+Shift+O)
  recentFilesShortcut?: string
  alwaysOnTop: boolean
  indentType: 'space' | 'tab'
  indentSize: number
  fontEn: string
  fontCn: string
  fontSize: number
  fontSplit: boolean
  uiScale: number
  language: string
  // Window size/position memory (persisted on user resize, restored next launch)
  windowBounds?: { x: number; y: number; width: number; height: number }
  // Last-window-close behavior: hide=to tray (default), confirm=ask, quit=exit
  closeLastWindowBehavior?: 'hide' | 'confirm' | 'quit'
  // Draft auto-cleanup age in days: 1/2/3/7/30/365, default 3
  draftTtlDays?: number
  // Launch at login (default off)
  autoLaunch?: boolean
  // Start hidden after auto-launch (only meaningful when autoLaunch=true)
  autoLaunchHidden?: boolean
  // v1.4.0: native system title bar (takes effect after restart); false=WinUI3 style
  showSystemWindow?: boolean
  // Hide to tray when window loses focus (default off)
  blurToHide?: boolean
  // Default workspace id for new notes (''=default workspace)
  defaultWorkspaceId?: string
  // Show line numbers at the left of the editor (default off)
  showLineNumbers?: boolean
  // logical=line numbers per newline, visual=per wrapped visual line
  lineNumberMode?: 'logical' | 'visual'
  // M1 item 4: Typora-style blank line on Enter (default false, D11 / 5.2)
  typoraBlankLine?: boolean
  // Editor line height: default 1.7, range 1.2-2.4
  editorLineHeight?: number
  // Editor padding in px: default 24, range 8-48
  editorPadding?: number
  // Minimap on the right of the editor (default off)
  showMinimap?: boolean
  // Navbar button visibility; all buttons visible by default
  navbarButtons?: {
    pin: boolean
    color: boolean
    newBtn: boolean
    copy: boolean
    notes: boolean
    settings: boolean
    // v1.3.0 req 3: recent-files button (default visible)
    recentFiles?: boolean
    // v1.3.0 follow-up 3: copy-file-path button (default hidden)
    copyPath?: boolean
  }
  // v1.1.0: debug panel visibility (default false)
  showDebugTab?: boolean
  // v1.1.0: sequence suggestion switch (VS Code style, default false)
  enableSequenceSuggestion?: boolean
  // v1.1.0: sequence accept modes (plan B: Tab/Enter only)
  seqAcceptOnTab?: boolean
  seqAcceptOnEnter?: boolean
  // v1.2.0 P0-A: link click behavior (direct=open in system browser, ask=confirm)
  linkClickBehavior?: 'direct' | 'ask'
  // v1.2.0 P0-B: enabled file-association group ids (registered to registry)
  fileAssociationGroups?: string[]
}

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
 * Normalize a raw config.json object into a complete SettingsConfig.
 * This is the body of the old loadConfig() "file exists" branch, moved
 * verbatim: every field keeps its exact legacy tolerance (range checks,
 * enum membership, the Control+J -> Alt+Q shortcut migration, font-quote
 * stripping, navbar backfill). `saved` is the JSON.parse result and may be
 * any shape; corrupt/missing fields fall back to defaults exactly as before.
 */
export function normalizeConfig(saved: any): SettingsConfig {
  // v1.1.0 migration: old default Control+J -> new default Alt+Q
  const migratedShortcut =
    saved.shortcut === `${DEFAULT_MOD}+J` ? DEFAULT_SHORTCUT : saved.shortcut || DEFAULT_SHORTCUT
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
      typeof saved.recentFilesShortcut === 'string' && SHORTCUT_VALIDATOR.test(saved.recentFilesShortcut)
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
    windowBounds:
      saved.windowBounds &&
      typeof saved.windowBounds === 'object' &&
      Number.isFinite(saved.windowBounds.width) &&
      saved.windowBounds.width >= 300 &&
      Number.isFinite(saved.windowBounds.height) &&
      saved.windowBounds.height >= 200
        ? { x: saved.windowBounds.x, y: saved.windowBounds.y, width: saved.windowBounds.width, height: saved.windowBounds.height }
        : undefined,
    closeLastWindowBehavior: ['hide', 'confirm', 'quit'].includes(saved.closeLastWindowBehavior)
      ? saved.closeLastWindowBehavior
      : 'hide',
    draftTtlDays: VALID_DRAFT_TTL_DAYS.includes(Number(saved.draftTtlDays)) ? Number(saved.draftTtlDays) : 3,
    autoLaunch: saved.autoLaunch === true,
    autoLaunchHidden: saved.autoLaunchHidden === true,
    // v1.4.0: system title bar (default off = built-in WinUI 3 title bar)
    showSystemWindow: saved.showSystemWindow === true,
    // Must load blurToHide explicitly, otherwise newWin.on('blur') always sees undefined
    blurToHide: saved.blurToHide === true,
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
 * Full default config used when config.json is missing or unparseable.
 * Verbatim from the old loadConfig() fallback branch. Note: the historical
 * fallback persists only the original six navbarButtons keys -- kept as-is so
 * the on-disk shape is unchanged for fresh installs.
 */
export function defaultConfig(): SettingsConfig {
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
    draftTtlDays: 3,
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