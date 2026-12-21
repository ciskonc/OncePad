// ============================================================================
// core/syntax/analyzer.ts —— M5 L0 宿主分析调度（方案 v2.1 §6.4.2/§6.4.3）
//
// 集中实现 Worker 状态机（D-M5-26 / 席 A P2-a）与文档级预算（N-1）：
//   - genCounter：每新建 Worker 递增（实例终止后其 gen 作废）；
//   - sessionCounter：仅在发送 init 时递增（不随 Worker 重置）；
//   - nextJobId：应用会话级单调递增（永不随 Worker 重建归零，B-P0-4）；
//   - cachedHash：当前 Worker 缓存的 contentHash（同哈希复用不重发 init）；
//   - 接收校验：只接受 gen===当前实例.gen && sessionId===当前会话 &&
//     inflight 非空 && jobId===inflight.jobId && ruleKey===inflight.ruleKey；
//     旧 Worker/旧会话/已超时任务的迟到消息一律丢弃。
//
// 预算（N-1 三口径）：raw 硬上限（MAX_MATCHES_PER_DOC / MAX_CAPTURE_BYTES_PER_DOC）
//   + occurrences 加权估算（effMatches += count_ci × occurrences[ci]，上界口径）
//   + 文档级时长 RULE_BUDGET_PER_DOC_MS（含 Worker 首次创建/重建 boot 与 init 序列化）。
//
// 并发模型：single-flight（busy 标志）。已有进行中分析时新调用立即以
//   {superseded:true} 结束（不排队）；App 预览协调器另有 requestSeq + key 引用
//   相等双重验收（§6.4.5），故此处 superseded 为防护层而非唯一 latest-wins 机制。
//
// 依赖注入（now/setTimeout/clearTimeout/createWorker/report）以支持确定性单测
// （假 Worker + fake timers + 假时钟）；生产用 createBlobWorker（?raw + Blob URL）。
//
// 纯渲染层模块；不 import electron / node:* / platform / ui。
// ============================================================================

import workerSource from './regex-worker.js?raw'
import type {
  WorkerToClientMsg,
  WorkerToHostMsg,
  WorkerDoneMsg,
  WorkerRunLimits,
} from './worker-protocol'
import type {
  RuntimeInlineRule,
  SyntaxNotice,
  SyntaxBudget,
} from './types'
import type { InlineTables, InlineRuleTable } from './inline-plugin'
import type { SyntaxDiagEvent } from './port'
// 诊断事件类型真源在 port（IPC 契约层）；此处 re-export 供 analyzer 消费方（测试等）使用
export type { SyntaxDiagEvent }
import {
  MAX_MATCHES_PER_TOKEN,
  MAX_MATCHES_PER_RULE_DOC,
  MAX_MATCHES_PER_DOC,
  MAX_CAPTURE_BYTES_PER_DOC,
  MAX_CAPTURE_LENGTH,
  MAX_CAPTURE_GROUPS,
  RULE_TIMEOUT_MS,
  RULE_BUDGET_PER_DOC_MS,
  WORKER_BOOT_TIMEOUT_MS,
  WORKER_MAX_CONSECUTIVE_FAILURES,
  RETRY_COOLDOWN_MS,
  RETRY_MAX_ATTEMPTS_PER_RULE,
} from './limits'

// ---------------------------------------------------------------------------
// Worker 句柄抽象（生产 = Blob 经典 worker；测试 = 假 Worker）
// ---------------------------------------------------------------------------

