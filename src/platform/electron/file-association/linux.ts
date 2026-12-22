// ============================================================================
// linux.ts -- Linux MIME file association (M7 / D-M7-12 / D-M7-12c).
//
// Two artifacts, both written atomically:
//   1. ~/.local/share/applications/OncePad.desktop
//      Exec takes process.env.APPIMAGE ?? execPath (AppImage mounts to a
//      throwaway path, so execPath is useless there), quoted and escaped per
//      the Desktop Entry Specification, ending in the %F field code.
//   2. ~/.config/mimeapps.list  [Default Applications]
//      Values are SEMICOLON LISTEN (priority order): enabling prepends
//      OncePad.desktop while keeping every other entry and its order;
//      disabling removes ONLY the OncePad.desktop entry and drops the key
//      once the list is empty. Other sections and comment lines are kept
//      byte-for-byte. The previous content is kept as mimeapps.list.bak.
//
// Packed .desktop parity: the packaged app registers five static default
// MIME types via the installer (package.json build.linux.mimeTypes, the
// Windows fileAssociations). The AppImage has no installer, so the
// runtime-written .desktop re-applies them (STATIC_DEFAULT_MIME_TYPES
// first, then the enabled groups' types) and enabling ANY group also
// writes them into [Default Applications] -- .md / .txt / .json then open
// with OncePad by default, matching the README promise. "Clear file
// associations" removes those five entries again (user-kept order kept).
//
// Clearing order: mimeapps.list keys first, then the .desktop file. All log
// lines carry enum reasons only (no user paths). fs/homedir/env/execPath are
// injected; tests drive the real fs against a temporary HOME.
// ============================================================================

import type { FileAssociationGroupDef } from './types'
import { linuxMimesForExts, LINUX_MIME_BY_EXT } from './types'

export type LinuxFs = typeof import('node:fs')

export interface LinuxAssocDeps {
  fs: LinuxFs
  homedir: () => string
  env: { APPIMAGE?: string }
  execPath: string
  /** update-desktop-database & co; rejects when the tool is unavailable. */
  runTool: (cmd: string, args: string[]) => Promise<void>
  /** Whitelist logger (enum reasons only). */
  log: (line: string) => void
  /**
   * B-P2-2: packed tray icon source (process.resourcesPath/tray-icon.png).
   * Missing (e.g. dev mode) -> skip the hicolor copy, keep Icon=oncepad.
   */
  iconSourcePath?: string
}

export const DESKTOP_FILE_NAME = 'OncePad.desktop'
export const APP_DESKTOP_ID = DESKTOP_FILE_NAME
/**
 * Static default MIME types of the PACKED .desktop (package.json
 * build.linux.mimeTypes <- build.fileAssociations). Must stay in sync with
 * package.json; a drift-guard test asserts set equality.
 */
export const STATIC_DEFAULT_MIME_TYPES = [
  'text/markdown',
  'text/x-markdown',
  'text/plain',
  'application/json',
  'application/yaml',
] as const
/** B-P2-2: hicolor icon name -- app-owned name, safe to remove on clear. */
const HICOLOR_ICON_NAME = 'oncepad.png'

/** Association error carrying a stable enum code (no free text at IPC). */
export class AssociationError extends Error {
  code: string
  constructor (code: string) {
    super(code)
    this.code = code
  }
}

/** MIME shape guard: type/subtree, no whitespace, no newlines. */
function assertValidMime (mime: string): void {
  if (!/^[A-Za-z0-9]+\/[A-Za-z0-9.+-]+$/.test(mime)) {
    throw new AssociationError('E_INVALID_MIME')
  }
}

export function desktopFilePath (deps: LinuxAssocDeps): string {
  return joinUnder(deps, ['.local', 'share', 'applications', DESKTOP_FILE_NAME])
}

// node:fs has no path helpers; build paths from the injected homedir.
function joinUnder (deps: LinuxAssocDeps, parts: string[]): string {
  // POSIX path join by hand keeps the module free of a path dependency.
  return `${deps.homedir().replace(/\/+$/, '')}/${parts.join('/')}`
}

export function mimeAppsPath (deps: LinuxAssocDeps): string {
  return joinUnder(deps, ['.config', 'mimeapps.list'])
}

