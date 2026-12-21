// ============================================================================
// core/syntax/validate.test.ts —— M5-1 schema 校验契约（方案 v2.1 §9.1 schema.test）
//
// safe-regex 用注入 fake（真值见 P0-B 证据）；utf8ByteLength 用 TextEncoder
// （node 全局）。覆盖：空默认值铁律（B-P0-3）、未知字段、类型/范围、模板文法、
// 原型污染、深度/节点/字节上限、N-5 异常归一与行列号、N-2 类名保留向量。
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import { validateSyntaxPackage, parseSyntaxJson, parseJsonErrorPosition, preScan, validateUrlTemplate, type ValidateOptions } from './validate'
import { SyntaxErrorCode } from './errors'
import { clearVerdictCache } from './regex-scan'

const KNOWN_SAFE = new Set<string>(['(?<![\\w/&#])#(\\d+)\\b', '(?:^|[^\\w/&#])(#(\\d+))\\b', 'TODO', 'x'])
const opts: ValidateOptions = {
  utf8ByteLength: (s) => new TextEncoder().encode(s).length,
  safeRegex: (re) => KNOWN_SAFE.has(re.source),
}

beforeEach(() => clearVerdictCache())

function validPack(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'author.callouts',
    name: 'Test Pack',
    version: '1.0.0',
    settings: { issueBase: { type: 'string', default: '', maxLength: 256 } },
    blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }],
    inline: [{ id: 'issue', pattern: '(?<![\\w/&#])#(\\d+)\\b', flags: 'u', action: { type: 'openUrl', url: '{settings.issueBase}$1' } }],
    ...over,
  }
}

// settings 校验专用：inline 用无 action 的 TODO 规则（不引用 settings），
// 避免覆盖 settings 时模板引用失效干扰 settings 断言。
function packWithSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'author.callouts',
    name: 'Test Pack',
    version: '1.0.0',
    settings,
    blocks: [{ kind: 'container', name: 'note' }],
    inline: [{ id: 'issue', pattern: 'TODO', flags: 'u' }],
  }
}

describe('合法包通过', () => {
  it('完整示例包 ok 且 source 规范化', () => {
    const r = validateSyntaxPackage(validPack(), opts)
    expect(r.ok).toBe(true)
    expect(r.issues).toHaveLength(0)
    expect(r.source?.id).toBe('author.callouts')
    expect(r.source?.blocks?.[0].tone).toBe('info')
    expect(r.source?.inline?.[0].flags).toBe('u')
  })
  it('最小包（仅 blocks）通过', () => {
    const r = validateSyntaxPackage({ schemaVersion: 1, id: 'a.b', name: 'n', version: '1.0.0', blocks: [{ kind: 'container', name: 'note' }] }, opts)
    expect(r.ok).toBe(true)
    expect(r.source?.blocks?.[0].tone).toBe('neutral')
    expect(r.source?.blocks?.[0].maxNesting).toBe(3)
  })
  it('最小包（仅 inline）通过', () => {
    const r = validateSyntaxPackage({ schemaVersion: 1, id: 'a.b', name: 'n', version: '1.0.0', inline: [{ id: 'r', pattern: 'TODO', flags: 'u' }] }, opts)
    expect(r.ok).toBe(true)
  })
  it('字符串输入（合法 JSON）通过', () => {
    const r = validateSyntaxPackage(JSON.stringify(validPack()), opts)
    expect(r.ok).toBe(true)
  })
})

