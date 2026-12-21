// ============================================================================
// core/syntax/scan-backref.test.ts —— M7 缺口补测：反向引用文本级拒绝的集成路径
//
// M5-4 变异验证发现：regex-scan.test 仅测 hasBackreference helper，未锁定
// scanUserPattern / validateSyntaxPackage 调用点的反向引用拒绝（变异「去掉调用点
// 拒绝」仍绿）。本文件用「safe-regex 漏判为安全」的 blind fake 验证文本级检查
// 是独立防线：即使 safe-regex 判安全，反向引用模式仍被拒绝（REGEX_UNSAFE）。
// 这样「M7 短路 hasBackreference 调用点」变异会使本文件变红。
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import { scanUserPattern, clearVerdictCache } from './regex-scan'
import { validateSyntaxPackage, type ValidateOptions } from './validate'
import { SyntaxErrorCode } from './errors'

// blind safe-regex：对任何模式（含反向引用）都判安全——模拟 safe-regex 漏判，
// 迫使文本级 hasBackreference 检查成为唯一防线
const blindSafe = { safeRegex: () => true }

beforeEach(() => clearVerdictCache())

describe('M7 · scanUserPattern 调用点反向引用拒绝（集成）', () => {
  it('反向引用模式即使 safe-regex 判安全仍拒绝 REGEX_UNSAFE', () => {
    const r = scanUserPattern('(a)\\1', 'u', blindSafe)
    expect(r.ok).toBe(false)
    expect(r.issue?.code).toBe(SyntaxErrorCode.REGEX_UNSAFE)
  })

  it('对照：无反向引用的安全模式 + blind safe-regex → 通过（拒绝仅由反向引用触发）', () => {
    const r = scanUserPattern('TODO', 'u', blindSafe)
    expect(r.ok).toBe(true)
  })
})

describe('M7 · validateSyntaxPackage 集成路径反向引用拒绝', () => {
  const opts: ValidateOptions = {
    utf8ByteLength: (s) => new TextEncoder().encode(s).length,
    safeRegex: () => true, // blind：safe-regex 漏判
  }

  it('含反向引用 inline pattern 的包被拒绝（REGEX_UNSAFE）', () => {
    const r = validateSyntaxPackage({
      schemaVersion: 1, id: 'a.b', name: 'n', version: '1.0.0',
      inline: [{ id: 'r', pattern: '(a)\\1', flags: 'u' }],
    }, opts)
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.code === SyntaxErrorCode.REGEX_UNSAFE)).toBe(true)
  })

  it('对照：无反向引用的 inline pattern 通过（仅反向引用触发拒绝）', () => {
    const r = validateSyntaxPackage({
      schemaVersion: 1, id: 'a.b', name: 'n', version: '1.0.0',
      inline: [{ id: 'r', pattern: 'TODO', flags: 'u' }],
    }, opts)
    expect(r.ok).toBe(true)
  })
})