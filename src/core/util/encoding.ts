// ============================================================================
// core/util/encoding.ts —— 编码探测 + 字符串级保真还原（设计书 §9.3 / §20.4 P2）
//
// 探测判定（§9.3，Node 24 full-icu 下 TextDecoder('gbk',{fatal:true}) 可用）：
//   BOM 签名 → 严格 UTF-8（fatal）→ GBK 候选（fatal + 中文/latin1 启发式分流）
//   → latin1 候选兜底 → unknown
//
// ★ 对抗审查 P1-3 修复（latin1 被误判为 gbk）：
//   初版三级判定无 latin1 分支 —— 西欧文本（café / über 的 latin1 字节）会被
//   GBK fatal 解码"成功"（高位字节对恰好落在 GBK 码位）而误判 gbk，交付乱码；
//   用户若据此"修正"保存即永久改内容。现 GBK 候选命中后加**中文特征启发式**
//   （连续汉字词 / CJK 占比）+ **latin1 语义比对**，把 latin1 文本分流出来；
//   GBK fatal 失败时也补 latin1 候选兜底（如 café 单字节 É 结尾）。
//   另支持 platform 层注入**往返校验**（DetectOptions.roundTrip，iconv-lite
//   「GBK 解码→再编码」字节比对），无法忠实还原 → 判 unknown（禁静默写回）。
//
// ★ latin1 语义统一（P1-3 第二半）：统一为**真 latin1（iso-8859-1）**，
//   非 windows-1252。WHATWG 把 'latin1' 标签映射到 cp1252，cp1252 特有字符
//   （0x80→€、0x93→" 等）与真 latin1 不一致，实测 cp1252 往返会毁字节。
//   真 latin1 是 0x00-0xFF **满射**（任何字节可解码、无未定义码位），与
//   platform 层 iconv-lite 的 'latin1'（iso-8859-1）语义一致。
//
// 硬规则（§20.4 硬规则 3）：**unknown 编码禁止静默写回**，必须提示用户
// 选择编码或显式转存 UTF-8。本文件在函数层面体现：
//   - detectEncoding 的返回类型含 'unknown'，而 FileMeta.encoding 不含 →
//     unknown 无法构造合法 FileMeta（类型级拦截）；
//   - canWriteBack(probe) 对 unknown 返回 false；
//   - toFileMeta / encodeWithMeta 对 unknown 抛错（运行级拦截）。
//
// 字符串级还原（§9.3 定案，替代字节级 patch-on-save）：
//   打开记录 FileMeta{encoding,eol,bom} → 保存时 \n 映射回原 eol →
//   按原编码编码写回 → 按 meta.bom 决定是否加回 BOM。
//
// M0b 边界：GBK **写回**需 iconv-lite（平台层 file-codec 承担）；core 的
// encodeWithMeta 对 gbk 仍抛错（不假装支持）。latin1 写回 core 可手工实现
// （byte 直接映射），已落地。
// ============================================================================

import type { FileEncoding, Eol, FileMeta } from '../kernel/ports/fs'

/** 探测置信度（对应 §9.3 判定路径；latin1-heuristic 为 P1-3 新增） */
export type EncodingConfidence =
  | 'bom'
  | 'strict-utf8'
  | 'ascii'
  | 'icu-gbk'
  | 'latin1-heuristic'
  | 'fallback'

/** 探测结果：encoding 可能为 'unknown'（FileMeta.encoding 不允许 unknown） */
export interface EncodingProbe {
  encoding: FileEncoding | 'unknown'
  bom: boolean
  confidence: EncodingConfidence
}

/** detectEncoding 可选项 */
export interface DetectOptions {
  /**
   * 往返校验钩子（platform 层注入 iconv-lite 实现）：对候选编码做
   * 「解码→再编码」字节比对，返回 false 表示该编码无法忠实还原原字节。
   * core 保持平台无关（不内置 iconv）；不注入时跳过该校验。
   */
  roundTrip?: (encoding: FileEncoding, bytes: Uint8Array) => boolean
}

