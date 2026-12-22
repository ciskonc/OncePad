// ============================================================================
// ipc-file-association.ts -- M7 os-domain IPC dispatch logic (pure, injected).
//
// main.ts wires ipcMain.handle to these functions; everything here is plain
// data in / data out so the dispatch, dev-mode skip, runtime-status shape and
// error mapping are unit-testable without Electron. Cross-process failures
// return stable ResultCode strings only -- no detail, no free text, no user
// input echoes (D-M7-08).
// ============================================================================

import { ResultCode } from '../../../core/model/result-codes'
import { FILE_ASSOCIATION_GROUPS, linuxUnsupportedExts, type FileAssociationGroupDef } from './types'
import { AssociationError } from './linux'

export interface FileAssociationAdapter {
  setGroup (group: FileAssociationGroupDef, enabled: boolean): Promise<void>
  clearAll (): Promise<void>
}

export interface FileAssociationIpcDeps {
  platform: NodeJS.Platform
  /** VITE_DEV_SERVER_URL present: skip real OS writes, still persist config. */
  isDev: boolean
  readEnabled: () => string[]
  writeEnabled: (ids: string[]) => void
  adapters: { win32?: FileAssociationAdapter; linux?: FileAssociationAdapter }
  /** Whitelist logger (enum reasons only, never error text). */
  log: (line: string) => void
}

export interface FileAssociationGroupState {
  id: string
  /** English fallback copy; renderer localizes by id (frozen contract). */
  name: string
  description: string
  exts: string[]
  enabled: boolean
  /** Linux only: exts of this group without a freedesktop-registered type. */
  linuxUnsupportedExts?: string[]
}

const FILE_ASSOC_SUPPORTED = new Set<NodeJS.Platform>(['win32', 'linux'])

export function getFileAssociationGroupStates (deps: FileAssociationIpcDeps): FileAssociationGroupState[] {
  const enabled = deps.readEnabled()
  const isLinux = deps.platform === 'linux'
  return FILE_ASSOCIATION_GROUPS.map((g) => {
    const state: FileAssociationGroupState = {
      id: g.id,
      name: g.name,
      description: g.description,
      exts: g.exts,
      enabled: enabled.includes(g.id),
    }
    if (isLinux) {
      const unsupported = linuxUnsupportedExts(g)
      if (unsupported.length) state.linuxUnsupportedExts = unsupported
    }
    return state
  })
}

function adapterFor (deps: FileAssociationIpcDeps): FileAssociationAdapter | null {
  if (deps.platform === 'win32') return deps.adapters.win32 ?? null
  if (deps.platform === 'linux') return deps.adapters.linux ?? null
  return null
}

function logAssocFailure (deps: FileAssociationIpcDeps, e: unknown): void {
  const code = e instanceof AssociationError ? e.code : 'E_ASSOC_UNKNOWN'
  deps.log(`[file-assoc] failed code=${code}`)
}

export async function setFileAssociationGroupState (
  deps: FileAssociationIpcDeps,
  groupId: string,
  enabled: boolean,
): Promise<{ success: boolean; error?: string; dev?: boolean }> {
  const adapter = adapterFor(deps)
  if (!adapter) {
    return { success: false, error: ResultCode.UNSUPPORTED_PLATFORM }
  }
  const group = FILE_ASSOCIATION_GROUPS.find((g) => g.id === groupId)
  if (!group) {
    return { success: false, error: ResultCode.UNKNOWN_FILE_ASSOCIATION_GROUP }
  }
  // Dev mode: skip real OS writes (electron.exe / unpacked layout), but still
  // persist the toggle so packaged builds see the same state.
  if (deps.isDev) {
    persistToggle(deps, groupId, enabled)
    return { success: true, dev: true }
  }
  try {
    await adapter.setGroup(group, enabled)
  } catch (e) {
    logAssocFailure(deps, e)
    return { success: false, error: ResultCode.WRITE_FAILED }
  }
  persistToggle(deps, groupId, enabled)
  return { success: true }
}

export async function clearAllFileAssociations (
  deps: FileAssociationIpcDeps,
): Promise<{ success: boolean; error?: string }> {
  const adapter = adapterFor(deps)
  if (!adapter) {
    // Frozen contract: no-op success on unsupported platforms.
    return { success: true }
  }
  if (deps.isDev) {
    return { success: true }
  }
  try {
    await adapter.clearAll()
  } catch (e) {
    logAssocFailure(deps, e)
    return { success: false, error: ResultCode.WRITE_FAILED }
  }
  deps.writeEnabled([])
  return { success: true }
}

function persistToggle (deps: FileAssociationIpcDeps, groupId: string, enabled: boolean): void {
  const groups = new Set(deps.readEnabled())
  if (enabled) groups.add(groupId)
  else groups.delete(groupId)
  deps.writeEnabled(Array.from(groups))
}

// ---------------------------------------------------------------------------
// Runtime status (frozen shape, types.d.ts getRuntimeStatus)
// ---------------------------------------------------------------------------

export interface RuntimeStatusInput {
  platform: NodeJS.Platform
  shortcutRegistrationFailed: boolean
  shortcutAccelerator: string
}

export interface RuntimeStatus extends RuntimeStatusInput {
  supportsLoginItem: boolean
  fileAssociationSupported: boolean
}

export function buildRuntimeStatus (input: RuntimeStatusInput): RuntimeStatus {
  return {
    ...input,
    supportsLoginItem: input.platform === 'win32' || input.platform === 'darwin',
    fileAssociationSupported: FILE_ASSOC_SUPPORTED.has(input.platform),
  }
}
