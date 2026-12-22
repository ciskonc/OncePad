// ============================================================================
// win32.test.ts -- extracted registry logic keeps its previous behavior
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  setWin32Group,
  clearWin32Associations,
  type Win32AssocDeps,
} from './win32'
import { FILE_ASSOCIATION_GROUPS } from './types'

function makeDeps() {
  const calls: string[] = []
  const results = new Map<string, string | Error>()
  const deps: Win32AssocDeps = {
    exePath: 'C:\\Apps\\OncePad.exe',
    exec: async (cmd) => {
      calls.push(cmd)
      const r = results.get(cmd)
      if (r instanceof Error) throw r
      return r ?? ''
    },
  }
  return { deps, calls, results }
}

describe('setWin32Group (enable)', () => {
  it('registers ext -> ProgID, ProgID, DefaultIcon and open command per ext', async () => {
    const { deps, calls } = makeDeps()
    const group = FILE_ASSOCIATION_GROUPS.find((g) => g.id === 'data')!
    await setWin32Group(deps, group, true)
    // one ext (csv) -> 4 reg add calls
    expect(calls.filter((c) => c.includes('HKCU\\Software\\Classes\\.csv" /ve /d "OncePad.DataFile"'))).toHaveLength(1)
    expect(calls.some((c) => c.includes('HKCU\\Software\\Classes\\OncePad.DataFile" /ve /d "Data Files File"'))).toBe(true)
    expect(calls.some((c) => c.includes('DefaultIcon" /ve /d "C:\\Apps\\OncePad.exe,0"'))).toBe(true)
    expect(calls.some((c) => c.includes('shell\\open\\command" /ve /d "\\"C:\\Apps\\OncePad.exe\\" \\"%1\\""', ))).toBe(true)
    expect(calls).toHaveLength(group.exts.length * 4)
  })
})

describe('setWin32Group (disable)', () => {
  it('deletes the ext key only when it still points to our ProgID', async () => {
    const { deps, calls, results } = makeDeps()
    results.set('reg query "HKCU\\Software\\Classes\\.csv" /ve', 'OncePad.DataFile')
    results.set('reg query "HKCU\\Software\\Classes\\.tsv" /ve', 'Other.App')
    results.set('reg query "HKCU\\Software\\Classes\\.sql" /ve', new Error('missing'))
    const group = FILE_ASSOCIATION_GROUPS.find((g) => g.id === 'data')!
    await setWin32Group(deps, group, false)
    expect(calls.some((c) => c.startsWith('reg delete "HKCU\\Software\\Classes\\.csv"'))).toBe(true)
    expect(calls.some((c) => c.startsWith('reg delete "HKCU\\Software\\Classes\\.tsv"'))).toBe(false)
    expect(calls.some((c) => c.startsWith('reg delete "HKCU\\Software\\Classes\\.sql"'))).toBe(false)
    // failed query must not reject
    expect(calls.filter((c) => c.startsWith('reg query'))).toHaveLength(3)
  })

  it('clearWin32Associations unregisters every ext of every group and drops ProgIDs', async () => {
    const { deps, calls, results } = makeDeps()
    for (const g of FILE_ASSOCIATION_GROUPS) {
      for (const ext of g.exts) {
        results.set(`reg query "HKCU\\Software\\Classes\\.${ext}" /ve`, g.progId)
      }
    }
    await clearWin32Associations(deps, FILE_ASSOCIATION_GROUPS)
    const extCount = FILE_ASSOCIATION_GROUPS.reduce((s, g) => s + g.exts.length, 0)
    expect(calls.filter((c) => c.startsWith('reg delete "HKCU\\Software\\Classes\\.'))).toHaveLength(extCount)
    for (const g of FILE_ASSOCIATION_GROUPS) {
      expect(calls.some((c) => c.startsWith(`reg delete "HKCU\\Software\\Classes\\${g.progId}" /f`))).toBe(true)
    }
  })
})
