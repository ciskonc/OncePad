// ============================================================================
// lib/mermaid-renderer.ts —— M4 路 D：mermaid 块渲染器（有界串行队列 + 净化 + 降级）
//
// 设计依据：plan-all-20261220-v2 §2.1 / §2.3 M4-b / §2.4；
// 路 B 兼容矩阵实证 compat-evidence-20261220.md（优先于方案旧写法）：
//   - initialize 必须**根级** htmlLabels:false（mermaid 11.17.2 flowchart 级
//     flowchart:{htmlLabels:false} 无效；根级 false 对 flowchart/sequence/gantt/
//     class/state/er 全部 foreignObject=0）。每次渲染前用当前 theme initialize。
//   - maxTextSize 不可依赖（实测 51007 字符未被拦截）→ 源码长度门禁渲染器侧自实现。
//   - render 无 abort/cancel → 超时靠 Promise.race，晚到结果按 settled 丢弃。
//
// 冻结接口契约（路 C 按此调用，见任务派发）：导出 MermaidTheme / MermaidRenderContext /
// MermaidLike / MermaidRendererLabels / MermaidRendererOptions / MermaidRenderer /
// createMermaidRenderer / sanitizeMermaidSvg / sanitizeCss。
// 本模块**不直接 import 'mermaid'**（由 options.loadMermaid 注入，路 C 传
// () => import('mermaid')），便于 headless 单测注入假实现。
//
// 分工边界（硬约束）：本模块只产出 DOM 容器与净化逻辑；App.tsx /
// CodeMirrorEditor.tsx / EditorArea.tsx / options.ts / atomic-blocks.ts / widgets.ts /
// kernel.ts 的接线由路 C 负责，本模块一律不碰。
// ============================================================================

import { sanitizeMermaidSvg, sanitizeCss } from './mermaid/sanitize'

// ---------------------------------------------------------------------------
// 冻结契约类型
// ---------------------------------------------------------------------------

export type MermaidTheme = 'dark' | 'default'

/** 渲染上下文（与 core BlockRenderContext 结构兼容；theme 由路 C 经 ctx 注入） */
export interface MermaidRenderContext {
  /** mermaid 源码（fence 内容） */
  source: string
  /** 原子块 kind（diagram） */
  kind: string
  /** fence info（如 "mermaid"） */
  info?: string
  /** 当前主题（缺省用渲染器级 theme） */
  theme?: MermaidTheme
}

/** mermaid 实例的最小结构（注入解耦；真实 mermaid 11.17.2 结构兼容） */
export interface MermaidLike {
  initialize(config: Record<string, unknown>): void
  render(id: string, text: string): Promise<{ svg: string } | string>
}

/** 降级文案（可选注入；缺省用通用中文兜底，实际接线由 App i18n 提供） */
export interface MermaidRendererLabels {
  failed?: string
  timeout?: string
  tooLong?: string
  queueFull?: string
}

export interface MermaidRendererOptions {
  /** mermaid 加载器（必填；路 C 传 () => import('mermaid')） */
  loadMermaid: () => Promise<MermaidLike>
  /** 降级文案注入 */
  labels?: MermaidRendererLabels
  /** 渲染器级缺省主题（ctx.theme 优先） */
  theme?: MermaidTheme
  /** 单图渲染超时（默认 10000ms） */
  timeoutMs?: number
  /** 源码长度门禁上限（默认 50000 字符，按 JS 字符串长度计） */
  maxTextSize?: number
  /** 待执行队列上限，不含运行中（默认 16） */
  maxPending?: number
  /** 结果缓存 LRU 上限（默认 32，key = theme + source） */
  cacheMax?: number
  /** 错误细节日志回调（失败细节只走这里，不进 UI；截断后写入） */
  writeErrorLog?: (detail: string) => void
}

export interface MermaidRenderer {
  /** 同步返回容器；异步渲染填充（失败/超时/超限/队列满降级为源码占位） */
  render(ctx: MermaidRenderContext): HTMLElement
  /** 主题切换：取消旧主题未开始 pending 任务；运行中任务由 stale guard 拦截写回 */
  setTheme(theme: MermaidTheme): void
  /** ★ P2-③：更新降级文案（语言切换时由 CodeMirrorEditor 注入新 i18n 文案；
   *  其后派发的降级用新文案；dispose 后 no-op） */
  setLabels(labels?: MermaidRendererLabels): void
  /** 清理队列与缓存（disposed 后写回一律拦截） */
  dispose(): void
}

// ---------------------------------------------------------------------------
// 净化纯函数再导出（契约要求从本模块导出；实现见 lib/mermaid/sanitize.ts）
// ---------------------------------------------------------------------------

export { sanitizeMermaidSvg, sanitizeCss }

// ---------------------------------------------------------------------------
// 内部常量
// ---------------------------------------------------------------------------

