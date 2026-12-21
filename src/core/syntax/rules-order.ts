// ============================================================================
// core/syntax/rules-order.ts —— M5 L0 运行表优先级与外链域名摘要（方案 v2.1 §6.2/§6.3）
//
// 纯函数：不 import electron/node/platform/ui，不发起任何网络请求（仅字符串 +
// new URL 解析）。被渲染层启用确认/参数区与运行表构建共用。
//
// 优先级（D-M5 / §6.2）：启用包按 id 升序（UTF-16 码元比较），包内按声明顺序。
// N-6：changedOrigins 比较新旧参数值的生效 origin，仅 origin 变化才提示。
// ============================================================================

import { deriveLeadGuard, patternHash } from './regex-scan'
import type {
  SyntaxEntry,
  SyntaxPackageSource,
  SyntaxSettingValues,
  RuntimeBlockRule,
  RuntimeInlineRule,
  ContainerTone,
} from './types'
import { MAX_NESTING } from './limits'

// ---------------------------------------------------------------------------
// 运行表构建（启用包按 id 升序 + 包内声明序）
// ---------------------------------------------------------------------------

/** 启用且非 invalid 的包，按 source.id 升序（UTF-16 码元比较） */
function enabledPackagesSorted (entries: SyntaxEntry[]): SyntaxEntry[] {
  return entries
    .filter((e) => e.enabled && !e.invalid)
    .slice()
    .sort((a, b) => (a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0))
}

/** 块容器运行表（供 blocks-plugin 查表） */
export function buildRuntimeBlockRules (entries: SyntaxEntry[]): RuntimeBlockRule[] {
  const out: RuntimeBlockRule[] = []
  for (const e of enabledPackagesSorted(entries)) {
    const blocks = e.source.blocks ?? []
    for (const b of blocks) {
      out.push({
        pkgId: e.source.id,
        name: b.name,
        title: b.title ?? '',
        tone: (b.tone ?? 'neutral') as ContainerTone,
        maxNesting: b.maxNesting ?? MAX_NESTING,
      })
    }
  }
  return out
}

/**
 * 行内运行表（供 inline-plugin / analyzer 查表）。携带已校验 pattern/flags 与
 * 派生标志（leadGuard/patternHash/ruleKey）；运行时零调用 safe-regex（B-P1-4）。
 */
