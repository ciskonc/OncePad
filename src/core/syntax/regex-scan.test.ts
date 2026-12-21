// ============================================================================
// core/syntax/regex-scan.test.ts —— M5-1 静态扫描契约（方案 v2.1 §9.1）
//
// safe-regex 用注入的 fake（按已知结论表模拟）；真 safe-regex 对示例包的判定
// 由 M5-0 P0-B 探针证据覆盖（out/probe/sr/P0-B-result.json：示例包 lookbehind
// 模式返回 true）。本文件测 scanUserPattern 的逻辑路径、N-8 缓存、N-3 派生。
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import {
  scanUserPattern,
  normalizeFlags,
  hasBackreference,
  deriveLeadGuard,
  patternHash,
  clearVerdictCache,
  verdictCacheSize,
  type SafeRegexFn,
} from './regex-scan'
import { SyntaxErrorCode } from './errors'

// 已知安全结论表（模拟 safe-regex；真值见 P0-B 证据）
const KNOWN_SAFE = new Set<string>([
  '(?<![\\w/&#])#(\\d+)\\b',
  '(?:^|[^\\w/&#])(#(\\d+))\\b',
  'TODO',
  'CVE-\\d{4}-\\d{4,}',
])
const fakeSafe: SafeRegexFn = (re) => KNOWN_SAFE.has(re.source)
const deps = { safeRegex: fakeSafe }

beforeEach(() => clearVerdictCache())

describe('normalizeFlags（D-M5-05：仅 u 与可选 i）', () => {
  it('允许 u / iu', () => {
    expect(normalizeFlags('u')).toBe('u')
    expect(normalizeFlags('iu')).toBe('iu')
  })
  it('拒绝空 / g / m / s / y / 重复 / 其它顺序', () => {
    expect(normalizeFlags('')).toBeNull()
    expect(normalizeFlags('g')).toBeNull()
    expect(normalizeFlags('gi')).toBeNull()
    expect(normalizeFlags('ig')).toBeNull()
    expect(normalizeFlags('m')).toBeNull()
    expect(normalizeFlags('ui')).toBeNull()
  })
})

describe('hasBackreference（D-M5-05 拒绝反向引用）', () => {
  it('拒绝未转义 \\1..\\9', () => {
    expect(hasBackreference('\\1')).toBe(true)
    expect(hasBackreference('(a)\\1')).toBe(true)
    expect(hasBackreference('a\\2b')).toBe(true)
  })
  it('拒绝 \\k<name>', () => {
    expect(hasBackreference('\\k<name>')).toBe(true)
    expect(hasBackreference('(?<x>a)\\k<x>')).toBe(true)
  })
  it('转义反斜杠 + 字面数字不算反向引用', () => {
    expect(hasBackreference('\\\\1')).toBe(false) // \\1 = 字面反斜杠 + '1'
    expect(hasBackreference('TODO')).toBe(false)
  })
})

describe('deriveLeadGuard（N-3 守卫前缀派生）', () => {
  it('回退写法 (?:^|[^…])( 派生 leadGuard:true', () => {
    expect(deriveLeadGuard('(?:^|[^\\w/&#])(#(\\d+))\\b')).toBe(true)
    expect(deriveLeadGuard('(?:^|,)(a)b')).toBe(true)
  })
  it('标准 lookbehind 不派生', () => {
    expect(deriveLeadGuard('(?<![\\w/&#])#(\\d+)\\b')).toBe(false)
  })
  it('普通模式不派生', () => {
    expect(deriveLeadGuard('#(\\d+)\\b')).toBe(false)
    expect(deriveLeadGuard('(?:ab)(cd)')).toBe(false)
  })
})

describe('scanUserPattern', () => {
  it('示例包模式（硬门禁）通过且 leadGuard:false', () => {
    const r = scanUserPattern('(?<![\\w/&#])#(\\d+)\\b', 'u', deps)
    expect(r.ok).toBe(true)
    expect(r.leadGuard).toBe(false)
    expect(r.issue).toBeUndefined()
  })
  it('回退示例通过且 leadGuard:true', () => {
    const r = scanUserPattern('(?:^|[^\\w/&#])(#(\\d+))\\b', 'u', deps)
    expect(r.ok).toBe(true)
    expect(r.leadGuard).toBe(true)
  })
  it('拒绝非法 flags → REGEX_FLAGS', () => {
    const r = scanUserPattern('TODO', 'g', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_FLAGS)
  })
  it('拒绝反向引用 → REGEX_UNSAFE', () => {
    const r = scanUserPattern('(a)\\1', 'u', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_UNSAFE)
  })
  it('拒绝静态扫描不通过（fake 返回 false）→ REGEX_UNSAFE', () => {
    const r = scanUserPattern('(a+)+$', 'u', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_UNSAFE)
  })
  it('拒绝非法正则语法 → REGEX_SYNTAX', () => {
    const r = scanUserPattern('(unclosed', 'u', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_SYNTAX)
  })
  it('safe-regex 抛异常按拒绝 → REGEX_UNSAFE', () => {
    const throwingDeps = { safeRegex: (() => { throw new Error('boom') }) as SafeRegexFn }
    const r = scanUserPattern('TODO', 'u', throwingDeps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_UNSAFE)
  })
  it('拒绝超长 pattern → RANGE', () => {
    const r = scanUserPattern('a'.repeat(600), 'u', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.RANGE)
  })
  it('拒绝空 pattern → RANGE', () => {
    const r = scanUserPattern('', 'u', deps)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.RANGE)
  })
})