const UTF8_BOM = [0xef, 0xbb, 0xbf]
const UTF16LE_BOM = [0xff, 0xfe]
const UTF16BE_BOM = [0xfe, 0xff]

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false
  return true
}

// ---------------------------------------------------------------------------
// 真 latin1（iso-8859-1）编解码（P1-3 语义统一的核心）
// ---------------------------------------------------------------------------

/** 真 latin1 解码：byte 0x00-0xFF → code point U+0000-U+00FF（满射，分块防栈溢出） */
function decodeLatin1(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK)
    const chars = new Array<string>(sub.length)
    for (let j = 0; j < sub.length; j++) chars[j] = String.fromCharCode(sub[j])
    parts.push(chars.join(''))
  }
  return parts.join('')
}

/** 真 latin1 编码：charCode ≤ 0xFF → 单字节；> 0xFF 抛错（latin1 无法表示） */
function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i)
    if (cp > 0xff) {
      throw new Error(
        `[oncepad] latin1 cannot represent U+${cp.toString(16).toUpperCase().padStart(4, '0')} — transcode to UTF-8 or pick another encoding`,
      )
    }
    out[i] = cp
  }
  return out
}

// ---------------------------------------------------------------------------
// GBK / latin1 启发式（P1-3）
// ---------------------------------------------------------------------------

interface CjkStats {
  cjkCount: number
  /** 最长 CJK 连续段（连续汉字词特征） */
  longestRun: number
  /** CJK 字符占比 */
  ratio: number
}

/** 统计文本的 CJK 特征（连续段 + 占比），用于区分"真中文"与"latin1 被 GBK 误解" */
function cjkStats(text: string): CjkStats {
  let cjkCount = 0
  let run = 0
  let longestRun = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    const isCjk =
      (cp >= 0x4e00 && cp <= 0x9fff) || // CJK 统一表意文字
      (cp >= 0x3400 && cp <= 0x4dbf) // 扩展 A
    if (isCjk) {
      cjkCount++
      run++
      if (run > longestRun) longestRun = run
    } else {
      run = 0
    }
  }
  return { cjkCount, longestRun, ratio: text.length ? cjkCount / text.length : 0 }
}

/**
 * latin1 文本合理性检查（P1-3 规则 2）：
 *   - 无禁止控制字符（C0 除 \t\n\r、DEL、C1 全区间 U+007F-U+009F）；
 *   - 含至少一个拉丁重音字母（U+00C0-U+00FF，À-ÿ）；
 *   - 高位字符（U+0080-U+00FF）占比 < 60%（高位密集 → 疑似二进制/编码错误）。
 * 纯 ASCII（high===0）不在此判定（早已在 ascii 分支命中）。
 */
function looksLikeLatin1Text(text: string): boolean {
  let high = 0
  let accent = 0
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i)
    if (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) return false // C0 控制符
    if (cp >= 0x7f && cp <= 0x9f) return false // DEL + C1 控制码
    if (cp >= 0x80 && cp <= 0xff) {
      high++
      if (cp >= 0xc0 && cp <= 0xff) accent++
    }
  }
  if (high === 0) return false
  if (high / text.length >= 0.6) return false
  return accent >= 1
}

/**
 * 编码探测（§9.3 判定 + P1-3 启发式分流）。
 * 顺序：BOM 签名 → 严格 UTF-8（fatal）→ GBK 候选（fatal + 启发式）→
 * latin1 候选兜底 → unknown。空/极短文件默认 utf-8（§9.3 误判风险④）。
 */
