// ============================================================================
// lib/katex-renderer.ts —— KaTeX Batch 1 路 A1：KaTeX 块/行内/预览渲染器
//                        （同步 renderToString + 净化 + 长度门禁 + LRU + 降级）
//
// 设计依据：方案 v3 §3.3（KaTeX-c 渲染路径）/ §3.4（安全）/ §3.5（主题）；
// Batch 0 实证（compat-matrix-oncepad_20261220-1819）定稿的 KATEX_OPTIONS 与
// sanitize 口径。**与 M4 mermaid 的关键差异**（方案 §7）：KaTeX renderToString
// 是**同步** API → 无异步队列 / 无超时 / 无唯一 id；BlockRenderer 直接满足。
//
// 冻结接口契约（方案 §3.3.C；Batch 1 路 A2 / 路 C 与 Batch 2 预览按此调用）：
// 导出 KatexLike / KatexRendererLabels / KatexRendererOptions / KatexRenderer /
// createKatexRenderer / KATEX_OPTIONS / sanitizeKatexHtml。
// 本模块**不 import 'katex' 运行时**（由 options.katex 注入，便于 headless 单测注入
// 假实现）；但**顶层 import 'katex/dist/katex.min.css'**（CSS 与 KaTeX_* 字体随本
// 动态 chunk 一次打包，Batch 0 实测 59 文件；不走 CDN，方案 §3.1 #5 / 决策 7）。
//
// 分工边界（硬约束）：本模块只产出 DOM 容器 / HTML 串与渲染逻辑；App.tsx /
// CodeMirrorEditor.tsx / options.ts / atomic-blocks.ts / inline-math-deco.ts /
// kernel.ts 的接线由路 A2 / 路 C 负责，本模块一律不碰。数量门禁（MAX_MATH_TOKENS）
// 由 UI/core 层在调用前拦截（方案 §1.4.1「渲染器本身不需要知道数量门禁」）。
// ============================================================================

// ★ CSS 与字体随本动态 chunk 打包（顶层副作用 import；vite build 产出独立 CSS +
//   KaTeX_* 字体文件；不进首屏关键 chunk —— LAZY_LOADERS.katex 动态 import 触发）
import 'katex/dist/katex.min.css'
import { sanitizeKatexHtml } from './katex/sanitize'

// ---------------------------------------------------------------------------
// 冻结契约类型（方案 §3.3.C）
// ---------------------------------------------------------------------------

/** KaTeX 实例的最小结构（注入解耦；真实 katex 0.19.1 结构兼容） */
export interface KatexLike {
  renderToString(tex: string, options?: Record<string, unknown>): string
}

/** 降级文案（可选注入；缺省用通用中文兜底，实际接线由 App i18n 提供） */
export interface KatexRendererLabels {
  /** 渲染失败（ParseError/异常）：block note 文案 */
  failed?: string
  /** 源码超长（长度门禁）：block note 文案 */
  tooLong?: string
}

export interface KatexRendererOptions {
  /** katex 实例（必填；路 A2 传 katexMod.default ?? katexMod） */
  katex: KatexLike
  /** 降级文案注入 */
  labels?: KatexRendererLabels
  /** 渲染器级缺省主题（ctx.theme 优先；仅写 data-theme，颜色经 CSS 变量继承） */
  theme?: 'dark' | 'default'
  /** 块源码长度门禁上限（默认 5000 字符，按 JS 字符串长度计；防输出体积/DOM 膨胀） */
  maxTextSize?: number
  /** 行内 tex 长度门禁上限（默认 2000 字符；单行 $$...$$ 同用此限 —— 行内层产物插入段落流） */
  maxInlineTextSize?: number
  /** 结果缓存 LRU 上限（默认 100，key = displayMode + '\0' + tex） */
  cacheMax?: number
  /** 错误细节日志回调（失败细节只走这里，不进 UI；截断后写入） */
  writeErrorLog?: (detail: string) => void
}

