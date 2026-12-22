// ============================================================================
// components/runtime-status.test.ts —— M7 任务 5：getRuntimeStatus 容错规整
//
// 契约（lead 任务书任务 5 / §10.1 冻结形状）：
//   getRuntimeStatus() 调用失败时按「全 false / 不支持」处理、不崩。
//   toRuntimeStatus(raw) 把 IPC 返回值规整为 RuntimeStatus；任何异常形状
//   （null / undefined / 缺字段 / 类型不符 / 抛错对象）都回落保守默认值。
//
// 先红后绿：helper 实现前本文件无法通过（模块不存在）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { toRuntimeStatus, FALLBACK_RUNTIME_STATUS, type RuntimeStatus } from './runtime-status'

describe('toRuntimeStatus（IPC 返回值容错规整）', () => {
  it('null / undefined → 保守默认值（全 false，platform 为空串）', () => {
    expect(toRuntimeStatus(null)).toEqual(FALLBACK_RUNTIME_STATUS)
    expect(toRuntimeStatus(undefined)).toEqual(FALLBACK_RUNTIME_STATUS)
    expect(FALLBACK_RUNTIME_STATUS).toEqual<RuntimeStatus>({
      platform: '',
      shortcutRegistrationFailed: false,
      shortcutAccelerator: '',
      supportsLoginItem: false,
      fileAssociationSupported: false,
    })
  })

  it('非对象 / 数组 / 抛错形状 → 保守默认值，不抛异常', () => {
    expect(toRuntimeStatus('garbage')).toEqual(FALLBACK_RUNTIME_STATUS)
    expect(toRuntimeStatus(42)).toEqual(FALLBACK_RUNTIME_STATUS)
    expect(toRuntimeStatus([1, 2, 3])).toEqual(FALLBACK_RUNTIME_STATUS)
    const throwing = {}
    Object.defineProperty(throwing, 'platform', { get() { throw new Error('boom') } })
    expect(() => toRuntimeStatus(throwing)).not.toThrow()
    expect(toRuntimeStatus(throwing)).toEqual(FALLBACK_RUNTIME_STATUS)
  })

  it('缺字段 → 各字段独立回落（其余正常字段保留）', () => {
    const partial = toRuntimeStatus({ platform: 'linux', shortcutRegistrationFailed: true })
    expect(partial).toEqual({
      platform: 'linux',
      shortcutRegistrationFailed: true,
      shortcutAccelerator: '',
      supportsLoginItem: false,
      fileAssociationSupported: false,
    })
  })

  it('类型不符的字段 → 该字段回落（platform 非字符串 / 布尔非布尔）', () => {
    const bad = toRuntimeStatus({
      platform: 123,
      shortcutRegistrationFailed: 'yes',
      shortcutAccelerator: null,
      supportsLoginItem: 1,
      fileAssociationSupported: undefined,
    })
    expect(bad).toEqual(FALLBACK_RUNTIME_STATUS)
  })

  it('完整合法返回值 → 原样保留', () => {
    const ok = {
      platform: 'linux',
      shortcutRegistrationFailed: true,
      shortcutAccelerator: 'Alt+Q',
      supportsLoginItem: false,
      fileAssociationSupported: true,
    }
    expect(toRuntimeStatus(ok)).toEqual(ok)
  })
})