/** B-P2-2: ~/.local/share/icons/hicolor/32x32/apps/oncepad.png */
export function hicolorIconPath (deps: LinuxAssocDeps): string {
  return joinUnder(deps, ['.local', 'share', 'icons', 'hicolor', '32x32', 'apps', HICOLOR_ICON_NAME])
}

/** Exec value: APPIMAGE ?? execPath, quoted + escaped, ending in %F. */
export function buildExecValue (deps: LinuxAssocDeps): string {
  const target = deps.env.APPIMAGE || deps.execPath
  // Desktop Entry quoted-string escaping: backslash and double quote; a bare
  // % must be doubled so it is not read as a field code.
  const escaped = target.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  return `"${escaped}" %F`
}

function tmpName (target: string): string {
  // B-P2-2②: random suffix so two processes never share one tmp name.
  return `${target}.${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}.tmp`
}

/** Atomic write: same-directory tmp file (exclusive), then rename over the target. */
async function atomicWrite (deps: LinuxAssocDeps, target: string, content: string): Promise<void> {
  // B-P2-2②: flag 'wx' fails on an existing tmp name -> retry once fresh.
  for (let attempt = 0; attempt < 2; attempt++) {
    const tmp = tmpName(target)
    try {
      await deps.fs.promises.writeFile(tmp, content, { encoding: 'utf-8', flag: 'wx' })
    } catch (e) {
      if (attempt === 0 && (e as { code?: string }).code === 'EEXIST') continue
      throw e
    }
    try {
      await deps.fs.promises.rename(tmp, target)
    } catch (e) {
      try { await deps.fs.promises.unlink(tmp) } catch { /* tmp already gone */ }
      throw e
    }
    return
  }
}

/** B-P2-2: atomic copy (src -> same-directory tmp -> rename over the target). */
async function atomicCopyFile (deps: LinuxAssocDeps, src: string, target: string): Promise<void> {
  const tmp = tmpName(target)
  await deps.fs.promises.copyFile(src, tmp)
  try {
    await deps.fs.promises.rename(tmp, target)
  } catch (e) {
    try { await deps.fs.promises.unlink(tmp) } catch { /* tmp already gone */ }
    throw e
  }
}

/**
 * B-P2-2: install the app icon as ~/.local/share/icons/hicolor/32x32/apps/
 * oncepad.png so Icon=oncepad resolves without a system package. Best-effort:
 * a missing source (dev mode) or copy failure logs and never fails the
 * association -- the .desktop entry still references Icon=oncepad.
 */
async function installHicolorIcon (deps: LinuxAssocDeps): Promise<void> {
  const src = deps.iconSourcePath
  if (!src) return
  if (!deps.fs.existsSync(src)) {
    deps.log('[linux-assoc] icon-skipped reason=source-absent')
    return
  }
  try {
    const target = hicolorIconPath(deps)
    deps.fs.mkdirSync(dirnameOf(target), { recursive: true })
    await atomicCopyFile(deps, src, target)
    deps.log('[linux-assoc] icon-installed')
  } catch {
    deps.log('[linux-assoc] icon-skipped reason=copy-failed')
  }
}

/**
 * Static packed defaults FIRST, then the given mimes, deduplicated -- the
 * runtime .desktop must declare the same set as the packed one.
 */
function withStaticDefaults (mimes: string[]): string[] {
  const out: string[] = [...STATIC_DEFAULT_MIME_TYPES]
  for (const m of mimes) if (!out.includes(m)) out.push(m)
  return out
}

export function buildDesktopFileContent (deps: LinuxAssocDeps, mimes: string[]): string {
  const all = withStaticDefaults(mimes)
  for (const m of all) assertValidMime(m)
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=OncePad',
    'StartupWMClass=OncePad',
    'Categories=Utility;TextEditor;',
    'Icon=oncepad',
    `Exec=${buildExecValue(deps)}`,
    `MimeType=${all.join(';')}${all.length ? ';' : ''}`,
  ]
  return `${lines.join('\n')}\n`
}

/** Write OncePad.desktop atomically (creates the applications directory). */
export async function writeDesktopFile (deps: LinuxAssocDeps, mimes: string[]): Promise<void> {
  const target = desktopFilePath(deps)
  try {
    deps.fs.mkdirSync(dirnameOf(target), { recursive: true })
    await atomicWrite(deps, target, buildDesktopFileContent(deps, mimes))
  } catch {
    throw new AssociationError('E_DESKTOP_WRITE_FAILED')
  }
  await installHicolorIcon(deps)
}