export interface KatexRenderer {
  /** live block：同步返回容器（超长/失败降级为 note + 源码；dispose 后降级） */
  render(ctx: { source: string; kind: string; info?: string; theme?: 'dark' | 'default' }): HTMLElement
  /** live inline：同步返回 span（超长/失败降级为纯文本源码，不显原因，方案 §9.3） */
  renderInline(tex: string, display: boolean): HTMLElement
  /** 预览（Batch 2）：返回已净化 HTML 串，或安全回退 HTML 串（源码转义） */
  renderToHtml(tex: string, display: boolean): string
  /** ★ 更新降级文案（语言切换时由 CodeMirrorEditor 注入新 i18n 文案；dispose 后 no-op） */
  setLabels(labels?: KatexRendererLabels): void
  /** ★ 主题（仅记录；后续容器 data-theme。KaTeX 颜色继承 --text-primary，无需重渲） */
  setTheme(theme: 'dark' | 'default'): void
  /** 清理缓存（disposed 后渲染一律降级，不调 katex、不抛错） */
  dispose(): void
}

// 净化纯函数再导出（契约要求从本模块导出；实现见 lib/katex/sanitize.ts）
export { sanitizeKatexHtml }

// ---------------------------------------------------------------------------
// 冻结 KaTeX 选项（方案 §3.4；单测快照锁定，变异自检对象）
// ---------------------------------------------------------------------------

/**
 * KaTeX 渲染选项（Batch 0 实测定稿，决策 1/2）：
 * - trust:false —— 第一道闸，「不产生危险输出」（\href/\url/\includegraphics/
 *   \htmlClass/\htmlId/\htmlStyle/\htmlData 不被放行，按错误/普通文本处理）；
 *   **不是**「禁止一切输出」，仍以 sanitizeKatexHtml + 安全 DOM 写入作纵深（P2⑨）。
 * - throwOnError:true —— 错误抛 ParseError，渲染器自 catch → 源码 + 通用原因降级
 *   （不用 throwOnError:false 的红色 katex-error）。
 * - strict:'ignore' —— 避免 console.warn（P2 待用户决可改 'warn'）。
 * - maxExpand:200 —— 在默认 1000 基础上加严（P2⑧），限制宏展开次数；Batch 0 合法
 *   语料回归（矩阵/align/sum/frac/text 中文）displayMode:true 下不误伤。
 * - maxSize:20 —— em；显式有限值，限 \rule{500em}{500em} 类输出膨胀。
 * - macros:{} / globalGroup:false / output:'htmlAndMathml'（Batch 0 拍板）。
 * - **不含 displayMode** —— 由调用方（render/renderInline/renderToHtml）按形态传。
 */
export const KATEX_OPTIONS = Object.freeze({
  trust: false,
  throwOnError: true,
  strict: 'ignore',
  maxExpand: 200,
  maxSize: 20,
  macros: {} as Record<string, string>,
  globalGroup: false,
  output: 'htmlAndMathml' as const,
})

// ---------------------------------------------------------------------------
// 内部常量
// ---------------------------------------------------------------------------

const CONTAINER_CLASS = 'cm-live-rendered-math'
const INLINE_CONTAINER_CLASS = 'cm-live-math-inline'
const INLINE_FALLBACK_CLASS = 'cm-live-math-inline-fallback'
const FALLBACK_NOTE_CLASS = 'cm-katex-fallback-note'
const FALLBACK_SOURCE_CLASS = 'cm-katex-fallback-source'
const PREVIEW_FALLBACK_CLASS = 'katex-preview-fallback'
/** 布局重测事件名（冻结；与 mermaid 同名，CodeMirrorEditor attachBlockLayoutMeasure 监听） */
const LAYOUT_EVENT = 'oncepad:block-layout-changed'
const DEFAULT_MAX_TEXT_SIZE = 5000
const DEFAULT_MAX_INLINE_TEXT_SIZE = 2000
const DEFAULT_CACHE_MAX = 100
/** writeErrorLog 细节截断上限（防超长/泄漏；细节不进 UI） */
const ERROR_LOG_MAX = 2000

// 默认降级文案（M7 §3.1：英文兜底——渲染层非测试源码零中文字面量；生产路径
// 由 App i18n 注入本地化 labels，此处仅保证未注入时仍有可读占位）。
const DEFAULT_LABELS: Required<KatexRendererLabels> = {
  failed: 'Math rendering failed; source shown',
  tooLong: 'Formula source too long; source shown',
}

// ---------------------------------------------------------------------------
// 纯辅助函数
// ---------------------------------------------------------------------------

