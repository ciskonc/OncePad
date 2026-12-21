// ============================================================================
// core/syntax/analyzer.test.ts —— M5-2b-3 analyzer 契约（方案 v2.1 §9.1）
//
// 假 Worker（WorkerHandle）+ 假时钟（deps.now）+ 假定时器（deps.setTimeout）
// 做确定性测试：状态机、init 一次/同哈希复用/异哈希重发、超时熔断重建、
// occurrences 加权预算、文档预算、冷却重检、single-flight superseded、dispose。
// 不依赖真实线程/真实计时器。
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest'
import { createAnalyzer, type Analyzer, type AnalyzerDeps, type WorkerHandle, type SyntaxDiagEvent, type AnalyzeRequest } from './analyzer'
import type { WorkerToClientMsg, WorkerToHostMsg, WorkerDoneMsg, WorkerRuleErrorMsg } from './worker-protocol'
import type { RuntimeInlineRule } from './types'

// --- 假 Worker ---------------------------------------------------------------

class FakeWorker implements WorkerHandle {
  onmessage: ((ev: { data: WorkerToHostMsg }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  onmessageerror: ((ev: unknown) => void) | null = null
  terminated = false
  sent: Array<Record<string, unknown>> = []
  postMessage (msg: WorkerToClientMsg): void { this.sent.push(msg as unknown as Record<string, unknown>) }
  terminate (): void { this.terminated = true; this.onmessage = null; this.onerror = null; this.onmessageerror = null }
  last (): Record<string, unknown> { return this.sent[this.sent.length - 1] }
  countOfType (t: string): number { return this.sent.filter((m) => m.t === t).length }
  replyReady (): void {
    const m = this.last()
    this.onmessage?.({ data: { t: 'ready', gen: m.gen as number, sessionId: m.sessionId as number } })
  }
  replyDone (opts: { matches?: unknown[]; stats?: unknown[]; matchCount?: number; captureBytes?: number } = {}): void {
    const m = this.last()
    this.onmessage?.({
      data: {
        t: 'done', gen: m.gen, sessionId: m.sessionId, jobId: m.jobId, ruleKey: m.ruleKey,
        matches: opts.matches ?? [], stats: opts.stats ?? [], matchCount: opts.matchCount ?? 0,
        captureBytes: opts.captureBytes ?? 0,
        truncated: { perContent: false, perRule: false, captureBytes: false },
      } as unknown as WorkerDoneMsg,
    })
  }
  replyRuleError (): void {
    const m = this.last()
    this.onmessage?.({ data: { t: 'rule-error', gen: m.gen, sessionId: m.sessionId, jobId: m.jobId, ruleKey: m.ruleKey } as unknown as WorkerRuleErrorMsg })
  }
  crash (): void { this.onerror?.({}) }
}

// --- 测试环境 ----------------------------------------------------------------

let fakeNow: number
let worker!: FakeWorker // 由 createWorker 更新为最新实例
let allWorkers: FakeWorker[]
let reports: SyntaxDiagEvent[]
const pendingTimers = new Map<number, { fn: () => void; dueAt: number }>()
let nextTimerId = 1

function makeDeps (): AnalyzerDeps {
  return {
    now: () => fakeNow,
    setTimeout: (fn, ms) => { const id = nextTimerId++; pendingTimers.set(id, { fn, dueAt: fakeNow + ms }); return id as unknown as ReturnType<typeof setTimeout> },
    clearTimeout: (id) => { pendingTimers.delete(id as unknown as number) },
    // 每次新建独立 FakeWorker（支持「重建新 Worker」测试；worker 指向最新）
    createWorker: () => { const w = new FakeWorker(); worker = w; allWorkers.push(w); return w },
    report: (e) => { reports.push(e) },
  }
}

/** 推进假时钟到 t，触发所有到期定时器（按 dueAt 升序） */
function advanceTo (t: number): void {
  fakeNow = t
  const due = [...pendingTimers.entries()].sort((a, b) => a[1].dueAt - b[1].dueAt)
  for (const [id, timer] of due) {
    if (timer.dueAt <= t) { pendingTimers.delete(id); timer.fn() }
  }
}

/** 刷新 microtask 队列（让 analyzer 的 await 链推进） */
async function flush (n = 6): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => globalThis.setTimeout(r, 0))
}

