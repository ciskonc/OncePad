// ============================================================================
// native-i18n.ts -- main-process native dialog / menu copy (M7 D-M7-07).
//
// The ONLY user-language data file the main process imports:
// electron/native-dialogs.json -- one file, 11 languages, key prefix `native.`.
// Lookup by config.language; empty language defaults to zh-CN; missing key in
// the active language falls back to en; missing there echoes the key name and
// console.warns (check:locales gates the key set so this stays theoretical).
// ============================================================================

import dialogsJson from './native-dialogs.json'

type Bundle = Record<string, unknown>

const BUNDLES = dialogsJson as unknown as Record<string, Bundle>

export const NATIVE_DIALOG_LANGS: string[] = Object.keys(BUNDLES)

/** All gated keys, flattened dot paths (prefix `native.`). */
export const NATIVE_DIALOG_KEYS: string[] = [
  'native.closeConfirm.title',
  'native.closeConfirm.message',
  'native.closeConfirm.detail',
  'native.closeConfirm.hide',
  'native.closeConfirm.quit',
  'native.closeConfirm.cancel',
  'native.openDialog.title',
  'native.saveDialog.title',
  'native.filters.commonText',
  'native.filters.code',
  'native.filters.config',
  'native.filters.allFiles',
  'native.tray.showWindow',
  'native.tray.newNote',
  'native.tray.quit',
  'native.contextMenu.cut',
  'native.contextMenu.copy',
  'native.contextMenu.paste',
  'native.contextMenu.selectAll',
]

/** Walk a dot path in one language bundle; string leaves only. */
export function lookupNativeValue (bundle: Bundle | undefined, key: string): string | undefined {
  if (!bundle) return undefined
  let cur: unknown = bundle
  for (const part of key.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Bundle)[part]
  }
  return typeof cur === 'string' ? cur : undefined
}

export type NativeT = (key: string) => string

export function createNativeT (getLanguage: () => string): NativeT {
  return (key: string): string => {
    const lang = getLanguage() || 'zh-CN'
    const value = lookupNativeValue(BUNDLES[lang], key) ?? lookupNativeValue(BUNDLES.en, key)
    if (value === undefined) {
      console.warn(`[native-i18n] missing key=${key}`)
      return key
    }
    return value
  }
}
