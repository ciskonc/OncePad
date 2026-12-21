// ============================================================================
// core/syntax/inline-plugin.ts —— M5 L0 行内装饰插件（方案 v2.1 §6.2）
//
// 注册 md.inline.ruler.before('text', 'op_syntax_inline', fn)：在普通行内文本中
// 按 analyzer 产出的查表（env.__opSyntax.tables）装饰 span / openUrl link。
// **不执行用户正则**（正则只在 Worker 预跑；主线程只查表），故无 ReDoS 风险。
//
// 安全边界（D-M5-02/06/07、N-1、N-3）：
//   - linkLevel>0 拒绝（链接文字内不装饰，杜绝嵌套 <a>）；
//   - 保留起始符守卫（内建语法起始/终止字符与空白处不触发，交回内建规则）；
//   - 装饰硬上限 MAX_DECORATIONS_PER_DOC=8000：实际产出装饰 token 计数硬封顶，
//     触顶后剩余匹配不装饰、按原文纯文本（N-1）；
//   - 每规则每 StateInline 计数 MAX_MATCHES_PER_TOKEN=200（与 Worker 同口径）；
//   - <a> 只输出 class 与 href；href 由 resolveActionUrl 主线程重算并校验
//     http:/https:（不信任 Worker），非法降级纯 span；文本经 escapeHtml。
//
// 纯渲染层模块；不 import electron / node:* / platform / ui。
// ============================================================================

import type MarkdownIt from 'markdown-it'
import { escapeHtml } from './blocks-plugin'
import { MAX_DECORATIONS_PER_DOC, MAX_MATCHES_PER_TOKEN, MAX_URL_LENGTH } from './limits'
import type { RuntimeInlineRule, InlineAction, SyntaxSettingValues } from './types'

// ---------------------------------------------------------------------------
// 查表结构（analyzer 产出契约；inline-plugin 消费）
// ---------------------------------------------------------------------------

/** 单条匹配（核心文本区间；start/len 为 content 内 UTF-16 偏移/长度） */
export interface InlineRuleMatch {
  start: number
  len: number
  /** 位置捕获 1..9（leadGuard 时 $1=核心完整文本） */
  captures: string[]
}

/** 单条规则在某个 unique content 上的查表条目（matches 按 start 升序） */
export interface InlineRuleTable {
  ruleKey: string
  pkgId: string
  ruleId: string
  action?: InlineAction
  leadGuard: boolean
  matches: InlineRuleMatch[]
}

/**
 * env.__opSyntax.tables：unique content 文本 → 该 content 上所有启用行内规则的
 * 查表条目数组（**按规则优先级排序**：启用包 id 升序 + 包内声明序）。
 * 键 = 干跑收集的 inline token content（与终渲 StateInline.src 逐一对齐，A-P0-1）。
 */
export type InlineTables = Map<string, InlineRuleTable[]>

/** 装饰计数（每次 md.render 新建；N-1 主线程硬上限） */
export interface SyntaxInlineMetrics {
  decorations: number
  droppedByDecorationCap: boolean
}

/** env.__opSyntax 形状（preview-renderer 注入） */
export interface SyntaxInlineEnv {
  tables: InlineTables
  /**
   * 包级参数值（pkgId → values）。多包语义：渲染器按 rule.pkgId 取对应包的
   * values 传入 resolveActionUrl（避免跨包同名 key 冲突）。
   */
  values: Record<string, SyntaxSettingValues>
  rules: RuntimeInlineRule[]
  metrics: SyntaxInlineMetrics
}

// ---------------------------------------------------------------------------
// URL 模板展开与校验（§4.1；单次扫描，展开值不做二次模板解析）
// ---------------------------------------------------------------------------

/**
 * 展开 action.url 模板：{settings.<key>} → 用户值（未填/非 string 即 ""）；
 * $1..$9 → 位置捕获（越界即 ""）。单次扫描：替换值原样输出，不再被扫描
 * （用户填 {settings.x} 或 $1 也只是字面字符）。
 */