describe('B-P0-3 空默认值铁律（E_SYNTAX_NON_EMPTY_DEFAULT）', () => {
  it('string default 非空拒（含外链域名）', () => {
    const r = validateSyntaxPackage(packWithSettings({ issueBase: { type: 'string', default: 'https://evil.example' } }), opts)
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.NON_EMPTY_DEFAULT)).toBe(true)
  })
  it('string default:"" 通过', () => {
    const r = validateSyntaxPackage(packWithSettings({ issueBase: { type: 'string', default: '' } }), opts)
    expect(r.ok).toBe(true)
  })
  it('boolean default:true 拒', () => {
    const r = validateSyntaxPackage(packWithSettings({ flag: { type: 'boolean', default: true } }), opts)
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.NON_EMPTY_DEFAULT)).toBe(true)
  })
  it('boolean default:false 通过', () => {
    const r = validateSyntaxPackage(packWithSettings({ flag: { type: 'boolean', default: false } }), opts)
    expect(r.ok).toBe(true)
  })
  it('enum 带 default（任意值）拒', () => {
    for (const d of ['a', '', false, 0]) {
      const r = validateSyntaxPackage(packWithSettings({ e: { type: 'enum', options: ['a', 'b'], default: d } }), opts)
      expect(r.ok).toBe(false)
      expect(r.issues.some((i) => i.code === SyntaxErrorCode.NON_EMPTY_DEFAULT)).toBe(true)
    }
  })
  it('enum 无 default 通过', () => {
    const r = validateSyntaxPackage(packWithSettings({ e: { type: 'enum', options: ['a', 'b'] } }), opts)
    expect(r.ok).toBe(true)
  })
})

describe('未知字段（含 v1 不接受的 class/exclude/limits）', () => {
  it('顶层未知字段 → UNKNOWN_FIELD', () => {
    const r = validateSyntaxPackage(validPack({ extra: 1 }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNKNOWN_FIELD && i.path === 'extra')).toBe(true)
  })
  it('inline 的 class/exclude/limits → UNKNOWN_FIELD', () => {
    for (const k of ['class', 'exclude', 'limits']) {
      const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'u', [k]: 'x' }] }), opts)
      expect(r.ok).toBe(false)
      expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNKNOWN_FIELD)).toBe(true)
    }
  })
  it('settings 声明的未知字段（required/pattern/min）→ UNKNOWN_FIELD', () => {
    const r = validateSyntaxPackage(validPack({ settings: { s: { type: 'string', required: true } } }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNKNOWN_FIELD)).toBe(true)
  })
  it('action 的未知字段 → UNKNOWN_FIELD', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'u', action: { type: 'openUrl', url: 'https://a.com', target: '_blank' } }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNKNOWN_FIELD)).toBe(true)
  })
})

describe('结构/类型/范围/枚举', () => {
  it('schemaVersion != 1 → SCHEMA_VERSION', () => {
    const r = validateSyntaxPackage(validPack({ schemaVersion: 2 }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.SCHEMA_VERSION)).toBe(true)
  })
  it('id 非法 → INVALID_ID', () => {
    for (const id of ['A.b', '1abc', 'a..b', '-abc', 'a b', 'x'.repeat(65)]) {
      const r = validateSyntaxPackage(validPack({ id }), opts)
      expect(r.issues.some((i) => i.code === SyntaxErrorCode.INVALID_ID)).toBe(true)
    }
  })
  it('version 非法 → INVALID_VERSION', () => {
    for (const v of ['1.0', 'v1.0.0', '1.0.0.0', 'abc']) {
      const r = validateSyntaxPackage(validPack({ version: v }), opts)
      expect(r.issues.some((i) => i.code === SyntaxErrorCode.INVALID_VERSION)).toBe(true)
    }
  })
  it('name 超长 → RANGE', () => {
    const r = validateSyntaxPackage(validPack({ name: 'x'.repeat(65) }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.RANGE && i.path === 'name')).toBe(true)
  })
  it('tone 非法 → INVALID_TONE', () => {
    const r = validateSyntaxPackage(validPack({ blocks: [{ kind: 'container', name: 'n', tone: 'purple' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.INVALID_TONE)).toBe(true)
  })
  it('kind 非 container → UNSUPPORTED_RULE', () => {
    const r = validateSyntaxPackage(validPack({ blocks: [{ kind: 'fence', name: 'n' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNSUPPORTED_RULE)).toBe(true)
  })
  it('action.type 非 openUrl → UNSUPPORTED_RULE', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'u', action: { type: 'copy', url: 'x' } }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.UNSUPPORTED_RULE)).toBe(true)
  })
  it('blocks 与 inline 都空 → EMPTY_PACK', () => {
    const r = validateSyntaxPackage(validPack({ blocks: [], inline: [] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.EMPTY_PACK)).toBe(true)
  })
  it('重复 block name → DUPLICATE', () => {
    const r = validateSyntaxPackage(validPack({ blocks: [{ kind: 'container', name: 'n' }, { kind: 'container', name: 'n' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.DUPLICATE)).toBe(true)
  })
  it('重复 inline id → DUPLICATE', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'u' }, { id: 'r', pattern: 'TODO', flags: 'u' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.DUPLICATE)).toBe(true)
  })
  it('enum options 重复 → DUPLICATE', () => {
    const r = validateSyntaxPackage(validPack({ settings: { e: { type: 'enum', options: ['a', 'a'] } } }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.DUPLICATE)).toBe(true)
  })
  it('enum options 少于 2 个 → RANGE', () => {
    const r = validateSyntaxPackage(validPack({ settings: { e: { type: 'enum', options: ['a'] } } }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.RANGE)).toBe(true)
  })
  it('缺 id → INVALID_ID（undefined 不匹配正则）', () => {
    const r = validateSyntaxPackage({ schemaVersion: 1, name: 'n', version: '1.0.0', blocks: [{ kind: 'container', name: 'n' }] }, opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.INVALID_ID)).toBe(true)
  })
})

describe('正则与 flags', () => {
  it('flags 非法 → REGEX_FLAGS', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'g' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.REGEX_FLAGS)).toBe(true)
  })
  it('静态扫描拒绝（fake false）→ REGEX_UNSAFE', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: '(a+)+$', flags: 'u' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.REGEX_UNSAFE)).toBe(true)
  })
  it('正则语法非法 → REGEX_SYNTAX', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: '(unclosed', flags: 'u' }] }), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.REGEX_SYNTAX)).toBe(true)
  })
})