function dirnameOf (p: string): string {
  const i = p.lastIndexOf('/')
  return i <= 0 ? '/' : p.slice(0, i)
}

interface MimeAppsEdit {
  mimes: string[]
  enable: boolean
}

/**
 * Rewrite mimeapps.list with the enable/disable edit applied to
 * [Default Applications]. Returns true when the file content changed.
 */
function editMimeAppsContent (content: string, edit: MimeAppsEdit): string {
  for (const m of edit.mimes) assertValidMime(m)
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.length ? content.split(/\r?\n/) : []
  // Drop one trailing empty element produced by a final newline, re-added below.
  const hadTrailingNewline = lines.length > 0 && lines[lines.length - 1] === ''
  if (hadTrailingNewline) lines.pop()

  let inDefault = false
  let sawDefault = false
  // B-P1-1: insertion index for missing keys -- one past the LAST non-empty
  // line currently inside [Default Applications], so new keys land in that
  // section even when later sections ([Added Associations], ...) follow.
  let defaultEnd = -1
  const touched = new Set<string>()
  const out: string[] = []
  const sectionRe = /^\s*\[([^\]]+)\]\s*$/
  const keyRe = /^(\s*)([A-Za-z0-9]+\/[A-Za-z0-9.+-]+)(\s*)=(.*)$/

  for (const line of lines) {
    const section = line.match(sectionRe)
    if (section) {
      inDefault = section[1] === 'Default Applications'
      if (inDefault) sawDefault = true
      out.push(line)
      if (inDefault) defaultEnd = out.length
      continue
    }
    if (!inDefault) {
      out.push(line)
      continue
    }
    out.push(line)
    if (line.trim().length > 0) defaultEnd = out.length
    const kv = line.match(keyRe)
    if (!kv) {
      continue // comments / blank / unknown lines stay verbatim
    }
    const [, indent, mime, , rawValue] = kv
    if (!edit.mimes.includes(mime) || touched.has(mime)) {
      continue
    }
    touched.add(mime)
    const trailingSemi = rawValue.trimEnd().endsWith(';') || rawValue.trimEnd() === ''
    const entries = rawValue.split(';').map((s) => s.trim()).filter((s) => s.length > 0)
    const others = entries.filter((s) => s !== APP_DESKTOP_ID)
    let next: string[]
    if (edit.enable) {
      next = [APP_DESKTOP_ID, ...others]
    } else {
      next = others
    }
    if (!edit.enable && next.length === 0) {
      out.pop() // list empty -> drop the key entirely
      defaultEnd = out.length
      continue
    }
    out.pop()
    out.push(`${indent}${mime}=${next.join(';')}${trailingSemi || next.length ? ';' : ''}`)
    defaultEnd = out.length
  }

  // Keys not present yet: insert inside [Default Applications] when enabling
  // (B-P1-1: at the section's end, NOT at the file's end).
  const missing = edit.enable ? edit.mimes.filter((m) => !touched.has(m)) : []
  if (missing.length) {
    if (sawDefault) {
      const at = defaultEnd >= 0 ? defaultEnd : out.length
      const missingLines = missing.map((m) => `${m}=${APP_DESKTOP_ID};`)
      out.splice(at, 0, ...missingLines)
    } else {
      if (out.length > 0 && out.some((l) => l.trim().length > 0)) out.push('')
      out.push('[Default Applications]')
      for (const m of missing) out.push(`${m}=${APP_DESKTOP_ID};`)
    }
  }

  let result = out.join(eol)
  if (hadTrailingNewline || out.length === 0) result += eol
  return result
}

/**
 * Update ~/.config/mimeapps.list atomically; the previous content is first
 * copied to mimeapps.list.bak (kept even when the old file was corrupted --
 * we then rebuild a valid structure on top of the parsed lines).
 */
// B-P2-2③: module-level serialization -- the read-modify-write cycle must not
// interleave (two windows enabling different groups concurrently would lose
// one entry to the stale read).
let mimeAppsQueue: Promise<unknown> = Promise.resolve()