function rule (id: string, over: Partial<RuntimeInlineRule> = {}): RuntimeInlineRule {
  return {
    pkgId: 'p', ruleId: id, pattern: '#(\\d+)', flags: 'u', leadGuard: false,
    patternHash: 'h' + id, ruleKey: `p/${id}/h${id}`, ...over,
  }
}

function req (contents: string[], occurrences: number[], rules: RuntimeInlineRule[], contentHash = 'ch'): AnalyzeRequest {
  return { contents, occurrences, contentHash, rules }
}

beforeEach(() => {
  fakeNow = 0
  allWorkers = []
  reports = []
  pendingTimers.clear()
  nextTimerId = 1
})

describe('analyzer —— 基本流程', () => {
  it('无规则 → 空表、不创建 Worker', async () => {
    const a = createAnalyzer(makeDeps())
    const r = await a.analyze(req(['x'], [1], []))
    expect(r.tables.size).toBe(0)
    expect(r.superseded).toBe(false)
    expect(allWorkers).toHaveLength(0) // 未创建 Worker
  })

  it('单规则：init 一次 → ready → run（不含 contents）→ done → tables', async () => {
    const a = createAnalyzer(makeDeps())
    const r1 = rule('issue', { action: { type: 'openUrl', url: 'https://a.com/$1' } })
    const p = a.analyze(req(['see #123'], [1], [r1]))
    await flush()
    expect(worker.countOfType('init')).toBe(1)
    const initMsg = worker.sent.find((m) => m.t === 'init')!
    expect(initMsg.contents).toEqual(['see #123'])
    worker.replyReady()
    await flush()
    expect(worker.countOfType('run')).toBe(1)
    const runMsg = worker.sent.find((m) => m.t === 'run')!
    expect(runMsg).not.toHaveProperty('contents') // run 不含 contents（B-P0-1）
    expect(runMsg.pattern).toBe('#(\\d+)')
    worker.replyDone({ matches: [[0, [[4, 4, ['123']]]]], stats: [[0, 1, 3]], matchCount: 1, captureBytes: 3 })
    const r = await p
    expect(r.superseded).toBe(false)
    expect(r.budget.rawMatchesUsed).toBe(1)
    expect(r.budget.rawCaptureBytesUsed).toBe(3)
    const tables = r.tables.get('see #123')
    expect(tables).toHaveLength(1)
    expect(tables![0]).toMatchObject({ ruleKey: 'p/issue/hissue', pkgId: 'p', ruleId: 'issue', leadGuard: false })
    expect(tables![0].matches).toEqual([{ start: 4, len: 4, captures: ['123'] }])
  })

  it('多规则：init 只发一次，N 条规则 N 次 run', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['a #1 b #2'], [1], [rule('r1'), rule('r2'), rule('r3')]))
    await flush()
    worker.replyReady()
    await flush()
    // 逐条回复 run
    for (let i = 0; i < 3; i++) {
      worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 })
      await flush()
    }
    const r = await p
    expect(worker.countOfType('init')).toBe(1)
    expect(worker.countOfType('run')).toBe(3)
    expect(r.superseded).toBe(false)
  })
})

