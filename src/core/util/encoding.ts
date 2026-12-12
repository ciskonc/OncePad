// ============================================================================
// core/util/encoding.ts —— 编码探测 + 字符串级保真还原（设计书 §9.3 / §20.4 P2）
//
// 三级判定（§9.3，Node 24 full-icu 下 TextDecoder('gbk',{fatal:true}) 可用）：
//   BOM 签名 → 严格 UTF-8（fatal）→ ICU GBK（fatal）→ unknown
//
// 硬规则（§20.4 新增硬规则 3）：**unknown 编码禁止静默写回**，必须提示用户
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
// M0a 边界：GBK 仅支持**解码与探测**；GBK **写回**需 iconv-lite 或平台层
// iconv，留 M0b（encodeWithMeta 对 gbk 抛错，单测断言该行为，不假装支持）。
// ============================================================================

import type { FileEncoding, Eol, FileMeta } from '../kernel/ports/fs'

/** 探测置信度（对应 §9.3 三级判定的命中路径） */
export type EncodingConfidence = 'bom' | 'strict-utf8' | 'ascii' | 'icu-gbk' | 'fallback'

/** 探测结果：encoding 可能为 'unknown'（FileMeta.encoding 不允许 unknown） */
export interface EncodingProbe {
  encoding: FileEncoding | 'unknown'
  bom: boolean
  confidence: EncodingConfidence
}

const UTF8_BOM = [0xef, 0xbb, 0xbf]
const UTF16LE_BOM = [0xff, 0xfe]
const UTF16BE_BOM = [0xfe, 0xff]

function startsWith(bytes: Uint8Array, sig: number[]): boolean {
  if (bytes.length < sig.length) return false
  for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return false
  return true
}

/**
 * 编码探测（§9.3 三级判定）。
 * 顺序：BOM 签名 → 严格 UTF-8（fatal）→ ICU GBK（fatal）→ unknown。
 * 空/极短文件默认 utf-8（§9.3 误判风险④）。
 */
export function detectEncoding(bytes: Uint8Array): EncodingProbe {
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
    // 严格 UTF-8 失败 → 进入 GBK 判定
  }

  // 3. ICU GBK（fatal）
  try {
    new TextDecoder('gbk', { fatal: true }).decode(bytes)
    return { encoding: 'gbk', bom: false, confidence: 'icu-gbk' }
  } catch {
    // GBK 也失败 → unknown
  }

  // 4. unknown（二进制 / 不可识别编码）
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
    case 'latin1':
      label = 'windows-1252' // WHATWG Encoding 中 latin1 标签映射到 windows-1252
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
 * 按 meta 做字符串级还原编码（§9.3 定案的核心函数，约 50 行工程的主体）：
 *   1. 行尾映射回 meta.eol；
 *   2. 按 meta.encoding 编码；
 *   3. meta.bom=true 时加回 BOM（剥离后必须显式加回，否则 BOM 丢失）。
 * gbk 写回留 M0b（抛错）；unknown 不允许进入（调用方先经 canWriteBack/toFileMeta）。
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
      // latin1 写回：windows-1252 无法用 TextEncoder 表达，M0a 降级为 utf-8 并告警（留 M0b）
      throw new Error('[oncepad] encodeWithMeta: latin1 write-back is reserved for M0b (§9.3)')
    case 'gbk':
      // GBK 写回需 iconv-lite / 平台层 iconv —— M0a 不引入（§4.2 预算），留 M0b
      throw new Error('[oncepad] encodeWithMeta: GBK write-back is reserved for M0b (§9.3); M0a supports decode/probe only')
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