const CONTAINER_CLASS = 'cm-live-rendered-mermaid'
const FALLBACK_NOTE_CLASS = 'cm-mermaid-fallback-note'
const FALLBACK_SOURCE_CLASS = 'cm-mermaid-fallback-source'
/** 布局重测事件名（冻结；CodeMirrorEditor 在编辑器容器监听 → view.requestMeasure） */
export const LAYOUT_EVENT = 'oncepad:block-layout-changed'
const ID_PREFIX = 'oncepad-mmd-'
const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_MAX_TEXT_SIZE = 50000
const DEFAULT_MAX_PENDING = 16
const DEFAULT_CACHE_MAX = 32
/** writeErrorLog 细节截断上限（防超长/泄漏；细节不进 UI） */
const ERROR_LOG_MAX = 2000

// 默认降级文案（M7 §3.1：英文兜底——渲染层非测试源码零中文字面量；生产路径
// 由 App i18n 注入本地化 labels，此处仅保证未注入时仍有可读占位）。
const DEFAULT_LABELS: Required<MermaidRendererLabels> = {
  failed: 'Diagram rendering failed; source shown',
  timeout: 'Diagram rendering timed out; source shown',
  tooLong: 'Source too long; source shown',
  queueFull: 'Render queue busy; source shown',
}

/** 模块级唯一 id 计数器（方案 §2.3 M4-b：模块级自增 + 前缀 oncepad-mmd-<n>） */
let idCounter = 0

/** 渲染超时标记错误（与 mermaid 自身错误区分，决定降级文案） */
class RenderTimeoutError extends Error {
  constructor() {
    super('mermaid render timeout')
    this.name = 'MermaidRenderTimeout'
  }
}

/** Promise.race 超时封装：settle 清定时器；原始 promise 的晚到 rejection 由调用方吞错 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new RenderTimeoutError()), ms)
  })
  return Promise.race([p, timeoutPromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

interface QueueTask {
  /** mermaid.render 唯一 id（oncepad-mmd-<n>，兼作 SVG 根 id / 样式作用域） */
  id: string
  source: string
  theme: MermaidTheme
  el: HTMLElement
  cancelled: boolean
  settled: boolean
  /** 任务创建时的主题版本号（stale guard：写回前与 themeEpoch 比对，主题切换即作废） */
  epoch: number
}

// ---------------------------------------------------------------------------
// 渲染器工厂
// ---------------------------------------------------------------------------