export interface WorkerHandle {
  postMessage: (msg: WorkerToClientMsg) => void
  onmessage: ((ev: { data: WorkerToHostMsg }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onmessageerror: ((ev: unknown) => void) | null
  terminate: () => void
}

export type TimerHandle = ReturnType<typeof setTimeout>

export interface AnalyzerDeps {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => TimerHandle
  clearTimeout: (h: TimerHandle) => void
  /** 创建一个 Worker（生产用 createBlobWorker；测试用假 Worker） */
  createWorker: () => WorkerHandle
  /** 白名单诊断上报；analyzer 只传枚举/受约束字段（不含正文/捕获/参数值） */
  report: (event: SyntaxDiagEvent) => void
}

export interface AnalyzeRequest {
  /** 干跑产出的 unique inline 内容（首次出现序） */
  contents: string[]
  /** occurrences[i] = contents[i] 在文档 inline token 序列中的出现次数（Σ = token 总数） */
  occurrences: number[]
  contentHash: string
  /** 已校验、优先级已排的行内运行规则 */
  rules: RuntimeInlineRule[]
}

export interface AnalyzeResult {
  tables: InlineTables
  notices: SyntaxNotice[]
  budget: SyntaxBudget
  /** 本会话 inline 整体不可用（Worker 无法就绪/连续失败）→ 调用方回落 baseline */
  unavailable: boolean
  /** 被进行中的分析占用（single-flight）→ 调用方丢弃本结果、待其完成后重试 */
  superseded: boolean
}

type RunResult =
  | { type: 'done'; done: WorkerDoneMsg }
  | { type: 'timeout' }
  | { type: 'rule-error' }
  | { type: 'worker-error' }

export interface Analyzer {
  analyze: (req: AnalyzeRequest) => Promise<AnalyzeResult>
  /** 用户触发的「重新检测」：受冷却（RETRY_COOLDOWN_MS）与每会话次数上限约束 */
  recheck: (ruleKey: string) => boolean
  /** 当前是否处于 worker-unavailable（会话级） */
  isUnavailable: () => boolean
  /** 某 ruleKey 是否本会话已熔断 */
  isFused: (ruleKey: string) => boolean
  /**
   * P1-1：本会话熔断快照（ruleKey → reason）。只读副本（新对象），供 UI 熔断徽标
   * 与「重新检测」按钮使用；外部修改不影响内部 fusedSession。
   */
  listFused: () => Record<string, string>
  /**
   * P1-1：重检状态快照（ruleKey → { attempts, lastAttemptAt }）。只读副本，供
   * 冷却/每会话上限禁用态计算；与 recheck() 共享同一 retryState（同时钟）。
   */
  listRetry: () => Record<string, { attempts: number; lastAttemptAt: number }>
  /** 释放 Worker、清计时器 */
  dispose: () => void
}

// ---------------------------------------------------------------------------
// 生产 Worker 工厂：?raw 源码 → Blob URL → 经典 worker（CSP worker-src 'self' blob:）
// ---------------------------------------------------------------------------

/**
 * 创建 Blob URL 经典 worker（D-M5-23：scheme 必为 blob:；CSP 已放行，不放宽）。
 * 句柄把真实 worker 的事件转发到可赋值的 onmessage/onerror/onmessageerror，
 * 供 analyzer 统一接收校验；terminate 前解绑事件并 revokeObjectURL。
 */
export function createBlobWorker (): WorkerHandle {
  const blob = new Blob([workerSource], { type: 'text/javascript' })
  const url = URL.createObjectURL(blob)
  const w: Worker = new Worker(url)
  const handle: WorkerHandle = {
    postMessage: (msg) => w.postMessage(msg),
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    terminate: () => {
      w.onmessage = null
      w.onerror = null
      w.onmessageerror = null
      w.terminate()
      URL.revokeObjectURL(url)
    },
  }
  w.onmessage = (ev) => { if (handle.onmessage) handle.onmessage(ev as MessageEvent) }
  w.onerror = (ev) => { if (handle.onerror) handle.onerror(ev) }
  w.onmessageerror = (ev) => { if (handle.onmessageerror) handle.onmessageerror(ev) }
  return handle
}

// ---------------------------------------------------------------------------
// createAnalyzer：集中状态机
// ---------------------------------------------------------------------------

function emptyBudget (): SyntaxBudget {
  return { estimatedMatches: 0, estimatedCaptureBytes: 0, rawMatchesUsed: 0, rawCaptureBytesUsed: 0 }
}

export function createAnalyzer (deps: AnalyzerDeps): Analyzer {
  let genCounter = 0
  let sessionCounter = 0
  let nextJobId = 0
  let worker: WorkerHandle | null = null
  let workerGen = 0
  let currentSessionId = 0
  let cachedHash: string | null = null
  let inflight: { jobId: number; ruleKey: string } | null = null
  let workerFailures = 0
  let unavailable = false
  let busy = false

  const fusedSession = new Map<string, { reason: 'timeout' | 'worker-error'; fusedAt: number }>()
  const retryState = new Map<string, { attempts: number; lastAttemptAt: number }>()

  let readyResolve: ((ok: boolean) => void) | null = null
  let runResolve: ((r: RunResult) => void) | null = null
  let bootTimer: TimerHandle | null = null
  let runTimer: TimerHandle | null = null

  function clearBootTimer (): void {
    if (bootTimer !== null) { deps.clearTimeout(bootTimer); bootTimer = null }
  }
  function clearRunTimer (): void {
    if (runTimer !== null) { deps.clearTimeout(runTimer); runTimer = null }
  }

  function terminateCurrent (): void {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
      worker = null
    }
    workerGen = 0
    cachedHash = null
    inflight = null
    clearRunTimer()
    clearBootTimer()
  }

  function setupHandlers (): void {
    if (!worker) return
    const myGen = workerGen
    worker.onmessage = (ev) => {
      const msg = ev.data
      if (!msg || typeof msg !== 'object') return
      // 四重校验：gen（当前实例）+ sessionId（当前会话）+ jobId + ruleKey
      if (msg.gen !== myGen) return
      if (msg.sessionId !== currentSessionId) return
      if (msg.t === 'ready') {
        if (readyResolve) {
          const r = readyResolve
          readyResolve = null
          clearBootTimer()
          r(true)
        }
        return
      }
      if (msg.t === 'done' || msg.t === 'rule-error') {
        if (!inflight) return
        if (msg.jobId !== inflight.jobId || msg.ruleKey !== inflight.ruleKey) return
        const result: RunResult = msg.t === 'done' ? { type: 'done', done: msg } : { type: 'rule-error' }
        const r = runResolve
        runResolve = null
        inflight = null
        clearRunTimer()
        if (r) r(result)
        return
      }
    }
    worker.onerror = () => handleFatalWorkerError()
    worker.onmessageerror = () => handleFatalWorkerError()
  }

  function handleFatalWorkerError (): void {
    clearRunTimer()
    clearBootTimer()
    if (runResolve) {
      const r = runResolve
      runResolve = null
      inflight = null
      r({ type: 'worker-error' })
    }
    if (readyResolve) {
      const r = readyResolve
      readyResolve = null
      r(false)
    }
    terminateCurrent()
    workerFailures++
    if (workerFailures >= WORKER_MAX_CONSECUTIVE_FAILURES) unavailable = true
  }

  /**
   * 确保 Worker 就绪（集中状态机，§6.4.2）。返回：
   *  - 'ready'：可派发 run（同哈希复用 / 新建或异哈希 init 后 ready）；
   *  - 'budget'：剩余文档预算不足以等 ready（不分派、不熔断规则）；
   *  - 'unavailable'：boot 超时/新建抛错/onerror（terminateCurrent + workerFailures++）。
   */
  function ensureReadyFor (
    contents: string[],
    contentHash: string,
    deadlineMs: number,
  ): Promise<'ready' | 'budget' | 'unavailable'> {
    if (unavailable) return Promise.resolve('unavailable')

    if (!worker) {
      try {
        worker = deps.createWorker()
      } catch {
        workerFailures++
        if (workerFailures >= WORKER_MAX_CONSECUTIVE_FAILURES) unavailable = true
        return Promise.resolve('unavailable')
      }
      workerGen = ++genCounter
      cachedHash = null
      setupHandlers()
    } else if (cachedHash === contentHash) {
      return Promise.resolve('ready') // 同哈希复用：不发 init、sessionId 不变
    }
    // 新建或异哈希：发 init（sessionId 递增；异哈希时旧会话迟到消息因 sessionId 不符被丢弃）
    currentSessionId = ++sessionCounter
    cachedHash = contentHash
    const w = worker

    const bootTimeout = Math.min(WORKER_BOOT_TIMEOUT_MS, deadlineMs)
    return new Promise<'ready' | 'budget' | 'unavailable'>((resolve) => {
      let settled = false
      const finish = (v: 'ready' | 'budget' | 'unavailable'): void => {
        if (settled) return
        settled = true
        readyResolve = null
        clearBootTimer()
        resolve(v)
      }
      readyResolve = (ok: boolean) => finish(ok ? 'ready' : 'unavailable')
      bootTimer = deps.setTimeout(() => {
        if (settled) return
        terminateCurrent()
        workerFailures++
        const consec = workerFailures >= WORKER_MAX_CONSECUTIVE_FAILURES
        if (consec) unavailable = true
        deps.report({ kind: 'worker-unavailable', reason: consec ? 'consecutive-failures' : 'boot-timeout' })
        finish('unavailable')
      }, bootTimeout)
      try {
        w.postMessage({ t: 'init', gen: workerGen, sessionId: currentSessionId, contents, contentHash })
      } catch {
        terminateCurrent()
        workerFailures++
        if (workerFailures >= WORKER_MAX_CONSECUTIVE_FAILURES) unavailable = true
        finish('unavailable')
      }
    })
  }

  /** 派发单规则 run，等待 done/timeout/rule-error/worker-error */
  function runRule (rule: RuntimeInlineRule, limits: WorkerRunLimits): Promise<RunResult> {
    return new Promise<RunResult>((resolve) => {
      if (!worker) { resolve({ type: 'worker-error' }); return }
      const jobId = ++nextJobId
      inflight = { jobId, ruleKey: rule.ruleKey }
      const myGen = workerGen
      const mySession = currentSessionId
      let settled = false
      const finish = (r: RunResult): void => {
        if (settled) return
        settled = true
        runResolve = null
        clearRunTimer()
        resolve(r)
      }
      runResolve = finish
      runTimer = deps.setTimeout(() => {
        if (settled) return
        // 超时：终止当前实例（后续规则重建走新建分支，重发 init 计入文档预算）
        inflight = null
        terminateCurrent()
        deps.report({ kind: 'rule-fused', pkgId: rule.pkgId, ruleId: rule.ruleId, reason: 'timeout', elapsedMs: RULE_TIMEOUT_MS })
        finish({ type: 'timeout' })
      }, RULE_TIMEOUT_MS)
      try {
        worker.postMessage({
          t: 'run',
          gen: myGen,
          sessionId: mySession,
          jobId,
          ruleKey: rule.ruleKey,
          pattern: rule.pattern,
          flags: rule.flags,
          leadGuard: rule.leadGuard,
          limits,
        })
      } catch {
        inflight = null
        clearRunTimer()
        finish({ type: 'rule-error' })
      }
    })
  }

  async function runAnalyze (req: AnalyzeRequest): Promise<AnalyzeResult> {
    const tables: InlineTables = new Map()
    const notices: SyntaxNotice[] = []
    const startTime = deps.now()
    let rawMatchesUsed = 0
    let rawCaptureBytesUsed = 0
    let effMatches = 0
    let effCaptureBytes = 0
    let budgetNotice: 'budget-time' | 'budget-matches' | 'budget-capture' | null = null

    if (unavailable) {
      return { tables, notices: [{ kind: 'worker-unavailable', reason: 'consecutive-failures' }], budget: emptyBudget(), unavailable: true, superseded: false }
    }
    if (req.rules.length === 0) {
      return { tables, notices: [], budget: emptyBudget(), unavailable: false, superseded: false }
    }
    // occurrences 完整性（内部错误防护；生产由干跑构造保证）
    if (req.occurrences.length !== req.contents.length || req.occurrences.some((n) => !Number.isInteger(n) || n < 1)) {
      return { tables, notices: [], budget: emptyBudget(), unavailable: true, superseded: false }
    }

    for (const rule of req.rules) {
      const remainingMs = RULE_BUDGET_PER_DOC_MS - (deps.now() - startTime)
      if (remainingMs < RULE_TIMEOUT_MS) {
        budgetNotice = budgetNotice ?? 'budget-time'
        break
      }
      if (fusedSession.has(rule.ruleKey)) continue // 本会话已熔断：不发消息、不耗预算

      const remainingRawMatches = MAX_MATCHES_PER_DOC - rawMatchesUsed
      const remainingRawCapture = MAX_CAPTURE_BYTES_PER_DOC - rawCaptureBytesUsed
      const remainingEffMatches = MAX_MATCHES_PER_DOC - effMatches
      const remainingEffCapture = MAX_CAPTURE_BYTES_PER_DOC - effCaptureBytes
      if (remainingEffMatches <= 0) { budgetNotice = budgetNotice ?? 'budget-matches'; break }
      if (remainingEffCapture <= 0) { budgetNotice = budgetNotice ?? 'budget-capture'; break }

      const ready = await ensureReadyFor(req.contents, req.contentHash, remainingMs)
      if (ready === 'budget') { budgetNotice = budgetNotice ?? 'budget-time'; break }
      if (ready === 'unavailable') {
        notices.push({ kind: 'worker-unavailable', reason: 'boot-timeout' })
        break
      }

      const limits: WorkerRunLimits = {
        maxPerContent: MAX_MATCHES_PER_TOKEN,
        maxMatches: Math.min(MAX_MATCHES_PER_RULE_DOC, remainingRawMatches, remainingEffMatches),
        maxCaptureBytes: Math.min(remainingRawCapture, remainingEffCapture),
        maxCaptureLen: MAX_CAPTURE_LENGTH,
        maxGroups: MAX_CAPTURE_GROUPS,
      }

      const res = await runRule(rule, limits)
      if (res.type === 'done') {
        const done = res.done
        for (const [contentIndex, matchList] of done.matches) {
          const contentSrc = req.contents[contentIndex]
          if (contentSrc === undefined) continue
          let arr = tables.get(contentSrc)
          if (!arr) { arr = []; tables.set(contentSrc, arr) }
          const table: InlineRuleTable = {
            ruleKey: done.ruleKey,
            pkgId: rule.pkgId,
            ruleId: rule.ruleId,
            ...(rule.action ? { action: rule.action } : {}),
            leadGuard: rule.leadGuard,
            matches: matchList.map((m) => ({ start: m[0], len: m[1], captures: m[2] })),
          }
          arr.push(table)
        }
        rawMatchesUsed += done.matchCount
        rawCaptureBytesUsed += done.captureBytes
        for (const [ci, count, bytes] of done.stats) {
          const occ = req.occurrences[ci] ?? 1
          effMatches += count * occ
          effCaptureBytes += bytes * occ
        }
      } else if (res.type === 'timeout') {
        fusedSession.set(rule.ruleKey, { reason: 'timeout', fusedAt: deps.now() })
        notices.push({ kind: 'rule-fused', pkgId: rule.pkgId, ruleId: rule.ruleId, reason: 'timeout' })
      } else if (res.type === 'rule-error') {
        fusedSession.set(rule.ruleKey, { reason: 'worker-error', fusedAt: deps.now() })
        notices.push({ kind: 'rule-worker-error', pkgId: rule.pkgId, ruleId: rule.ruleId, reason: 'rule-error' })
        deps.report({ kind: 'rule-worker-error', pkgId: rule.pkgId, ruleId: rule.ruleId, reason: 'rule-error' })
      } else {
        notices.push({ kind: 'worker-unavailable', reason: 'worker-error' })
        break
      }
    }

    if (budgetNotice !== null) {
      notices.push({ kind: 'budget-exhausted', reason: budgetNotice })
      deps.report({ kind: 'budget-exhausted', reason: budgetNotice })
    }

    return {
      tables,
      notices,
      budget: { estimatedMatches: effMatches, estimatedCaptureBytes: effCaptureBytes, rawMatchesUsed, rawCaptureBytesUsed },
      unavailable: false,
      superseded: false,
    }
  }

  async function analyze (req: AnalyzeRequest): Promise<AnalyzeResult> {
    if (busy) {
      // single-flight：已有进行中分析 → 本调用立即 superseded（App 层 key/序号双重验收）
      return { tables: new Map(), notices: [], budget: emptyBudget(), unavailable: false, superseded: true }
    }
    busy = true
    try {
      return await runAnalyze(req)
    } finally {
      busy = false
    }
  }

  function recheck (ruleKey: string): boolean {
    const now = deps.now()
    const st = retryState.get(ruleKey)
    if (st) {
      if (now - st.lastAttemptAt < RETRY_COOLDOWN_MS) return false // 冷却中
      if (st.attempts >= RETRY_MAX_ATTEMPTS_PER_RULE) return false // 达会话上限
    }
    retryState.set(ruleKey, { attempts: (st?.attempts ?? 0) + 1, lastAttemptAt: now })
    if (ruleKey === '__worker' || ruleKey === '__render') {
      unavailable = false
      workerFailures = 0
      return true
    }
    fusedSession.delete(ruleKey)
    return true
  }

  function dispose (): void {
    terminateCurrent()
    // 唤醒可能挂起的 await（ensureReadyFor / runRule），避免调用方 Promise 永挂
    if (readyResolve) { const r = readyResolve; readyResolve = null; r(false) }
    if (runResolve) { const r = runResolve; runResolve = null; r({ type: 'worker-error' }) }
  }

  return {
    analyze,
    recheck,
    isUnavailable: () => unavailable,
    isFused: (ruleKey: string) => fusedSession.has(ruleKey),
    listFused: () => {
      const out: Record<string, string> = {}
      for (const [k, v] of fusedSession) out[k] = v.reason
      return out
    },
    listRetry: () => {
      const out: Record<string, { attempts: number; lastAttemptAt: number }> = {}
      for (const [k, v] of retryState) out[k] = { attempts: v.attempts, lastAttemptAt: v.lastAttemptAt }
      return out
    },
    dispose,
  }
}
