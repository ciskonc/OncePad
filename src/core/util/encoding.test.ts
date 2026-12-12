// ============================================================================
// core/util/encoding.test.ts —— 编码探测 + 字符串级保真往返基准（设计书 §9.3 / §20.4 P2）
//
// 覆盖 §16 M0a 验收行点名的用例：CRLF / BOM / 末尾换行 / 混合行尾 / GBK /
// 缩进列表 / 转义 / 尾随空格，以及编码探测：UTF-8 / UTF-8-BOM / UTF-16LE /
// GBK / ASCII / 二进制 / unknown。
//
// 重要边界（诚实标注，不假装测了 CM6）：
//   - M0a **不引入 CodeMirror 6**（那是 M0b）。本轮往返基准 = 纯字符串
//     decode→encode 往返 + 编码探测，验证的是 §9.3「字符串级还原」算法本身；
//   - §20.4 P2 中「CM6 doc.toString() 必规范化行尾 / BOM 保留」的断言留给 M0b
//     在真实 CM6 上复验；
//   - GBK 仅验证**解码与探测**；GBK **写回**留 M0b（encodeWithMeta 对 gbk 抛错，
//     本测试断言该抛错行为，而非假装支持）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  detectEncoding,
  detectEol,
  decodeBytes,
  encodeWithMeta,
  restoreEol,
  canWriteBack,
  toFileMeta,
} from './encoding'
import type { FileMeta } from '../kernel/ports/fs'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const bytes = (...xs: number[]): Uint8Array => new Uint8Array(xs)

describe('detectEncoding —— §9.3 三级判定（BOM → 严格UTF-8 → ICU GBK → unknown）', () => {
  it('空文件 → utf-8 兜底（fallback）', () => {
    const p = detectEncoding(bytes())
    expect(p.encoding).toBe('utf-8')
    expect(p.bom).toBe(false)
    expect(p.confidence).toBe('fallback')
  })

  it('ASCII → utf-8 / ascii 置信度', () => {
    const p = detectEncoding(enc('hello world 123'))
    expect(p.encoding).toBe('utf-8')
    expect(p.bom).toBe(false)
    expect(p.confidence).toBe('ascii')
  })

  it('UTF-8 中文（无 BOM）→ utf-8 / strict-utf8', () => {
    const p = detectEncoding(enc('你好，OncePad'))
    expect(p.encoding).toBe('utf-8')
    expect(p.bom).toBe(false)
    expect(p.confidence).toBe('strict-utf8')
  })

  it('UTF-8 BOM → utf-8 / bom=true / 置信度 bom', () => {
    const p = detectEncoding(bytes(0xef, 0xbb, 0xbf, ...enc('abc')))
    expect(p.encoding).toBe('utf-8')
    expect(p.bom).toBe(true)
    expect(p.confidence).toBe('bom')
  })

  it('UTF-16LE + BOM → utf-16le / bom=true', () => {
    const p = detectEncoding(bytes(0xff, 0xfe, 0x48, 0x00)) // BOM + 'H'
    expect(p.encoding).toBe('utf-16le')
    expect(p.bom).toBe(true)
    expect(p.confidence).toBe('bom')
  })

  it('UTF-16LE 无 BOM → unknown（安全失败，§9.3 误判风险①）', () => {
    // 'Hi' 的 UTF-16LE 无 BOM：含 NUL 字节，严格 UTF-8 虽不报错但含 U+0000 → 判 unknown
    const p = detectEncoding(bytes(0x48, 0x00, 0x69, 0x00))
    expect(p.encoding).toBe('unknown')
    expect(canWriteBack(p)).toBe(false)
  })

  it('GBK 中文 → gbk（严格 UTF-8 失败后 ICU GBK fatal 命中）', () => {
    // '中国' 的 GBK 编码：中=0xD6D0，国=0xB9FA
    const p = detectEncoding(bytes(0xd6, 0xd0, 0xb9, 0xfa))
    expect(p.encoding).toBe('gbk')
    expect(p.bom).toBe(false)
    expect(p.confidence).toBe('icu-gbk')
  })

  it('二进制（非法 UTF-8 且非法 GBK 字节）→ unknown', () => {
    const p = detectEncoding(bytes(0xff, 0xff, 0xff))
    expect(p.encoding).toBe('unknown')
    expect(p.confidence).toBe('fallback')
  })

  it('UTF-16BE + BOM → unknown（FileMeta 无 utf-16be，安全失败）', () => {
    const p = detectEncoding(bytes(0xfe, 0xff, 0x00, 0x48))
    expect(p.encoding).toBe('unknown')
  })
})

describe('unknown 编码禁止静默写回（§9.3 硬规则 / §20.4 硬规则 3）', () => {
  it('canWriteBack 对 unknown 返回 false', () => {
    expect(canWriteBack({ encoding: 'unknown', bom: false, confidence: 'fallback' })).toBe(false)
    expect(canWriteBack({ encoding: 'utf-8', bom: false, confidence: 'strict-utf8' })).toBe(true)
  })

  it('toFileMeta 对 unknown 抛错（无法构造合法 FileMeta）', () => {
    expect(() => toFileMeta({ encoding: 'unknown', bom: false, confidence: 'fallback' }, 'lf')).toThrow()
  })

  it('FileMeta.encoding 类型不含 unknown —— ★ 改为编译期断言（P2-3）', () => {
    // 原用例是"运行时形状校验"，与标题声称的"编译期保证"不符（P2-3）。
    // 现用 @ts-expect-error 做真正的编译期断言：若有人把 'unknown' 赋给
    // FileMeta.encoding，tsc 会报 TS2322，而这里的 @ts-expect-error 会
    // 因"没有错误"而报 TS2578 —— 两种情况都会让 npm run build 失败。
    // @ts-expect-error 'unknown' 不在 FileMeta.encoding 的取值域内
    const bad: FileMeta = { encoding: 'unknown', eol: 'lf', bom: false }
    expect(bad).toBeDefined()
  })
})

