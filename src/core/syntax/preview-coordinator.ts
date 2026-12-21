// ============================================================================
// core/syntax/preview-coordinator.ts —— 预览协调器（M5-3 App 接线，方案 §7）
//
// 把 App 预览的异步协调逻辑封装为**可独立单测的纯函数**（App.tsx 3500+ 行、29 个
// import、无集成测试 harness，不可直接集成测试——见 M5-IMPLEMENTATION §6.3）：
//   - 竞态守卫（seq）：快速编辑 / 切文档 / 切模式时旧请求 superseded，**旧帧永不
//     显示**（调用方据 superseded 忽略结果）；
//   - 回退：renderWithSyntaxPacks 抛异常 → 同步 renderMarkdown 基线（status
//     'fallback'），预览不空白不崩溃；
//   - loading 阈值：异步渲染超过 loadingDelayMs（默认 120ms，方案 §7）未完成才
//     通知 onLoading（避免短渲染闪 loading）。
//
// 无启用包时 App 直接用同步 useMemo(renderMarkdown) 基线（零延迟零变化），**不**经
// 协调器；协调器只服务「有启用包」的异步路径（hasEnabledPacks 判定）。
//
// 依赖注入（render/baseline/setTimer/clearTimer）使竞态/回退/loading 可确定性单测，
// 不依赖真实 Worker / 计时器。
//
// 纯 ES2020 逻辑；不 import electron/node/platform/ui；无 TextEncoder/DOM。
// ============================================================================

import { renderMarkdown } from '../markdown/index'
import type { RenderMarkdownOptions } from '../markdown/engine'
import { renderWithSyntaxPacks, type SyntaxRuntime, type SyntaxRenderResult } from './preview-renderer'
import type { SyntaxNotice } from './types'

// P1-1：重导出 preview-renderer 的只读查询/重检入口（App 动态 import 的稳定单点；
// 避免 App 出现第二个 preview-renderer import 站点，懒 chunk 边界不变）。
export { listFusedRules, listRetryRules, recheckRule, syntaxNow } from './preview-renderer'
// ★ M5-3：语法包渲染产物样式（op-container/op-tone-*/op-syn-inline/op-syntax-notice/
//   op-syntax-loading）。本模块经 App dynamic import 懒加载，故 syntax.css 随之进懒
//   chunk、不进主 CSS 首屏；vitest（css:false）忽略此导入，测试不受影响。
import './syntax.css'

export type TimerHandle = ReturnType<typeof setTimeout>

export interface PreviewCoordinatorDeps {
  /** loading 通知阈值（ms）；默认 120（方案 §7：>120ms 才 loading） */
  loadingDelayMs?: number
  setTimer?: (fn: () => void, ms: number) => TimerHandle
  clearTimer?: (h: TimerHandle) => void
  /** 注入渲染入口（默认 renderWithSyntaxPacks）；测试可注入假实现精确控制时序 */
  render?: (text: string, opts: RenderMarkdownOptions, runtime: SyntaxRuntime) => Promise<SyntaxRenderResult>
  /** 注入基线渲染（默认 renderMarkdown）；异常回退用 */
  baseline?: (text: string, opts: RenderMarkdownOptions) => string
}

/** 协调结果状态：syntax=语法渲染产物；fallback=回落基线（异常或 renderer 判 fallback） */
export type PreviewStatus = 'syntax' | 'fallback'

export interface PreviewResult {
  seq: number
  /** 生效 html；superseded=true 时为空串（调用方应忽略，旧帧不显示） */
  html: string
  status: PreviewStatus
  notices: SyntaxNotice[]
  /** true = 被更新请求 / cancel 取代；调用方必须忽略此结果 */
  superseded: boolean
}

/** runtime 是否有启用且非 invalid 的包（决定是否走异步语法渲染；否则 App 用同步基线） */
export function hasEnabledPacks (runtime: SyntaxRuntime): boolean {
  return runtime.loaded && runtime.packages.some((e) => e.enabled && !e.invalid)
}

export interface PreviewCoordinator {
  /**
   * 发起一次预览渲染请求。每次调用递增内部 seq 并将其设为最新；异步完成后仅当
   * 本请求仍是最新才返回生效结果，否则 superseded=true（旧帧不显示）。
   * onLoading：仅当渲染超过 loadingDelayMs 未完成时调用一次。
   */
  request: (
    text: string,
    opts: RenderMarkdownOptions,
    runtime: SyntaxRuntime,
    onLoading?: () => void,
  ) => Promise<PreviewResult>
  /** 取消进行中的请求（递增 seq 使其 superseded）；组件卸载 / 依赖变化时调用 */
  cancel: () => void
}

export function createPreviewCoordinator (deps: PreviewCoordinatorDeps = {}): PreviewCoordinator {
  const loadingDelayMs = deps.loadingDelayMs ?? 120
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((h) => { clearTimeout(h as unknown as TimerHandle) })
  const render = deps.render ?? renderWithSyntaxPacks
  const baseline = deps.baseline ?? renderMarkdown

  // 最新请求序号；完成时 mySeq === latest 才生效（竞态守卫）
  let latest = 0

  async function request (
    text: string,
    opts: RenderMarkdownOptions,
    runtime: SyntaxRuntime,
    onLoading?: () => void,
  ): Promise<PreviewResult> {
    const mySeq = ++latest
    // loading 阈值计时：仅当超过 loadingDelayMs 仍未完成才通知（避免短渲染闪烁）
    let loadingTimer: TimerHandle | null = null
    if (onLoading) {
      loadingTimer = setTimer(() => onLoading(), loadingDelayMs)
    }
    const clearLoading = (): void => {
      if (loadingTimer !== null) {
        clearTimer(loadingTimer)
        loadingTimer = null
      }
    }

    try {
      const result = await render(text, opts, runtime)
      clearLoading()
      // 竞态守卫：已被更新请求 / cancel 取代 → 旧帧不显示
      if (mySeq !== latest) {
        return { seq: mySeq, html: '', status: 'fallback', notices: [], superseded: true }
      }
      return {
        seq: mySeq,
        html: result.html,
        status: result.status === 'fallback' ? 'fallback' : 'syntax',
        notices: result.notices,
        superseded: false,
      }
    } catch {
      clearLoading()
      if (mySeq !== latest) {
        return { seq: mySeq, html: '', status: 'fallback', notices: [], superseded: true }
      }
      // 异常回退：同步 renderMarkdown 基线（预览不空白不崩溃）
      return { seq: mySeq, html: baseline(text, opts), status: 'fallback', notices: [], superseded: false }
    }
  }

  function cancel (): void {
    // 递增 latest 使所有进行中的请求在完成时 superseded
    latest++
  }

  return { request, cancel }
}
