// ============================================================================
// core/syntax/validate.ts —— M5 L0 声明式语法包：解析 + schema 校验（方案 v2.1 §4.1/§4.3）
//
// 纯 ES2020：不 import electron/node/platform/ui；不用 TextEncoder/DOM 类型
// （tsconfig.electron.json lib 仅 ES2020）。UTF-8 字节计量经注入的
// utf8ByteLength 提供（渲染层 TextEncoder / 主进程 Buffer.byteLength，N-5）。
// safe-regex 经注入的 SafeRegexFn 提供（regex-scan.ts 同样不静态 import）。
//
// 执行时机（B-P1-4）：只在编辑器「校验」/保存前、主进程 syntax:upsert 落盘前
// 调用；预览/分析/Worker 调度路径零调用。
// ============================================================================

import { SyntaxErrorCode, type SyntaxIssue } from './errors'
import {
  MAX_PACKAGE_BYTES,
  MAX_JSON_DEPTH,
  MAX_JSON_NODES,
  MAX_VALIDATION_ISSUES,
  MAX_ID_LENGTH,
  MAX_NAME_LENGTH,
  MAX_VERSION_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_SETTINGS_PER_PACKAGE,
  MAX_SETTING_KEY_LENGTH,
  MAX_BLOCK_NAME_LENGTH,
  MAX_INLINE_ID_LENGTH,
  MAX_CONTAINER_TITLE_LENGTH,
  MIN_NESTING,
  MAX_NESTING,
  MIN_ENUM_OPTIONS,
  MAX_ENUM_OPTIONS,
  MAX_ENUM_OPTION_LENGTH,
  MIN_SETTING_MAXLENGTH,
  MAX_SETTING_MAXLENGTH,
  MAX_PATTERN_LENGTH,
  MAX_URL_TEMPLATE_LENGTH,
  SYNTAX_SCHEMA_VERSION,
} from './limits'
import {
  scanUserPattern,
  normalizeFlags,
  type SafeRegexFn,
} from './regex-scan'
import { inlinePatternMayBeInert } from './inline-start'
import type {
  SyntaxPackageSource,
  SyntaxValidationResult,
  ContainerDecl,
  ContainerTone,
  InlineRuleDecl,
  SettingDecl,
  SyntaxRegexFlags,
} from './types'

export interface ValidateOptions {
  /** UTF-8 字节计量（渲染层 TextEncoder / 主进程 Buffer.byteLength；N-5） */
  utf8ByteLength: (s: string) => number
  /** safe-regex 适配（注入；core 不静态 import） */
  safeRegex: SafeRegexFn
}

// 字段正则（全部 ASCII；集中定义便于测试）
const RE_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const RE_VERSION = /^\d+\.\d+\.\d+$/
const RE_SETTING_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,23}$/
const RE_BLOCK_NAME = /^[a-z][a-z0-9-]{0,23}$/
const RE_INLINE_ID = /^[a-z][a-z0-9-]{0,23}$/
const RE_TEMPLATE_SETTING_REF = /^\{settings\.([a-zA-Z][a-zA-Z0-9_]{0,23})\}/
const RE_URL_SCHEME_PREFIX = /^(?:https?:\/\/|\{settings\.[a-zA-Z][a-zA-Z0-9_]{0,23}\})/
const TONES: readonly ContainerTone[] = ['neutral', 'info', 'success', 'warning', 'danger']

// 原型污染危险键（任意深度 → FORBIDDEN_KEY）
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

// ---------------------------------------------------------------------------
// 问题收集器（截断到 MAX_VALIDATION_ISSUES）
// ---------------------------------------------------------------------------
class IssueCollector {
  issues: SyntaxIssue[] = []
  /** 非阻断警告（席 B P1-3 终止符起始判定等）；不影响 ok，同样截断到上限 */
  warnings: SyntaxIssue[] = []
  add (issue: SyntaxIssue): void {
    if (this.issues.length < MAX_VALIDATION_ISSUES) this.issues.push(issue)
  }
  addWarning (issue: SyntaxIssue): void {
    if (this.warnings.length < MAX_VALIDATION_ISSUES) this.warnings.push(issue)
  }
  get full (): boolean {
    return this.issues.length >= MAX_VALIDATION_ISSUES
  }
}