describe('detectEol —— 取首个行尾（§9.3）', () => {
  it('CRLF 优先', () => expect(detectEol('a\r\nb\nc')).toBe('crlf'))
  it('LF', () => expect(detectEol('a\nb\nc')).toBe('lf'))
  it('单独 CR 归 crlf（FileMeta 无独立 cr）', () => expect(detectEol('a\rb')).toBe('crlf'))
  it('无行尾 → lf', () => expect(detectEol('abcdef')).toBe('lf'))
})

describe('restoreEol —— 行尾映射（混合行尾统一为目标 eol）', () => {
  it('LF → CRLF', () => expect(restoreEol('a\nb\n', 'crlf')).toBe('a\r\nb\r\n'))
  it('CRLF → LF', () => expect(restoreEol('a\r\nb\r\n', 'lf')).toBe('a\nb\n'))
  it('混合行尾统一为首个 eol（末尾无换行则不添加）', () => expect(restoreEol('a\r\nb\nc', 'crlf')).toBe('a\r\nb\r\nc'))
})

// ---------------------------------------------------------------------------
// 字符串级保真往返（§9.3 定案：记录 meta → 保存时还原）
// ---------------------------------------------------------------------------

function roundTrip(input: Uint8Array): { out: Uint8Array; meta: FileMeta } {
  const probe = detectEncoding(input)
  if (probe.encoding === 'unknown') throw new Error('roundTrip: unknown encoding')
  const text = decodeBytes(input, probe.encoding)
  const eol = detectEol(text)
  const meta: FileMeta = { encoding: probe.encoding, eol, bom: probe.bom }
  return { out: encodeWithMeta(text, meta), meta }
}

const eqBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i])

describe('往返基准 —— 除行尾规范化外零字节破坏（§9.3 / §16 M0a 验收）', () => {
  it('LF 文件往返一致', () => {
    const src = enc('line1\nline2\nline3\n')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('CRLF 文件往返一致（行尾按 meta.eol 还原）', () => {
    const src = enc('line1\r\nline2\r\nline3\r\n')
    const { out, meta } = roundTrip(src)
    expect(meta.eol).toBe('crlf')
    expect(eqBytes(out, src)).toBe(true)
  })

  it('末尾换行保留', () => {
    const src = enc('abc\n')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('无末尾换行保留', () => {
    const src = enc('abc')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('UTF-8 BOM 文件往返一致（剥离后显式加回）', () => {
    const src = bytes(0xef, 0xbb, 0xbf, ...enc('内容 abc\n'))
    const { out, meta } = roundTrip(src)
    expect(meta.bom).toBe(true)
    expect(eqBytes(out, src)).toBe(true)
  })

  it('混合行尾 → 统一为首个 eol（CRLF），内容零破坏', () => {
    const src = enc('a\r\nb\nc\n')
    const { out, meta } = roundTrip(srcOf('a\r\nb\nc\n'))
    expect(meta.eol).toBe('crlf')
    // 输出所有行尾均为 CRLF（混合被统一），文本内容不变
    expect(new TextDecoder().decode(out)).toBe('a\r\nb\r\nc\r\n')
    void src
  })

  it('缩进列表内容零破坏', () => {
    const src = enc('- item a\n  - nested b\n    - deep c\n')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('转义字符（反斜杠 / 反引号 / 星号）零破坏', () => {
    const src = enc('a\\b `code` **bold** \\| pipe\n')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('尾随空格 / Tab 零破坏', () => {
    const src = enc('trailing   \n\ttabbed\nmixed \t \n')
    expect(eqBytes(roundTrip(src).out, src)).toBe(true)
  })

  it('UTF-16LE + BOM 往返一致', () => {
    // 'Hi\n' 的 UTF-16LE + BOM
    const src = bytes(0xff, 0xfe, 0x48, 0x00, 0x69, 0x00, 0x0a, 0x00)
    const { out, meta } = roundTrip(src)
    expect(meta.encoding).toBe('utf-16le')
    expect(eqBytes(out, src)).toBe(true)
  })
})

function srcOf(s: string): Uint8Array {
  return enc(s)
}

describe('GBK 边界 —— M0a 仅解码/探测，写回留 M0b', () => {
  it('GBK 解码正确（中国）', () => {
    const text = decodeBytes(bytes(0xd6, 0xd0, 0xb9, 0xfa), 'gbk')
    expect(text).toBe('中国')
  })

  it('GBK 写回抛错（留 M0b，不假装支持）', () => {
    const meta: FileMeta = { encoding: 'gbk', eol: 'lf', bom: false }
    expect(() => encodeWithMeta('中国\n', meta)).toThrow(/M0b/)
  })

  it('latin1 写回抛错（留 M0b）', () => {
    const meta: FileMeta = { encoding: 'latin1', eol: 'lf', bom: false }
    expect(() => encodeWithMeta('abc\n', meta)).toThrow(/M0b/)
  })
})