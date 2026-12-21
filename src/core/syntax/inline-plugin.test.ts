// @vitest-environment jsdom
// ============================================================================
// core/syntax/inline-plugin.test.ts —— M5-2b-2 行内装饰契约（方案 §9.1）
//
// 手工构造 env.__opSyntax.tables（analyzer 产出契约），验证插件的查表装饰、
// 守卫、装饰硬上限、优先级、leadGuard 核心区间、URL 重算与降级、转义。
// 不执行用户正则（tables 由测试直接给出），故无需 Worker。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { createBaseMarkdownIt } from '../markdown/engine'
import {
  createSyntaxInlinePlugin,
  resolveActionUrl,
  expandTemplate,
  type InlineRuleTable,
  type InlineTables,
  type SyntaxInlineMetrics,
} from './inline-plugin'
import type { RuntimeInlineRule, SyntaxSettingValues } from './types'

interface RenderOut {
  html: string
  metrics: SyntaxInlineMetrics
}

function renderInline (
  text: string,
  rules: RuntimeInlineRule[],
  tables: InlineTables,
  // 包级参数值（pkgId → values）；rule() 的 pkgId='p'
  values: Record<string, SyntaxSettingValues> = {},
): RenderOut {
  const md = createBaseMarkdownIt(true, false)
  md.use(createSyntaxInlinePlugin({ rules }))
  const metrics: SyntaxInlineMetrics = { decorations: 0, droppedByDecorationCap: false }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const env: any = {
    __opSyntax: { tables, values, rules, metrics },
  }
  return { html: md.render(text, env), metrics }
}

function rule (over: Partial<RuntimeInlineRule> & { ruleId: string }): RuntimeInlineRule {
  return {
    pkgId: 'p',
    pattern: 'x',
    flags: 'u',
    leadGuard: false,
    patternHash: 'h',
    ruleKey: `p/${over.ruleId}/h`,
    ...over,
  }
}

describe('行内装饰基本渲染', () => {
  it('无 action 规则 → 纯装饰 span（宿主类名）', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'dec' })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: [{ start: 4, len: 4, captures: [] }] },
    ]]])
    const { html } = renderInline(content, [r], tables)
    expect(html).toContain('<span class="op-syn-inline op-inline-dec">#123</span>')
  })

  it('openUrl 规则 + 已填参数 → <a> 链接（href 主线程重算）', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: '{settings.issueBase}$1' } })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['123'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables, { p: { issueBase: 'https://example.com/issues/' } })
    expect(html).toContain('<a class="op-syn-inline op-link op-inline-issue" href="https://example.com/issues/123">#123</a>')
  })

  it('<a> 只输出 class 与 href（无 target/rel/download/style）', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: 'https://a.com/$1' } })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['1'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables)
    expect(html).toContain('href="https://a.com/1"')
    expect(html).not.toContain('target=')
    expect(html).not.toContain('rel=')
    expect(html).not.toContain('download=')
    expect(html).not.toContain('style=')
  })

  it('参数未填 → 降级纯 span（无 href）', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: '{settings.issueBase}$1' } })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['123'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables, { p: { issueBase: '' } })
    expect(html).not.toContain('<a ')
    expect(html).toContain('<span class="op-syn-inline op-inline-issue">#123</span>')
  })

  it('非法 URL（javascript:）→ 降级 span', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: '{settings.issueBase}$1' } })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['123'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables, { p: { issueBase: 'javascript:alert(1)' } })
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('<span class="op-syn-inline op-inline-issue">#123</span>')
  })
})

