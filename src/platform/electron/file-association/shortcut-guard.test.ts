// ============================================================================
// shortcut-guard.test.ts -- D-M7-10 registerShortcut failure path (pure)
// ============================================================================

import { describe, it, expect } from 'vitest'
import { registerShortcutWithGuard } from './shortcut-guard'

function makeDeps(over: { primary?: string; fallback?: string; failFirst?: boolean; throwFirst?: boolean; failBoth?: boolean } = {}) {
  const registered: string[] = []
  const deps = {
    unregisterAll: () => {},
    primary: over.primary ?? 'Alt+Q',
    fallback: over.fallback ?? 'Alt+Q',
    register: (acc: string): boolean => {
      if (registered.includes(acc)) return false
      if (over.failBoth) return false
      if ((over.failFirst || over.throwFirst) && acc === deps.primary) return false
      registered.push(acc)
      return true
    },
  }
  return { deps, registered }
}

describe('registerShortcutWithGuard', () => {
  it('empty primary: nothing attempted, no failure', () => {
    const { deps, registered } = makeDeps({ primary: '' })
    const r = registerShortcutWithGuard(deps)
    expect(r).toEqual({ attempted: false, registered: false, accelerator: '', fallbackUsed: false })
    expect(registered).toHaveLength(0)
  })

  it('primary registers: success clears failure state', () => {
    const { deps, registered } = makeDeps()
    const r = registerShortcutWithGuard(deps)
    expect(r).toEqual({ attempted: true, registered: true, accelerator: 'Alt+Q', fallbackUsed: false })
    expect(registered).toEqual(['Alt+Q'])
  })

  it('primary rejected (false) -> fallback used', () => {
    const { deps, registered } = makeDeps({ failFirst: true, fallback: 'Ctrl+Alt+Q' })
    const r = registerShortcutWithGuard(deps)
    expect(r).toEqual({ attempted: true, registered: true, accelerator: 'Ctrl+Alt+Q', fallbackUsed: true })
    expect(registered).toEqual(['Ctrl+Alt+Q'])
  })

  it('register throwing counts as failure of that attempt', () => {
    const deps = {
      unregisterAll: () => {},
      primary: 'Alt+Q',
      fallback: 'Alt+Q',
      register: () => {
        throw new Error('taken')
      },
    }
    const r = registerShortcutWithGuard(deps)
    expect(r.attempted).toBe(true)
    expect(r.registered).toBe(false)
    expect(r.accelerator).toBe('Alt+Q')
  })

  it('both attempts fail -> reported failure with primary accelerator', () => {
    const { deps, registered } = makeDeps({ failBoth: true })
    const r = registerShortcutWithGuard(deps)
    expect(r).toEqual({ attempted: true, registered: false, accelerator: 'Alt+Q', fallbackUsed: false })
    expect(registered).toHaveLength(0)
  })
})
