// ============================================================================
// core/feature/loadRegistry.ts —— M2-a 静默懒加载状态机（设计书 §7.1）
//
// ★ M2-a：把「探测 → 规划 → 动态 import」链路中的**加载生命周期**收敛为平台无关
//   纯逻辑。每个能力（feature）五种状态：
//     planned      已探测/已规划，尚未开始加载（autoLoad 关闭时等待显式 load）
//     loading      加载进行中（并发调用共享同一次 in-flight promise）
//     ready        加载完成（结果缓存；后续 ensure 直接命中缓存，不再调用 loader）
//     failed       加载失败——已注册 loader 的真实加载错误（保留**简短原因字符串**；
//                  显式 ensure 可重试）
//     unavailable  本构建未提供该能力——没有注册 loader（M2 阶段三能力皆如此；
//                  仍带简短 reason，但**不算 failed**，避免 UI 误显示为「功能坏了」）
//
// 纪律（§3.3 / 设计书 §7）：
//   - 本模块不 import 任何真实渲染模块（mermaid/katex/图片解码器由调用方经
//     register() 注入；M2 阶段不注入任何 loader → ensure 置 unavailable）。
//   - 不用定时器、不碰 DOM / React / Electron —— 行为完全确定，可纯单测。
//   - 状态里**不放错误对象或堆栈**，只留 briefReason() 产出的单行截断字符串，
//     供 UI「源码 + 简短原因」降级显示（§7.1 / §8.1 失败降级）。
//   - core 不放 i18n 文案：reason 是英文诊断串（错误 message / no-loader 说明），
//     不是 UI 文案；UI 层如需本地化可另行映射。
//
// 表格（hasTable）不进本状态机：表格 widget 已由 live preview 装饰层内建渲染。
// ============================================================================

/** 能力加载的状态（§7.1；M2-a 设计纠正新增 unavailable） */
export type FeatureLoadStatus =
  | 'planned'
  | 'loading'
  | 'ready'
  | 'failed'
  | 'unavailable'

/** 单个能力的状态快照（对外只读副本） */
export interface FeatureLoadState {
  status: FeatureLoadStatus
  /** failed / unavailable 时存在：简短原因（单行、截断、无堆栈） */
  reason?: string
}

/**
 * ensure 的结果。不抛错（避免调用方 unhandled rejection），成功/失败都经返回值
 * 表达。失败分支带 status 标记区分「加载失败」（failed，已注册 loader 的真实错误）
 * 与「本构建未提供」（unavailable，未注册 loader），并只携带简短原因字符串。
 */
export type EnsureOutcome =
  | { ok: true; value: unknown }
  | { ok: false; reason: string; status: 'failed' | 'unavailable' }

/** 加载状态机实例（工厂产物；实例间隔离，无全局单例） */
export interface FeatureLoadRegistry {
  /** 注入某能力的 loader（可重复注册覆盖；注册本身不触发加载） */
  register(feature: string, loader: () => Promise<unknown>): void
  /**
   * 标记某能力为 planned（已探测/已规划、尚未加载）。
   * 幂等；不会把 loading/ready/failed/unavailable 回退成 planned。
   */
  plan(feature: string): void
  /**
   * 确保某能力已加载：
   *   - loading → 共享同一次 in-flight 加载（并发去重，loader 只调用一次）；
   *   - ready   → 命中缓存，直接返回缓存值（不再调用 loader）；
   *   - planned / 无条目 / failed / unavailable → 调用 loader 开始（或重新开始）加载；
   *   - 未注册 loader → 置 unavailable（本构建未提供该能力）并给出原因，不算 failed。
   * 返回结果对象（不 reject），失败保留简短原因与 status 标记。
   */
  ensure(feature: string): Promise<EnsureOutcome>
  /** 单能力状态副本；无条目返回 undefined */
  getState(feature: string): FeatureLoadState | undefined
  /** 全部条目状态副本（外部改动不影响内部） */
  getSnapshot(): Record<string, FeatureLoadState>
}