describe('排除口径（结构保证，D-M5-06）', () => {
  it('行内代码内不装饰（反引号守卫 + backticks 先消费）', () => {
    const r = rule({ ruleId: 'dec' })
    // 即便 tables 给出 code 内的「匹配」，backticks 规则先消费，op_syntax_inline 不触发
    const tables: InlineTables = new Map([['#123', [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: [{ start: 0, len: 4, captures: [] }] },
    ]]])
    const { html } = renderInline('`#123`', [r], tables)
    expect(html).toContain('<code>')
    expect(html).not.toContain('op-syn-inline')
  })

  it('链接文字内不装饰（linkLevel 守卫，杜绝嵌套 <a>）', () => {
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: 'https://a.com/$1' } })
    const tables: InlineTables = new Map([['see #123', [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['123'] }] },
    ]]])
    const { html } = renderInline('[see #123](https://x.com)', [r], tables)
    expect(html).not.toContain('op-syn-inline')
    expect(html).not.toContain('op-link')
    expect(html).toContain('see #123')
  })

  it('转义 \\#123 不装饰（反斜杠守卫）', () => {
    const r = rule({ ruleId: 'dec' })
    const tables: InlineTables = new Map([['#123', [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: [{ start: 0, len: 4, captures: [] }] },
    ]]])
    const { html } = renderInline('\\#123', [r], tables)
    expect(html).not.toContain('op-syn-inline')
  })

  it('强调内部普通文本可装饰（预期）', () => {
    const r = rule({ ruleId: 'dec' })
    // StateInline.src 是整段 '**#123**'（强调定界符也在内）；'#' 在偏移 2
    const tables: InlineTables = new Map([['**#123**', [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: [{ start: 2, len: 4, captures: [] }] },
    ]]])
    const { html } = renderInline('**#123**', [r], tables)
    expect(html).toContain('<strong>')
    expect(html).toContain('<span class="op-syn-inline op-inline-dec">#123</span>')
  })
})

describe('每 token 每规则计数上限（MAX_MATCHES_PER_TOKEN=200）', () => {
  it('单 token 250 候选 → 仅装饰前 200（与 Worker maxPerContent 同口径）', () => {
    const n = 250
    const parts: string[] = []
    const matches = []
    for (let i = 0; i < n; i++) {
      parts.push('#x')
      matches.push({ start: i * 3, len: 2, captures: [] })
    }
    const content = parts.join(' ')
    const r = rule({ ruleId: 'dec' })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches },
    ]]])
    const { metrics } = renderInline(content, [r], tables)
    expect(metrics.decorations).toBe(200)
    // 文档级上限（8000）未触及
    expect(metrics.droppedByDecorationCap).toBe(false)
  })
})

describe('N-1 装饰硬上限（MAX_DECORATIONS_PER_DOC=8000，文档级跨 token）', () => {
  // 文档级计数跨多个 inline token（每段落一个 StateInline，各自享有每规则 200，
  // 但共享 env.metrics.decorations）；重复段落样本 = N-1 的核心防御场景。
  it('170 段落 × 每段 50 匹配（候选 8500）→ 实际装饰恰 8000、触顶标记', () => {
    const paraParts: string[] = []
    const paraMatches = []
    for (let i = 0; i < 50; i++) {
      paraParts.push('#x')
      paraMatches.push({ start: i * 3, len: 2, captures: [] })
    }
    const paraContent = paraParts.join(' ')
    // 170 个相同段落（空行分隔 → 各自独立 inline token / StateInline）
    const text = Array.from({ length: 170 }, () => paraContent).join('\n\n')
    const r = rule({ ruleId: 'dec' })
    const tables: InlineTables = new Map([[paraContent, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: paraMatches },
    ]]])
    const { html, metrics } = renderInline(text, [r], tables)
    expect(metrics.decorations).toBe(8000)
    expect(metrics.droppedByDecorationCap).toBe(true)
    const spanCount = (html.match(/op-syn-inline/g) || []).length
    expect(spanCount).toBe(8000)
  })

  it('候选恰 8000（160 段落 × 50）→ 全装饰、无触顶', () => {
    const paraParts: string[] = []
    const paraMatches = []
    for (let i = 0; i < 50; i++) {
      paraParts.push('#x')
      paraMatches.push({ start: i * 3, len: 2, captures: [] })
    }
    const paraContent = paraParts.join(' ')
    const text = Array.from({ length: 160 }, () => paraContent).join('\n\n')
    const r = rule({ ruleId: 'dec' })
    const tables: InlineTables = new Map([[paraContent, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'dec', leadGuard: false, matches: paraMatches },
    ]]])
    const { metrics } = renderInline(text, [r], tables)
    expect(metrics.decorations).toBe(8000)
    expect(metrics.droppedByDecorationCap).toBe(false)
  })
})

