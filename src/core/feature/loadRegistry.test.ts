// ============================================================================
// core/feature/loadRegistry.test.ts —— M2-a 加载状态机单测（设计书 §7.1）
//
// 覆盖：四态迁移（planned/loading/ready/failed）、并发去重（loader 只调用一次）、
// ready 缓存命中、失败保留简短原因（无堆栈/单行/截断）、失败后显式重试、
// 未注册 loader → failed、ready 后 plan/ensure 不再触发加载。
//
// 状态机是平台无关纯逻辑（不 import 真实模块 / 不用定时器 / 不碰 DOM），
// 用 deferred 手动控制 promise 时序，行为完全确定。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'
import { createFeatureLoadRegistry } from './loadRegistry'

/** 手动控制 resolve/reject 时机的 promise */
function deferred<T = unknown>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('loadRegistry · 状态迁移（planned/loading/ready/failed）', () => {
  it('初始无任何条目', () => {
    const r = createFeatureLoadRegistry()
    expect(r.getState('ghost')).toBeUndefined()
    expect(r.getSnapshot()).toEqual({})
  })

  it('plan 标记为 planned，且对 planned 幂等', () => {
    const r = createFeatureLoadRegistry()
    r.plan('a')
    expect(r.getState('a')).toEqual({ status: 'planned' })
    r.plan('a')
    expect(r.getState('a')).toEqual({ status: 'planned' })
  })

  it('ensure 同步进入 loading，loader resolve 后转 ready', async () => {
    const d = deferred<unknown>()
    const r = createFeatureLoadRegistry()
    r.register('a', () => d.promise)
    const p = r.ensure('a')
    // 调用后（loader 尚未 resolve）状态必须是 loading
    expect(r.getState('a')?.status).toBe('loading')
    d.resolve('V')
    await p
    expect(r.getState('a')?.status).toBe('ready')
  })

  it('ensure 对 planned 能力执行加载（planned → loading → ready）', async () => {
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.resolve('V'))
    r.plan('a')
    expect(r.getState('a')?.status).toBe('planned')
    const o = await r.ensure('a')
    expect(o).toEqual({ ok: true, value: 'V' })
    expect(r.getState('a')?.status).toBe('ready')
  })

  it('plan 不会把 loading/ready/failed 回退成 planned', async () => {
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.resolve('V'))
    await r.ensure('a')
    expect(r.getState('a')?.status).toBe('ready')
    r.plan('a')
    expect(r.getState('a')?.status).toBe('ready')
  })
})

describe('loadRegistry · 并发去重', () => {
  it('3 次并发 ensure 共享同一次加载：loader 只调用 1 次', async () => {
    const d = deferred<string>()
    const loader = vi.fn(() => d.promise)
    const r = createFeatureLoadRegistry()
    r.register('a', loader)

    const p1 = r.ensure('a')
    const p2 = r.ensure('a')
    const p3 = r.ensure('a')

    // loader 仅被调用一次；三个 ensure 返回同一 in-flight promise
    expect(loader).toHaveBeenCalledTimes(1)
    expect(p2).toBe(p1)
    expect(p3).toBe(p1)
    expect(r.getState('a')?.status).toBe('loading')

    d.resolve('V')
    const [o1, o2, o3] = await Promise.all([p1, p2, p3])
    expect(o1).toEqual({ ok: true, value: 'V' })
    expect(o2).toBe(o1)
    expect(o3).toBe(o1)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(r.getState('a')?.status).toBe('ready')
  })

  it('并发 ensure 在失败时共享同一 failed 结果', async () => {
    const d = deferred<never>()
    const loader = vi.fn(() => d.promise as Promise<unknown>)
    const r = createFeatureLoadRegistry()
    r.register('a', loader)

    const p1 = r.ensure('a')
    const p2 = r.ensure('a')
    d.reject(new Error('boom'))
    const [o1, o2] = await Promise.all([p1, p2])
    expect(o1).toEqual({ ok: false, reason: 'boom' })
    expect(o2).toBe(o1)
    expect(loader).toHaveBeenCalledTimes(1)
  })
})

