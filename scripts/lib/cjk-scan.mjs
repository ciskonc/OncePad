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

/** t() 的第二参数 fallback 与 defaultValue（§14 豁免） */
export const T_FALLBACK = [
  /\bt\(\s*['"][^'"]*['"]\s*,\s*['"][^'"]*[\u4e00-\u9fff][^'"]*['"]\s*\)/,
  /\bdefaultValue\s*:\s*['"][^'"]*[\u4e00-\u9fff][^'"]*['"]/,
]

export const EXEMPT = [SELF_NAMES, ...T_FALLBACK]

/** 是否含 Unicode 转义形式的中文（'\u4fdd\u5b58'） */
export function hasCjkEscape(text) {
  const m = text.match(/\\u([0-9a-fA-F]{4})/g)
  if (!m) return false
  return m.some((s) => {
    const cp = parseInt(s.slice(2), 16)
    return cp >= 0x4e00 && cp <= 0x9fff
  })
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
 * @returns {{hard:number, all:number}}
 */
export function countCjk(codeLines) {
  let hard = 0
  let all = 0
  for (const code of codeLines) {
    if (!CJK.test(code) && !hasCjkEscape(code)) continue
    all++
    if (EXEMPT.some((re) => re.test(code))) continue
    hard++
  }
  return { hard, all }
}