export function expandTemplate (
  template: string,
  values: SyntaxSettingValues,
  captures: string[],
): string {
  let out = ''
  let i = 0
  while (i < template.length) {
    const ch = template[i]
    if (ch === '{' && template.startsWith('{settings.', i)) {
      const m = /^\{settings\.([a-zA-Z][a-zA-Z0-9_]{0,23})\}/.exec(template.slice(i))
      if (m) {
        const v = values[m[1]]
        out += typeof v === 'string' ? v : ''
        i += m[0].length
        continue
      }
    }
    if (ch === '$') {
      const next = template[i + 1]
      if (next !== undefined && next >= '1' && next <= '9') {
        const cap = captures[Number(next) - 1]
        out += cap !== undefined ? cap : ''
        i += 2
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

/**
 * 主线程重算 href（不信任 Worker）：展开模板 → trim → 长度 1..MAX_URL_LENGTH →
 * new URL 成功且 protocol ∈ {http:, https:}；否则返回 null（该匹配降级纯 span）。
 */
export function resolveActionUrl (
  rule: RuntimeInlineRule,
  values: SyntaxSettingValues,
  captures: string[],
): string | null {
  if (!rule.action || rule.action.type !== 'openUrl') return null
  const expanded = expandTemplate(rule.action.url, values, captures)
  const trimmed = expanded.trim()
  if (trimmed.length < 1 || trimmed.length > MAX_URL_LENGTH) return null
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return trimmed
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 保留起始符守卫（§6.2：内建语法起始/终止字符与空白处不触发 L0）
// ---------------------------------------------------------------------------

// 反引号 ` 、反斜杠 \ 、* _ ~ [ ] ! < & $ : @ （内建行内语法字符）
const GUARD_CHARS = new Set(['`', '\\', '*', '_', '~', '[', ']', '!', '<', '&', '$', ':', '@'])

function isGuardOrWhitespace (ch: string | undefined): boolean {
  if (ch === undefined || ch === '') return true
  if (GUARD_CHARS.has(ch)) return true
  // 空白 / 换行 / 制表 / 回车
  if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') return true
  return false
}

// ---------------------------------------------------------------------------
// 查表辅助
// ---------------------------------------------------------------------------

/** 在按 start 升序的 matches 中找 start === pos 的匹配（二分；无则 null） */
function findMatchAt (matches: InlineRuleMatch[], pos: number): InlineRuleMatch | null {
  let lo = 0
  let hi = matches.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = matches[mid].start
    if (s === pos) return matches[mid]
    if (s < pos) lo = mid + 1
    else hi = mid - 1
  }
  return null
}

// ---------------------------------------------------------------------------
// 插件工厂
// ---------------------------------------------------------------------------

export interface SyntaxInlinePluginOptions {
  /** 已启用的行内运行规则（优先级已排；渲染器重算 href 时按 ruleKey 回查） */
  rules: RuntimeInlineRule[]
}

export function createSyntaxInlinePlugin (
  opts: SyntaxInlinePluginOptions,
): (md: MarkdownIt) => void {
  const ruleByKey = new Map<string, RuntimeInlineRule>()
  for (const r of opts.rules) {
    if (!ruleByKey.has(r.ruleKey)) ruleByKey.set(r.ruleKey, r)
  }

  // markdown-it 的 @types 经 export = 导出，默认导入下命名空间类型不可见
  // （TS2702；见 math-plugin.ts / blocks-plugin.ts 类型策略）。规则函数为独立
  // 函数，以 any 标注 state（仅插件内部使用；运行时行为不变）。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function opSyntaxInline (state: any, silent: boolean): boolean {
    const env = state.env ? (state.env.__opSyntax as SyntaxInlineEnv | undefined) : undefined
    if (!env) return false
    // 1. 链接文字内部不装饰（杜绝嵌套 <a>）
    if (state.linkLevel > 0) return false
    // 2. 保留起始符守卫（内建规则优先，它们在各自位置整体消费）
    const ch = state.src[state.pos]
    if (isGuardOrWhitespace(ch)) return false
    // 3. 查表（content = state.src）
    const ruleTables = env.tables.get(state.src)
    if (!ruleTables || ruleTables.length === 0) return false

    // 每规则每 StateInline 计数（跨整个 content 解析；挂在 state 上）
    let counts = state.__opInlineCounts as Map<string, number> | undefined
    if (!counts) {
      counts = new Map()
      state.__opInlineCounts = counts
    }

    for (let ti = 0; ti < ruleTables.length; ti++) {
      const table = ruleTables[ti]
      const match = findMatchAt(table.matches, state.pos)
      if (!match) continue
      // 4. 每规则每 token 计数上限（超限试下一条规则）
      const cnt = counts.get(table.ruleKey) ?? 0
      if (cnt >= MAX_MATCHES_PER_TOKEN) continue
      // 5. 装饰硬上限（N-1）：额度耗尽后一律不命中（silent 与非 silent 同）
      if (env.metrics.decorations >= MAX_DECORATIONS_PER_DOC) {
        env.metrics.droppedByDecorationCap = true
        return false
      }
      // 6. 命中
      if (silent) {
        // silent 探测：额度未耗尽时只推进 pos 返回 true（不产 token / 不增计数）
        state.pos = match.start + match.len
        return true
      }
      env.metrics.decorations++
      counts.set(table.ruleKey, cnt + 1)
      const content = state.src.slice(match.start, match.start + match.len)
      const isLink = Boolean(table.action)
      const token = state.push(isLink ? 'op_inline_link' : 'op_inline_span', isLink ? 'a' : 'span', 0)
      token.content = content
      token.meta = {
        ruleKey: table.ruleKey,
        pkgId: table.pkgId,
        ruleId: table.ruleId,
        ...(isLink ? { captures: match.captures } : {}),
      }
      state.pos = match.start + match.len
      return true
    }
    return false
  }

  return function syntaxInlinePlugin (md: MarkdownIt): void {
    md.inline.ruler.before('text', 'op_syntax_inline', opSyntaxInline)

    // 渲染器：span → 纯装饰（无 href）
    md.renderer.rules.op_inline_span = (tokens, idx) => {
      const t = tokens[idx]
      const meta = t.meta as { ruleId: string } | undefined
      const ruleId = meta ? escapeHtml(meta.ruleId) : ''
      return '<span class="op-syn-inline op-inline-' + ruleId + '">' + escapeHtml(t.content) + '</span>'
    }

    // 渲染器：link → 主线程重算 href（不信任 Worker）；非法/未填降级 span
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    md.renderer.rules.op_inline_link = (tokens, idx, _options, env: any) => {
      const t = tokens[idx]
      const meta = t.meta as { ruleKey: string; ruleId: string; captures: string[] } | undefined
      const ruleId = meta ? escapeHtml(meta.ruleId) : ''
      let href: string | null = null
      const synEnv = env ? (env.__opSyntax as SyntaxInlineEnv | undefined) : undefined
      if (meta && synEnv) {
        const rule = ruleByKey.get(meta.ruleKey)
        // 按规则所属包取 values（多包语义）
        if (rule) href = resolveActionUrl(rule, synEnv.values[rule.pkgId] ?? {}, meta.captures)
      }
      if (href !== null) {
        // <a> 只输出 class 与 href（无 target/rel/download/style/事件属性）
        return (
          '<a class="op-syn-inline op-link op-inline-' + ruleId + '" href="' + escapeHtml(href) + '">' +
          escapeHtml(t.content) +
          '</a>'
        )
      }
      // 降级纯装饰 span（参数未填/非法 URL/非 http(s)）
      return '<span class="op-syn-inline op-inline-' + ruleId + '">' + escapeHtml(t.content) + '</span>'
    }
  }
}