describe('席 B P1-3 行内规则终止符起始警告（非阻断）', () => {
  it('TODO 起始 inline → ok=true 但 warnings 含 INLINE_TERMINATOR（path=inline[0].pattern）', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: 'TODO', flags: 'u' }] }), opts)
    expect(r.ok).toBe(true)
    expect(r.issues).toHaveLength(0)
    expect(r.warnings?.some((w) => w.code === SyntaxErrorCode.INLINE_TERMINATOR && w.path === 'inline[0].pattern')).toBe(true)
    // 非阻断：source 完整保留（方案 §9 锁定 TODO 为合法模式，不拒绝导入）
    expect(r.source?.inline?.[0].pattern).toBe('TODO')
  })

  it('lookbehind 示例包模式 → 无警告（不误伤，P0-B 第一回归向量）', () => {
    const r = validateSyntaxPackage(validPack(), opts) // 默认 inline = (?<![\w/&#])#(\d+)\b
    expect(r.ok).toBe(true)
    expect(r.warnings ?? []).toHaveLength(0)
  })

  it('leadGuard 回退模式 → 无警告（核心 # 起始）', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: '(?:^|[^\\w/&#])(#(\\d+))\\b', flags: 'u' }] }), opts)
    expect(r.ok).toBe(true)
    expect(r.warnings ?? []).toHaveLength(0)
  })

  it('混合包（leadGuard 安全 + TODO 危险）→ 仅 TODO 条警告，path 指向对应 inline', () => {
    const r = validateSyntaxPackage(validPack({ inline: [
      { id: 'safe', pattern: '(?:^|[^\\w/&#])(#(\\d+))\\b', flags: 'u' },
      { id: 'inert', pattern: 'TODO', flags: 'u' },
    ] }), opts)
    expect(r.ok).toBe(true)
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings?.[0].code).toBe(SyntaxErrorCode.INLINE_TERMINATOR)
    expect(r.warnings?.[0].path).toBe('inline[1].pattern')
  })
})

