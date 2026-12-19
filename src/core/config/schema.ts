// ============================================================================
// core/config/schema.ts —— AppConfig / Note 的 schema 校验器（设计书 §3.3）
//
// §3.3 硬约束「外部输入经 schema 校验」：渲染进程 / 磁盘送来的笔记与配置对象
// 在落盘 / 加载前必须过校验器，拦截损坏或非法结构（防止坏数据持久化、防止
// 越界枚举值进入运行时分支）。
//
// 职责边界（避免与规范化实现形成双真相源）：
//   - 本文件是**纯校验器**（判定合法性 + 收集结构化 issue），平台无关、可单测；
//   - 「规范化 + 默认值填充」在 platform/electron/settings/config-normalize.ts
//     （normalizeConfig，M1 收尾时从 main.ts loadConfig 迁出）；
//   - M0b 将 validateNote 接入 save-note 落盘路径（拦截非法笔记）；
//     StorePort 收敛（§3.4）时 validateAppConfig 作为 get/set('config') 的前置闸。
//
// ★ M1 收尾加固（第二轮对抗审查）：validateAppConfig 从「约 11 个字段」补全到
//   全部 36 个持久化字段（类型 / 枚举 / 数值范围 / 嵌套结构；M2-c 加 autoLoadHeavy），并提供严格模式
//   （options.strict）拒绝未知顶层键与嵌套对象内的未知键。默认模式保持向后
//   兼容（未知键容忍，schema.test.ts 锁定）。配合 config-store 的
//   normalizeConfig 先行 + 严格闸，set('config', 整对象) 无法夹带未知键或越界值。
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

// ----- AppConfig 全 36 字段校验表（★ M1 收尾加固：闸门覆盖每个持久化字段）-----
// 与 platform/electron/settings/config-normalize.ts 的规范化口径一一对应：
// normalizeConfig 的输出必然通过本闸（其单元测试 config-normalize.test.ts 锁定）。

/** 纯字符串字段（7 个）。 */
const CONFIG_STRING_FIELDS = [
  'shortcut', 'newShortcut', 'copyShortcut', 'recentFilesShortcut',
  'fontEn', 'fontCn', 'defaultWorkspaceId',
] as const

/** 布尔字段（15 个）。 */
const CONFIG_BOOL_FIELDS = [
  'alwaysOnTop', 'fontSplit', 'autoLaunch', 'autoLaunchHidden', 'showSystemWindow',
  'blurToHide', 'copyOnHide', 'autoLoadHeavy', 'showLineNumbers', 'typoraBlankLine',
  'showMinimap', 'showDebugTab', 'enableSequenceSuggestion', 'seqAcceptOnTab',
  'seqAcceptOnEnter',
] as const

/** 枚举字段（5 个）。 */
const CONFIG_ENUM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  indentType: ['space', 'tab'],
  language: LANGUAGES,
  closeLastWindowBehavior: ['hide', 'confirm', 'quit'],
  lineNumberMode: ['logical', 'visual'],
  linkClickBehavior: ['direct', 'ask'],
}

/** 数值集合字段（2 个）。indentSize 沿用 Number() 强制转换口径（schema.test.ts 锁定 '4' 放行）。 */
const INDENT_SIZES = [2, 4, 6, 8]
const DRAFT_TTL_DAYS = [1, 2, 3, 7, 30, 365]

/** 数值范围字段（4 个）：[min, max]，与 normalizeConfig 的范围一致。 */
const CONFIG_NUM_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  fontSize: [12, 24],
  uiScale: [80, 200],
  editorLineHeight: [1.2, 2.4],
  editorPadding: [8, 48],
}

/** 嵌套对象键集（3 个字段：windowBounds / navbarButtons / fileAssociationGroups）。 */
const WINDOW_BOUNDS_KEYS = ['x', 'y', 'width', 'height'] as const
const NAVBAR_BUTTON_KEYS = [
  'pin', 'color', 'newBtn', 'copy', 'notes', 'settings', 'recentFiles', 'copyPath',
] as const

/** 全部 36 个已知顶层键（严格模式的未知键白名单）。 */
const KNOWN_CONFIG_KEYS: ReadonlySet<string> = new Set<string>([
  ...CONFIG_STRING_FIELDS,
  ...CONFIG_BOOL_FIELDS,
  ...Object.keys(CONFIG_ENUM_FIELDS),
  'indentSize', 'draftTtlDays',
  ...Object.keys(CONFIG_NUM_RANGES),
  'windowBounds', 'navbarButtons', 'fileAssociationGroups',
])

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

/** validateAppConfig 的选项（★ M1 收尾加固新增） */
export interface ValidateAppConfigOptions {
  /**
   * 严格模式：除字段合法性外，拒绝未知顶层键与嵌套对象（windowBounds /
   * navbarButtons）内的未知键。默认 false = 向后兼容（未知键容忍，
   * schema.test.ts「tolerates unknown extra fields」锁定的既有口径）。
   * StorePort 的整对象写路径（config-store）以严格模式过闸，堵死夹带面。
   */
  strict?: boolean
}

