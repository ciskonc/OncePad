// ============================================================================
// win32.ts -- Windows registry file-association logic extracted verbatim from
// electron/main.ts (M7 D-M7-12 step 1: behavior-preserving extraction).
//
// `exec` is injected (main passes the windowsHide execAsync wrapper) so the
// module stays testable without spawning real `reg` processes. Only behavior
// change vs. the inlined original: the ProgID display string uses the English
// fallback group name ("<name> File") because the main process must not carry
// Chinese literals anymore (D-M7-06).
// ============================================================================

import type { FileAssociationGroupDef } from './types'

export interface Win32AssocDeps {
  /** Executable path written into DefaultIcon / shell\open\command. */
  exePath: string
  /** exec(cmd) -> stdout; rejects on non-zero exit (same contract as main). */
  exec: (cmd: string) => Promise<string>
}

const HKCU = 'HKCU\\Software\\Classes'

/**
 * B-P2-2①: exact-value comparison of the REG_SZ line from `reg query /ve`
 * (aligns with installer.nsh's StrCmp). Substring matching previously
 * unregistered a different ProgID that merely shared our prefix.
 */
function queryPointsAtOurProgId (output: string, progId: string): boolean {
  for (const line of output.split(/\r?\n/)) {
    const i = line.indexOf('REG_SZ')
    if (i < 0) continue
    if (line.slice(i + 'REG_SZ'.length).trim() === progId) return true
  }
  return false
}

/** Enable: register ext -> ProgID, then the ProgID itself. */
export async function setWin32Group (deps: Win32AssocDeps, group: FileAssociationGroupDef, enabled: boolean): Promise<void> {
  for (const ext of group.exts) {
    if (enabled) {
      // ext -> ProgID
      await deps.exec(`reg add "${HKCU}\\.${ext}" /ve /d "${group.progId}" /f`)
      // ProgID display name / icon / open command
      await deps.exec(`reg add "${HKCU}\\${group.progId}" /ve /d "${group.name} File" /f`)
      await deps.exec(`reg add "${HKCU}\\${group.progId}\\DefaultIcon" /ve /d "${deps.exePath},0" /f`)
      await deps.exec(`reg add "${HKCU}\\${group.progId}\\shell\\open\\command" /ve /d "\\"${deps.exePath}\\" \\"%1\\"" /f`)
    } else {
      // Only delete the ext key when it still points at our ProgID, so we
      // never remove another program's association.
      try {
        const output = await deps.exec(`reg query "${HKCU}\\.${ext}" /ve`)
        if (queryPointsAtOurProgId(output, group.progId)) {
          await deps.exec(`reg delete "${HKCU}\\.${ext}" /f`)
        }
      } catch {
        // query failure = key does not exist; nothing to remove
      }
    }
  }
}

/**
 * Remove every association this app owns: unregister each group's ext keys
 * (same ownership check as disable) and drop the ProgID keys themselves.
 */
export async function clearWin32Associations (deps: Win32AssocDeps, groups: FileAssociationGroupDef[]): Promise<void> {
  for (const group of groups) {
    await setWin32Group(deps, group, false)
    try {
      await deps.exec(`reg delete "${HKCU}\\${group.progId}" /f`)
    } catch {
      // ProgID key absent: fine
    }
  }
}