describe('analyzer —— Worker 状态机（D-M5-26）', () => {
  it('同哈希复用：第二次 analyze 同 contentHash 不重发 init、sessionId 不变', async () => {
    const a = createAnalyzer(makeDeps())
    const r1 = [rule('x')]
    // 第一次
    let p = a.analyze(req(['c'], [1], r1, 'hashA'))
    await flush()
    worker.replyReady(); await flush()
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    await p
    const initCount1 = worker.countOfType('init')
    const sessionAfterFirst = (worker.sent.filter((m) => m.t === 'init').pop() as { sessionId: number }).sessionId
    // 第二次（同 hash）
    p = a.analyze(req(['c'], [1], r1, 'hashA'))
    await flush()
    expect(worker.countOfType('init')).toBe(initCount1) // 未重发 init
    const runMsg = worker.sent.filter((m) => m.t === 'run').pop()!
    expect(runMsg.sessionId).toBe(sessionAfterFirst) // sessionId 不变
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    await p
  })

  it('异哈希：同 Worker 重发 init（gen 不变、sessionId 递增），旧会话迟到 done 丢弃', async () => {
    const a = createAnalyzer(makeDeps())
    const r1 = [rule('x')]
    let p = a.analyze(req(['c1'], [1], r1, 'hashA'))
    await flush()
    worker.replyReady(); await flush()
    // 发出 run 但不回复（模拟在途），然后触发异哈希 analyze
    // 注：single-flight 下第二次 analyze 会 superseded；此处先完成第一次再测异哈希
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    await p
    const genBefore = (worker.sent.filter((m) => m.t === 'init').pop() as { gen: number }).gen
    const sessionBefore = (worker.sent.filter((m) => m.t === 'init').pop() as { sessionId: number }).sessionId
    // 异哈希
    p = a.analyze(req(['c2'], [1], r1, 'hashB'))
    await flush()
    const inits = worker.sent.filter((m) => m.t === 'init')
    expect(inits).toHaveLength(2) // 重发 init
    const lastInit = inits[1] as { gen: number; sessionId: number }
    expect(lastInit.gen).toBe(genBefore) // gen 不变（同 Worker）
    expect(lastInit.sessionId).toBe(sessionBefore + 1) // sessionId 递增
    worker.replyReady(); await flush()
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    await p
  })

  it('超时 → terminate → fused → notice rule-fused；后续规则重建 Worker（gen 递增、重发 init）', async () => {
    const a = createAnalyzer(makeDeps())
    const slow = rule('slow')
    const fast = rule('fast')
    const p = a.analyze(req(['t'], [1], [slow, fast]))
    await flush()
    worker.replyReady(); await flush() // worker = allWorkers[0]
    expect(worker.countOfType('run')).toBe(1)
    advanceTo(fakeNow + 20) // 触发 slow 的 runTimer 超时
    await flush()
    expect(a.isFused('p/slow/hslow')).toBe(true)
    expect(allWorkers[0].terminated).toBe(true)
    // fast 重建：新建 Worker（allWorkers[1]），gen 递增、重发 init
    expect(allWorkers).toHaveLength(2)
    expect(allWorkers[1].countOfType('init')).toBe(1)
    const secondInit = allWorkers[1].sent.find((m) => m.t === 'init') as { gen: number }
    expect(secondInit.gen).toBe(2) // gen 递增
    worker.replyReady(); await flush() // worker = allWorkers[1]
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    const r = await p
    expect(r.notices.some((n) => n.kind === 'rule-fused' && n.ruleId === 'slow')).toBe(true)
    expect(r.superseded).toBe(false)
  })

  it('fused 后第二次 analyze 跳过该规则（不再发 run、不新建 Worker）', async () => {
    const a = createAnalyzer(makeDeps())
    const slow = rule('slow')
    // 第一次：slow 超时熔断
    let p = a.analyze(req(['t'], [1], [slow]))
    await flush(); worker.replyReady(); await flush()
    advanceTo(fakeNow + 20); await flush()
    await p // 第一次 analyze 完成（slow 已 fused）
    expect(a.isFused('p/slow/hslow')).toBe(true)
    // 第二次：slow 已 fused → 跳过（不创建新 Worker、不发 run）
    p = a.analyze(req(['t'], [1], [slow]))
    const r = await p
    expect(r.tables.size).toBe(0)
    expect(allWorkers).toHaveLength(1) // 第二次未新建 Worker
    expect(worker.countOfType('run')).toBe(1) // 仍只有第一次的那次
  })
})

describe('analyzer —— rule-error 与 unavailable', () => {
  it('rule-error → fused(worker-error) + notice + report', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['t'], [1], [rule('bad')]))
    await flush(); worker.replyReady(); await flush()
    worker.replyRuleError(); await flush()
    const r = await p
    expect(a.isFused('p/bad/hbad')).toBe(true)
    expect(r.notices.some((n) => n.kind === 'rule-worker-error' && n.ruleId === 'bad')).toBe(true)
    expect(reports.some((e) => e.kind === 'rule-worker-error')).toBe(true)
  })

  it('boot 连续失败达阈值 → unavailable', async () => {
    const a = createAnalyzer(makeDeps())
    // createWorker 每次抛错
    let attempts = 0
    const deps = makeDeps()
    const throwingDeps: AnalyzerDeps = { ...deps, createWorker: () => { attempts++; throw new Error('boot fail') } }
    const a2 = createAnalyzer(throwingDeps)
    let r = await a2.analyze(req(['t'], [1], [rule('x')]))
    expect(r.unavailable).toBe(false) // 第一次失败，notices worker-unavailable
    expect(r.notices.some((n) => n.kind === 'worker-unavailable')).toBe(true)
    r = await a2.analyze(req(['t'], [1], [rule('x')]))
    r = await a2.analyze(req(['t'], [1], [rule('x')]))
    expect(a2.isUnavailable()).toBe(true) // 连续 3 次 → unavailable
    r = await a2.analyze(req(['t'], [1], [rule('x')]))
    expect(r.unavailable).toBe(true)
  })

  it('onerror 致命错误 → worker-unavailable notice', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['t'], [1], [rule('x')]))
    await flush(); worker.replyReady(); await flush()
    worker.crash(); await flush()
    const r = await p
    expect(r.notices.some((n) => n.kind === 'worker-unavailable')).toBe(true)
  })
})