describe('loadRegistry · ready 缓存命中', () => {
  it('ready 后再次 ensure 不调用 loader，直接返回缓存值', async () => {
    const loader = vi.fn(() => Promise.resolve('V'))
    const r = createFeatureLoadRegistry()
    r.register('a', loader)

    const o1 = await r.ensure('a')
    const o2 = await r.ensure('a')
    const o3 = await r.ensure('a')

    expect(loader).toHaveBeenCalledTimes(1)
    expect(o2).toEqual({ ok: true, value: 'V' })
    expect(o3).toEqual({ ok: true, value: 'V' })
    expect(r.getState('a')?.status).toBe('ready')
  })

  it('ready 后 plan + ensure 均不再触发加载', async () => {
    const loader = vi.fn(() => Promise.resolve('V'))
    const r = createFeatureLoadRegistry()
    r.register('a', loader)

    await r.ensure('a')
    r.plan('a')
    await r.ensure('a')

    expect(loader).toHaveBeenCalledTimes(1)
    expect(r.getState('a')?.status).toBe('ready')
  })
})

describe('loadRegistry · 失败语义', () => {
  it('loader reject → failed，保留简短原因（message，无堆栈）', async () => {
    const err = new Error('mermaid reserved for M4')
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.reject(err))

    const o = await r.ensure('a')
    expect(o).toEqual({ ok: false, reason: 'mermaid reserved for M4' })
    const state = r.getState('a')
    expect(state?.status).toBe('failed')
    expect(state?.reason).toBe('mermaid reserved for M4')
    // 不把堆栈放进状态
    expect(state?.reason).not.toMatch(/\n\s+at /)
  })

  it('非 Error reject（字符串）→ reason 为该字符串', async () => {
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.reject('plain string failure'))
    const o = await r.ensure('a')
    expect(o).toEqual({ ok: false, reason: 'plain string failure' })
  })

  it('多行/超长 message → 单行化并截断到上限', async () => {
    const long = 'line1\nline2 ' + 'x'.repeat(500)
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.reject(new Error(long)))
    const o = await r.ensure('a')
    expect(o.ok).toBe(false)
    const reason = o.ok ? '' : o.reason
    expect(reason).not.toContain('\n')
    expect(reason.length).toBeLessThanOrEqual(161) // 160 + 省略号
  })

  it('failed 后显式 ensure 重试：再次调用 loader 并可转 ready', async () => {
    let call = 0
    const loader = vi.fn(() => {
      call++
      return call === 1 ? Promise.reject(new Error('boom')) : Promise.resolve('ok')
    })
    const r = createFeatureLoadRegistry()
    r.register('a', loader)

    const o1 = await r.ensure('a')
    expect(o1).toEqual({ ok: false, reason: 'boom' })
    expect(r.getState('a')).toEqual({ status: 'failed', reason: 'boom' })

    const o2 = await r.ensure('a')
    expect(loader).toHaveBeenCalledTimes(2)
    expect(o2).toEqual({ ok: true, value: 'ok' })
    expect(r.getState('a')?.status).toBe('ready')
  })
})

describe('loadRegistry · 未注册 loader', () => {
  it('ensure 未注册的能力 → failed 并给出原因', async () => {
    const r = createFeatureLoadRegistry()
    const o = await r.ensure('ghost')
    expect(o.ok).toBe(false)
    const reason = o.ok ? '' : o.reason
    expect(reason.toLowerCase()).toContain('ghost')
    expect(r.getState('ghost')?.status).toBe('failed')
  })

  it('plan 后未注册 loader 的 ensure 仍 → failed', async () => {
    const r = createFeatureLoadRegistry()
    r.plan('ghost')
    const o = await r.ensure('ghost')
    expect(o.ok).toBe(false)
    expect(r.getState('ghost')?.status).toBe('failed')
  })
})

describe('loadRegistry · 快照隔离', () => {
  it('getSnapshot 返回副本，外部改动不影响内部状态', async () => {
    const r = createFeatureLoadRegistry()
    r.register('a', () => Promise.reject(new Error('boom')))
    await r.ensure('a')

    const snap = r.getSnapshot()
    expect(snap.a).toEqual({ status: 'failed', reason: 'boom' })
    // 改副本不应影响内部
    snap.a.status = 'ready'
    delete snap.a.reason
    expect(r.getState('a')?.status).toBe('failed')
    expect(r.getState('a')?.reason).toBe('boom')
  })
})