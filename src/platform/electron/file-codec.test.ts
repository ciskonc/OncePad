// @vitest-environment node
// ============================================================================
// platform/electron/file-codec.test.ts —— 文件编解码 + FileMeta 保真往返单测
//
// 覆盖（M0b 验收）：GBK / latin1 写回（iconv-lite）、eol 还原、BOM 加回/剥离、
// unknown 禁写回硬规则、以及「编码探测 → FileMeta → 编解码」的完整接线往返。
// ============================================================================

import { describe, it, expect } from 'vitest'
import iconv from 'iconv-lite'
import { decode, encode } from './file-codec'
import type { FileMeta } from '../../core/kernel/ports/fs'
import { detectEncoding, detectEol, restoreEol } from '../../core/util/encoding'

const meta = (over: Partial<FileMeta> = {}): FileMeta => ({
  encoding: 'utf-8',
  eol: 'lf',
  bom: false,
  ...over,
})

describe('file-codec · utf-8 / utf-16le', () => {
  it('utf-8 往返', () => {
    const text = 'hello 世界\nline2'
    const bytes = encode(text, meta())
    expect(decode(bytes, 'utf-8')).toBe(text)
  })

  it('utf-16le 往返', () => {
    const text = 'abc 中文'
    const bytes = encode(text, meta({ encoding: 'utf-16le' }))
    expect(decode(bytes, 'utf-16le')).toBe(text)
  })

  it('utf-8 BOM 加回与剥离', () => {
    const text = 'hello'
    const bytes = encode(text, meta({ bom: true }))
    expect(bytes[0]).toBe(0xef)
    expect(bytes[1]).toBe(0xbb)
    expect(bytes[2]).toBe(0xbf)
    expect(decode(bytes, 'utf-8', true)).toBe(text) // stripBom
  })

  it('utf-16le BOM 加回', () => {
    const bytes = encode('x', meta({ encoding: 'utf-16le', bom: true }))
    expect(bytes[0]).toBe(0xff)
    expect(bytes[1]).toBe(0xfe)
  })
})

describe('file-codec · 行尾还原（§9.3）', () => {
  it('lf 文本按 meta.eol=crlf 写回 → 字节含 \\r\\n', () => {
    const bytes = encode('a\nb', meta({ eol: 'crlf' }))
    const restored = decode(bytes, 'utf-8')
    expect(restored).toBe('a\r\nb')
  })

  it('restoreEol 混合行尾统一为 meta.eol', () => {
    expect(restoreEol('a\nb\r\nc\rd', 'crlf')).toBe('a\r\nb\r\nc\r\nd')
    expect(restoreEol('a\r\nb\nc', 'lf')).toBe('a\nb\nc')
  })
})

describe('file-codec · GBK / latin1 写回（iconv-lite，M0a 延后项落地）', () => {
  it('GBK 往返（写回不再抛错）', () => {
    const text = '中文测试第二行\n内容'
    const bytes = encode(text, meta({ encoding: 'gbk' }))
    expect(decode(bytes, 'gbk')).toBe(text)
  })

  it('GBK 字节与 iconv 直接编码一致（保真）', () => {
    const text = 'OncePad 便签'
    const bytes = encode(text, meta({ encoding: 'gbk' }))
    // 与标准 GBK 编码逐字节一致
    const expected = new Uint8Array(iconv.encode(text, 'gbk'))
    expect(Array.from(bytes)).toEqual(Array.from(expected))
  })

  it('latin1 往返', () => {
    const text = 'café naïve'
    const bytes = encode(text, meta({ encoding: 'latin1' }))
    expect(decode(bytes, 'latin1')).toBe(text)
  })
})

describe('file-codec · unknown 禁写回硬规则（§9.3 / D20）', () => {
  it('encode 对 unknown 抛错', () => {
    expect(() => encode('x', { ...(meta() as FileMeta), encoding: 'unknown' as FileMeta['encoding'] })).toThrow(/unknown/)
  })
})

describe('编码探测接线 · detectEncoding → FileMeta → 编解码 完整往返', () => {
  it('UTF-8 中文：探测 → 解码 → 还原 → 编码 字节一致', () => {
    const original = '你好，OncePad\n第二行 ✓'
    const originalBytes = new TextEncoder().encode(original)
    const probe = detectEncoding(originalBytes)
    expect(probe.encoding).toBe('utf-8')
    const encoding = probe.encoding
    if (encoding === 'unknown') throw new Error('unexpected unknown encoding')
    const text = decode(originalBytes, encoding, true)
    expect(detectEol(text)).toBe('lf')
    const roundMeta: FileMeta = { encoding, eol: detectEol(text), bom: probe.bom }
    const outBytes = encode(text, roundMeta)
    expect(Array.from(outBytes)).toEqual(Array.from(originalBytes))
  })

  it('GBK 文件：探测为 gbk → 解码正确 → 写回字节一致', () => {
    const text = '中文内容，无 BOM\n行二'
    const gbkBytes = new Uint8Array(iconv.encode(text, 'gbk'))
    const probe = detectEncoding(gbkBytes)
    expect(probe.encoding).toBe('gbk')
    const encoding = probe.encoding
    if (encoding === 'unknown') throw new Error('unexpected unknown encoding')
    const decoded = decode(gbkBytes, encoding, true)
    expect(decoded).toBe(text)
    const roundMeta: FileMeta = { encoding, eol: detectEol(decoded), bom: probe.bom }
    const outBytes = encode(decoded, roundMeta)
    expect(Array.from(outBytes)).toEqual(Array.from(gbkBytes))
  })

  it('CRLF + UTF-8 BOM 文件：探测 → 还原 eol/BOM → 字节一致', () => {
    const text = 'line1\r\nline2\r\n'
    const bom = new Uint8Array([0xef, 0xbb, 0xbf])
    const body = new TextEncoder().encode(text)
    const full = new Uint8Array(bom.length + body.length)
    full.set(bom, 0)
    full.set(body, bom.length)
    const probe = detectEncoding(full)
    expect(probe.encoding).toBe('utf-8')
    expect(probe.bom).toBe(true)
    const encoding = probe.encoding
    if (encoding === 'unknown') throw new Error('unexpected unknown encoding')
    const decoded = decode(full, encoding, true) // 剥 BOM，行尾原样
    expect(decoded).toBe(text)
    expect(detectEol(decoded)).toBe('crlf')
    const roundMeta: FileMeta = { encoding, eol: detectEol(decoded), bom: probe.bom }
    const outBytes = encode(decoded, roundMeta)
    expect(Array.from(outBytes)).toEqual(Array.from(full))
  })
})