export function createMermaidRenderer(options: MermaidRendererOptions): MermaidRenderer {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxTextSize = options.maxTextSize ?? DEFAULT_MAX_TEXT_SIZE
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING
  const cacheMax = options.cacheMax ?? DEFAULT_CACHE_MAX

  let currentTheme: MermaidTheme = options.theme ?? 'default'
  /** 主题版本号：setTheme 实际改变主题时 +1；任务记录创建时版本，写回前比对（stale guard） */
  let themeEpoch = 0
  let disposed = false

  /** 待执行队列（FIFO，并发 1） */
  const pending: QueueTask[] = []
  /** 当前运行中任务（null 表示空闲） */
  let running: QueueTask | null = null
  /** 结果缓存 LRU（Map 保序：命中移到末尾，超限删最旧） */
  const cache = new Map<string, string>()

  /** ★ P2-③：降级文案可变 —— 创建时以 options.labels 为初始值；语言切换时由
   *  CodeMirrorEditor 经 setLabels 注入新文案（其后派发的降级用新文案）。 */
  let currentLabels: MermaidRendererLabels | undefined = options.labels

  function labels(): Required<MermaidRendererLabels> {
    return { ...DEFAULT_LABELS, ...(currentLabels ?? {}) }
  }

  /** 错误细节 → writeErrorLog（截断；回调自身异常不阻断队列） */
  function logDetail(scene: string, err?: unknown): void {
    const cb = options.writeErrorLog
    if (!cb) return
    let detail = '[mermaid] ' + scene
    if (err !== undefined && err !== null) {
      detail += ': ' + (err instanceof Error ? err.message : String(err))
    }
    if (detail.length > ERROR_LOG_MAX) detail = detail.slice(0, ERROR_LOG_MAX)
    try {
      cb(detail)
    } catch {
      // 日志回调异常不阻断渲染
    }
  }

  function cacheKey(theme: MermaidTheme, source: string): string {
    return theme + '\u0000' + source
  }

  function cacheGet(key: string): string | undefined {
    if (!cache.has(key)) return undefined
    const val = cache.get(key) as string
    cache.delete(key)
    cache.set(key, val) // LRU：命中移到最新
    return val
  }

  function cacheSet(key: string, val: string): void {
    if (cache.has(key)) cache.delete(key)
    cache.set(key, val)
    while (cache.size > cacheMax) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  /** 布局重测事件（写入/降级替换完成后派发；bubbles 供编辑器容器监听） */
  function dispatchLayoutChanged(el: HTMLElement): void {
    el.dispatchEvent(new CustomEvent(LAYOUT_EVENT, { bubbles: true }))
  }

  /** 降级占位：通用原因 + 源码代码块（textContent 赋值，绝不 innerHTML） */
  function degradeToSource(el: HTMLElement, source: string, reason: string): void {
    const note = document.createElement('div')
    note.className = FALLBACK_NOTE_CLASS
    note.textContent = reason
    const pre = document.createElement('pre')
    pre.className = FALLBACK_SOURCE_CLASS
    const code = document.createElement('code')
    code.textContent = source
    pre.appendChild(code)
    el.replaceChildren(note, pre)
  }

  /**
   * 净化产物安全写入（P2-4）：DOMParser('image/svg+xml') 校验 →
   * parsererror / 根元素非 svg 则降级；否则 importNode 写入。**绝不用 innerHTML**。
   * 写入或降级替换完成后派发布局事件。
   */
  function commitSvg(el: HTMLElement, source: string, sanitized: string, theme: MermaidTheme): void {
    const doc = new DOMParser().parseFromString(sanitized, 'image/svg+xml')
    const root = doc.documentElement
    const parseFailed =
      doc.querySelector('parsererror') !== null || !root || root.nodeName.toLowerCase() !== 'svg'
    if (parseFailed) {
      logDetail('svg parse failed (parsererror or non-svg root)')
      degradeToSource(el, source, labels().failed)
    } else {
      el.replaceChildren(document.importNode(root, true))
      el.setAttribute('data-theme', theme)
    }
    dispatchLayoutChanged(el)
  }

  /** stale guard：disposed / 取消 / 容器断开 / 主题过期 → 不得写回 */
  function canWrite(task: QueueTask): boolean {
    // 主题守卫 = epoch 比对 或 任务主题与当前主题一致（二者满足其一即可写回）：
    // - epoch 比对拦截「主题切换后旧版本任务」（含运行中）—— 旧任务按旧主题渲染，
    //   结果不得写入新主题容器；
    // - task.theme === currentTheme 放行「按新主题创建、但创建时 epoch 已过时」的任务：
    //   UI 层主题切换常为先 reconfigure 装饰（触发 render() 创建新任务，epoch 取旧值）
    //   再调用 setTheme（epoch 递增）的顺序，若仅按 epoch 比对，新主题渲染任务会被
    //   stale guard 误拦 → 容器永久空（无 SVG 无降级，D3）。任务主题与当前主题一致时
    //   写回即按当前主题渲染，语义安全。
    // - 不用纯 task.theme === currentTheme 替代 epoch：ctx.theme 显式覆盖与渲染器级
    //   currentTheme 不一致时（未切换主题），任务仍需按 epoch 放行。
    return (
      !disposed &&
      !task.cancelled &&
      task.el.isConnected &&
      (task.epoch === themeEpoch || task.theme === currentTheme)
    )
  }

  /** 冗余保险：清理 mermaid 可能残留的容器外同 id 临时 DOM（路 B 实测无残留） */
  function cleanupTempDom(id: string, el: HTMLElement): void {
    try {
      const leftover = document.getElementById(id)
      if (leftover && !el.contains(leftover) && leftover.parentNode) {
        leftover.parentNode.removeChild(leftover)
      }
    } catch {
      // 清理失败不阻断队列
    }
  }

  /** 串行调度：空闲时取下一个有效任务执行；取消/断开/已结算的任务出队即丢弃 */
  function pump(): void {
    if (disposed || running) return
    while (pending.length > 0) {
      const task = pending.shift() as QueueTask
      if (task.cancelled || task.settled) continue
      if (!task.el.isConnected) {
        task.settled = true
        continue
      }
      running = task
      void executeTask(task)
      return
    }
  }

  async function executeTask(task: QueueTask): Promise<void> {
    const key = cacheKey(task.theme, task.source)
    try {
      // 缓存命中（串行去重：同 source+theme 仅首次真正调 mermaid.render）
      const cached = cacheGet(key)
      if (cached !== undefined) {
        if (!task.settled) commitSvg(task.el, task.source, cached, task.theme)
        task.settled = true
        return
      }

      const mermaid = await options.loadMermaid()
      if (task.settled || !canWrite(task)) {
        task.settled = true
        return
      }

      // 每次渲染前以当前 theme initialize；htmlLabels 必须根级（路 B 实证）
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        htmlLabels: false,
        maxTextSize: maxTextSize,
        theme: task.theme,
      })

      const renderPromise = mermaid.render(task.id, task.source)
      // 给原始 promise 挂吞错 handler：超时后 render 才 reject 时防 unhandled rejection
      renderPromise.then(
        () => undefined,
        () => undefined,
      )
      const result = await withTimeout(renderPromise, timeoutMs)

      if (task.settled || !canWrite(task)) {
        task.settled = true
        return
      }
      const svg = typeof result === 'string' ? result : result.svg
      const sanitized = sanitizeMermaidSvg(svg)
      cacheSet(key, sanitized)
      commitSvg(task.el, task.source, sanitized, task.theme)
      task.settled = true
    } catch (err) {
      if (!task.settled) {
        // 单图失败/超时不阻断后续图：仅当前容器降级，队列继续（finally 释放）
        if (canWrite(task)) {
          const timedOut = err instanceof RenderTimeoutError
          logDetail(timedOut ? 'render timeout' : 'render failed', err)
          degradeToSource(task.el, task.source, timedOut ? labels().timeout : labels().failed)
          dispatchLayoutChanged(task.el)
        }
        task.settled = true
      }
    } finally {
      cleanupTempDom(task.id, task.el)
      running = null
      pump()
    }
  }

  function render(ctx: MermaidRenderContext): HTMLElement {
    const theme = ctx.theme ?? currentTheme
    const el = document.createElement('div')
    el.className = CONTAINER_CLASS
    el.setAttribute('data-theme', theme)

    // 长度门禁（P1-1，自实现）：> maxTextSize 不排队、不调 initialize/render，直接占位
    if (ctx.source.length > maxTextSize) {
      degradeToSource(el, ctx.source, labels().tooLong)
      dispatchLayoutChanged(el)
      return el
    }

    // 缓存命中（LRU）：直接写净化 SVG（仍走 DOM 写入校验）。
    // ★ P2-⑥ 说明：commitSvg 内部会 dispatchLayoutChanged 派发一次，但此处 render()
    //   同步返回、容器尚未插入文档（调用方在微任务窗口才插入）—— 事件无祖先接收
    //   （冒泡不到编辑器容器），属冗余兜底。缓存命中为**同步**写入内容
    //   （replaceChildren），CM6 widget toDOM 返回时 SVG 已在容器内，首次测量即得
    //   正确高度，不依赖该事件触发重测。若未来引入依赖该事件的异步重测，需改为
    //   容器挂载后补发（参见 render() 尾部 dispatch 时序约定）。
    const key = cacheKey(theme, ctx.source)
    const cached = cacheGet(key)
    if (cached !== undefined) {
      commitSvg(el, ctx.source, cached, theme)
      return el
    }

    // dispose 后不再排队（误用兜底：源码占位，不抛异常）
    if (disposed) {
      degradeToSource(el, ctx.source, labels().failed)
      dispatchLayoutChanged(el)
      return el
    }

    // 队列满（P1-1）：直接降级源码占位，不排队、不抛异常
    if (pending.length >= maxPending) {
      degradeToSource(el, ctx.source, labels().queueFull)
      dispatchLayoutChanged(el)
      return el
    }

    const task: QueueTask = {
      id: ID_PREFIX + String(++idCounter),
      source: ctx.source,
      theme,
      el,
      cancelled: false,
      settled: false,
      epoch: themeEpoch,
    }
    pending.push(task)
    // 微任务延迟调度：render() 同步返回容器，调用方（CM6 widget / 测试）在返回后
    // 才把容器插入文档；若此处同步 pump，出队 isConnected 检查会把「尚未插入」
    // 误判为「已移除」而丢弃任务。微任务窗口让同步插入先发生，再执行调度。
    // （接线约定：调用方应在 render() 返回后的微任务窗口内完成容器插入——CM6
    //  widget toDOM 的同步插入特性满足此约定；登记于交付报告遗留风险。）
    queueMicrotask(pump)
    return el
  }

  function setTheme(theme: MermaidTheme): void {
    if (disposed) return
    if (theme === currentTheme) return // 无变化不递增 epoch（避免误拦同主题任务）
    currentTheme = theme
    themeEpoch++ // 主题版本 +1：旧版本任务（含运行中）写回被 canWrite 拦截
    // 取消旧主题未开始的 pending 任务（运行中任务由 canWrite 的 epoch 守卫拦截写回）
    for (let i = pending.length - 1; i >= 0; i--) {
      const t = pending[i] as QueueTask
      if (t.theme !== theme) {
        t.cancelled = true
        pending.splice(i, 1)
      }
    }
  }

  /** ★ P2-③：更新降级文案（dispose 后 no-op，与 setTheme 守卫一致） */
  function setLabels(next?: MermaidRendererLabels): void {
    if (disposed) return
    currentLabels = next
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const t of pending) t.cancelled = true
    pending.length = 0
    cache.clear()
    running = null
  }

  return { render, setTheme, setLabels, dispose }
}
