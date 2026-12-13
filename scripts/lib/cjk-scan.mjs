// ============================================================================
// scripts/lib/cjk-scan.mjs —— 中文字面量扫描的共享实现
//
// check-architecture.mjs（门禁）与 gen-cjk-baseline.mjs（基线生成）必须用**同一套**
// 判定逻辑，否则基线与门禁会漂移。故抽到此处共用。
//
// 处理的注释形态：
//   - 行尾 // 注释（URL 安全的简易版）
//   - 多行 /* ... */ 块注释（★ 必须跨行跟踪，否则块注释内部的行会被误判成代码）
//   - JSX 注释 {/* ... */}
// ============================================================================

export const CJK = /[\u4e00-\u9fff]/

/** 语言自名称（§14 豁免） */
export const SELF_NAMES =
  /简体中文|繁體中文|English|日本語|한국어|Deutsch|Français|Español|Português|Русский|Italiano/

/** ★ P2-15：SELF_NAMES 的全局版本（用于"剥离语言名后检查是否还有其它中文"） */
export const SELF_NAMES_GLOBAL =
  /简体中文|繁體中文|English|日本語|한국어|Deutsch|Français|Español|Português|Русский|Italiano/g

/** t() 的第二参数 fallback 与 defaultValue（§14 豁免） */
export const T_FALLBACK = [
  /\bt\(\s*['"][^'"]*['"]\s*,\s*['"][^'"]*[\u4e00-\u9fff][^'"]*['"]\s*\)/,
  /\bdefaultValue\s*:\s*['"][^'"]*[\u4e00-\u9fff][^'"]*['"]/,
]

export const EXEMPT = [SELF_NAMES, ...T_FALLBACK]

/**
 * 是否含 Unicode 转义形式的中文。
 * ★ P2-15：同时覆盖 `\uXXXX`（四位）与 `\u{…}`（ES6 大括号码点转义，如 \u{4FDD}）。
 *   初版只认四位转义，`'\u{4FDD}\u{5B58}'`（保存）可绕过扫描。
 */
export function hasCjkEscape(text) {
  const inCjk = (cp) => cp >= 0x4e00 && cp <= 0x9fff
  // \uXXXX 四位形式
  const m4 = text.match(/\\u([0-9a-fA-F]{4})/g)
  if (m4 && m4.some((s) => inCjk(parseInt(s.slice(2), 16)))) return true
  // \u{…} 大括号形式（★ P2-15 补）
  const mB = text.match(/\\u\{([0-9a-fA-F]+)\}/g)
  if (mB && mB.some((s) => inCjk(parseInt(s.slice(3, -1), 16)))) return true
  return false
}

/**
 * 逐行剥离注释，返回每行的"代码部分"。
 * @param {string[]} lines
 * @returns {string[]} 与输入等长的数组；被注释完全覆盖的行返回空串
 */
export function stripComments(lines) {
  const out = []
  let inBlock = false
  for (const raw of lines) {
    let line = raw
    let code = ''
    if (inBlock) {
      const end = line.indexOf('*/')
      if (end < 0) {
        out.push('')
        continue
      }
      line = line.slice(end + 2)
      inBlock = false
    }
    let i = 0
    while (i < line.length) {
      const rest = line.slice(i)
      const blockIdx = rest.indexOf('/*')
      const lineIdx = rest.indexOf('//')
      if (blockIdx >= 0 && (lineIdx < 0 || blockIdx < lineIdx)) {
        code += rest.slice(0, blockIdx)
        const after = rest.slice(blockIdx + 2)
        const end = after.indexOf('*/')
        if (end < 0) {
          inBlock = true
          i = line.length
        } else {
          code += ' '
          i = blockIdx + 2 + end + 2
        }
        continue
      }
      if (lineIdx >= 0) {
        const before = line.slice(0, i + lineIdx)
        if (before.endsWith(':')) {
          // URL 里的 '//'（http://）不是注释
          code += rest.slice(0, lineIdx + 2)
          i = i + lineIdx + 2
          continue
        }
        code += rest.slice(0, lineIdx)
        i = line.length
        continue
      }
      code += rest
      i = line.length
    }
    out.push(code)
  }
  return out
}

/**
 * 统计一个文件的"硬编码中文行数"（非豁免）与"含中文行数"（含豁免）。
 *
 * ★ P2-15 豁免收紧：初版 `EXEMPT.some(re => re.test(code))` 只要行内**任意位置**
 *   出现语言自名称（如 English）就豁免整行 —— `msg = 'English 保存文件'` 可绕过。
 *   现改为：语言自名称**只豁免"语言名本身是中文唯一来源"的行**（剥离语言名后
 *   不再含其它中文/转义中文）；行内掺其它中文仍计为硬编码。
 *   t() fallback / defaultValue 豁免（T_FALLBACK）优先且语义明确，保持不变。
 *
 * 已知局限（静态扫描固有，文档已声明）：`String.fromCharCode(0x4FDD, 0x5B58)`
 * 等运行时构造的中文无法被静态正则识别，需人工评审兜底。
 *
 * @returns {{hard:number, all:number}}
 */
export function countCjk(codeLines) {
  let hard = 0
  let all = 0
  for (const code of codeLines) {
    if (!CJK.test(code) && !hasCjkEscape(code)) continue
    all++
    // t() fallback / defaultValue 豁免（语义明确，优先）
    if (T_FALLBACK.some((re) => re.test(code))) continue
    // 语言自名称：仅豁免"剥离语言名后无其它中文"的纯语言名行
    if (SELF_NAMES.test(code)) {
      const stripped = code.replace(SELF_NAMES_GLOBAL, '')
      if (!CJK.test(stripped) && !hasCjkEscape(stripped)) continue
    }
    hard++
  }
  return { hard, all }
}
