// ============================================================================
// platform/electron/file-codec.ts —— 文件字节编解码（设计书 §9.3 保真保存）
//
// 职责：把「文本 ↔ 字节」的编解码从 core 的纯函数里分流出**平台相关**的部分。
//   - core/util/encoding.ts 保持平台无关：编码**探测**（detectEncoding，三级判定）
//     与行尾还原（restoreEol）是纯函数，渲染层 / 主进程都能用。
//   - 但 GBK / latin1 的**编码（写回）**Node 的 TextEncoder 不支持（只支持 utf-8），
//     必须由平台层用 iconv-lite 完成（设计书 §16 M0b 前置条件 ⑥ / M0a §九-7）。
//
// 因此本模块用 iconv-lite 统一实现 decode / encode 四种编码，core 的
// decodeBytes / encodeWithMeta 保留给单测与渲染层，主进程文件 IO 走本模块。
//
// 编码名映射（FileMeta.encoding → iconv-lite）：
//   utf-8     → 'utf-8'
//   utf-16le  → 'utf-16le'（小端，不带 BOM；BOM 由本模块按 meta.bom 显式加/剥）
//   gbk       → 'gbk'
//   latin1    → 'latin1'（iso-8859-1）
//
// ★ 对抗审查 P1-3（latin1 语义统一）：本模块的 'latin1' 是 iconv-lite 的
//   **iso-8859-1（真 latin1）**，byte 0x00-0xFF 直接映射 code point，满射、
//   无未定义码位。core/util/encoding.ts 的 decodeBytes/encodeWithMeta 已统一
//   为真 latin1（手工 byte 映射，不走 WHATWG 的 windows-1252 标签），两侧语义
//   一致 —— cp1252 特有字符（0x80→€、0x93→" 等）不再被静默替换/毁字节。
//
// 体积记账（设计书 §4.2）：iconv-lite 仅被打进**主进程** bundle（main.js），
// 不进渲染层首屏关键 chunk，故不影响 450 KB 首屏门禁。增量见 M0B-IMPLEMENTATION.md。
// ============================================================================

import iconv from 'iconv-lite'
import type { FileEncoding, FileMeta } from '../../core/kernel/ports/fs'
import { restoreEol } from '../../core/util/encoding'

const UTF8_BOM = [0xef, 0xbb, 0xbf]
const UTF16LE_BOM = [0xff, 0xfe]

/** FileMeta.encoding → iconv-lite 编码名；unknown 不允许进入（调用方先经 canWriteBack/toFileMeta） */
function iconvName(encoding: FileEncoding): string {
  switch (encoding) {
    case 'utf-8': return 'utf-8'
    case 'utf-16le': return 'utf-16le'
    case 'gbk': return 'gbk'
    case 'latin1': return 'latin1'
    default:
      throw new Error(`[oncepad] file-codec: unsupported encoding "${encoding}"`)
  }
}

/**
 * 按编码解码字节为文本（行尾保持原样，由 detectEol 单独记录）。
 * stripBom=true 时剥离首部 U+FEFF（iconv-lite 解码 utf-16le/utf-8 会把 BOM 还原成字符）。
 */
export function decode(bytes: Uint8Array, encoding: FileEncoding, stripBom = true): string {
  let text = iconv.decode(Buffer.from(bytes), iconvName(encoding))
  if (stripBom && text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  return text
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

/**
 * 字符串级还原编码（§9.3 定案）：
 *   1. 行尾映射回 meta.eol（restoreEol，core 纯函数）；
 *   2. 按 meta.encoding 用 iconv-lite 编码（覆盖 gbk / latin1，补上 core 不支持的部分）；
 *   3. meta.bom=true 时加回 BOM（剥离后必须显式加回，否则 BOM 丢失）。
 * unknown 编码禁止静默写回（§9.3 硬规则）—— 此处再拦一道（运行级）。
 */
export function encode(text: string, meta: FileMeta): Uint8Array {
  if ((meta.encoding as string) === 'unknown') {
    throw new Error('[oncepad] file-codec.encode: unknown encoding must not write back (§9.3)')
  }
  const normalized = restoreEol(text, meta.eol)
  let body = new Uint8Array(iconv.encode(normalized, iconvName(meta.encoding)))

  if (!meta.bom) return body

  if (meta.encoding === 'utf-8') {
    return concatBytes(new Uint8Array(UTF8_BOM), body)
  }
  if (meta.encoding === 'utf-16le') {
    return concatBytes(new Uint8Array(UTF16LE_BOM), body)
  }
  // gbk / latin1 无 BOM 约定：meta.bom 对它们应为 false；若误传 true 则忽略（不加 BOM）
  return body
}

/**
 * 编码往返校验（★ 对抗审查 P1-3）：用 iconv-lite 做「解码→再编码」字节比对，
 * 返回该编码能否忠实还原原字节。供 core detectEncoding 的 DetectOptions.roundTrip
 * 钩子注入（fs-port.read 调用）—— GBK 解码"成功"但无法编码还原的字节序列
 * 判 unknown（禁静默写回），而非交付乱码。
 *
 * 注意：**不经 restoreEol**（行尾归一会改变字节，破坏往返比对），用纯 iconv 编解码。
 */
export function roundTripOk(encoding: FileEncoding, bytes: Uint8Array): boolean {
  try {
    const name = iconvName(encoding)
    const text = iconv.decode(Buffer.from(bytes), name)
    const reencoded = Buffer.from(iconv.encode(text, name))
    return Buffer.from(bytes).equals(reencoded)
  } catch {
    return false
  }
}