/**
 * 校验配置对象（config.json 加载 / 落盘的前置闸；不做默认值填充）。
 *
 * ★ M1 收尾加固：覆盖全部 36 个持久化字段（M2-c 加 autoLoadHeavy）——
 *   7 字符串 + 15 布尔 + 5 枚举 + 6 数值（2 集合 + 4 范围）+ 3 嵌套
 *   （windowBounds / navbarButtons / fileAssociationGroups）。
 * 所有字段「存在才校验」（undefined 跳过，与历史口径一致）；数值字段沿用
 * Number() 强制转换 + 有限性 + 集合/范围判定（与 normalizeConfig 同口径）。
 * 可选字段缺失合法（defaultConfig 的 28 键缺省分支形态必须放行）。
 */
export function validateAppConfig(raw: unknown, options?: ValidateAppConfigOptions): ValidationResult<AppConfig> {
  const issues: ValidationIssue[] = []
  const strict = options?.strict === true
  if (!isPlainObject(raw)) {
    return { ok: false, value: null, issues: [{ path: '', message: 'config must be an object' }] }
  }
  const str = (key: string) => {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      issues.push({ path: key, message: `${key}: must be a string` })
    }
  }
  const boolean = (key: string) => {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') {
      issues.push({ path: key, message: `${key}: must be a boolean` })
    }
  }
  const enumOf = (key: string, allowed: readonly string[]) => {
    if (raw[key] !== undefined && !allowed.includes(raw[key] as string)) {
      issues.push({ path: key, message: `${key}: unsupported value "${String(raw[key])}"` })
    }
  }
  const numberSet = (key: string, allowed: readonly number[]) => {
    if (raw[key] !== undefined && !allowed.includes(Number(raw[key]))) {
      issues.push({ path: key, message: `${key}: must be one of ${allowed.join('|')}` })
    }
  }
  const numberRange = (key: string, min: number, max: number) => {
    if (raw[key] === undefined) return
    const n = Number(raw[key])
    if (!Number.isFinite(n) || n < min || n > max) {
      issues.push({ path: key, message: `${key}: must be a finite number in [${min}, ${max}]` })
    }
  }

  // ----- 扁平字段 -----
  for (const key of CONFIG_STRING_FIELDS) str(key)
  for (const key of CONFIG_BOOL_FIELDS) boolean(key)
  for (const [key, allowed] of Object.entries(CONFIG_ENUM_FIELDS)) enumOf(key, allowed)
  numberSet('indentSize', INDENT_SIZES)
  numberSet('draftTtlDays', DRAFT_TTL_DAYS)
  for (const [key, range] of Object.entries(CONFIG_NUM_RANGES)) numberRange(key, range[0], range[1])

  // ----- windowBounds（嵌套：x/y/width/height 均须有限数值；坐标可为负）-----
  if (raw.windowBounds !== undefined) {
    const wb = raw.windowBounds
    if (!isPlainObject(wb)) {
      issues.push({ path: 'windowBounds', message: 'windowBounds: must be an object' })
    } else {
      for (const k of WINDOW_BOUNDS_KEYS) {
        if (typeof wb[k] !== 'number' || !Number.isFinite(wb[k])) {
          issues.push({ path: `windowBounds.${k}`, message: `windowBounds.${k}: must be a finite number` })
        }
      }
      if (strict) {
        for (const k of Object.keys(wb)) {
          if (!(WINDOW_BOUNDS_KEYS as readonly string[]).includes(k)) {
            issues.push({ path: `windowBounds.${k}`, message: `windowBounds.${k}: unknown key (strict mode)` })
          }
        }
      }
    }
  }

  // ----- navbarButtons（嵌套：8 个可选键，存在则须 boolean）-----
  if (raw.navbarButtons !== undefined) {
    const nb = raw.navbarButtons
    if (!isPlainObject(nb)) {
      issues.push({ path: 'navbarButtons', message: 'navbarButtons: must be an object' })
    } else {
      for (const k of NAVBAR_BUTTON_KEYS) {
        if (nb[k] !== undefined && typeof nb[k] !== 'boolean') {
          issues.push({ path: `navbarButtons.${k}`, message: `navbarButtons.${k}: must be a boolean` })
        }
      }
      if (strict) {
        for (const k of Object.keys(nb)) {
          if (!(NAVBAR_BUTTON_KEYS as readonly string[]).includes(k)) {
            issues.push({ path: `navbarButtons.${k}`, message: `navbarButtons.${k}: unknown key (strict mode)` })
          }
        }
      }
    }
  }

  // ----- fileAssociationGroups（string[]）-----
  if (raw.fileAssociationGroups !== undefined) {
    const fg = raw.fileAssociationGroups
    if (!Array.isArray(fg) || !fg.every((g) => typeof g === 'string')) {
      issues.push({ path: 'fileAssociationGroups', message: 'fileAssociationGroups: must be string[]' })
    }
  }

  // ----- 严格模式：拒未知顶层键（夹带面）-----
  if (strict) {
    for (const key of Object.keys(raw)) {
      if (!KNOWN_CONFIG_KEYS.has(key)) {
        issues.push({ path: key, message: `${key}: unknown key (strict mode)` })
      }
    }
  }

  return issues.length === 0
    ? { ok: true, value: raw as unknown as AppConfig, issues: [] }
    : { ok: false, value: null, issues }
}