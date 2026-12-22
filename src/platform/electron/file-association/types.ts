// ============================================================================
// types.ts -- shared file-association definitions (M7 / D-M7-12b / D-M7-12c)
//
// `name` / `description` are MAIN-PROCESS ENGLISH FALLBACKS: the renderer
// localizes by `id` first (t('settings.fileAssoc.groups.<id>.*')) and only
// falls back to these strings. No user-language copy lives in the main process.
//
// LINUX_MIME_BY_EXT maps every dynamic-group extension to a type registered in
// freedesktop shared-mime-info. Extensions WITHOUT a registered type must NOT
// take part in Linux associations; they are reported to the renderer via
// `linuxUnsupportedExts` (D-M7-12c). Conservative set: only types that are
// definitely registered (text/*, application/xml, image/svg+xml, ...).
// ============================================================================

export interface FileAssociationGroupDef {
  id: string
  /** English fallback copy; the renderer localizes by `id`. */
  name: string
  /** English fallback copy; the renderer localizes by `id`. */
  description: string
  exts: string[]
  /** Windows dynamic-registration ProgID. */
  progId: string
}

export const FILE_ASSOCIATION_GROUPS: FileAssociationGroupDef[] = [
  {
    id: 'webCode',
    name: 'Web Code',
    description: 'Markup and style files: HTML / CSS / XML / SVG / Vue / Svelte and more',
    exts: ['html', 'htm', 'xml', 'svg', 'vue', 'svelte', 'css', 'scss', 'sass', 'less'],
    progId: 'OncePad.WebCode',
  },
  {
    id: 'sourceCode',
    name: 'Source Code',
    description: 'Programming languages: JavaScript / TypeScript / Python / Java / C++ and more',
    exts: ['js', 'ts', 'jsx', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'php', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'swift', 'kt', 'scala', 'clj', 'ex', 'exs'],
    progId: 'OncePad.SourceCode2',
  },
  {
    id: 'configExt',
    name: 'Extra Config Files',
    description: 'TOML / INI / Conf files (JSON / YML / YAML are associated by default)',
    exts: ['toml', 'ini', 'conf', 'cfg', 'properties'],
    progId: 'OncePad.ConfigExt',
  },
  {
    id: 'data',
    name: 'Data Files',
    description: 'CSV / TSV / SQL data files',
    exts: ['csv', 'tsv', 'sql'],
    progId: 'OncePad.DataFile',
  },
  {
    id: 'script',
    name: 'Scripts',
    description: 'Shell / PowerShell scripts (no .bat / .cmd)',
    exts: ['sh', 'bash', 'zsh', 'fish', 'ps1'],
    progId: 'OncePad.ScriptFile',
  },
]

/**
 * Dynamic-group ext -> freedesktop shared-mime-info registered MIME type.
 * Extensions absent here have NO registered type and never take part in
 * Linux associations (they still work on Windows).
 */
export const LINUX_MIME_BY_EXT: Record<string, string> = {
  // webCode
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  svg: 'image/svg+xml',
  css: 'text/css',
  scss: 'text/x-scss',
  // sourceCode
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  py: 'text/x-python',
  rb: 'application/x-ruby',
  php: 'text/x-php',
  java: 'text/x-java',
  c: 'text/x-csrc',
  cpp: 'text/x-c++src',
  h: 'text/x-chdr',
  hpp: 'text/x-c++hdr',
  cs: 'text/x-csharp',
  go: 'text/x-go',
  rs: 'text/rust',
  swift: 'text/x-swift',
  scala: 'text/x-scala',
  // configExt
  toml: 'application/toml',
  // data
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  sql: 'application/sql',
  // script
  sh: 'application/x-shellscript',
}

/** Extensions of a group that have no freedesktop-registered MIME type. */
export function linuxUnsupportedExts (group: Pick<FileAssociationGroupDef, 'exts'>): string[] {
  return group.exts.filter((ext) => !(ext in LINUX_MIME_BY_EXT))
}

/** Distinct MIME types for the given extensions, in stable definition order. */
export function linuxMimesForExts (exts: string[]): string[] {
  const out: string[] = []
  for (const ext of exts) {
    const mime = LINUX_MIME_BY_EXT[ext]
    if (mime && !out.includes(mime)) out.push(mime)
  }
  return out
}