/** reason 截断上限（含省略号），防止超长错误 message 进入 UI 状态 */
const MAX_REASON_LENGTH = 160

interface RegistryEntry {
  status: FeatureLoadStatus
  reason?: string
  /** ready 时的加载结果值（缓存） */
  value?: unknown
  /** loading 时的 in-flight promise（并发去重共享） */
  inflight?: Promise<EnsureOutcome>
}

/**
 * 把任意 reject 值压成「简短原因」：单行化 + 截断。
 * Error 只取 message（绝不带 stack）；非 Error 走 String()。
 */
function briefReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const oneLine = raw.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= MAX_REASON_LENGTH) return oneLine
  return `${oneLine.slice(0, MAX_REASON_LENGTH - 3)}...`
}

/** 状态对外只读副本（failed / unavailable 才携带 reason；避免引用泄漏） */
function snapshotOf(entry: RegistryEntry): FeatureLoadState {
  const snap: FeatureLoadState = { status: entry.status }
  if (
    (entry.status === 'failed' || entry.status === 'unavailable') &&
    entry.reason !== undefined
  ) {
    snap.reason = entry.reason
  }
  return snap
}

/** 创建一个加载状态机实例（无副作用、无全局状态） */
export function createFeatureLoadRegistry(): FeatureLoadRegistry {
  const entries = new Map<string, RegistryEntry>()
  const loaders = new Map<string, () => Promise<unknown>>()

  return {
    register(feature, loader) {
      loaders.set(feature, loader)
    },

    plan(feature) {
      if (!entries.has(feature)) {
        entries.set(feature, { status: 'planned' })
      }
      // 已有条目（loading/ready/failed/unavailable）一律不回退：planned 只是「待加载」初始标记
    },

    ensure(feature) {
      const entry = entries.get(feature)

      // 并发去重：加载进行中 → 共享同一次 in-flight promise（loader 只调用一次）
      if (entry?.status === 'loading' && entry.inflight) {
        return entry.inflight
      }

      // 缓存命中：ready 后不再调用 loader，直接返回缓存值（§7.1 首次使用后缓存）
      if (entry?.status === 'ready') {
        const cached: EnsureOutcome = { ok: true, value: entry.value }
        return Promise.resolve(cached)
      }

      // planned / 无条目 / failed（显式重试）/ unavailable（register 后重试）→ 需要调用 loader
      const loader = loaders.get(feature)
      if (!loader) {
        // 未注册 loader = 本构建未提供该能力（M2 阶段三能力皆如此）→ unavailable，
        // 不是 failed（★ 设计纠正：「未提供」与「加载失败」语义分离）
        const outcome: EnsureOutcome = {
          ok: false,
          reason: `no loader registered for "${feature}"`,
          status: 'unavailable',
        }
        entries.set(feature, { status: 'unavailable', reason: outcome.reason })
        return Promise.resolve(outcome)
      }

      const next: RegistryEntry = { status: 'loading' }
      entries.set(feature, next)
      const inflight: Promise<EnsureOutcome> = loader().then(
        (value): EnsureOutcome => {
          next.status = 'ready'
          next.value = value
          next.reason = undefined
          return { ok: true, value }
        },
        (err: unknown): EnsureOutcome => {
          // 失败（已注册 loader 的真实加载错误）：只保留简短原因字符串（无错误对象、
          // 无堆栈）；允许后续显式重试
          next.status = 'failed'
          next.value = undefined
          const reason = briefReason(err)
          next.reason = reason
          return { ok: false, reason, status: 'failed' }
        },
      )
      next.inflight = inflight
      return inflight
    },

    getState(feature) {
      const entry = entries.get(feature)
      return entry ? snapshotOf(entry) : undefined
    },

    getSnapshot() {
      const out: Record<string, FeatureLoadState> = {}
      for (const [feature, entry] of entries) {
        out[feature] = snapshotOf(entry)
      }
      return out
    },
  }
}