/** HTML 文本转义（renderToHtml 回退串安全构造；绝不让源码成为可执行标记） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 预览回退 HTML 串（源码转义为文本；Batch 2 后置注入时仍安全） */
function fallbackHtml(source: string): string {
  return `<span class="${PREVIEW_FALLBACK_CLASS}">${escapeHtml(source)}</span>`
}

/**
 * 净化产物安全写入（方案 §3.4.4）：DOMParser('text/html') 解析 → importNode 逐节点
 * 搬入容器（**绝不用 innerHTML**）。解析空 / 无子节点 → 返回 null（调用方降级）。
 */
function importSanitizedNodes(sanitized: string): Node[] | null {
  if (!sanitized) return null
  const doc = new DOMParser().parseFromString(sanitized, 'text/html')
  const body = doc.body
  if (!body) return null
  if (body.childElementCount === 0 && (body.textContent ?? '').trim() === '') return null
  const nodes: Node[] = []
  for (let child = body.firstChild; child; child = child.nextSibling) {
    nodes.push(document.importNode(child, true))
  }
  return nodes.length > 0 ? nodes : null
}

// ---------------------------------------------------------------------------
// 渲染器工厂
// ---------------------------------------------------------------------------

export function createKatexRenderer(options: KatexRendererOptions): KatexRenderer {
  const maxTextSize = options.maxTextSize ?? DEFAULT_MAX_TEXT_SIZE
  const maxInlineTextSize = options.maxInlineTextSize ?? DEFAULT_MAX_INLINE_TEXT_SIZE
  const cacheMax = options.cacheMax ?? DEFAULT_CACHE_MAX

  let currentTheme: 'dark' | 'default' = options.theme ?? 'default'
  let disposed = false

  /** ★ P2-③ 同型：降级文案可变 —— 语言切换时经 setLabels 注入新文案 */
  let currentLabels: KatexRendererLabels | undefined = options.labels

  /** 结果缓存 LRU（Map 保序：命中移到末尾，超限删最旧；key = displayMode + '\0' + tex） */
  const cache = new Map<string, string>()

  function labels(): Required<KatexRendererLabels> {
    return { ...DEFAULT_LABELS, ...(currentLabels ?? {}) }
  }

  /** 错误细节 → writeErrorLog（截断；回调自身异常不阻断渲染） */
  function logDetail(scene: string, err?: unknown): void {
    const cb = options.writeErrorLog
    if (!cb) return
    let detail = '[katex] ' + scene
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

  function cacheKey(display: boolean, tex: string): string {
    return (display ? '1' : '0') + '\u0000' + tex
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

  /**
   * 字体加载完成后的补派发（方案 §3.3.A）：KaTeX 字体（font-display:block）加载会
   * 改变公式行高 → fonts.ready 后再派发一次布局事件，触发 CM6 requestMeasure 重测，
   * 避免后续块与公式块重叠（L2 断言 14）。document.fonts 在 jsdom/旧环境可能缺失 →
   * guard；容器已断开 / 渲染器已 dispose → 不派发。
   */
  function scheduleFontRelayout(el: HTMLElement): void {
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts
    const ready = fonts?.ready
    if (!ready || typeof ready.then !== 'function') return
    ready
      .then(() => {
        if (!disposed && el.isConnected) dispatchLayoutChanged(el)
      })
      .catch(() => {
        // fonts.ready 拒绝（极端环境）忽略
      })
  }

  /** 渲染 + 净化 + 缓存（调用前已做长度门禁与 disposed 检查）。抛错由调用方 catch。 */
  function renderSanitized(display: boolean, tex: string): string {
    const key = cacheKey(display, tex)
    const cached = cacheGet(key)
    if (cached !== undefined) return cached
    const html = options.katex.renderToString(tex, { ...KATEX_OPTIONS, displayMode: display })
    const sanitized = sanitizeKatexHtml(html, { output: KATEX_OPTIONS.output })
    cacheSet(key, sanitized)
    return sanitized
  }

  /** block 降级占位：通用原因 note + 源码代码块（textContent 赋值，绝不 innerHTML） */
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

  /** inline 降级：纯文本源码（方案 §9.3「行内失败只回退源码不显原因」；不占块不弹窗） */
  function degradeToInline(el: HTMLElement, source: string): void {
    el.textContent = source
    el.classList.add(INLINE_FALLBACK_CLASS)
  }

  // -------------------------------------------------------------------------
  // render（live block，独占行 $$ 围栏；BlockRenderer 直接满足 —— 同步）
  // -------------------------------------------------------------------------

  function render(ctx: {
    source: string
    kind: string
    info?: string
    theme?: 'dark' | 'default'
  }): HTMLElement {
    const theme = ctx.theme ?? currentTheme
    const el = document.createElement('div')
    el.className = CONTAINER_CLASS
    el.setAttribute('data-theme', theme)

    // 长度门禁（块 5000）：超限不渲染、不调 katex，直接降级（防输出体积/DOM 膨胀）
    if (ctx.source.length > maxTextSize) {
      degradeToSource(el, ctx.source, labels().tooLong)
      dispatchLayoutChanged(el)
      return el
    }

    // dispose 后不再调 katex（误用兜底：降级源码占位，不抛异常）
    if (disposed) {
      degradeToSource(el, ctx.source, labels().failed)
      dispatchLayoutChanged(el)
      return el
    }

    try {
      const sanitized = renderSanitized(true, ctx.source)
      const nodes = importSanitizedNodes(sanitized)
      if (nodes === null) {
        logDetail('sanitized html parse empty')
        degradeToSource(el, ctx.source, labels().failed)
      } else {
        el.replaceChildren(...nodes)
        el.setAttribute('data-theme', theme)
      }
    } catch (err) {
      // 单公式失败不抛给调用方：当前容器降级，细节进主进程日志
      logDetail('render failed', err)
      degradeToSource(el, ctx.source, labels().failed)
    }
    dispatchLayoutChanged(el)
    scheduleFontRelayout(el)
    return el
  }

  // -------------------------------------------------------------------------
  // renderInline（live 行内 $...$ 与单行 $$...$$；inline-math-deco widget 调用）
  // -------------------------------------------------------------------------

  function renderInline(tex: string, display: boolean): HTMLElement {
    const el = document.createElement('span')
    el.className = INLINE_CONTAINER_CLASS
    el.setAttribute('data-display', display ? 'true' : 'false')
    el.setAttribute('data-theme', currentTheme)

    // 长度门禁（行内 2000；单行 $$ 同用此限）：超限降级纯文本源码，不调 katex
    if (tex.length > maxInlineTextSize) {
      degradeToInline(el, tex)
      return el
    }

    if (disposed) {
      degradeToInline(el, tex)
      return el
    }

    try {
      const sanitized = renderSanitized(display, tex)
      const nodes = importSanitizedNodes(sanitized)
      if (nodes === null) {
        logDetail('sanitized html parse empty (inline)')
        degradeToInline(el, tex)
      } else {
        el.replaceChildren(...nodes)
      }
    } catch (err) {
      // 行内失败：纯文本源码回退（不显原因，方案 §9.3）；细节进主进程日志
      logDetail('render inline failed', err)
      degradeToInline(el, tex)
    }
    return el
  }

  // -------------------------------------------------------------------------
  // renderToHtml（预览，Batch 2；返回净化 HTML 串或安全回退串）
  // -------------------------------------------------------------------------

  function renderToHtml(tex: string, display: boolean): string {
    const max = display ? maxTextSize : maxInlineTextSize
    // 长度门禁：超限回退（不调 katex）
    if (tex.length > max) {
      return fallbackHtml(tex)
    }
    if (disposed) {
      return fallbackHtml(tex)
    }
    try {
      const sanitized = renderSanitized(display, tex)
      // 净化产物为空（极端）→ 回退，避免预览注入空串使公式消失
      if (!sanitized) return fallbackHtml(tex)
      return sanitized
    } catch (err) {
      logDetail('renderToHtml failed', err)
      return fallbackHtml(tex)
    }
  }

  // -------------------------------------------------------------------------
  // setLabels / setTheme / dispose
  // -------------------------------------------------------------------------

  function setLabels(next?: KatexRendererLabels): void {
    if (disposed) return
    currentLabels = next
  }

  function setTheme(theme: 'dark' | 'default'): void {
    if (disposed) return
    currentTheme = theme
    // KaTeX 颜色继承 --text-primary（方案 §3.5），主题切换无需重渲 —— 仅记录，
    // 后续创建的容器写新 data-theme（供 L2 与样式钩子）。
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    cache.clear()
  }

  return { render, renderInline, renderToHtml, setLabels, setTheme, dispose }
}