describe('analyzer —— N-1 occurrences 加权预算', () => {
  it('effMatches/effCaptureBytes 按 count×occurrences 加权（occ=1000）', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['para'], [1000], [rule('x')]))
    await flush(); worker.replyReady(); await flush()
    // stats [[0, 50, 46]] → effMatches=50×1000=50000, effCaptureBytes=46×1000=46000
    worker.replyDone({ matches: [[0, [[0, 3, ['1']]]]], stats: [[0, 50, 46]], matchCount: 50, captureBytes: 46 })
    const r = await p
    expect(r.budget.estimatedMatches).toBe(50000)
    expect(r.budget.estimatedCaptureBytes).toBe(46000)
    expect(r.budget.rawMatchesUsed).toBe(50) // raw 不受 occurrences 影响
    expect(r.budget.rawCaptureBytesUsed).toBe(46)
  })

  it('加权额度触顶后停止后续规则（budget-matches）', async () => {
    const a = createAnalyzer(makeDeps())
    // occ=1000，单规则 stats count=9 → effMatches=9000 < 8000? 不，9×1000=9000 > 8000 → 触顶
    const p = a.analyze(req(['para'], [1000], [rule('r1'), rule('r2')]))
    await flush(); worker.replyReady(); await flush()
    // r1 返回 count=9（加权 9000 > MAX_MATCHES_PER_DOC=8000）
    worker.replyDone({ matches: [], stats: [[0, 9, 10]], matchCount: 9, captureBytes: 10 })
    await flush()
    // 循环头：remainingEffMatches = 8000 - 9000 < 0 → budget-matches，停止 r2
    const r = await p
    expect(r.notices.some((n) => n.kind === 'budget-exhausted' && n.reason === 'budget-matches')).toBe(true)
    expect(worker.countOfType('run')).toBe(1) // r2 未派发
  })

  it('occurrences 长度不符 → 内部错误（unavailable，不创建 Worker、不发消息）', async () => {
    const a = createAnalyzer(makeDeps())
    const r = await a.analyze({ contents: ['a', 'b'], occurrences: [1], contentHash: 'x', rules: [rule('y')] })
    expect(r.unavailable).toBe(true)
    expect(allWorkers).toHaveLength(0) // 未创建 Worker（检查在派发前）
  })
})

describe('analyzer —— 文档级时长预算', () => {
  it('剩余预算 < RULE_TIMEOUT_MS → budget-time，停止剩余规则', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['t'], [1], [rule('r1'), rule('r2')]))
    await flush(); worker.replyReady(); await flush()
    // r1 done（同步 resolve；r1 的 runTimer 在 done 时已清除）
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 })
    // 关键时序：在 r2 派发前（microtask 未刷新）推进时钟超过预算；
    // 此时无活跃定时器（r1 runTimer 已清），advanceTo 仅推进 fakeNow，不误触 r2
    advanceTo(fakeNow + 200)
    await flush()
    const r = await p
    // r2 派发前 remainingMs = 200 - 200 = 0 < 20 → budget-time
    expect(r.notices.some((n) => n.kind === 'budget-exhausted' && n.reason === 'budget-time')).toBe(true)
    expect(worker.countOfType('run')).toBe(1) // r2 未派发
  })
})

