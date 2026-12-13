// ============================================================================
// scripts/lib/color-scan.mjs —— 色值字面量扫描库（设计书 §3.3 门禁的执行核心）
//
// 从 check-architecture.mjs 抽出的纯函数模块，供门禁脚本与单测（gates.arch /
// color-scan 耗时用例）共用同一口径，避免「门禁与测试各写一套正则」的漂移。
//
// ★ M1 收尾两处修订：
//   ① 命名色词表移除 transparent / currentcolor —— 二者是 CSS 的「全透明 / 继承前景色」
//      关键字，不表达任何色相/彩度，并非「写死的颜色」；它们大量用于布局占位
//      （border/background: transparent、scrollbar 轨道），变量化无语义收益。债务基线
//      曾把 33 处 transparent 计入色值债务，属扫描器过度匹配，本轮一并纠正。
//      white / black / red 等真颜色词保留拦截。
//   ② rgba()/hsl() 收集分支改为有界匹配 `[^)]{0,200}` —— 原 `[^)]*` 对「单条长行 +
//      大量未闭合 rgba(」（压缩 CSS / 截断损坏文件）呈平方级回溯（实测 20 万未闭合
//      rgba( 达 141s）；有界后每个起点至多 200 步回溯，10 万字符畸形行实测在数百毫秒内。
//
// 运行要求：纯 Node ESM，无外部依赖。
// ============================================================================

/** 引号字符类（单/双/反引号），用于排除被引号包裹的字符串字面量（领域枚举值非 CSS 色值） */
export const QUOTE_CLASS = "['\"`]"

/**
 * CSS 命名色词表（不含 transparent / currentcolor，见文件头修订①）。
 * \b 词边界避免误匹配 redColor 这类标识符；注释由调用方先行剥离。
 */
export const NAMED_COLORS =
  'black|white|red|green|blue|yellow|cyan|magenta|gray|grey|orange|purple|pink|brown|silver|gold|aqua|fuchsia|maroon|navy|olive|teal|lime|indigo|violet|coral|salmon|khaki|plum|orchid|turquoise|tan|beige|ivory|linen|crimson'

/**
 * 色值「检测」正则（② core 严格检查用）：命中即视为色值越界。
 * 命名色分支带负向后顾（排除引号包裹）与「值结束」前瞻（; } ) , ! 行尾），
 * 避免误伤英文句、Tailwind 类名、NoteColor 枚举（§24.5 观察项 6 修复口径）。
 */
export function buildDetectionRe() {
  return new RegExp(
    `#[0-9a-fA-F]{3,8}\\b|\\brgba?\\([^)]{0,200}\\)|\\bhsla?\\([^)]{0,200}\\)|(?<!${QUOTE_CLASS})\\b(?:${NAMED_COLORS})\\b(?=\\s*(?:;|\\}|\\)|,|!|$))`,
    'i',
  )
}

/**
 * 色值「收集」正则（②c 债务/零允扫描用）：与检测正则同口径，但 rgba()/hsl()
 * 提取完整函数调用（含参数）作字面量，避免「删一个旧 rgba 加一个新 rgba」计数不变而漏拦。
 * ★ 修订②：rgba()/hsl() 参数有界 `[^)]{0,200}`，杜绝未闭合括号引起的平方级回溯。
 */
export function buildLiteralRe() {
  return new RegExp(
    `#[0-9a-fA-F]{3,8}\\b|\\brgba?\\([^)]{0,200}\\)|\\bhsla?\\([^)]{0,200}\\)|(?<!${QUOTE_CLASS})\\b(?:${NAMED_COLORS})\\b(?=\\s*(?:;|\\}|\\)|,|!|$))`,
    'gi',
  )
}

/**
 * 从「已预处理」的文本（注释已剥离；CSS 生成区已挖空）收集色值字面量多重集。
 * 字面量归一：trim + 小写 + 空白折叠为单空格。返回 { 字面量: 计数 }。
 */
export function collectColorLiterals(scanText) {
  const re = buildLiteralRe()
  const counts = {}
  for (const line of scanText.split('\n')) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(line)) !== null) {
      const lit = m[0].trim().toLowerCase().replace(/\s+/g, ' ')
      counts[lit] = (counts[lit] ?? 0) + 1
    }
  }
  return counts
}