describe('优先级与 leadGuard', () => {
  it('同位置多规则按优先级只出现胜出规则', () => {
    const content = 'see #123 now'
    const rA = rule({ ruleId: 'aaa' })
    const rB = rule({ ruleId: 'bbb' })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: rA.ruleKey, pkgId: 'p', ruleId: 'aaa', leadGuard: false, matches: [{ start: 4, len: 4, captures: [] }] },
      { ruleKey: rB.ruleKey, pkgId: 'p', ruleId: 'bbb', leadGuard: false, matches: [{ start: 4, len: 4, captures: [] }] },
    ]]])
    const { html } = renderInline(content, [rA, rB], tables)
    expect(html).toContain('op-inline-aaa')
    expect(html).not.toContain('op-inline-bbb')
  })

  it('leadGuard 核心区间：守卫字符不入装饰文本', () => {
    // 回退规则核心为 '#' 起；前导空格（守卫）在装饰外
    const content = 'see #123 now'
    const r = rule({ ruleId: 'fb', leadGuard: true })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'fb', leadGuard: true, matches: [{ start: 4, len: 4, captures: ['#123', '123'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables)
    expect(html).toContain('<span class="op-syn-inline op-inline-fb">#123</span>')
    // 前导空格仍在 span 外（普通文本）
    expect(html).toMatch(/see <span/)
  })
})

describe('resolveActionUrl / expandTemplate（§4.1 模板文法）', () => {
  it('expandTemplate 展开 {settings.key} 与 $1..$9', () => {
    expect(expandTemplate('{settings.a}$1', { a: 'https://x/' }, ['123'])).toBe('https://x/123')
    expect(expandTemplate('https://y.com/$2', {}, ['a', 'b'])).toBe('https://y.com/b')
  })
  it('expandTemplate 单次扫描：展开值不二次解析', () => {
    // {settings.a} 展开为字面 '$1'（值），模板的 $1 再展开为捕获 → '$1123'
    expect(expandTemplate('{settings.a}$1', { a: '$1' }, ['123'])).toBe('$1123')
  })
  it('expandTemplate 未填设置 → ""', () => {
    expect(expandTemplate('{settings.a}$1', {}, ['9'])).toBe('9')
  })
  it('resolveActionUrl 合法 http(s) → trimmed url', () => {
    const r = rule({ ruleId: 'x', action: { type: 'openUrl', url: 'https://a.com/$1' } })
    expect(resolveActionUrl(r, {}, ['1'])).toBe('https://a.com/1')
  })
  it('resolveActionUrl 非法 scheme / 未填 / 超长 → null', () => {
    const rJs = rule({ ruleId: 'x', action: { type: 'openUrl', url: '{settings.a}$1' } })
    expect(resolveActionUrl(rJs, { a: 'javascript:alert(1)' }, ['1'])).toBeNull()
    expect(resolveActionUrl(rJs, { a: '' }, ['1'])).toBeNull()
    const rLong = rule({ ruleId: 'x', action: { type: 'openUrl', url: 'https://a.com/' + 'x'.repeat(3000) } })
    expect(resolveActionUrl(rLong, {}, [])).toBeNull()
  })
  it('resolveActionUrl 无 action → null', () => {
    const r = rule({ ruleId: 'x' })
    expect(resolveActionUrl(r, {}, [])).toBeNull()
  })
})

describe('注入转义', () => {
  it('捕获含 HTML 探针 → 转义（无 script/img 注入）', () => {
    const content = 'see #123 now'
    const r = rule({ ruleId: 'issue', action: { type: 'openUrl', url: 'https://a.com/$1' } })
    const tables: InlineTables = new Map([[content, [
      { ruleKey: r.ruleKey, pkgId: 'p', ruleId: 'issue', action: r.action, leadGuard: false, matches: [{ start: 4, len: 4, captures: ['<img src=x onerror=alert(1)>'] }] },
    ]]])
    const { html } = renderInline(content, [r], tables)
    // 捕获不得成为 HTML 元素或事件属性；只能留在 href 值内（已转义）或降级 span。
    // （href 内的字面 onerror= 是 URL 文本、非属性；关键是无 <img 元素、无危险协议 href）
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('data:text')
  })
})