export function buildRuntimeInlineRules (entries: SyntaxEntry[]): RuntimeInlineRule[] {
  const out: RuntimeInlineRule[] = []
  for (const e of enabledPackagesSorted(entries)) {
    const inline = e.source.inline ?? []
    for (const r of inline) {
      const ph = patternHash(r.pattern, r.flags)
      out.push({
        pkgId: e.source.id,
        ruleId: r.id,
        pattern: r.pattern,
        flags: r.flags,
        leadGuard: deriveLeadGuard(r.pattern),
        patternHash: ph,
        ruleKey: `${e.source.id}/${r.id}/${ph}`,
        ...(r.action ? { action: r.action } : {}),
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 外链域名摘要（B-P0-3 / U12 / N-6）
// ---------------------------------------------------------------------------

export interface ActionTargetSummary {
  ruleId: string
  /** fixed=包固定域名；from-setting=由设置项决定；unknown=无法预知 */
  kind: 'fixed' | 'from-setting' | 'unknown'
  /** kind='fixed' 时的固定 origin（scheme://host[:port]） */
  origin?: string
  /** kind='from-setting' 时的设置键 */
  settingKey?: string
  /** kind='from-setting' 且已填合法 URL 时的 origin；未填/空/非法 → null */
  settingValueOrigin?: string | null
  /** 是否「尚未填写/非法」占位（命中文本仅作装饰，不会成为链接） */
  placeholder?: boolean
}

/** 从合法 http(s) URL 提取 origin（scheme://host[:port]）；非法/非 http(s) → null */
export function extractOrigin (urlStr: string): string | null {
  try {
    const u = new URL(urlStr)
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin
    return null
  } catch {
    return null
  }
}

function fromSetting (key: string, values: SyntaxSettingValues): Omit<ActionTargetSummary, 'ruleId'> {
  const v = values[key]
  if (typeof v === 'string' && v.length > 0) {
    const origin = extractOrigin(v)
    if (origin) return { kind: 'from-setting', settingKey: key, settingValueOrigin: origin }
    return { kind: 'from-setting', settingKey: key, settingValueOrigin: null, placeholder: true }
  }
  return { kind: 'from-setting', settingKey: key, settingValueOrigin: null, placeholder: true }
}

/** 解析单条 action.url 模板的目标摘要（§6.3 步骤 2–4） */
function describeUrlTemplate (url: string, values: SyntaxSettingValues): Omit<ActionTargetSummary, 'ruleId'> {
  // 2. http(s):// 开头
  const schemeMatch = /^(https?:\/\/)/.exec(url)
  if (schemeMatch) {
    const scheme = schemeMatch[1] // 已含 '://'
    // authority：scheme:// 后到第一个 /、?、# 为止（保留 {/$ 以检测占位符）
    const rest = url.slice(scheme.length)
    let authority = ''
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i]
      if (c === '/' || c === '?' || c === '#') break
      authority += c
    }
    if (authority.length === 0) return { kind: 'unknown' }
    // authority 内含 {settings.<key>} → from-setting
    const setMatch = /\{settings\.([a-zA-Z][a-zA-Z0-9_]{0,23})\}/.exec(authority)
    if (setMatch) return fromSetting(setMatch[1], values)
    // authority 含其它占位符（$ 捕获 / 其它 {）→ unknown
    if (/[{$]/.test(authority)) return { kind: 'unknown' }
    // authority 无占位符 → fixed（scheme 已含 '://'，直接拼接）
    return { kind: 'fixed', origin: scheme + authority }
  }
  // 3. {settings.<key>} 开头（scheme 由设置值给出）
  const headMatch = /^\{settings\.([a-zA-Z][a-zA-Z0-9_]{0,23})\}/.exec(url)
  if (headMatch) return fromSetting(headMatch[1], values)
  // 4. 其它 → unknown
  return { kind: 'unknown' }
}

/**
 * 对包内每条带 openUrl 的规则给出目标域名摘要（启用确认 / 参数区用）。
 * 不使用网络/fetch，仅字符串 + new URL 解析。
 */
export function describeActionTargets (
  source: SyntaxPackageSource,
  values: SyntaxSettingValues,
): ActionTargetSummary[] {
  const out: ActionTargetSummary[] = []
  const rules = source.inline ?? []
  for (const rule of rules) {
    if (!rule.action || rule.action.type !== 'openUrl') continue
    out.push({ ruleId: rule.id, ...describeUrlTemplate(rule.action.url, values) })
  }
  return out
}

/**
 * N-6：比较新旧参数值下各 openUrl 规则的**生效 origin** 是否变化。
 * 生效 origin：fixed → 固定 origin（恒定）；from-setting → settingValueOrigin ?? null；
 * unknown → 不参与。仅 origin 变化（null→origin、originA→originB、origin→null）
 * 返回 true；仅路径/查询变化（origin 不变）返回 false；fixed/unknown 不误报。
 */
export function changedOrigins (
  source: SyntaxPackageSource,
  oldValues: SyntaxSettingValues,
  newValues: SyntaxSettingValues,
): boolean {
  const oldTargets = describeActionTargets(source, oldValues)
  const newTargets = describeActionTargets(source, newValues)
  for (let i = 0; i < oldTargets.length; i++) {
    const o = oldTargets[i]
    const n = newTargets[i]
    if (!o || !n) continue
    if (o.kind === 'unknown' || n.kind === 'unknown') continue
    const oldOrigin = o.kind === 'fixed' ? (o.origin ?? null) : (o.settingValueOrigin ?? null)
    const newOrigin = n.kind === 'fixed' ? (n.origin ?? null) : (n.settingValueOrigin ?? null)
    if (oldOrigin !== newOrigin) return true
  }
  return false
}