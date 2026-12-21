// ============================================================================
// platform/electron/syntax/syntax-log.test.ts —— M5-3 白名单诊断格式化（方案 §9.1）
//
// 只输出允许字段；敏感键忽略；非法 pkgId/ruleId → '?'；reason 非枚举 → other；
// elapsedMs/textLength 取整 clamp；含换行/ANSI 探针的输入永不原样进入输出；
// 输出始终单行无控制字符；sender-rejected 只带 channel 常量。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { formatSyntaxDiag, formatSenderRejected, formatStoreRejected } from './syntax-log'

describe('formatSyntaxDiag —— 白名单', () => {
  it('合法事件格式化为单行', () => {
    const line = formatSyntaxDiag({ kind: 'rule-fused', pkgId: 'p.callouts', ruleId: 'issue', reason: 'timeout', elapsedMs: 21.6, textLength: 100 })
    expect(line).toBe('[syntax] kind=rule-fused pkg=p.callouts rule=issue reason=timeout elapsedMs=22 textLength=100')
  })

  it('敏感键（pattern/captures/values/url/path/detail/message/stack）一律忽略', () => {
    const line = formatSyntaxDiag({
      kind: 'rule-fused', reason: 'timeout',
      pattern: 'SECRET_PATTERN', captures: ['SECRET_CAP'], values: { issueBase: 'SECRET_VAL' },
      url: 'https://secret.example', path: '/secret/path', detail: 'SECRET_DETAIL',
      message: 'SECRET_MSG', stack: 'SECRET_STACK',
    })
    expect(line).not.toContain('SECRET')
    expect(line).toBe('[syntax] kind=rule-fused pkg=- rule=- reason=timeout elapsedMs=- textLength=-')
  })

  it('非法 pkgId/ruleId → ?', () => {
    const line = formatSyntaxDiag({ kind: 'rule-fused', pkgId: 'BAD PKG', ruleId: 'x'.repeat(30) })
    expect(line).toContain('pkg=?')
    expect(line).toContain('rule=?')
  })

  it('缺省 pkgId/ruleId → -', () => {
    const line = formatSyntaxDiag({ kind: 'doc-too-large', reason: 'text-too-large' })
    expect(line).toContain('pkg=-')
    expect(line).toContain('rule=-')
  })

  it('reason 非该 kind 允许子集 → other', () => {
    expect(formatSyntaxDiag({ kind: 'rule-fused', reason: 'budget-time' })).toContain('reason=other')
    expect(formatSyntaxDiag({ kind: 'rule-fused', reason: 'not-a-reason' })).toContain('reason=other')
  })

  it('decoration-cap 清空 pkg/rule（不得携带）', () => {
    const line = formatSyntaxDiag({ kind: 'budget-exhausted', reason: 'decoration-cap', pkgId: 'p', ruleId: 'r' })
    expect(line).toContain('pkg=-')
    expect(line).toContain('rule=-')
    expect(line).toContain('reason=decoration-cap')
  })

  it('elapsedMs/textLength 取整 clamp', () => {
    const line = formatSyntaxDiag({ kind: 'rule-fused', elapsedMs: -5, textLength: 2e12 })
    expect(line).toContain('elapsedMs=0')
    expect(line).toContain('textLength=1000000000')
    const line2 = formatSyntaxDiag({ kind: 'rule-fused', elapsedMs: 99999, textLength: 3.7 })
    expect(line2).toContain('elapsedMs=60000')
    expect(line2).toContain('textLength=3')
  })

  it('含换行/回车/ANSI/NUL 探针的输入永不原样进入输出', () => {
    const line = formatSyntaxDiag({ kind: 'rule-fused', pkgId: 'p\n\r\x1b[31m', ruleId: 'r\u0000', reason: 'timeout\nINJECTED' })
    expect(line).not.toContain('\n')
    expect(line).not.toContain('\r')
    expect(line).not.toContain('\x1b')
    expect(line).not.toContain('\u0000')
    expect(line).not.toContain('INJECTED')
    // 单行
    expect((line ?? '').split('\n')).toHaveLength(1)
  })

  it('缺 kind / 非对象 → null', () => {
    expect(formatSyntaxDiag({ reason: 'timeout' })).toBeNull()
    expect(formatSyntaxDiag(null)).toBeNull()
    expect(formatSyntaxDiag('string')).toBeNull()
  })
})

describe('formatSenderRejected / formatStoreRejected', () => {
  it('sender-rejected 只带 channel 常量（非法 → unknown）', () => {
    expect(formatSenderRejected('syntax:state')).toBe('[syntax] kind=sender-rejected channel=syntax:state')
    expect(formatSenderRejected('evil\nchannel')).toContain('channel=syntax:unknown')
    expect(formatSenderRejected('syntax:state')).not.toContain('\n')
  })

  it('store-rejected 只带枚举码（非法 → E_SYNTAX_UNKNOWN）+ 可选字节数', () => {
    expect(formatStoreRejected('E_SYNTAX_STORE_CORRUPT')).toBe('[syntax] kind=store-rejected code=E_SYNTAX_STORE_CORRUPT')
    expect(formatStoreRejected('BAD\ncode')).toContain('code=E_SYNTAX_UNKNOWN')
    expect(formatStoreRejected('E_SYNTAX_STORE_TOO_LARGE', 2000000)).toContain('bytes=2000000')
  })
})