export function detectEncoding(bytes: Uint8Array, opts?: DetectOptions): EncodingProbe {
  // 0. 空文件 → utf-8 兜底
  if (bytes.length === 0) {
    return { encoding: 'utf-8', bom: false, confidence: 'fallback' }
  }

  // 1. BOM 签名
  if (startsWith(bytes, UTF16LE_BOM)) {
    return { encoding: 'utf-16le', bom: true, confidence: 'bom' }
  }
  if (startsWith(bytes, UTF16BE_BOM)) {
    // FileMeta.encoding 无 utf-16be（§3.2）→ 安全失败落 unknown，禁止静默写回
    return { encoding: 'unknown', bom: true, confidence: 'bom' }
  }
  if (startsWith(bytes, UTF8_BOM)) {
    return { encoding: 'utf-8', bom: true, confidence: 'bom' }
  }

  // 2. 严格 UTF-8（fatal）
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    // 无 BOM 的 UTF-16LE 会含大量 NUL（0x00 是合法 UTF-8 字节，严格模式不会失败）
    // → 含 NUL 视为疑似 UTF-16LE，安全失败落 unknown（§9.3 误判风险①）
    if (text.includes('\u0000')) {
      return { encoding: 'unknown', bom: false, confidence: 'fallback' }
    }
    // 纯 ASCII（全字节 <0x80）单列，便于调用方区分
    const isAscii = bytes.every((b) => b < 0x80)
    return isAscii
      ? { encoding: 'utf-8', bom: false, confidence: 'ascii' }
      : { encoding: 'utf-8', bom: false, confidence: 'strict-utf8' }
  } catch {
    // 严格 UTF-8 失败 → 进入 GBK / latin1 判定
  }

  // 3. GBK 候选（ICU fatal 解码）+ 启发式分流（P1-3）
  let gbkDecoded: string | null = null
  try {
    gbkDecoded = new TextDecoder('gbk', { fatal: true }).decode(bytes)
  } catch {
    gbkDecoded = null
  }

  if (gbkDecoded !== null) {
    const stats = cjkStats(gbkDecoded)
    // 规则 1：真中文特征（存在连续汉字词，或 CJK 高占比）→ gbk
    if (stats.longestRun >= 2 || stats.ratio >= 0.6) {
      // 往返校验（platform 注入 iconv）：GBK 编码无法忠实还原 → unknown（禁静默写回）
      if (opts?.roundTrip && !opts.roundTrip('gbk', bytes)) {
        return { encoding: 'unknown', bom: false, confidence: 'fallback' }
      }
      return { encoding: 'gbk', bom: false, confidence: 'icu-gbk' }
    }
    // 规则 2：latin1 被 GBK 误解（无中文特征，但 latin1 解读像西欧文本）→ latin1
    if (looksLikeLatin1Text(decodeLatin1(bytes))) {
      return { encoding: 'latin1', bom: false, confidence: 'latin1-heuristic' }
    }
    // 规则 3：既不像中文也不像 latin1 → unknown（安全失败，禁静默写回）
    return { encoding: 'unknown', bom: false, confidence: 'fallback' }
  }

  // 4. GBK fatal 失败 → latin1 候选兜底（如 café 单字节 É 结尾，GBK 解码抛错）
  if (looksLikeLatin1Text(decodeLatin1(bytes))) {
    return { encoding: 'latin1', bom: false, confidence: 'latin1-heuristic' }
  }

  // 5. unknown（二进制 / 不可识别编码）
  return { encoding: 'unknown', bom: false, confidence: 'fallback' }
}

/** unknown 编码禁止静默写回（§9.3 硬规则；函数级体现） */
export function canWriteBack(probe: EncodingProbe): boolean {
  return probe.encoding !== 'unknown'
}

/** 探测首个行尾：\r\n / \r → 'crlf'（FileMeta 无独立 cr，近似归 crlf）；\n → 'lf'；无行尾 → 'lf' */
export function detectEol(text: string): Eol {
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\r') {
      // \r\n 或单独 \r 均归 crlf（FileMeta.eol 仅 lf|crlf）
      return 'crlf'
    }
    if (c === '\n') {
      return 'lf'
    }
  }
  return 'lf'
}

/**
 * 按编码解码字节为文本，并按需剥离 BOM。
 * 行尾保持原样（由 detectEol 单独记录）。
 */
