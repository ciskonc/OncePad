// ============================================================================
// core/config/schema.ts —— AppConfig / Note 的 schema 校验器（设计书 §3.3）
//
// §3.3 硬约束「外部输入经 schema 校验」：渲染进程 / 磁盘送来的笔记与配置对象
// 在落盘 / 加载前必须过校验器，拦截损坏或非法结构（防止坏数据持久化、防止
// 越界枚举值进入运行时分支）。
//
// 职责边界（避免与 main.ts loadConfig 形成双真相源）：
//   - 本文件是**纯校验器**（判定合法性 + 收集结构化 issue），平台无关、可单测；
//   - main.ts 的 loadConfig 仍是「规范化 + 默认值填充」的唯一实现（逐字段容错）；
//   - M0b 将 validateNote 接入 save-note 落盘路径（拦截非法笔记）；
//     StorePort 收敛（§3.4）时 validateAppConfig 作为 get/set('config') 的前置闸。
//
// 不引入 zod 等校验库：AppConfig/Note 字段面有限，手写校验更轻（体积门禁 §4.2）。
// ============================================================================

import type { AppConfig, Note, NoteColor, NoteType, NoteFormat } from '../model'

export interface ValidationIssue {
  /** 出问题的字段路径（如 'tags[2]' / 'color'） */
  path: string
  message: string
}

export interface ValidationResult<T> {
  ok: boolean
  /** ok=true 时为原值（已确认结构合法）；ok=false 时为 null */
  value: T | null
  issues: ValidationIssue[]
}

const NOTE_COLORS: readonly NoteColor[] = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple']
const NOTE_TYPES: readonly NoteType[] = ['draft', 'pin']
const NOTE_FORMATS: readonly NoteFormat[] = ['plain', 'md']
const LANGUAGES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru', 'it'] as const

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 校验笔记对象结构（save-note 落盘前的闸；拦截损坏 / 越界枚举） */
export function validateNote(raw: unknown): ValidationResult<Note> {
  const issues: ValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, value: null, issues: [{ path: '', message: 'note must be an object' }] }
  }
  const req = (key: string, pred: (v: unknown) => boolean, desc: string) => {
    if (!pred(raw[key])) issues.push({ path: key, message: `${key}: ${desc}` })
  }
  req('id', (v) => typeof v === 'string' && v.length > 0, 'must be a non-empty string')
  req('title', (v) => typeof v === 'string', 'must be a string')
  req('content', (v) => typeof v === 'string', 'must be a string')
  req('type', (v) => NOTE_TYPES.includes(v as NoteType), `must be one of ${NOTE_TYPES.join('|')}`)
  req('tags', (v) => Array.isArray(v) && v.every((t) => typeof t === 'string'), 'must be string[]')
  req('color', (v) => NOTE_COLORS.includes(v as NoteColor), `must be one of ${NOTE_COLORS.join('|')}`)
  req('workspace', (v) => typeof v === 'string', 'must be a string')
  req('createdAt', (v) => typeof v === 'string', 'must be an ISO 8601 string')
  req('updatedAt', (v) => typeof v === 'string', 'must be an ISO 8601 string')
  req('expiresAt', (v) => v === null || typeof v === 'string', 'must be string or null')
  req('format', (v) => NOTE_FORMATS.includes(v as NoteFormat), `must be one of ${NOTE_FORMATS.join('|')}`)
  if (raw.pinned !== undefined && typeof raw.pinned !== 'boolean') {
    issues.push({ path: 'pinned', message: 'pinned: must be boolean when present' })
  }
  return issues.length === 0
    ? { ok: true, value: raw as unknown as Note, issues: [] }
    : { ok: false, value: null, issues }
}

/** 校验配置对象的基本形状（config.json 加载的前置闸；不做默认值填充） */
export function validateAppConfig(raw: unknown): ValidationResult<AppConfig> {
  const issues: ValidationIssue[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, value: null, issues: [{ path: '', message: 'config must be an object' }] }
  }
  const str = (key: string) => {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      issues.push({ path: key, message: `${key}: must be a string` })
    }
  }
  str('shortcut'); str('newShortcut'); str('copyShortcut'); str('recentFilesShortcut')
  str('fontEn'); str('fontCn'); str('language'); str('indentType')
  if (raw.indentType !== undefined && !['space', 'tab'].includes(raw.indentType as string)) {
    issues.push({ path: 'indentType', message: 'indentType: must be "space" or "tab"' })
  }
  if (raw.language !== undefined && !(LANGUAGES as readonly string[]).includes(raw.language as string)) {
    issues.push({ path: 'language', message: `language: unsupported value "${String(raw.language)}"` })
  }
  if (raw.closeLastWindowBehavior !== undefined && !['hide', 'confirm', 'quit'].includes(raw.closeLastWindowBehavior as string)) {
    issues.push({ path: 'closeLastWindowBehavior', message: 'closeLastWindowBehavior: must be hide|confirm|quit' })
  }
  if (raw.lineNumberMode !== undefined && !['logical', 'visual'].includes(raw.lineNumberMode as string)) {
    issues.push({ path: 'lineNumberMode', message: 'lineNumberMode: must be logical|visual' })
  }
  if (raw.linkClickBehavior !== undefined && !['direct', 'ask'].includes(raw.linkClickBehavior as string)) {
    issues.push({ path: 'linkClickBehavior', message: 'linkClickBehavior: must be direct|ask' })
  }
  if (raw.indentSize !== undefined && ![2, 4, 6, 8].includes(Number(raw.indentSize))) {
    issues.push({ path: 'indentSize', message: 'indentSize: must be 2|4|6|8' })
  }
  return issues.length === 0
    ? { ok: true, value: raw as unknown as AppConfig, issues: [] }
    : { ok: false, value: null, issues }
}