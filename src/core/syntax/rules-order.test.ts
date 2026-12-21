// ============================================================================
// core/syntax/rules-order.test.ts —— M5-1 运行表优先级与域名摘要契约（§9.1）
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  buildRuntimeBlockRules,
  buildRuntimeInlineRules,
  describeActionTargets,
  changedOrigins,
  extractOrigin,
} from './rules-order'
import type { SyntaxEntry, SyntaxPackageSource } from './types'

function entry(id: string, opts: { enabled?: boolean; invalid?: string; blocks?: unknown[]; inline?: unknown[] } = {}): SyntaxEntry {
  const source = {
    schemaVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    ...(opts.blocks ? { blocks: opts.blocks } : {}),
    ...(opts.inline ? { inline: opts.inline } : {}),
  } as SyntaxPackageSource
  return {
    source,
    enabled: opts.enabled ?? false,
    values: {},
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(opts.invalid ? { invalid: opts.invalid } : {}),
  }
}

describe('运行表优先级（启用包按 id 升序 + 包内声明序）', () => {
  it('过滤停用与 invalid 条目', () => {
    const entries = [
      entry('b.pack', { enabled: true, blocks: [{ kind: 'container', name: 'x' }] }),
      entry('a.pack', { enabled: false, blocks: [{ kind: 'container', name: 'y' }] }),
      entry('c.pack', { enabled: true, invalid: 'E_SYNTAX_TYPE', blocks: [{ kind: 'container', name: 'z' }] }),
    ]
    const rules = buildRuntimeBlockRules(entries)
    expect(rules.map((r) => r.pkgId)).toEqual(['b.pack'])
  })

  it('多启用包按 id 升序（UTF-16 码元），包内按声明序', () => {
    const entries = [
      entry('z.pack', { enabled: true, blocks: [{ kind: 'container', name: 'z1' }, { kind: 'container', name: 'z2' }] }),
      entry('a.pack', { enabled: true, blocks: [{ kind: 'container', name: 'a1' }, { kind: 'container', name: 'a2' }] }),
      entry('m.pack', { enabled: true, blocks: [{ kind: 'container', name: 'm1' }] }),
    ]
    const rules = buildRuntimeBlockRules(entries)
    expect(rules.map((r) => `${r.pkgId}:${r.name}`)).toEqual([
      'a.pack:a1', 'a.pack:a2', 'm.pack:m1', 'z.pack:z1', 'z.pack:z2',
    ])
  })

  it('块容器默认 tone=neutral、maxNesting=3、title=""', () => {
    const entries = [entry('p', { enabled: true, blocks: [{ kind: 'container', name: 'n' }] })]
    const rules = buildRuntimeBlockRules(entries)
    expect(rules[0]).toMatchObject({ tone: 'neutral', maxNesting: 3, title: '' })
  })

  it('行内规则携带 leadGuard/patternHash/ruleKey', () => {
    const entries = [
      entry('p', {
        enabled: true,
        inline: [
          { id: 'issue', pattern: '(?<![\\w/&#])#(\\d+)\\b', flags: 'u' },
          { id: 'fb', pattern: '(?:^|[^\\w/&#])(#(\\d+))\\b', flags: 'u' },
        ],
      }),
    ]
    const rules = buildRuntimeInlineRules(entries)
    expect(rules).toHaveLength(2)
    expect(rules[0].leadGuard).toBe(false)
    expect(rules[1].leadGuard).toBe(true)
    expect(rules[0].ruleKey).toBe(`p/issue/${rules[0].patternHash}`)
    expect(rules[0].patternHash).toMatch(/^[0-9a-f]{8}$/)
    expect(rules[0].ruleKey).not.toBe(rules[1].ruleKey)
  })
})

describe('extractOrigin', () => {
  it('提取 http(s) origin，忽略 path/query', () => {
    expect(extractOrigin('https://example.com/a/b?x=1')).toBe('https://example.com')
    expect(extractOrigin('http://localhost:8080/x')).toBe('http://localhost:8080')
  })
  it('非 http(s) / 非法 → null', () => {
    expect(extractOrigin('ftp://example.com')).toBeNull()
    expect(extractOrigin('javascript:alert(1)')).toBeNull()
    expect(extractOrigin('not a url')).toBeNull()
  })
})

function packWithUrl(url: string, settings?: Record<string, unknown>): SyntaxPackageSource {
  return {
    schemaVersion: 1,
    id: 'p',
    name: 'p',
    version: '1.0.0',
    ...(settings ? { settings: settings as SyntaxPackageSource['settings'] } : {}),
    inline: [{ id: 'r', pattern: 'x', flags: 'u', action: { type: 'openUrl', url } }],
  } as SyntaxPackageSource
}

