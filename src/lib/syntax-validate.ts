// ============================================================================
// lib/syntax-validate.ts —— 渲染层语法包校验适配器（M5-3，方案 §5.1 / §7.1）
//
// 静态 import validate.ts（其不依赖 safe-regex——safeRegex 经 ValidateOptions
// 参数注入）；safe-regex 经 dynamic import 懒加载——确保渲染层**静态** import
// 图不含 safe-regex（门禁见 lib/syntax-deps.test.ts；方案 §9.1「仅被懒链/主进程
// 校验器引用」）。SyntaxPacksPanel 经 React.lazy 加载，本模块随设置懒 chunk 进入。
//
// 执行时机（B-P1-4）：仅编辑器「校验」按钮 / 保存前调用；预览 / 分析 / Worker
// 调度路径零调用。utf8ByteLength 用 TextEncoder（N-5：渲染层字节计量；主进程
// 用 Buffer.byteLength，二者口径一致）。
// ============================================================================

import { validateSyntaxPackage, type ValidateOptions } from '../core/syntax/validate'
import type { SyntaxValidationResult } from '../core/syntax/types'
import type { SafeRegexFn } from '../core/syntax/regex-scan'

// 进程内缓存的 safe-regex 适配（懒 chunk 内单例；与主进程 verdictCache 同语义，
// safe-regex 结论由 regex-scan.ts 的 N-8 缓存按 pattern 记忆，此处只缓存适配函数）
let cachedFn: SafeRegexFn | null = null

/**
 * 懒加载 safe-regex 适配（dynamic import，不进静态图）。
 * CJS interop 兼容：模块可能是函数本身（esModuleInterop）或 { default: fn }
 * （Vite 对 `export =` 的命名空间合成）。safe-regex 抛异常按不安全处理（false
 * → regex-scan 归一为 REGEX_UNSAFE，保守拒绝）。
 */
async function loadSafeRegex (): Promise<SafeRegexFn> {
  if (cachedFn) return cachedFn
  const mod: unknown = await import('safe-regex')
  let base: (re: RegExp) => boolean
  if (typeof mod === 'function') {
    base = mod as (re: RegExp) => boolean
  } else {
    const d = (mod as { default?: unknown } | null)?.default
    if (typeof d !== 'function') {
      throw new Error('safe-regex module interop failed')
    }
    base = d as (re: RegExp) => boolean
  }
  cachedFn = (re: RegExp): boolean => {
    try {
      return base(re) === true
    } catch {
      return false
    }
  }
  return cachedFn
}

/**
 * 渲染层校验语法包文本（编辑器「校验」按钮 / 保存前）。
 *
 * 返回 `{ ok, issues, source? }`：
 *  - ok=true 时 source 为规范化后的包内容（供保存 upsert 直接使用）；
 *  - ok=false 时 issues 为结构化问题（code/path/line/col/detail），最多
 *    MAX_VALIDATION_ISSUES 条；调用方按 CODE→i18n key 显式映射本地化。
 *
 * 异步：首次调用懒加载 safe-regex chunk；后续调用命中缓存（同步路径仍走
 * validateSyntaxPackage 的 N-8 结论缓存，safe-regex 不重复执行）。
 */
export async function validateSyntaxPackText (text: string): Promise<SyntaxValidationResult> {
  const safeRegex = await loadSafeRegex()
  const opts: ValidateOptions = {
    utf8ByteLength: (s) => new TextEncoder().encode(s).length,
    safeRegex,
  }
  return validateSyntaxPackage(text, opts)
}