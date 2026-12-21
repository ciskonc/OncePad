// ============================================================================
// core/syntax/regex-scan.ts —— M5 L0 静态扫描（方案 v2.1 §4.3）
//
// 纯函数 + 进程内结论缓存。**不静态 import safe-regex**（core 零第三方依赖）：
// safe-regex 适配函数由调用方注入（主进程 syntax-ipc 与渲染层设置懒 chunk 各自
// 提供，见 §5.1/§9.1 lib/syntax-deps.test.ts「渲染层静态 import 图不含 safe-regex」）。
//
// 执行时机（B-P1-4）：只在导入校验/编辑器校验/保存（主进程 upsert）时调用；
// 预览/分析/Worker 调度路径零调用（运行表携带已校验 pattern/flags/patternHash）。
//
// N-8：校验期结论按精确键 `flags + '\0' + pattern` 进程内缓存（不用 32 位哈希
// 单独作键，避免碰撞把未扫过的模式误判为已通过）；通过/拒绝都缓存；不写盘、重启清空。
//
// 纯 ES2020：不 import electron/node/platform/ui，不用 TextEncoder/DOM 类型。
// ============================================================================

import { SyntaxErrorCode, type SyntaxIssue } from './errors'
import { MAX_PATTERN_LENGTH } from './limits'
import type { SyntaxRegexFlags } from './types'

/** safe-regex 适配：返回 true=安全（无灾难性回溯风险）。由调用方注入。 */
export type SafeRegexFn = (re: RegExp) => boolean

export interface ScanDeps {
  safeRegex: SafeRegexFn
}

export interface ScanResult {
  ok: boolean
  /** ok=false 时的结构化问题（code 为 REGEX_* 之一） */
  issue?: SyntaxIssue
  /**
   * N-3 守卫前缀派生（宿主内部标志，不写入 source、不要求用户声明）：
   * 模式形如 `(?:^|[^<chars>])(` 时 true —— 装饰核心为第 1 捕获组，守卫字符
   * 不进入 span/链接文本/href 捕获。标准 lookbehind 写法不派生（false）。
   */
  leadGuard: boolean
}

// --- N-8 校验期结论缓存 ------------------------------------------------------
// 键 = 规范化 flags + '\0' + pattern（精确原像，非 32 位哈希）。
const verdictCache = new Map<string, 'pass' | 'reject'>()

/** 测试隔离用：清空进程内结论缓存（生产从不调用；重启即清空） */
export function clearVerdictCache(): void {
  verdictCache.clear()
}

/** 测试/门禁用：当前缓存条目数 */
export function verdictCacheSize(): number {
  return verdictCache.size
}

// --- flags 规范化（D-M5-05：仅 u 与可选 i；宿主内部追加 g / leadGuard 另加 d） --

/** 合法 flags 仅 'u' 与 'iu'；其它（含 g/m/s/y/重复/空）→ null */
export function normalizeFlags(flags: string): SyntaxRegexFlags | null {
  if (flags === 'u') return 'u'
  if (flags === 'iu') return 'iu'
  return null
}

// --- 反向引用文本级检测（D-M5-05 拒绝反向引用；safe-regex 不覆盖此项） --------

/**
 * 未转义的反向引用 \1..\9 或 \k<name> → true。
 * 启发式（文本级，宁可误拒）：
 *  - `\k<` 直接拒；
 *  - 活的 `\1..\9` = 行首或非反斜杠字符后跟偶数个 `\\` 再跟 `\[1-9]`
 *    （`\\1` 即「转义反斜杠+字面 1」不算；`\1` 算）。
 */
export function hasBackreference(pattern: string): boolean {
  if (pattern.indexOf('\\k<') !== -1) return true
  // eslint-disable-next-line no-control-regex
  if (/(?:^|[^\\])(?:\\\\)*\\[1-9]/.test(pattern)) return true
  return false
}

// --- N-3 leadGuard 派生 ------------------------------------------------------

/**
 * 识别「守卫前缀 + 捕获核心」形式：模式以 `(?:^|[` 开头（非捕获起始锚点 ^ +
 * 单个否定字符类守卫）且其后紧跟一个捕获组 `(`。满足 → leadGuard:true。
 * 示例（回退路径）：`(?:^|[^\w/&#])(#(\d+))\b` → true；
 * 标准 lookbehind：`(?<![\w/&#])#(\d+)\b` → false；普通：`#(\d+)\b` → false。
 */
export function deriveLeadGuard(pattern: string): boolean {
  // 守卫前缀形式：(?:^| 开头 + 守卫（否定字符类 [^...] 或单个字符）+ })( 紧跟捕获组。
  // 示例（回退路径）：(?:^|[^\w/&#])(#(\d+))\b → true；(?:^|,)(a)b → true；
  // 标准 lookbehind (?<!...) 与普通模式 → false。
  return /^\(\?:\^\|(\[\^[^\]]*\]|.)\)\(/.test(pattern)
}