describe('describeActionTargets（B-P0-3 / U12 域名摘要）', () => {
  it('固定域名 → kind:fixed + origin', () => {
    const src = packWithUrl('https://issues.example.com/path/$1')
    const t = describeActionTargets(src, {})
    expect(t).toHaveLength(1)
    expect(t[0]).toMatchObject({ ruleId: 'r', kind: 'fixed', origin: 'https://issues.example.com' })
  })

  it('http 固定域名', () => {
    const src = packWithUrl('http://example.com/x')
    expect(describeActionTargets(src, {})[0]).toMatchObject({ kind: 'fixed', origin: 'http://example.com' })
  })

  it('{settings.key} 开头 + 已填合法 URL → from-setting + settingValueOrigin', () => {
    const src = packWithUrl('{settings.issueBase}$1', { issueBase: { type: 'string', default: '' } })
    const t = describeActionTargets(src, { issueBase: 'https://new.example/issues/' })
    expect(t[0].kind).toBe('from-setting')
    expect(t[0].settingKey).toBe('issueBase')
    expect(t[0].settingValueOrigin).toBe('https://new.example')
    expect(t[0].placeholder).toBeUndefined()
  })

  it('{settings.key} 开头 + 未填 → from-setting + placeholder', () => {
    const src = packWithUrl('{settings.issueBase}$1', { issueBase: { type: 'string', default: '' } })
    const t = describeActionTargets(src, { issueBase: '' })
    expect(t[0]).toMatchObject({ kind: 'from-setting', settingKey: 'issueBase', settingValueOrigin: null, placeholder: true })
  })

  it('{settings.key} 开头 + 非法 URL → placeholder', () => {
    const src = packWithUrl('{settings.issueBase}$1', { issueBase: { type: 'string', default: '' } })
    const t = describeActionTargets(src, { issueBase: 'javascript:alert(1)' })
    expect(t[0]).toMatchObject({ kind: 'from-setting', settingValueOrigin: null, placeholder: true })
  })

  it('authority 含 {settings.key} → from-setting', () => {
    const src = packWithUrl('https://{settings.host}/x', { host: { type: 'string', default: '' } })
    const t = describeActionTargets(src, { host: 'api.example.com' })
    expect(t[0]).toMatchObject({ kind: 'from-setting', settingKey: 'host' })
  })

  it('authority 含 $ 捕获 → unknown', () => {
    const src = packWithUrl('https://$1.example.com/x')
    expect(describeActionTargets(src, {})[0].kind).toBe('unknown')
  })

  it('无 action 的规则不出现', () => {
    const src = {
      schemaVersion: 1, id: 'p', name: 'p', version: '1.0.0',
      inline: [{ id: 'r', pattern: 'x', flags: 'u' }],
    } as SyntaxPackageSource
    expect(describeActionTargets(src, {})).toHaveLength(0)
  })
})

describe('changedOrigins（N-6 参数域名变化）', () => {
  const src = packWithUrl('{settings.issueBase}$1', { issueBase: { type: 'string', default: '' } })

  it('null→origin（首次填写）报变化', () => {
    expect(changedOrigins(src, { issueBase: '' }, { issueBase: 'https://a.example/' })).toBe(true)
  })
  it('originA→originB（改域名）报变化', () => {
    expect(changedOrigins(src, { issueBase: 'https://a.example/' }, { issueBase: 'https://b.example/' })).toBe(true)
  })
  it('origin→null（清空/非法）报变化', () => {
    expect(changedOrigins(src, { issueBase: 'https://a.example/' }, { issueBase: '' })).toBe(true)
    expect(changedOrigins(src, { issueBase: 'https://a.example/' }, { issueBase: 'javascript:x' })).toBe(true)
  })
  it('仅路径/查询变化（origin 不变）不报', () => {
    expect(changedOrigins(src, { issueBase: 'https://a.example/x' }, { issueBase: 'https://a.example/y?q=1' })).toBe(false)
  })
  it('同值不报', () => {
    expect(changedOrigins(src, { issueBase: 'https://a.example/' }, { issueBase: 'https://a.example/' })).toBe(false)
  })
  it('fixed 域名包不误报（恒定）', () => {
    const fixed = packWithUrl('https://fixed.example.com/$1')
    expect(changedOrigins(fixed, {}, { issueBase: 'https://other.example/' })).toBe(false)
  })
  it('unknown 不参与（不误报）', () => {
    const unknown = packWithUrl('https://$1.example.com/x')
    expect(changedOrigins(unknown, {}, { issueBase: 'https://a.example/' })).toBe(false)
  })
})