describe('N-8 校验期结论缓存（精确键 flags+\\0+pattern）', () => {
  it('同 pattern 第二次调用不重入 safe-regex', () => {
    let calls = 0
    const counting: SafeRegexFn = (re) => { calls++; return KNOWN_SAFE.has(re.source) }
    const p = '(?<![\\w/&#])#(\\d+)\\b'
    const r1 = scanUserPattern(p, 'u', { safeRegex: counting })
    const r2 = scanUserPattern(p, 'u', { safeRegex: counting })
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(calls).toBe(1)
  })
  it('拒绝结论同样缓存（第二次不重入）', () => {
    let calls = 0
    const counting: SafeRegexFn = () => { calls++; return false }
    scanUserPattern('(a+)+$', 'u', { safeRegex: counting })
    scanUserPattern('(a+)+$', 'u', { safeRegex: counting })
    expect(calls).toBe(1)
  })
  it('不同 flags 各自计入（键含 flags）', () => {
    let calls = 0
    const counting: SafeRegexFn = (re) => { calls++; return true }
    scanUserPattern('TODO', 'u', { safeRegex: counting })
    scanUserPattern('TODO', 'iu', { safeRegex: counting })
    expect(calls).toBe(2)
  })
  it('不同 pattern 各自计入', () => {
    let calls = 0
    const counting: SafeRegexFn = (re) => { calls++; return KNOWN_SAFE.has(re.source) }
    scanUserPattern('TODO', 'u', { safeRegex: counting })
    scanUserPattern('CVE-\\d{4}-\\d{4,}', 'u', { safeRegex: counting })
    expect(calls).toBe(2)
  })
  it('clearVerdictCache 清空后重新扫描', () => {
    let calls = 0
    const counting: SafeRegexFn = (re) => { calls++; return true }
    scanUserPattern('TODO', 'u', { safeRegex: counting })
    expect(verdictCacheSize()).toBe(1)
    clearVerdictCache()
    expect(verdictCacheSize()).toBe(0)
    scanUserPattern('TODO', 'u', { safeRegex: counting })
    expect(calls).toBe(2)
  })
  it('语法错误不写缓存：二次校验仍 REGEX_SYNTAX（错误码不漂移，席 B P2-2）', () => {
    const r1 = scanUserPattern('(unclosed', 'u', deps)
    const r2 = scanUserPattern('(unclosed', 'u', deps)
    expect(r1.ok).toBe(false)
    expect(r2.ok).toBe(false)
    expect(r1.issue?.code).toBe(SyntaxErrorCode.REGEX_SYNTAX)
    // 修复前：首次把语法错误缓存为 reject → 二次命中缓存返回 REGEX_UNSAFE（失真）
    expect(r2.issue?.code).toBe(SyntaxErrorCode.REGEX_SYNTAX)
    expect(verdictCacheSize()).toBe(0) // 语法错误条目不入缓存
  })
})

describe('patternHash（D-M5-24）', () => {
  it('稳定（同输入同输出）', () => {
    expect(patternHash('#(\\d+)', 'u')).toBe(patternHash('#(\\d+)', 'u'))
  })
  it('区分 flags 与 pattern', () => {
    const base = patternHash('#(\\d+)', 'u')
    expect(base).not.toBe(patternHash('#(\\d+)', 'iu')) // flags 不同 → 哈希不同
    expect(base).not.toBe(patternHash('#(\\d+9)', 'u')) // pattern 不同 → 哈希不同
    expect(patternHash('#(\\d+)', 'u')).toBe(base)       // 同输入稳定
  })
  it('输出 8 位十六进制', () => {
    expect(patternHash('TODO', 'u')).toMatch(/^[0-9a-f]{8}$/)
  })
})