// --- 主扫描入口 --------------------------------------------------------------

/**
 * 扫描单条用户行内正则。返回 ok/issue/leadGuard。
 *
 * 步骤（§4.3）：
 *  ① 长度 1..MAX_PATTERN_LENGTH；flags 白名单（normalizeFlags）；
 *  ② 文本级拒绝反向引用 → REGEX_UNSAFE；
 *  ③ new RegExp 编译（SyntaxError → REGEX_SYNTAX）；
 *  ④ safe-regex（先查 N-8 缓存，未命中才调用并写结论）；false/抛异常 → REGEX_UNSAFE；
 *  ⑤ leadGuard 派生（与扫描结论独立）。
 *
 * 注意：④ 的 safe-regex 只在「未命中缓存」时调用——同一 pattern 跨包/跨次校验
 * 只跑一次（N-8 性能 + 防 state() 刷新全量重扫）。
 */
export function scanUserPattern(pattern: string, flags: string, deps: ScanDeps): ScanResult {
  const leadGuard = deriveLeadGuard(pattern)

  // ① 长度
  if (typeof pattern !== 'string' || pattern.length < 1 || pattern.length > MAX_PATTERN_LENGTH) {
    return {
      ok: false,
      issue: { code: SyntaxErrorCode.RANGE, path: 'inline.pattern', detail: pattern ? pattern.length : 0 },
      leadGuard,
    }
  }

  // ① flags 白名单
  const norm = normalizeFlags(flags)
  if (norm === null) {
    return { ok: false, issue: { code: SyntaxErrorCode.REGEX_FLAGS, path: 'inline.flags', detail: flags }, leadGuard }
  }

  // ② 反向引用（文本级）
  if (hasBackreference(pattern)) {
    return { ok: false, issue: { code: SyntaxErrorCode.REGEX_UNSAFE, path: 'inline.pattern' }, leadGuard }
  }

  // N-8 结论缓存（精确键 = 规范化 flags + '\0' + pattern）
  const cacheKey = norm + '\u0000' + pattern
  const cached = verdictCache.get(cacheKey)
  if (cached === 'pass') {
    return { ok: true, leadGuard }
  }
  if (cached === 'reject') {
    return { ok: false, issue: { code: SyntaxErrorCode.REGEX_UNSAFE, path: 'inline.pattern' }, leadGuard }
  }

  // ③ 编译 + ④ safe-regex
  let verdict: 'pass' | 'reject'
  try {
    const re = new RegExp(pattern, norm)
    const safe = deps.safeRegex(re)
    verdict = safe === true ? 'pass' : 'reject'
  } catch {
    // new RegExp 抛错（语法非法）→ REGEX_SYNTAX；safe-regex 抛错 → REGEX_UNSAFE（保守拒绝）
    // 区分：先尝试单独编译判断是语法错还是扫描错
    let compileOk = false
    try {
      new RegExp(pattern, norm)
      compileOk = true
    } catch {
      compileOk = false
    }
    verdict = 'reject'
    // 席 B P2-2：语法错误（compileOk=false）**不写**结论缓存——若缓存为 reject，
    // 同一非法 pattern 二次校验会命中缓存返回 REGEX_UNSAFE 而非 REGEX_SYNTAX
    // （错误码失真，用户看到误导性文案）。语法错误罕见，重复编译成本可接受。
    if (compileOk) verdictCache.set(cacheKey, 'reject')
    return {
      ok: false,
      issue: {
        code: compileOk ? SyntaxErrorCode.REGEX_UNSAFE : SyntaxErrorCode.REGEX_SYNTAX,
        path: compileOk ? 'inline.pattern' : 'inline.pattern',
      },
      leadGuard,
    }
  }

  verdictCache.set(cacheKey, verdict)
  if (verdict === 'reject') {
    return { ok: false, issue: { code: SyntaxErrorCode.REGEX_UNSAFE, path: 'inline.pattern' }, leadGuard }
  }
  return { ok: true, leadGuard }
}

/**
 * patternHash（D-M5-24 / §4.3）：fnv1a(pattern + '\0' + flags)。运行表条目与
 * 熔断表键的一部分（ruleKey = pkgId/ruleId/patternHash）。32 位 FNV-1a，
 * 仅用于运行期缓存键/身份（非安全哈希；校验期结论缓存另用精确原像键，N-8）。
 */
export function patternHash(pattern: string, flags: string): string {
  const s = pattern + '\u0000' + flags
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  // 无符号 32 位 → 8 位十六进制（稳定字符串键）
  return (h >>> 0).toString(16).padStart(8, '0')
}