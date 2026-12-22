// ============================================================================
// core/export/fonts.ts —— CJK 文本判定与系统字体名匹配（方案 v1 D-M6-14 / §13）
//
// 导出前探测：正文含 CJK 且系统未检出任何 CJK 字体 → 非阻断提示（PDF 尤其）。
// 纯函数；零 electron / node:* / DOM（不调 getSystemFonts —— 字体列表由渲染层
// 经 IPC 取得后作为参数传入）。
//
// 已知边界（登记，非阻断方向安全）：匹配表只含 ASCII / 罗马化 family 名
// （font-list 三平台主 family 名均为英文形态）。若系统仅报中文本地名
// （如「微软雅黑」），会漏判为无 CJK 字体 → 方向是「多提示」，不会漏掉真正的
// 缺字体警告；且源码字符串不得含中文（门禁③ / A-P2-8），故不做本地名表。
// ============================================================================

/** CJK 码点区间（含中日韩：汉字 / 假名 / 谚文 / 部首 / 全角形式 / 标点） */
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x11ff], // Hangul Jamo
  [0x2e80, 0x2eff], // CJK Radicals Supplement
  [0x3000, 0x303f], // CJK Symbols and Punctuation（。，「」…）
  [0x3040, 0x30ff], // Hiragana + Katakana
  [0x3100, 0x312f], // Bopomofo
  [0x3130, 0x318f], // Hangul Compatibility Jamo
  [0x3400, 0x4dbf], // CJK Unified Ideographs Extension A
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0xa960, 0xa97f], // Hangul Jamo Extended-A
  [0xac00, 0xd7ff], // Hangul Syllables
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0xfe30, 0xfe4f], // CJK Compatibility Forms
  [0xff00, 0xffef], // Halfwidth and Fullwidth Forms（全角标点/字母）
]

/** 增补平面 CJK 区间（Extension B–F 及兼容；按码点判定） */
const CJK_SUPPLEMENTARY_MIN = 0x20000
const CJK_SUPPLEMENTARY_MAX = 0x3fffe

function isCjkCodePoint(cp: number): boolean {
  if (cp >= CJK_SUPPLEMENTARY_MIN && cp <= CJK_SUPPLEMENTARY_MAX) return true
  for (const [lo, hi] of CJK_RANGES) {
    if (cp >= lo && cp <= hi) return true
  }
  return false
}

/** 文本是否含 CJK 字符（汉字 / 假名 / 谚文 / 全角标点等；emoji 不算 CJK） */
export function hasCjkText(text: string): boolean {
  for (const ch of text) {
    if (isCjkCodePoint(ch.codePointAt(0) as number)) return true
  }
  return false
}

/**
 * CJK 字体家族的 ASCII 名称特征（小写子串匹配）。覆盖 §11.1 要求的家族：
 * Noto Sans CJK / Source Han（思源罗马化）/ WenQuanYi（文泉驿）/
 * Microsoft YaHei / PingFang / Yu Gothic / Malgun / SimSun 等。
 */
const CJK_FONT_PATTERNS: readonly string[] = [
  // 通用强特征：family 名含 CJK 字样（Noto Sans CJK SC / Droid Sans Fallback 无，见下）
  'cjk',
  // Adobe / Google 思源系列罗马化
  'source han',
  // 文泉驿（Debian/Ubuntu 常见）
  'wenquanyi',
  'wqy',
  // 中文（简体）
  'yahei',
  'pingfang',
  'heiti',
  'songti',
  'simsun',
  'simhei',
  'nsimsun',
  'fangsong',
  'kaiti',
  'stkaiti',
  'stsong',
  'stheiti',
  'stfangsong',
  'dengxian',
  'mingliu',
  'pmingliu',
  // 中文（繁体，补充常见）
  'kaiti tc',
  // 日文
  'hiragino',
  'meiryo',
  'yu gothic',
  'yu mincho',
  'ms gothic',
  'ms mincho',
  'ms ui gothic',
  'kozuka',
  'sazanami',
  'ipafont',
  'ipamona',
  'noto sans jp',
  'noto serif jp',
  // 韩文
  'malgun',
  'gulim',
  'dotum',
  'batang',
  'gungsuh',
  'nanum',
  'apple sd gothic neo',
  'noto sans kr',
  'noto serif kr',
  // 兜底：无 fallback 时的通用替代族
  'droid sans fallback',
]

/** 规范化字体名：小写、空白折叠（匹配大小写无关，§11.1） */
function normalizeFontName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, ' ').trim()
}

/** 字体名列表（或单个名称字符串）是否包含任一 CJK 家族特征 */
export function hasCjkFont(fontNames: string | readonly string[]): boolean {
  const names = typeof fontNames === 'string' ? [fontNames] : fontNames
  for (const name of names) {
    const lower = normalizeFontName(name)
    for (const pattern of CJK_FONT_PATTERNS) {
      if (lower.includes(pattern)) return true
    }
  }
  return false
}

/**
 * 导出前 CJK 字体检查（D-M6-14）：
 *   - true  = 无需提示（正文无 CJK，或系统已检出 CJK 字体）；
 *   - false = 正文含 CJK 且未检出任何 CJK 字体 → 非阻断提示（PDF 尤其）。
 */
export function checkCjkFont(text: string, fontNames: string | readonly string[]): boolean {
  if (!hasCjkText(text)) return true
  return hasCjkFont(fontNames)
}
