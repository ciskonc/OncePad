// @vitest-environment jsdom
// ============================================================================
// core/syntax/preview-coordinator.test.ts —— 预览协调器契约（M5-3 App 接线，方案 §7）
//
// 用依赖注入的假 render/baseline/setTimer/clearTimer 做确定性测试：
//   - hasEnabledPacks（决定是否走异步语法渲染的判定）；
//   - 竞态守卫（旧帧不显示：正序/反序完成均仅最新生效）；
//   - 回退（render 抛异常 → baseline，status fallback）；
//   - loading 阈值（>loadingDelayMs 未完成才通知；快完成不通知）；
//   - cancel（进行中请求 superseded）；
//   - notices 透传 + fallback status 透传。
//
// 不依赖真实 Worker / 计时器 / DOMPurify 渲染（render/baseline 均注入）。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'
import { createPreviewCoordinator, hasEnabledPacks, type TimerHandle } from './preview-coordinator'
import type { SyntaxRuntime, SyntaxRenderResult } from './preview-renderer'
import type { SyntaxEntry, SyntaxPackageSource, SyntaxNotice } from './types'
import type { RenderMarkdownOptions } from '../markdown/engine'

// --- 夹具 -------------------------------------------------------------------

function makeEntry (over: Partial<SyntaxEntry> & { id?: string } = {}): SyntaxEntry {
  const { id = 'p', ...rest } = over
  const source = {
    schemaVersion: 1,
    id,
    name: 'P',
    version: '1.0.0',
    blocks: [{ kind: 'container', name: 'note' }],
  } as SyntaxPackageSource
  return { source, enabled: false, values: {}, installedAt: '', updatedAt: '', ...rest }
}

function makeRuntime (packages: SyntaxEntry[], loaded = true): SyntaxRuntime {
  return { loaded, revision: 1, packages }
}

function okResult (html: string, notices: SyntaxNotice[] = [], status: 'ok' | 'partial' | 'fallback' = 'ok'): SyntaxRenderResult {
  return {
    html,
    status,
    notices,
    metrics: { estimatedMatches: 0, estimatedCaptureBytes: 0, actualDecorations: 0, droppedByDecorationCap: false },
    budget: { estimatedMatches: 0, estimatedCaptureBytes: 0, rawMatchesUsed: 0, rawCaptureBytesUsed: 0 },
    fingerprint: 'f',
  }
}

const opts: RenderMarkdownOptions = {}

/** 可控时序的假 render：每次调用推入一个 resolver，测试手动 resolve/reject */
function makeDeferredRender () {
  const resolvers: Array<{ resolve: (r: SyntaxRenderResult) => void; reject: (e: unknown) => void }> = []
  const render = (): Promise<SyntaxRenderResult> =>
    new Promise<SyntaxRenderResult>((resolve, reject) => { resolvers.push({ resolve, reject }) })
  return { render, resolvers }
}

// --- hasEnabledPacks --------------------------------------------------------

describe('hasEnabledPacks', () => {
  it('未加载 → false（即使有启用包）', () => {
    expect(hasEnabledPacks(makeRuntime([makeEntry({ enabled: true })], false))).toBe(false)
  })
  it('已加载无包 → false', () => {
    expect(hasEnabledPacks(makeRuntime([]))).toBe(false)
  })
  it('全部 disabled → false', () => {
    expect(hasEnabledPacks(makeRuntime([makeEntry({ enabled: false }), makeEntry({ id: 'q', enabled: false })]))).toBe(false)
  })
  it('全部 invalid → false', () => {
    expect(hasEnabledPacks(makeRuntime([makeEntry({ id: 'p', enabled: true, invalid: 'E_SYNTAX_TYPE' })]))).toBe(false)
  })
  it('有启用且非 invalid 包 → true', () => {
    expect(hasEnabledPacks(makeRuntime([makeEntry({ id: 'p', enabled: false }), makeEntry({ id: 'q', enabled: true })]))).toBe(true)
  })
})

// --- request 正常 + notices 透传 -------------------------------------------

describe('协调器 · request 正常', () => {
  it('透传 html / status syntax / notices / superseded=false', async () => {
    const notices: SyntaxNotice[] = [{ kind: 'rule-fused', pkgId: 'p', ruleId: 'issue', reason: 'timeout' }]
    const render = async (): Promise<SyntaxRenderResult> => okResult('SYNTAX-HTML', notices)
    const coord = createPreviewCoordinator({ render })
    const r = await coord.request('doc', opts, makeRuntime([]))
    expect(r.superseded).toBe(false)
    expect(r.status).toBe('syntax')
    expect(r.html).toBe('SYNTAX-HTML')
    expect(r.notices).toEqual(notices)
  })

  it('render 返回 status=fallback → 协调器 status=fallback', async () => {
    const render = async (): Promise<SyntaxRenderResult> => okResult('H', [], 'fallback')
    const coord = createPreviewCoordinator({ render })
    const r = await coord.request('doc', opts, makeRuntime([]))
    expect(r.status).toBe('fallback')
    expect(r.superseded).toBe(false)
  })
})

// --- 竞态守卫（旧帧不显示）-------------------------------------------------