export function updateMimeApps (deps: LinuxAssocDeps, mimes: string[], enable: boolean): Promise<void> {
  const run = async (): Promise<void> => {
    for (const m of mimes) assertValidMime(m) // reject via the returned promise
    await applyMimeAppsEdit(deps, mimes, enable)
  }
  const result = mimeAppsQueue.then(run, run)
  mimeAppsQueue = result.catch(() => { /* keep the queue alive after failures */ })
  return result
}

async function applyMimeAppsEdit (deps: LinuxAssocDeps, mimes: string[], enable: boolean): Promise<void> {
  const target = mimeAppsPath(deps)
  let existing = ''
  let existed = false
  try {
    existing = deps.fs.readFileSync(target, 'utf-8')
    existed = true
  } catch {
    // no file yet: first write
  }
  // Disabling with no file at all: nothing to remove, do not create one.
  if (!existed && !enable) {
    deps.log('[linux-assoc] mimeapps-nothing-to-clear')
    return
  }
  const next = editMimeAppsContent(existing, { mimes, enable })
  try {
    deps.fs.mkdirSync(dirnameOf(target), { recursive: true })
    if (existed) {
      await deps.fs.promises.copyFile(target, `${target}.bak`)
    }
    await atomicWrite(deps, target, next)
  } catch {
    throw new AssociationError('E_MIMEAPPS_WRITE_FAILED')
  }
  deps.log('[linux-assoc] mimeapps-updated')
}

/** Best-effort update-desktop-database; unavailable tool is logged, not fatal. */
export async function updateDesktopDatabase (deps: LinuxAssocDeps): Promise<void> {
  const dir = joinUnder(deps, ['.local', 'share', 'applications'])
  try {
    await deps.runTool('update-desktop-database', [dir])
    deps.log('[linux-assoc] desktop-database-updated')
  } catch {
    deps.log('[linux-assoc] desktop-database-skipped reason=tool-unavailable')
  }
}

/**
 * Clear every association this app owns: mimeapps.list keys FIRST, then the
 * .desktop file (D-M7-12 ④). Missing artifacts are fine.
 */
export async function clearLinuxAssociations (deps: LinuxAssocDeps, mimes: string[]): Promise<void> {
  await updateMimeApps(deps, mimes, false).catch(async (e) => {
    if (e instanceof AssociationError && e.code === 'E_MIMEAPPS_WRITE_FAILED') throw e
    // no mimeapps.list (or dropped keys): keep clearing
  })
  deps.log('[linux-assoc] mimeapps-cleared')
  const target = desktopFilePath(deps)
  try {
    deps.fs.unlinkSync(target)
    deps.log('[linux-assoc] desktop-removed')
  } catch {
    deps.log('[linux-assoc] desktop-removed reason=absent')
  }
  // B-P2-2: remove the app-owned hicolor icon written by installHicolorIcon.
  const icon = hicolorIconPath(deps)
  try {
    deps.fs.unlinkSync(icon)
    deps.log('[linux-assoc] icon-removed')
  } catch {
    deps.log('[linux-assoc] icon-removed reason=absent')
  }
}

/** Adapter consumed by the IPC dispatcher (ipc-file-association.ts). */
export interface LinuxFileAssociationAdapter {
  setGroup (group: FileAssociationGroupDef, enabled: boolean): Promise<void>
  clearAll (): Promise<void>
}

const ALL_LINUX_MIMES = Array.from(new Set(Object.values(LINUX_MIME_BY_EXT)))

export function createLinuxAdapter (deps: LinuxAssocDeps): LinuxFileAssociationAdapter {
  return {
    async setGroup (group, enabled) {
      const mimes = linuxMimesForExts(group.exts)
      if (enabled) {
        await writeDesktopFile(deps, ALL_LINUX_MIMES)
        // Installing the .desktop also makes the static defaults (.md /
        // .txt / .json / ...) open with OncePad (README promise).
        await updateMimeApps(deps, withStaticDefaults(mimes), true)
        await updateDesktopDatabase(deps)
      } else {
        // Disabling one group only drops its dynamic types; the static
        // defaults stay until "clear file associations".
        await updateMimeApps(deps, mimes, false)
      }
    },
    async clearAll () {
      await clearLinuxAssociations(deps, withStaticDefaults(ALL_LINUX_MIMES))
    },
  }
}