export function decodeBytes(bytes: Uint8Array, encoding: FileEncoding, stripBom = true): string {
  // ★ P1-3：latin1 走真 latin1（iso-8859-1）手工解码，不用 TextDecoder
  //   （WHATWG 的 'latin1'/'iso-8859-1' 标签都映射到 windows-1252，语义不符）。
  if (encoding === 'latin1') {
    let text = decodeLatin1(bytes)
    if (stripBom && text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1)
    }
    return text
  }

  let label: string
  switch (encoding) {
    case 'utf-8':
      label = 'utf-8'
      break
    case 'utf-16le':
      label = 'utf-16le'
      break
    case 'gbk':
      label = 'gbk'
      break
    default:
      throw new Error(`[oncepad] decodeBytes: unsupported encoding "${encoding}"`)
  }
  // ignoreBOM:true 时 BOM 作为 U+FEFF 字符保留，按 stripBom 显式剥离
  let text = new TextDecoder(label, { ignoreBOM: true }).decode(bytes)
  if (stripBom && text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  return text
}

/** 把 LF 归一文本的行尾映射回目标 eol（混合行尾也统一为 meta.eol，§9.3） */
export function restoreEol(lfText: string, eol: Eol): string {
  const target = eol === 'crlf' ? '\r\n' : '\n'
  return lfText.replace(/\r\n?|\n/g, target)
}

/** 手动 UTF-16LE 编码（按 UTF-16 code unit 写小端字节；TextEncoder 仅支持 utf-8） */
function encodeUtf16Le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out[i * 2] = code & 0xff // 低字节在前（LE）
    out[i * 2 + 1] = code >> 8
  }
  return out
}

/**
 * 按 meta 做字符串级还原编码（§9.3 定案的核心函数）：
 *   1. 行尾映射回 meta.eol；
 *   2. 按 meta.encoding 编码；
 *   3. meta.bom=true 时加回 BOM（剥离后必须显式加回，否则 BOM 丢失）。
 * gbk 写回需 iconv-lite（平台层 file-codec 承担，core 抛错）；
 * latin1 写回 core 手工实现（真 latin1，byte 直接映射）；
 * unknown 不允许进入（调用方先经 canWriteBack/toFileMeta）。
 */
export function encodeWithMeta(text: string, meta: FileMeta): Uint8Array {
  if (meta.encoding === 'unknown' as FileEncoding) {
    throw new Error('[oncepad] encodeWithMeta: unknown encoding must not write back (see §9.3)')
  }
  const normalized = restoreEol(text, meta.eol)

  let body: Uint8Array
  switch (meta.encoding) {
    case 'utf-8':
      body = new TextEncoder().encode(normalized)
      break
    case 'utf-16le':
      body = encodeUtf16Le(normalized)
      break
    case 'latin1':
      // ★ P1-3：真 latin1 写回（byte 直接映射），与 platform file-codec 的
      //   iconv 'latin1'（iso-8859-1）语义一致；含 >0xFF 字符时抛错。
      body = encodeLatin1(normalized)
      break
    case 'gbk':
      // GBK 写回需 iconv-lite / 平台层 iconv —— core 不引入（§4.2 预算），
      // 主进程文件 IO 走 platform/electron/file-codec.ts（已落地 GBK 写回）。
      throw new Error('[oncepad] encodeWithMeta: GBK write-back requires iconv-lite (use platform file-codec); core supports decode/probe only')
    default:
      throw new Error(`[oncepad] encodeWithMeta: unsupported encoding "${meta.encoding}"`)
  }

  if (!meta.bom) return body

  // 加回 BOM
  if (meta.encoding === 'utf-8') {
    return concatBytes(new Uint8Array(UTF8_BOM), body)
  }
  if (meta.encoding === 'utf-16le') {
    return concatBytes(new Uint8Array(UTF16LE_BOM), body)
  }
  return body
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

/**
 * 由探测结果 + 行尾构造合法 FileMeta。
 * unknown → 抛错（类型级 + 运行级双重拦截"unknown 禁止静默写回"）。
 */
export function toFileMeta(probe: EncodingProbe, eol: Eol): FileMeta {
  if (probe.encoding === 'unknown') {
    throw new Error('[oncepad] toFileMeta: cannot build FileMeta from unknown encoding — prompt user to choose encoding or transcode to UTF-8 (§9.3)')
  }
  return { encoding: probe.encoding, eol, bom: probe.bom }
}