describe('协调器 · 竞态守卫（旧帧不显示）', () => {
  it('并发请求：仅最新生效，旧请求 superseded 且 html 空', async () => {
    const { render, resolvers } = makeDeferredRender()
    const coord = createPreviewCoordinator({ render })
    const pA = coord.request('a', opts, makeRuntime([]))
    const pB = coord.request('b', opts, makeRuntime([]))
    // 先完成 B（最新）
    resolvers[1].resolve(okResult('B-html'))
    const rB = await pB
    expect(rB.superseded).toBe(false)
    expect(rB.html).toBe('B-html')
    // 再完成 A（旧）→ superseded
    resolvers[0].resolve(okResult('A-html'))
    const rA = await pA
    expect(rA.superseded).toBe(true)
    expect(rA.html).toBe('')
  })

  it('反序完成：旧请求先完成仍 superseded（latest 已被新请求推进）', async () => {
    const { render, resolvers } = makeDeferredRender()
    const coord = createPreviewCoordinator({ render })
    const pA = coord.request('a', opts, makeRuntime([]))
    const pB = coord.request('b', opts, makeRuntime([]))
    // A 先完成，但 latest 已是 B → A superseded
    resolvers[0].resolve(okResult('A-html'))
    const rA = await pA
    expect(rA.superseded).toBe(true)
    expect(rA.html).toBe('')
    resolvers[1].resolve(okResult('B-html'))
    const rB = await pB
    expect(rB.superseded).toBe(false)
    expect(rB.html).toBe('B-html')
  })

  it('竞态 + 异常：旧请求异常也不应覆盖新请求（superseded）', async () => {
    const { render, resolvers } = makeDeferredRender()
    const baseline = (text: string): string => `BASE:${text}`
    const coord = createPreviewCoordinator({ render, baseline })
    const pA = coord.request('a', opts, makeRuntime([]))
    const pB = coord.request('b', opts, makeRuntime([]))
    // A 异常（旧），B 正常（新）
    resolvers[0].reject(new Error('stale fail'))
    const rA = await pA
    expect(rA.superseded).toBe(true)
    resolvers[1].resolve(okResult('B-html'))
    const rB = await pB
    expect(rB.superseded).toBe(false)
  })
})

// --- 回退（render 异常 → baseline）-----------------------------------------

describe('协调器 · 异常回退', () => {
  it('render 抛异常 → baseline html + status fallback + superseded false', async () => {
    const render = (): Promise<SyntaxRenderResult> => Promise.reject(new Error('worker fail'))
    const baseline = (text: string): string => `BASELINE:${text}`
    const coord = createPreviewCoordinator({ render, baseline })
    const r = await coord.request('doc', opts, makeRuntime([]))
    expect(r.status).toBe('fallback')
    expect(r.html).toBe('BASELINE:doc')
    expect(r.superseded).toBe(false)
  })
})

// --- loading 阈值 -----------------------------------------------------------

describe('协调器 · loading 阈值（>delay 未完成才通知）', () => {
  it('超过 loadingDelayMs 未完成 → onLoading 触发一次；完成后 clearTimer', async () => {
    let timerFn: (() => void) | null = null
    let cleared = false
    const setTimer = (fn: () => void): TimerHandle => { timerFn = fn; return {} as TimerHandle }
    const clearTimer = (): void => { cleared = true; timerFn = null }
    const onLoading = vi.fn()
    const { render, resolvers } = makeDeferredRender()
    const coord = createPreviewCoordinator({ render, setTimer, clearTimer, loadingDelayMs: 120 })
    const p = coord.request('doc', opts, makeRuntime([]), onLoading)
    // 未完成时触发 loading timer
    expect(timerFn).not.toBeNull()
    timerFn!()
    expect(onLoading).toHaveBeenCalledTimes(1)
    // 完成后 clearTimer + resolve
    resolvers[0].resolve(okResult('H'))
    await p
    expect(cleared).toBe(true)
  })

  it('渲染快于阈值完成 → onLoading 不触发（timer 被清除未触发）', async () => {
    let timerFn: (() => void) | null = null
    const setTimer = (fn: () => void): TimerHandle => { timerFn = fn; return {} as TimerHandle }
    const clearTimer = (): void => { timerFn = null }
    const onLoading = vi.fn()
    const render = async (): Promise<SyntaxRenderResult> => okResult('H')
    const coord = createPreviewCoordinator({ render, setTimer, clearTimer, loadingDelayMs: 120 })
    await coord.request('doc', opts, makeRuntime([]), onLoading)
    // 完成后 timer 已清除（未触发）
    expect(timerFn).toBeNull()
    expect(onLoading).not.toHaveBeenCalled()
  })
})

// --- cancel ----------------------------------------------------------------

describe('协调器 · cancel', () => {
  it('cancel 后进行中请求 superseded（旧帧不显示）', async () => {
    const { render, resolvers } = makeDeferredRender()
    const coord = createPreviewCoordinator({ render })
    const p = coord.request('doc', opts, makeRuntime([]))
    coord.cancel()
    resolvers[0].resolve(okResult('H'))
    const r = await p
    expect(r.superseded).toBe(true)
    expect(r.html).toBe('')
  })
})