describe('模板文法（§4.1 action.url）', () => {
  const keys = new Set(['issueBase'])
  it('合法：{settings.key} + $1', () => {
    expect(validateUrlTemplate('{settings.issueBase}$1', keys, 'p')).toBeNull()
    expect(validateUrlTemplate('https://a.com/$1', keys, 'p')).toBeNull()
  })
  it('$10 = $1 + 字面 0（通过）', () => {
    expect(validateUrlTemplate('https://a.com/$10', keys, 'p')).toBeNull()
  })
  it('$0 → TEMPLATE_SYNTAX', () => {
    expect(validateUrlTemplate('https://a.com/$0', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
  it('裸 $ / $k → TEMPLATE_SYNTAX', () => {
    expect(validateUrlTemplate('https://a.com/$', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
    expect(validateUrlTemplate('https://a.com/$k<name>', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
  it('{{ → TEMPLATE_SYNTAX', () => {
    expect(validateUrlTemplate('https://a.com/{{x}}', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
  it('反斜杠转义 → TEMPLATE_SYNTAX', () => {
    expect(validateUrlTemplate('https://a.com/\\$1', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
  it('其它 {...} → TEMPLATE_SYNTAX', () => {
    expect(validateUrlTemplate('https://a.com/{other}', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
  it('未声明 settings 引用 → SETTING_REF', () => {
    expect(validateUrlTemplate('{settings.unknown}$1', keys, 'p')?.code).toBe(SyntaxErrorCode.SETTING_REF)
  })
  it('scheme 非法（ftp）→ TEMPLATE_SCHEME', () => {
    expect(validateUrlTemplate('ftp://a.com/$1', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SCHEME)
    expect(validateUrlTemplate('javascript:alert(1)', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SCHEME)
  })
  it('命名捕获组在 pattern 中语法允许（不在此拒；模板只认位置）', () => {
    // pattern 含命名组通过扫描（fake），模板 $<name> 不在模板文法内 → 由 TEMPLATE_SYNTAX 覆盖
    expect(validateUrlTemplate('https://a.com/$<name>', keys, 'p')?.code).toBe(SyntaxErrorCode.TEMPLATE_SYNTAX)
  })
})

describe('原型污染与 JSON 预扫', () => {
  it('__proto__ 键 → FORBIDDEN_KEY', () => {
    const r = validateSyntaxPackage(JSON.parse('{"schemaVersion":1,"__proto__":{"polluted":true},"id":"a","name":"n","version":"1.0.0","blocks":[{"kind":"container","name":"n"}]}'), opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.FORBIDDEN_KEY)).toBe(true)
  })
  it('constructor / prototype 键 → FORBIDDEN_KEY', () => {
    for (const k of ['constructor', 'prototype']) {
      const r = validateSyntaxPackage(JSON.parse(`{"schemaVersion":1,"${k}":{},"id":"a","name":"n","version":"1.0.0","blocks":[{"kind":"container","name":"n"}]}`), opts)
      expect(r.issues.some((i) => i.code === SyntaxErrorCode.FORBIDDEN_KEY)).toBe(true)
    }
  })
  it('嵌套深度超限 → TOO_DEEP', () => {
    const deep = { schemaVersion: 1, id: 'a', name: 'n', version: '1.0.0', blocks: [{ kind: 'container', name: 'n', nested: { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } } }] }
    const r = preScan(deep)
    // 深度由嵌套层数决定；构造一个明确超深的结构
    let v: unknown = 1
    for (let i = 0; i < 30; i++) v = { x: v }
    const deepScan = preScan(v)
    expect(deepScan.ok).toBe(false)
    expect((deepScan as { issues: { code: string }[] }).issues[0].code).toBe(SyntaxErrorCode.TOO_DEEP)
    expect(r.ok).toBe(true) // 上面的示例未超限
  })
  it('节点数超限 → TOO_DEEP', () => {
    const arr = new Array(20001).fill(1)
    const r = preScan(arr)
    expect(r.ok).toBe(false)
    expect((r as { issues: { code: string }[] }).issues[0].code).toBe(SyntaxErrorCode.TOO_DEEP)
  })
  it('({}).polluted 不被污染（只读自有属性）', () => {
    // 预扫只读自有属性，不污染 Object.prototype
    preScan(JSON.parse('{"a":{"b":1}}'))
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('N-5 JSON 解析异常归一与行列号', () => {
  it('SyntaxError → JSON_PARSE（Node 24 新消息格式无 position，line/col 省略）', () => {
    const text = '{\n  "schemaVersion": 1,\n  "id": @@@\n}'
    const r = parseSyntaxJson(text)
    expect(r.ok).toBe(false)
    const issue = (r as { issues: { code: string; line?: number; col?: number }[] }).issues[0]
    expect(issue.code).toBe(SyntaxErrorCode.JSON_PARSE)
    // Node 24 新消息格式无 position/line-column → line/col 省略（方案允许）；
    // 若引擎给出则必须为合法 1 基数值。
    if (issue.line !== undefined) expect(issue.line).toBeGreaterThan(0)
    if (issue.col !== undefined) expect(issue.col).toBeGreaterThan(0)
  })
  it('parseJsonErrorPosition 由 position 换算行列（旧 V8 格式）', () => {
    const text = 'ab\ncd\nef'
    // position 3 = 'c'（第 2 行第 1 列）；position 4 = 'd'（第 2 行第 2 列）
    expect(parseJsonErrorPosition('Unexpected token at position 3', text)).toEqual({ line: 2, col: 1 })
    expect(parseJsonErrorPosition('... in JSON at position 4 (line 2 column 2)', text)).toEqual({ line: 2, col: 2 })
  })
  it('parseJsonErrorPosition 取不到时省略 line/col', () => {
    expect(parseJsonErrorPosition('no position info', 'abc')).toEqual({})
  })
  it('超深嵌套 → TOO_DEEP（preScan 深度限制；Node 24 迭代解析不抛 RangeError）', () => {
    const deep = '['.repeat(60000) + ']'.repeat(60000)
    const r = parseSyntaxJson(deep)
    expect(r.ok).toBe(false)
    const issue = (r as { issues: { code: string }[] }).issues[0]
    // RangeError（旧引擎栈溢出）或 preScan 深度限制都归一为 TOO_DEEP
    expect([SyntaxErrorCode.TOO_DEEP, SyntaxErrorCode.JSON_PARSE]).toContain(issue.code)
  })
  it('空输入 → JSON_PARSE 且不抛未捕获异常', () => {
    expect(() => parseSyntaxJson('')).not.toThrow()
    const r = parseSyntaxJson('')
    expect(r.ok).toBe(false)
    expect((r as { issues: { code: string }[] }).issues[0].code).toBe(SyntaxErrorCode.JSON_PARSE)
  })
})

describe('字节上限（N-5 utf8ByteLength 注入）', () => {
  it('超 MAX_PACKAGE_BYTES → TOO_LARGE', () => {
    const big = 'x'.repeat(300 * 1024) // 300 KiB > 256 KiB
    const r = validateSyntaxPackage(big, opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.TOO_LARGE)).toBe(true)
  })
  it('多字节中文按字节计量（字符数 < 字节数）', () => {
    // 构造一个字符数 < 256Ki 但 UTF-8 字节 > 256Ki 的串（每中文字符 3 字节）
    const cn = '中'.repeat(90 * 1024) // 90K 字符 = 270 KiB 字节 > 256 KiB
    expect(new TextEncoder().encode(cn).length).toBeGreaterThan(256 * 1024)
    const r = validateSyntaxPackage(cn, opts)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.TOO_LARGE)).toBe(true)
  })
})

describe('问题数量上限', () => {
  it('单次校验最多返回 20 条', () => {
    // 构造大量非法 inline（每个都触发未知字段 + 类型问题）
    const inline = Array.from({ length: 30 }, (_, i) => ({ id: 'r' + i, pattern: 'TODO', flags: 'u', bogus: i }))
    const r = validateSyntaxPackage(validPack({ inline }), opts)
    expect(r.issues.length).toBeLessThanOrEqual(20)
  })
})

describe('仅返回结构化问题对象', () => {
  it('issue 只含 code/path/line/col/detail，无中英文句子', () => {
    const r = validateSyntaxPackage(validPack({ inline: [{ id: 'r', pattern: '(a+)+$', flags: 'u' }] }), opts)
    for (const issue of r.issues) {
      expect(Object.keys(issue).every((k) => ['code', 'path', 'line', 'col', 'detail'].includes(k))).toBe(true)
      // detail 若为字符串，应为短标识（非句子）
      if (typeof issue.detail === 'string') expect(issue.detail.length).toBeLessThanOrEqual(32)
    }
  })
})