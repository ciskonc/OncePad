// ============================================================================
// lib/lazy-load-convergence.ts —— M4 路 C：懒加载 loader 失败收敛包装（P2-1）
//
// 设计依据：plan-all-20261220-v2 §2.3 M4-a #4 / 附录 A P2-1。
//
// 背景：动态 import 失败时，原始 reject 值（Error.message）可能含 chunk 文件
// 路径、盘符、file:// URL、node_modules 安装路径等环境信息。若该 reason 原样
// 进入 UI（loadRegistry failed 快照 → 原子块 failureNote），会把安装/构建细节
// 泄露给用户界面。
//
// 收敛策略（P2-1）：
//   1. 细节（原始 message）只经 writeErrorLog 回调送主进程错误日志（截断与
//      落盘由主进程侧负责），**绝不进 UI**；
//   2. 对调用方（loadRegistry）只抛固定通用码 Error('lazy-load-failed') ——
//      不含 path / URL / 盘符 / node_modules / 安装路径 / 堆栈文本；
//   3. UI 侧把 reason === LAZY_LOAD_GENERIC_ERROR 的 failed 条目投影为无
//      reason（只显示既有本地化文案 editor.lazyLoadFailed，不拼接原始 message）。
//
// 依赖注入：writeErrorLog 经参数注入（不在本模块直接触碰 window.electronAPI），
// 便于 headless 单测；App.tsx 接线时传入写主进程日志的回调（undefined 容错）。
// ============================================================================

/**
 * loader 失败固定通用码（loadRegistry failed 快照的 reason 值）。
 * UI 侧据此把条目投影为「仅本地化文案、无原始 reason」。
 */
export const LAZY_LOAD_GENERIC_ERROR = 'lazy-load-failed'

export interface LoaderConvergenceOptions {
  /**
   * 错误细节日志回调（细节只进主进程日志，不进 UI）。
   * 未注入或回调自身抛错时静默容错 —— 收敛语义（抛通用码）不受日志成败影响。
   */
  writeErrorLog?: (detail: string) => void
}

/**
 * 共享日志回调：细节写主进程错误日志（window.electronAPI.writeErrorLog，
 * preload.ts → 主进程 write-error-log）。
 * 容错：electronAPI / writeErrorLog 不可用（测试环境 / preload 未注入）或回调
 * 自身抛错时静默忽略 —— 收敛语义（抛固定通用码）不受日志成败影响。
 * App.tsx（LAZY_LOADERS.mermaid）与 CodeMirrorEditor.tsx（渲染器接线）共用，
 * 保证日志前缀与容错口径单一来源。
 */
export function writeRendererErrorLog(detail: string): void {
  try {
    void window.electronAPI?.writeErrorLog?.(detail)
  } catch {
    // 日志通道异常不阻断调用方
  }
}

/**
 * 包装一个懒加载 loader：成功透传返回值；失败时细节经 writeErrorLog 送日志，
 * 仅抛固定通用码 Error(LAZY_LOAD_GENERIC_ERROR)。
 *
 * @param feature 能力 id（日志前缀 `[<feature>] loader failed: ...`，如 "mermaid"）
 * @param loader  原始 loader（通常是 `() => import('./lib/xxx')` 动态导入）
 * @param opts    writeErrorLog 回调（可选；undefined 容错）
 * @returns 收敛后的 loader（引用由调用方保证稳定，如 App.tsx 模块级常量）
 */
export function convergeLoaderFailure(
  feature: string,
  loader: () => Promise<unknown>,
  opts: LoaderConvergenceOptions = {},
): () => Promise<unknown> {
  return async (): Promise<unknown> => {
    try {
      return await loader()
    } catch (err) {
      // 细节只进日志（writeErrorLog）；UI 侧永远只见通用码
      const detail = err instanceof Error ? err.message : String(err)
      try {
        opts.writeErrorLog?.(`[${feature}] loader failed: ${detail}`)
      } catch {
        // 日志回调自身异常不阻断收敛（UI 侧仍须收到固定通用码）
      }
      throw new Error(LAZY_LOAD_GENERIC_ERROR)
    }
  }
}