// ---------------------------------------------------------------------------
// N-5：JSON 解析（捕获全部异常）+ 行列号换算
// ---------------------------------------------------------------------------

/** 由 V8 JSON.parse 错误消息换算 1 基 line/col（取不到则省略） */
export function parseJsonErrorPosition (message: string, text: string): { line?: number; col?: number } {
  // 形态 A：`... at position N` / `... in JSON at position N`（可能带 `(line L column C)`）
  const posMatch = /position (\d+)/.exec(message)
  if (posMatch) {
    const offset = Number.parseInt(posMatch[1], 10)
    if (Number.isFinite(offset) && offset >= 0 && offset <= text.length) {
      const before = text.slice(0, offset)
      const line = countNewlines(before) + 1
      const lastNl = before.lastIndexOf('\n')
      const col = offset - lastNl // lastNl=-1 时 col=offset+1（1 基）
      return { line, col }
    }
    return {}
  }
  // 形态 B：`... line L column C`（无 position）
  const lcMatch = /line (\d+) column (\d+)/.exec(message)
  if (lcMatch) {
    return { line: Number.parseInt(lcMatch[1], 10), col: Number.parseInt(lcMatch[2], 10) }
  }
  return {}
}

function countNewlines (s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++
  return n
}

export type ParseResult =
  | { ok: true; value: unknown }
  | { ok: false; issues: SyntaxIssue[] }

/**
 * JSON.parse 包装（N-5）：捕获**所有**异常 ——
 *  - RangeError（超长/引擎限制/栈溢出类）→ TOO_DEEP；
 *  - SyntaxError → JSON_PARSE（按消息换算 line/col）；
 *  - 其它任何异常 → JSON_PARSE（不透传原始异常文本/堆栈）。
 * 成功后做深度/节点/禁用键迭代预扫（TOO_DEEP / FORBIDDEN_KEY）。
 */
export function parseSyntaxJson (text: string): ParseResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (e) {
    if (e instanceof RangeError) {
      return { ok: false, issues: [{ code: SyntaxErrorCode.TOO_DEEP }] }
    }
    const message = e instanceof Error ? String(e.message) : ''
    const pos = parseJsonErrorPosition(message, text)
    const issue: SyntaxIssue = { code: SyntaxErrorCode.JSON_PARSE }
    if (pos.line !== undefined) issue.line = pos.line
    if (pos.col !== undefined) issue.col = pos.col
    return { ok: false, issues: [issue] }
  }
  return preScan(value)
}

/**
 * JSON.parse 成功后的预扫：迭代遍历（栈，避免递归栈溢出），检查
 *  - 深度 ≤ MAX_JSON_DEPTH（超 → TOO_DEEP）；
 *  - 节点数 ≤ MAX_JSON_NODES（超 → TOO_DEEP）；
 *  - 任意深度禁用键 __proto__/constructor/prototype（→ FORBIDDEN_KEY）。
 */
export function preScan (value: unknown): ParseResult {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }]
  let nodes = 0
  while (stack.length > 0) {
    const frame = stack.pop() as { node: unknown; depth: number }
    const { node, depth } = frame
    if (depth > MAX_JSON_DEPTH) return { ok: false, issues: [{ code: SyntaxErrorCode.TOO_DEEP }] }
    nodes++
    if (nodes > MAX_JSON_NODES) return { ok: false, issues: [{ code: SyntaxErrorCode.TOO_DEEP }] }
    if (node === null || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) stack.push({ node: node[i], depth: depth + 1 })
    } else {
      const obj = node as Record<string, unknown>
      const keys = Object.keys(obj)
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]
        if (FORBIDDEN_KEYS.has(key)) {
          return { ok: false, issues: [{ code: SyntaxErrorCode.FORBIDDEN_KEY, path: key }] }
        }
        stack.push({ node: obj[key], depth: depth + 1 })
      }
    }
  }
  return { ok: true, value }
}

