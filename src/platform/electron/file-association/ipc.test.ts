// ============================================================================
// ipc.test.ts -- platform dispatch, dev-mode skip, group states, runtime status
// ============================================================================

import { describe, it, expect } from 'vitest'
import { ResultCode } from '../../../core/model/result-codes'
import {
  getFileAssociationGroupStates,
  setFileAssociationGroupState,
  clearAllFileAssociations,
  buildRuntimeStatus,
  type FileAssociationAdapter,
  type FileAssociationIpcDeps,
} from './ipc-file-association'
import { FILE_ASSOCIATION_GROUPS } from './types'

function makeAdapter(): FileAssociationAdapter & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    async setGroup(g, enabled) { calls.push(`set:${g.id}:${enabled}`) },
    async clearAll() { calls.push('clear') },
  }
}

function makeDeps(over: Partial<FileAssociationIpcDeps> = {}) {
  const enabled: string[] = []
  const win32 = makeAdapter()
  const linux = makeAdapter()
  const logs: string[] = []
  const deps: FileAssociationIpcDeps = {
    platform: 'win32',
    isDev: false,
    readEnabled: () => [...enabled],
    writeEnabled: (ids) => { enabled.splice(0, enabled.length, ...ids) },
    adapters: { win32, linux },
    log: (line) => logs.push(line),
    ...over,
  }
  return { deps, enabled, win32, linux, logs }
}

describe('getFileAssociationGroupStates', () => {
  it('returns id/name/description/exts/enabled (english fallback copy)', () => {
    const { deps, enabled } = makeDeps()
    enabled.push('data')
    const states = getFileAssociationGroupStates(deps)
    expect(states.map((s) => s.id)).toEqual(FILE_ASSOCIATION_GROUPS.map((g) => g.id))
    const data = states.find((s) => s.id === 'data')!
    expect(data.enabled).toBe(true)
    expect(data.name).not.toMatch(/[\u4e00-\u9fff]/)
    expect(data.description).not.toMatch(/[\u4e00-\u9fff]/)
    expect(states.find((s) => s.id === 'webCode')!.enabled).toBe(false)
    // not linux -> no linuxUnsupportedExts field at all
    expect('linuxUnsupportedExts' in data).toBe(false)
  })

  it('on linux attaches linuxUnsupportedExts for groups with unregistered exts', () => {
    const { deps } = makeDeps({ platform: 'linux' })
    const states = getFileAssociationGroupStates(deps)
    const web = states.find((s) => s.id === 'webCode')!
    expect(web.linuxUnsupportedExts).toEqual(expect.arrayContaining(['vue', 'svelte']))
    expect(web.exts.some((e) => web.linuxUnsupportedExts!.includes(e))).toBe(true)
    // script group: sh supported; bash/zsh/fish/ps1 not
    const script = states.find((s) => s.id === 'script')!
    expect(script.linuxUnsupportedExts).toEqual(['bash', 'zsh', 'fish', 'ps1'])
  })
})

describe('setFileAssociationGroupState dispatch', () => {
  it('routes to win32 adapter and persists enabled state', async () => {
    const { deps, win32, enabled, linux } = makeDeps()
    const r = await setFileAssociationGroupState(deps, 'data', true)
    expect(r).toEqual({ success: true })
    expect(win32.calls).toEqual(['set:data:true'])
    expect(linux.calls).toHaveLength(0)
    expect(enabled).toEqual(['data'])
  })

  it('routes to linux adapter', async () => {
    const { deps, linux, win32 } = makeDeps({ platform: 'linux' })
    const r = await setFileAssociationGroupState(deps, 'script', false)
    expect(r).toEqual({ success: true })
    expect(linux.calls).toEqual(['set:script:false'])
    expect(win32.calls).toHaveLength(0)
  })

  it('returns UNSUPPORTED_PLATFORM on other platforms', async () => {
    const { deps, win32 } = makeDeps({ platform: 'darwin', adapters: {} })
    const r = await setFileAssociationGroupState(deps, 'data', true)
    expect(r).toEqual({ success: false, error: ResultCode.UNSUPPORTED_PLATFORM })
    expect(win32.calls).toHaveLength(0)
  })

  it('returns UNKNOWN_FILE_ASSOCIATION_GROUP without detail', async () => {
    const { deps } = makeDeps()
    const r = await setFileAssociationGroupState(deps, 'nope', true)
    expect(r).toEqual({ success: false, error: ResultCode.UNKNOWN_FILE_ASSOCIATION_GROUP })
    expect('detail' in r).toBe(false)
  })

  it('dev mode skips the adapter but still persists', async () => {
    const { deps, win32, enabled } = makeDeps({ isDev: true })
    const r = await setFileAssociationGroupState(deps, 'data', true)
    expect(r).toEqual({ success: true, dev: true })
    expect(win32.calls).toHaveLength(0)
    expect(enabled).toEqual(['data'])
  })

  it('maps adapter failures to WRITE_FAILED and logs only a code', async () => {
    const { deps, logs } = makeDeps()
    const failing: FileAssociationAdapter = {
      async setGroup() { throw new Error('reg boom with C:\\secret\\path') },
      async clearAll() {},
    }
    const d = { ...deps, adapters: { win32: failing } }
    const r = await setFileAssociationGroupState(d, 'data', true)
    expect(r).toEqual({ success: false, error: ResultCode.WRITE_FAILED })
    expect('detail' in r).toBe(false)
    expect(logs.join('\n')).not.toContain('secret')
  })
})

describe('clearAllFileAssociations', () => {
  it('clears adapter state and resets enabled groups on win32', async () => {
    const { deps, win32, enabled } = makeDeps()
    enabled.push('data')
    const r = await clearAllFileAssociations(deps)
    expect(r).toEqual({ success: true })
    expect(win32.calls).toEqual(['clear'])
    expect(enabled).toEqual([])
  })

  it('clears via linux adapter', async () => {
    const { deps, linux } = makeDeps({ platform: 'linux' })
    const r = await clearAllFileAssociations(deps)
    expect(r).toEqual({ success: true })
    expect(linux.calls).toEqual(['clear'])
  })

  it('is a successful no-op on unsupported platforms', async () => {
    const { deps } = makeDeps({ platform: 'darwin', adapters: {} })
    const r = await clearAllFileAssociations(deps)
    expect(r).toEqual({ success: true })
  })

  it('dev mode: successful no-op', async () => {
    const { deps, win32 } = makeDeps({ isDev: true })
    const r = await clearAllFileAssociations(deps)
    expect(r).toEqual({ success: true })
    expect(win32.calls).toHaveLength(0)
  })
})

describe('buildRuntimeStatus', () => {
  it('exposes the frozen shape', () => {
    const s = buildRuntimeStatus({ platform: 'linux', shortcutRegistrationFailed: true, shortcutAccelerator: 'Alt+Q' })
    expect(s).toEqual({
      platform: 'linux',
      shortcutRegistrationFailed: true,
      shortcutAccelerator: 'Alt+Q',
      supportsLoginItem: false,
      fileAssociationSupported: true,
    })
    const w = buildRuntimeStatus({ platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '' })
    expect(w.supportsLoginItem).toBe(true)
    expect(w.fileAssociationSupported).toBe(true)
    const m = buildRuntimeStatus({ platform: 'darwin', shortcutRegistrationFailed: false, shortcutAccelerator: '' })
    expect(m.fileAssociationSupported).toBe(false)
  })
})