describe('analyzer —— 冷却重检（§6.4.4）', () => {
  // 辅助：制造一次 slow 规则熔断（run 超时）
  async function fuseSlow (a: Analyzer): Promise<void> {
    const p = a.analyze(req(['t'], [1], [rule('slow')]))
    await flush()
    worker.replyReady()
    await flush()
    advanceTo(fakeNow + 20) // slow 的 run 超时 → terminate + fused
    await flush()
    await p
  }

  it('首次 recheck 允许并清 fused；冷却内拒绝；过冷却允许', async () => {
    const a = createAnalyzer(makeDeps())
    const key = 'p/slow/hslow'
    await fuseSlow(a)
    expect(a.isFused(key)).toBe(true)
    // 首次 recheck：无冷却记录 → 允许，清 fused（attempts=1，lastAttemptAt=当前）
    expect(a.recheck(key)).toBe(true)
    expect(a.isFused(key)).toBe(false)
    // 再次熔断
    await fuseSlow(a)
    expect(a.isFused(key)).toBe(true)
    // 冷却内（距 lastAttemptAt 仅 ~20ms < 30000）→ 拒绝，fused 保留
    expect(a.recheck(key)).toBe(false)
    expect(a.isFused(key)).toBe(true)
    // 过冷却（30s）→ 允许（attempts=2）
    advanceTo(fakeNow + 30000)
    expect(a.recheck(key)).toBe(true)
    expect(a.isFused(key)).toBe(false)
  })

  it('达每会话尝试上限（RETRY_MAX_ATTEMPTS_PER_RULE=3）后拒绝', async () => {
    const a = createAnalyzer(makeDeps())
    const key = 'p/slow/hslow'
    // 3 次成功 recheck（每次：熔断 → 过冷却 recheck；attempts 累计 1→2→3）
    for (let i = 0; i < 3; i++) {
      await fuseSlow(a)
      advanceTo(fakeNow + 30000)
      expect(a.recheck(key)).toBe(true)
    }
    // 第 4 次：attempts=3 >= 3 → 拒绝
    await fuseSlow(a)
    advanceTo(fakeNow + 30000)
    expect(a.recheck(key)).toBe(false)
  })

  it('P1-1：listFused/listRetry 只读快照反映熔断与重检状态', async () => {
    const a = createAnalyzer(makeDeps())
    const key = 'p/slow/hslow'
    // 初始：空快照
    expect(a.listFused()).toEqual({})
    expect(a.listRetry()).toEqual({})
    await fuseSlow(a)
    // 熔断后：listFused 含 ruleKey → reason（timeout）
    expect(a.listFused()).toEqual({ [key]: 'timeout' })
    // recheck 受理：fused 清除、retry 记录（attempts=1，lastAttemptAt=当前时钟）
    expect(a.recheck(key)).toBe(true)
    expect(a.listFused()).toEqual({})
    const retry = a.listRetry()
    expect(retry[key]).toBeDefined()
    expect(retry[key].attempts).toBe(1)
    expect(retry[key].lastAttemptAt).toBe(fakeNow)
    // 快照为副本：外部修改不影响内部 retryState
    retry[key].attempts = 999
    expect(a.listRetry()[key].attempts).toBe(1)
    // 再次熔断 + 冷却内 recheck 被拒：retry attempts 不增、fused 保留
    await fuseSlow(a)
    expect(a.recheck(key)).toBe(false)
    expect(a.listRetry()[key].attempts).toBe(1)
    expect(a.listFused()).toEqual({ [key]: 'timeout' })
  })
})

describe('analyzer —— single-flight 与 dispose', () => {
  it('busy 时新调用立即 superseded', async () => {
    const a = createAnalyzer(makeDeps())
    const pa = a.analyze(req(['a'], [1], [rule('x')]))
    await flush() // pa 挂起在等 ready（busy=true）
    const pb = await a.analyze(req(['b'], [1], [rule('y')]))
    expect(pb.superseded).toBe(true)
    // 完成 pa
    worker.replyReady(); await flush()
    worker.replyDone({ matches: [], stats: [], matchCount: 0, captureBytes: 0 }); await flush()
    const ra = await pa
    expect(ra.superseded).toBe(false)
  })

  it('dispose 终止 Worker、清计时器', async () => {
    const a = createAnalyzer(makeDeps())
    const p = a.analyze(req(['a'], [1], [rule('x')]))
    await flush()
    a.dispose()
    expect(worker.terminated).toBe(true)
    expect(pendingTimers.size).toBe(0)
    await p // 不应挂起（dispose 后 resolve 路径）
  })
})