// ============================================================================
// shortcut-guard.ts -- D-M7-10 global shortcut registration guard (pure).
//
// Extracted from electron/main.ts registerShortcut so the failure path is
// unit-testable. `globalShortcut.register` returning false is now treated as
// a failure (previously only a throw was); both attempts failing yields the
// outcome the main process turns into `shortcutRegistrationFailed` + a
// whitelist log line `[shortcut] register-failed accelerator=<key>`.
// ============================================================================

export interface ShortcutGuardDeps {
  unregisterAll: () => void
  register: (accelerator: string) => boolean
  primary: string
  fallback: string
}

export interface ShortcutGuardOutcome {
  /** false = primary was empty (shortcut disabled by the user). */
  attempted: boolean
  registered: boolean
  /** The accelerator that was attempted / actually registered. */
  accelerator: string
  fallbackUsed: boolean
}

function tryRegister (deps: ShortcutGuardDeps, accelerator: string): boolean {
  try {
    return deps.register(accelerator) === true
  } catch {
    return false
  }
}

export function registerShortcutWithGuard (deps: ShortcutGuardDeps): ShortcutGuardOutcome {
  deps.unregisterAll()
  // Empty shortcut = user disabled it; skip registration entirely.
  if (!deps.primary) {
    return { attempted: false, registered: false, accelerator: '', fallbackUsed: false }
  }
  if (tryRegister(deps, deps.primary)) {
    return { attempted: true, registered: true, accelerator: deps.primary, fallbackUsed: false }
  }
  if (tryRegister(deps, deps.fallback)) {
    return { attempted: true, registered: true, accelerator: deps.fallback, fallbackUsed: true }
  }
  return { attempted: true, registered: false, accelerator: deps.primary, fallbackUsed: false }
}