// ---------------------------------------------------------------------------
// settings 声明校验（B-P0-3 空默认值强制）
// ---------------------------------------------------------------------------

function isPlainObject (v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function validateSettingDecl (
  key: string,
  decl: unknown,
  path: string,
  ic: IssueCollector,
): SettingDecl | null {
  if (!isPlainObject(decl)) {
    ic.add({ code: SyntaxErrorCode.TYPE, path })
    return null
  }
  const type = decl.type
  if (type !== 'string' && type !== 'boolean' && type !== 'enum') {
    ic.add({ code: SyntaxErrorCode.ENUM, path: `${path}.type`, detail: typeof type === 'string' ? type.slice(0, 16) : 0 })
    return null
  }

  const allowed = new Set<string>(['type'])
  if (type === 'string') {
    allowed.add('default')
    allowed.add('maxLength')
  } else if (type === 'boolean') {
    allowed.add('default')
  } else {
    // enum：禁止 default 字段（出现即 NON_EMPTY_DEFAULT）；仅允许 options
    allowed.add('options')
  }
  for (const k of Object.keys(decl)) {
    if (!allowed.has(k)) ic.add({ code: SyntaxErrorCode.UNKNOWN_FIELD, path: `${path}.${k}` })
  }

  if (type === 'string') {
    // default 省略或必须为 ""；非空字符串 → NON_EMPTY_DEFAULT
    if ('default' in decl) {
      const d = decl.default
      if (d !== '' ) {
        ic.add({ code: SyntaxErrorCode.NON_EMPTY_DEFAULT, path: `${path}.default` })
      }
    }
    if ('maxLength' in decl) {
      const ml = decl.maxLength
      if (typeof ml !== 'number' || !Number.isInteger(ml) || ml < MIN_SETTING_MAXLENGTH || ml > MAX_SETTING_MAXLENGTH) {
        ic.add({ code: SyntaxErrorCode.RANGE, path: `${path}.maxLength` })
      }
    }
    return { type: 'string', ...( 'default' in decl && decl.default === '' ? { default: '' as const } : {}), ...(typeof decl.maxLength === 'number' ? { maxLength: decl.maxLength } : {}) }
  }

  if (type === 'boolean') {
    if ('default' in decl) {
      const d = decl.default
      if (d !== false) {
        ic.add({ code: SyntaxErrorCode.NON_EMPTY_DEFAULT, path: `${path}.default` })
      }
    }
    return { type: 'boolean', ...('default' in decl && decl.default === false ? { default: false as const } : {}) }
  }

  // enum
  if ('default' in decl) {
    // 出现即拒，无论取值
    ic.add({ code: SyntaxErrorCode.NON_EMPTY_DEFAULT, path: `${path}.default` })
  }
  const options = decl.options
  if (!Array.isArray(options) || options.length < MIN_ENUM_OPTIONS || options.length > MAX_ENUM_OPTIONS) {
    ic.add({ code: SyntaxErrorCode.RANGE, path: `${path}.options` })
    return null
  }
  const seen = new Set<string>()
  for (let i = 0; i < options.length; i++) {
    const opt = options[i]
    if (typeof opt !== 'string' || opt.length < 1 || opt.length > MAX_ENUM_OPTION_LENGTH) {
      ic.add({ code: SyntaxErrorCode.TYPE, path: `${path}.options[${i}]` })
      return null
    }
    if (seen.has(opt)) {
      ic.add({ code: SyntaxErrorCode.DUPLICATE, path: `${path}.options[${i}]` })
      return null
    }
    seen.add(opt)
  }
  return { type: 'enum', options: options.slice() as string[] }
}

// ---------------------------------------------------------------------------
// blocks 条目校验
// ---------------------------------------------------------------------------

function validateContainerDecl (
  entry: unknown,
  index: number,
  seenNames: Set<string>,
  ic: IssueCollector,
): ContainerDecl | null {
  const path = `blocks[${index}]`
  if (!isPlainObject(entry)) {
    ic.add({ code: SyntaxErrorCode.TYPE, path })
    return null
  }
  const kind = entry.kind
  if (kind !== 'container') {
    ic.add({ code: SyntaxErrorCode.UNSUPPORTED_RULE, path: `${path}.kind` })
    return null
  }
  const allowed = new Set(['kind', 'name', 'title', 'tone', 'maxNesting'])
  for (const k of Object.keys(entry)) {
    if (!allowed.has(k)) ic.add({ code: SyntaxErrorCode.UNKNOWN_FIELD, path: `${path}.${k}` })
  }
  if (typeof entry.name !== 'string' || !RE_BLOCK_NAME.test(entry.name) || entry.name.length > MAX_BLOCK_NAME_LENGTH) {
    ic.add({ code: SyntaxErrorCode.INVALID_ID, path: `${path}.name` })
    return null
  }
  const name = entry.name
  if (seenNames.has(name)) {
    ic.add({ code: SyntaxErrorCode.DUPLICATE, path: `${path}.name` })
    return null
  }
  seenNames.add(name)

  let title: string | undefined
  if ('title' in entry) {
    if (typeof entry.title !== 'string' || entry.title.length > MAX_CONTAINER_TITLE_LENGTH) {
      ic.add({ code: SyntaxErrorCode.RANGE, path: `${path}.title` })
    } else {
      title = entry.title
    }
  }

  let tone: ContainerTone = 'neutral'
  if ('tone' in entry) {
    const t = entry.tone
    if (typeof t === 'string' && (TONES as readonly string[]).includes(t)) {
      tone = t as ContainerTone
    } else {
      ic.add({ code: SyntaxErrorCode.INVALID_TONE, path: `${path}.tone` })
    }
  }

  let maxNesting = MAX_NESTING
  if ('maxNesting' in entry) {
    const mn = entry.maxNesting
    if (typeof mn === 'number' && Number.isInteger(mn) && mn >= MIN_NESTING && mn <= MAX_NESTING) {
      maxNesting = mn
    } else {
      ic.add({ code: SyntaxErrorCode.RANGE, path: `${path}.maxNesting` })
    }
  }

  return { kind: 'container', name, ...(title !== undefined ? { title } : {}), tone, maxNesting }
}

// ---------------------------------------------------------------------------
// action.url 模板文法校验（§4.1）
// ---------------------------------------------------------------------------

/**
 * 校验 action.url 模板：
 *  - 开头须 http://、https:// 或 {settings.<key>}（否则 TEMPLATE_SCHEME）；
 *  - 只允许字面量、{settings.<key>}（key 须已声明，否则 SETTING_REF）、$1..$9；
 *  - 其它 {...}、$0、$k<name>、{{、反斜杠转义、裸 $ → TEMPLATE_SYNTAX。
 * 返回 null 表示通过，否则返回首个问题。
 */
export function validateUrlTemplate (url: string, settingKeys: Set<string>, path: string): SyntaxIssue | null {
  if (typeof url !== 'string' || url.length < 1 || url.length > MAX_URL_TEMPLATE_LENGTH) {
    return { code: SyntaxErrorCode.RANGE, path }
  }
  if (!RE_URL_SCHEME_PREFIX.test(url)) {
    return { code: SyntaxErrorCode.TEMPLATE_SCHEME, path }
  }
  let i = 0
  while (i < url.length) {
    const ch = url[i]
    if (ch === '{') {
      if (url[i + 1] === '{') return { code: SyntaxErrorCode.TEMPLATE_SYNTAX, path } // {{ 禁止
      const m = RE_TEMPLATE_SETTING_REF.exec(url.slice(i))
      if (!m) return { code: SyntaxErrorCode.TEMPLATE_SYNTAX, path } // 其它 {...} 禁止
      if (!settingKeys.has(m[1])) return { code: SyntaxErrorCode.SETTING_REF, path, detail: m[1] }
      i += m[0].length
    } else if (ch === '$') {
      const next = url[i + 1]
      if (next !== undefined && next >= '1' && next <= '9') {
        i += 2 // $1..$9（$10 = $1 + 字面 '0'，'0' 下轮按字面量处理）
      } else {
        return { code: SyntaxErrorCode.TEMPLATE_SYNTAX, path } // $0/$k/裸 $
      }
    } else if (ch === '\\') {
      return { code: SyntaxErrorCode.TEMPLATE_SYNTAX, path } // 反斜杠转义禁止
    } else {
      i++ // 字面量
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// inline 条目校验
// ---------------------------------------------------------------------------

function validateInlineDecl (
  entry: unknown,
  index: number,
  settingKeys: Set<string>,
  seenIds: Set<string>,
  opts: ValidateOptions,
  ic: IssueCollector,
): InlineRuleDecl | null {
  const path = `inline[${index}]`
  if (!isPlainObject(entry)) {
    ic.add({ code: SyntaxErrorCode.TYPE, path })
    return null
  }
  const allowed = new Set(['id', 'pattern', 'flags', 'action'])
  for (const k of Object.keys(entry)) {
    // v1 不接受 class/exclude/limits（出现即 UNKNOWN_FIELD）
    if (!allowed.has(k)) ic.add({ code: SyntaxErrorCode.UNKNOWN_FIELD, path: `${path}.${k}` })
  }

  if (typeof entry.id !== 'string' || !RE_INLINE_ID.test(entry.id) || entry.id.length > MAX_INLINE_ID_LENGTH) {
    ic.add({ code: SyntaxErrorCode.INVALID_ID, path: `${path}.id` })
    return null
  }
  const id = entry.id
  if (seenIds.has(id)) {
    ic.add({ code: SyntaxErrorCode.DUPLICATE, path: `${path}.id` })
    return null
  }
  seenIds.add(id)

  if (typeof entry.pattern !== 'string' || entry.pattern.length < 1 || entry.pattern.length > MAX_PATTERN_LENGTH) {
    ic.add({ code: SyntaxErrorCode.RANGE, path: `${path}.pattern` })
    return null
  }
  const pattern = entry.pattern

  const flags = normalizeFlags(typeof entry.flags === 'string' ? entry.flags : '')
  if (flags === null) {
    ic.add({ code: SyntaxErrorCode.REGEX_FLAGS, path: `${path}.flags`, detail: typeof entry.flags === 'string' ? entry.flags.slice(0, 8) : 0 })
    return null
  }

  // 静态扫描（注入 safe-regex；N-8 结论缓存）
  const scan = scanUserPattern(pattern, flags, { safeRegex: opts.safeRegex })
  if (!scan.ok) {
    if (scan.issue) {
      const issue = { ...scan.issue, path: scan.issue.path ?? `${path}.pattern` }
      ic.add(issue)
    }
    return null
  }

  // 席 B P1-3：模式核心首字符集与 markdown-it 终止符/空白集无交集（inline-start）
  // → 正文 text run 中部永不命中（静默失效）。**非阻断警告**：方案 §9 锁定
  // TODO/CVE/中文起始为合法模式（regex-scan 必须通过），不拒绝导入，仅提示用户
  // 该模式建议以 # 等终止符起始方能在正文生效。
  if (inlinePatternMayBeInert(pattern)) {
    ic.addWarning({ code: SyntaxErrorCode.INLINE_TERMINATOR, path: `${path}.pattern` })
  }

  let action: InlineRuleDecl['action']
  if ('action' in entry && entry.action !== undefined) {
    const act = entry.action
    if (!isPlainObject(act)) {
      ic.add({ code: SyntaxErrorCode.TYPE, path: `${path}.action` })
      return null
    }
    const actAllowed = new Set(['type', 'url'])
    for (const k of Object.keys(act)) {
      if (!actAllowed.has(k)) ic.add({ code: SyntaxErrorCode.UNKNOWN_FIELD, path: `${path}.action.${k}` })
    }
    if (act.type !== 'openUrl') {
      ic.add({ code: SyntaxErrorCode.UNSUPPORTED_RULE, path: `${path}.action.type` })
      return null
    }
    if (typeof act.url !== 'string') {
      ic.add({ code: SyntaxErrorCode.TYPE, path: `${path}.action.url` })
      return null
    }
    const tplIssue = validateUrlTemplate(act.url, settingKeys, `${path}.action.url`)
    if (tplIssue) {
      ic.add(tplIssue)
      return null
    }
    action = { type: 'openUrl', url: act.url }
  }

  return { id, pattern, flags, ...(action ? { action } : {}) }
}

// ---------------------------------------------------------------------------
// 主校验入口
// ---------------------------------------------------------------------------

/**
 * 校验语法包。input 可为文本（先 parseSyntaxJson）或已解析对象。
 * 返回 { ok, issues, source? }；ok 时 source 为规范化后的包内容。
 * 最多返回 MAX_VALIDATION_ISSUES 条问题。
 */
export function validateSyntaxPackage (
  input: string | unknown,
  opts: ValidateOptions,
): SyntaxValidationResult {
  const ic = new IssueCollector()

  // 字节上限（N-5：注入 utf8ByteLength；主进程 Buffer.byteLength / 渲染层 TextEncoder）
  const textForBytes = typeof input === 'string' ? input : safeStringify(input)
  if (opts.utf8ByteLength(textForBytes) > MAX_PACKAGE_BYTES) {
    return { ok: false, issues: [{ code: SyntaxErrorCode.TOO_LARGE, detail: MAX_PACKAGE_BYTES }] }
  }

  // 解析（字符串输入）或直接使用对象
  let value: unknown
  if (typeof input === 'string') {
    const parsed = parseSyntaxJson(input)
    if (!parsed.ok) return { ok: false, issues: parsed.issues }
    value = parsed.value
  } else {
    // 对象输入：仍做预扫（深度/节点/禁键），防主进程收到恶意结构
    const scanned = preScan(input)
    if (!scanned.ok) return { ok: false, issues: scanned.issues }
    value = input
  }

  if (!isPlainObject(value)) {
    return { ok: false, issues: [{ code: SyntaxErrorCode.TYPE, path: '$' }] }
  }

  // 顶层白名单
  const topLevelAllowed = new Set(['schemaVersion', 'id', 'name', 'version', 'description', 'settings', 'blocks', 'inline'])
  for (const k of Object.keys(value)) {
    if (!topLevelAllowed.has(k)) ic.add({ code: SyntaxErrorCode.UNKNOWN_FIELD, path: k })
  }

  // schemaVersion
  if (value.schemaVersion !== SYNTAX_SCHEMA_VERSION) {
    ic.add({ code: SyntaxErrorCode.SCHEMA_VERSION, path: 'schemaVersion', detail: typeof value.schemaVersion === 'number' ? value.schemaVersion : 0 })
  }

  // id
  if (typeof value.id !== 'string' || !RE_ID.test(value.id) || value.id.length > MAX_ID_LENGTH) {
    ic.add({ code: SyntaxErrorCode.INVALID_ID, path: 'id' })
  }
  // name
  if (typeof value.name !== 'string' || value.name.length < 1 || value.name.length > MAX_NAME_LENGTH) {
    ic.add({ code: SyntaxErrorCode.RANGE, path: 'name' })
  }
  // version
  if (typeof value.version !== 'string' || !RE_VERSION.test(value.version) || value.version.length > MAX_VERSION_LENGTH) {
    ic.add({ code: SyntaxErrorCode.INVALID_VERSION, path: 'version' })
  }
  // description（可选）
  if ('description' in value && value.description !== undefined) {
    if (typeof value.description !== 'string' || value.description.length > MAX_DESCRIPTION_LENGTH) {
      ic.add({ code: SyntaxErrorCode.RANGE, path: 'description' })
    }
  }

  // settings（可选，≤16 项）
  const settingKeys = new Set<string>()
  let settings: Record<string, SettingDecl> | undefined
  if ('settings' in value && value.settings !== undefined) {
    const s = value.settings
    if (!isPlainObject(s)) {
      ic.add({ code: SyntaxErrorCode.TYPE, path: 'settings' })
    } else {
      const keys = Object.keys(s)
      if (keys.length > MAX_SETTINGS_PER_PACKAGE) {
        ic.add({ code: SyntaxErrorCode.RANGE, path: 'settings' })
      }
      const out: Record<string, SettingDecl> = {}
      for (const key of keys) {
        if (!RE_SETTING_KEY.test(key) || key.length > MAX_SETTING_KEY_LENGTH) {
          ic.add({ code: SyntaxErrorCode.INVALID_ID, path: `settings.${key}` })
          continue
        }
        const decl = validateSettingDecl(key, s[key], `settings.${key}`, ic)
        if (decl) {
          out[key] = decl
          settingKeys.add(key)
        }
      }
      settings = out
    }
  }

  // blocks（可选，≤16）与 inline（可选，≤16）
  let blocks: ContainerDecl[] | undefined
  if ('blocks' in value && value.blocks !== undefined) {
    const b = value.blocks
    if (!Array.isArray(b)) {
      ic.add({ code: SyntaxErrorCode.TYPE, path: 'blocks' })
    } else {
      if (b.length > 16) ic.add({ code: SyntaxErrorCode.RANGE, path: 'blocks' })
      const seenNames = new Set<string>()
      const out: ContainerDecl[] = []
      for (let i = 0; i < b.length; i++) {
        const decl = validateContainerDecl(b[i], i, seenNames, ic)
        if (decl) out.push(decl)
      }
      blocks = out
    }
  }

  let inline: InlineRuleDecl[] | undefined
  if ('inline' in value && value.inline !== undefined) {
    const r = value.inline
    if (!Array.isArray(r)) {
      ic.add({ code: SyntaxErrorCode.TYPE, path: 'inline' })
    } else {
      if (r.length > 16) ic.add({ code: SyntaxErrorCode.RANGE, path: 'inline' })
      const seenIds = new Set<string>()
      const out: InlineRuleDecl[] = []
      for (let i = 0; i < r.length; i++) {
        const decl = validateInlineDecl(r[i], i, settingKeys, seenIds, opts, ic)
        if (decl) out.push(decl)
      }
      inline = out
    }
  }

  // blocks 与 inline 至少一个非空
  const hasBlocks = Array.isArray(blocks) && blocks.length > 0
  const hasInline = Array.isArray(inline) && inline.length > 0
  if (!hasBlocks && !hasInline) {
    ic.add({ code: SyntaxErrorCode.EMPTY_PACK })
  }

  if (ic.issues.length > 0) {
    return { ok: false, issues: ic.issues }
  }

  const source: SyntaxPackageSource = {
    schemaVersion: SYNTAX_SCHEMA_VERSION,
    id: value.id as string,
    name: value.name as string,
    version: value.version as string,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    ...(settings ? { settings } : {}),
    ...(blocks ? { blocks } : {}),
    ...(inline ? { inline } : {}),
  }
  return {
    ok: true,
    issues: [],
    ...(ic.warnings.length > 0 ? { warnings: ic.warnings } : {}),
    source,
  }
}

function safeStringify (v: unknown): string {
  try {
    return JSON.stringify(v)
  } catch {
    return ''
  }
}