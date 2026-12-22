// ============================================================================
// core/export/limits.test.ts —— D-M6-13 上限常量 ±1 边界与判定（A-P2-5）
//
// 必测：各上限 ±1 边界、非法输入 → 错误码、单文件产物预估公式、
// 意图形状校验优先级（形状 → 别名 → 规模）。测试文件豁免架构门禁①（可用 node:*）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  BASE64_EXPANSION,
  LARGE_EXPORT_CHARS,
  LARGE_EXPORT_DIAGRAMS,
  LARGE_EXPORT_IMAGES,
  MAX_EXPORT_CHARS,
  MAX_EXPORT_DIAGRAMS,
  MAX_EXPORT_IMAGE_BYTES,
  MAX_EXPORT_IMAGES,
  MAX_EXPORT_INTENT_BYTES,
  MAX_EXPORT_SINGLE_FILE_BYTES,
  asExportImages,
  checkExportImage,
  checkIntentBytes,
  checkIntentShape,
  checkRequestShape,
  checkSingleFileLimit,
  estimateSingleFileBytes,
  utf8ByteLength,
} from './limits'
import { MAX_ASSET_BYTES } from '../../platform/electron/assets/asset-store'
import type { ExportIntent } from './types'

const NONCE = 'abcdef0123456789'

function makeImage(index: number, byteLength = 8): {
  alias: string
  mime: string
  ext: string
  bytes: Uint8Array
} {
  return {
    alias: `oncepad-export-img://${NONCE}/${index}`,
    mime: 'image/png',
    ext: 'png',
    bytes: new Uint8Array(byteLength),
  }
}

function minimalIntent(overrides: Partial<ExportIntent> = {}): ExportIntent {
  return {
    schemaVersion: 1,
    title: 'doc',
    lang: 'zh-CN',
    bodyHtml: '<p>hello</p>',
    style: { mode: 'print', cssVars: { '--a': '#ffffff' }, css: '', pageCss: '' },
    images: [],
    notices: [],
    stats: { chars: 1, images: 0, diagrams: 0, diagramsDegraded: 0, mathTokens: 0, katex: false },
    ...overrides,
  } as ExportIntent
}

// ---------------------------------------------------------------------------
// 常量本身（D-M6-13 初值锁定，防止无意放宽）
// ---------------------------------------------------------------------------

describe('D-M6-13 常量初值', () => {
  it('上限与阈值与方案一致', () => {
    expect(MAX_EXPORT_DIAGRAMS).toBe(100)
    expect(MAX_EXPORT_IMAGES).toBe(200)
    expect(MAX_EXPORT_IMAGE_BYTES).toBe(20 * 1024 * 1024)
    expect(MAX_EXPORT_INTENT_BYTES).toBe(200 * 1024 * 1024)
    expect(MAX_EXPORT_SINGLE_FILE_BYTES).toBe(100 * 1024 * 1024)
    expect(LARGE_EXPORT_CHARS).toBe(200_000)
    expect(MAX_EXPORT_CHARS).toBe(2_000_000)
    expect(LARGE_EXPORT_DIAGRAMS).toBe(30)
    expect(LARGE_EXPORT_IMAGES).toBe(50)
    expect(BASE64_EXPANSION).toBe(1.37)
  })

  it('MAX_EXPORT_IMAGE_BYTES 与 MAX_ASSET_BYTES 一致（防漂移；测试文件豁免 core→platform 门禁）', () => {
    expect(MAX_EXPORT_IMAGE_BYTES).toBe(MAX_ASSET_BYTES)
  })
})

// ---------------------------------------------------------------------------
// utf8ByteLength
// ---------------------------------------------------------------------------

describe('utf8ByteLength', () => {
  it('ASCII 每字符 1 字节', () => {
    expect(utf8ByteLength('abc')).toBe(3)
  })
  it('BMP 中文每字符 3 字节', () => {
    expect(utf8ByteLength('中文')).toBe(6)
  })
  it('增补平面（emoji）每码点 4 字节', () => {
    expect(utf8ByteLength('a😀')).toBe(5)
  })
  it('空串为 0', () => {
    expect(utf8ByteLength('')).toBe(0)
  })
  it('与 Buffer.byteLength 一致（抽查）', () => {
    const samples = ['hello', '中文 + emoji 😀 + é', '<p>café</p>', '한국어']
    for (const s of samples) {
      expect(utf8ByteLength(s)).toBe(Buffer.byteLength(s, 'utf8'))
    }
  })
})

// ---------------------------------------------------------------------------
// estimateSingleFileBytes / checkSingleFileLimit（A-P2-1 公式）
// ---------------------------------------------------------------------------

describe('estimateSingleFileBytes 公式', () => {
  it('空意图 = 0（无 body / css / 图片 / 变量）', () => {
    const intent = minimalIntent()
    intent.bodyHtml = ''
    intent.style.cssVars = {}
    expect(estimateSingleFileBytes(intent)).toBe(0)
  })
  it('Σbytes×1.37 向上取整 + body + css + pageCss + vars', () => {
    const intent = minimalIntent({
      images: [makeImage(1, 3), makeImage(2, 3)],
    })
    intent.bodyHtml = 'ab' // 2 bytes
    intent.style.css = 'x' // 1 byte
    intent.style.pageCss = 'y' // 1 byte
    intent.style.cssVars = { '--a': '#fff' } // 3 + 4 = 7 bytes
    // ceil(6 × 1.37) = ceil(8.22) = 9；9 + 2 + 1 + 1 + 7 = 20
    expect(estimateSingleFileBytes(intent)).toBe(20)
  })
  it('checkSingleFileLimit：预估 ≤ 100MB → null（70MB 图片 ×1.37 ≈ 95.9MB）', () => {
    const intent = minimalIntent({
      images: [makeImage(1, 35 * 1024 * 1024), makeImage(2, 35 * 1024 * 1024)],
    })
    expect(checkSingleFileLimit(intent)).toBeNull()
  })
  it('checkSingleFileLimit：预估 > 100MB → E_EXPORT_TOO_LARGE（2×40MB×1.37 ≈ 109.6MB）', () => {
    const intent = minimalIntent({
      images: [makeImage(1, 40 * 1024 * 1024), makeImage(2, 40 * 1024 * 1024)],
    })
    expect(estimateSingleFileBytes(intent)).toBeGreaterThan(MAX_EXPORT_SINGLE_FILE_BYTES)
    expect(checkSingleFileLimit(intent)).toBe('E_EXPORT_TOO_LARGE')
  })
})

// ---------------------------------------------------------------------------
// checkIntentBytes
// ---------------------------------------------------------------------------

describe('checkIntentBytes ±1', () => {
  it('= 上限 → null；+1 → E_EXPORT_TOO_LARGE', () => {
    expect(checkIntentBytes(MAX_EXPORT_INTENT_BYTES)).toBeNull()
    expect(checkIntentBytes(MAX_EXPORT_INTENT_BYTES + 1)).toBe('E_EXPORT_TOO_LARGE')
  })
})

// ---------------------------------------------------------------------------
// checkExportImage
// ---------------------------------------------------------------------------

describe('checkExportImage', () => {
  it('合法图片 → null', () => {
    expect(checkExportImage(makeImage(1))).toBeNull()
  })
  it('bytes = 上限 → null；+1 → E_EXPORT_TOO_LARGE', () => {
    const exact = { ...makeImage(1), bytes: new Uint8Array(MAX_EXPORT_IMAGE_BYTES) }
    expect(checkExportImage(exact)).toBeNull()
    const over = { ...makeImage(2), bytes: new Uint8Array(MAX_EXPORT_IMAGE_BYTES + 1) }
    expect(checkExportImage(over)).toBe('E_EXPORT_TOO_LARGE')
  })
  it('别名格式非法 → E_EXPORT_IMG_ALIAS（错误前缀 / 大写 nonce / 序号 0）', () => {
    expect(checkExportImage({ ...makeImage(1), alias: 'oncepad-img://doc/C' })).toBe('E_EXPORT_IMG_ALIAS')
    expect(checkExportImage({ ...makeImage(1), alias: 'oncepad-export-img://ABCDEF0123456789/1' })).toBe('E_EXPORT_IMG_ALIAS')
    expect(checkExportImage({ ...makeImage(1), alias: 'oncepad-export-img://abcdef0123456789/0' })).toBe('E_EXPORT_IMG_ALIAS')
    expect(checkExportImage({ ...makeImage(1), alias: 'oncepad-export-img://abcdef012345678/' })).toBe('E_EXPORT_IMG_ALIAS')
  })
  it('mime / ext / bytes 形状非法 → E_EXPORT_BAD_REQUEST', () => {
    expect(checkExportImage({ ...makeImage(1), mime: 1 })).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkExportImage({ ...makeImage(1), ext: null })).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkExportImage({ ...makeImage(1), bytes: 'x' })).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkExportImage('image')).toBe('E_EXPORT_BAD_REQUEST')
  })
})

// ---------------------------------------------------------------------------
// checkIntentShape（边界 ±1：图片数量 200/201）
// ---------------------------------------------------------------------------

describe('checkIntentShape', () => {
  it('最小合法意图 → null', () => {
    expect(checkIntentShape(minimalIntent())).toBeNull()
  })
  it('200 张图片（上限）→ null；201 张（超限 ±1）→ E_EXPORT_TOO_LARGE', () => {
    const ok = minimalIntent({ images: Array.from({ length: MAX_EXPORT_IMAGES }, (_, i) => makeImage(i + 1)) })
    expect(ok.images).toHaveLength(200)
    expect(checkIntentShape(ok)).toBeNull()
    const over = minimalIntent({
      images: [...Array.from({ length: MAX_EXPORT_IMAGES + 1 }, (_, i) => makeImage(i + 1))],
    })
    expect(over.images).toHaveLength(201)
    expect(checkIntentShape(over)).toBe('E_EXPORT_TOO_LARGE')
  })
  it('schemaVersion ≠ 1 → E_EXPORT_BAD_REQUEST', () => {
    expect(checkIntentShape({ ...minimalIntent(), schemaVersion: 2 })).toBe('E_EXPORT_BAD_REQUEST')
  })
  it('缺关键字段 / 类型错 → E_EXPORT_BAD_REQUEST', () => {
    expect(checkIntentShape(null)).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkIntentShape('intent')).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkIntentShape({})).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkIntentShape(minimalIntent({ bodyHtml: 1 as unknown as string }))).toBe('E_EXPORT_BAD_REQUEST')
    const badStyle = minimalIntent()
    ;(badStyle.style as Record<string, unknown>).mode = 'dark'
    expect(checkIntentShape(badStyle)).toBe('E_EXPORT_BAD_REQUEST')
    const badVars = minimalIntent()
    ;(badVars.style as Record<string, unknown>).cssVars = { a: 1 }
    expect(checkIntentShape(badVars)).toBe('E_EXPORT_BAD_REQUEST')
  })
  it('stats / notices 形状非法 → E_EXPORT_BAD_REQUEST', () => {
    const badStats = minimalIntent()
    badStats.stats = { ...badStats.stats, chars: 'x' as unknown as number }
    expect(checkIntentShape(badStats)).toBe('E_EXPORT_BAD_REQUEST')
    const badKatex = minimalIntent()
    badKatex.stats = { ...badKatex.stats, katex: 'no' as unknown as boolean }
    expect(checkIntentShape(badKatex)).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkIntentShape(minimalIntent({ notices: 'x' as unknown as ExportIntent['notices'] }))).toBe('E_EXPORT_BAD_REQUEST')
    expect(
      checkIntentShape(minimalIntent({ notices: [{ kind: 'img-unreadable' }] as ExportIntent['notices'] })),
    ).toBe('E_EXPORT_BAD_REQUEST')
    expect(
      checkIntentShape(
        minimalIntent({ notices: [{ kind: 'img-unreadable', count: 1 }] as ExportIntent['notices'] }),
      ),
    ).toBeNull()
  })
  it('数量合法但含非法别名 → E_EXPORT_IMG_ALIAS（数量超限优先快速拒绝）', () => {
    const bad = { ...makeImage(1), alias: 'not-an-alias' }
    expect(checkIntentShape(minimalIntent({ images: [bad] }))).toBe('E_EXPORT_IMG_ALIAS')
    const over = minimalIntent({
      images: [...Array.from({ length: MAX_EXPORT_IMAGES + 1 }, (_, i) => makeImage(i + 1))],
    })
    expect(checkIntentShape(over)).toBe('E_EXPORT_TOO_LARGE')
  })
})

// ---------------------------------------------------------------------------
// checkRequestShape
// ---------------------------------------------------------------------------

describe('checkRequestShape', () => {
  it('合法请求（三形态）→ null', () => {
    const base = { intent: minimalIntent(), suggestedName: 'doc' }
    expect(checkRequestShape({ ...base, target: { kind: 'html-single' } })).toBeNull()
    expect(checkRequestShape({ ...base, target: { kind: 'html-bundle' } })).toBeNull()
    expect(
      checkRequestShape({
        ...base,
        target: { kind: 'pdf', pdf: { paper: 'A4', landscape: false, headerFooter: true, outline: true } },
      }),
    ).toBeNull()
  })
  it('target.kind 非法 / 缺 suggestedName → E_EXPORT_BAD_REQUEST', () => {
    const base = { intent: minimalIntent(), suggestedName: 'doc' }
    expect(checkRequestShape({ ...base, target: { kind: 'png' } })).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkRequestShape({ intent: minimalIntent(), target: { kind: 'pdf' } })).toBe('E_EXPORT_BAD_REQUEST')
    expect(checkRequestShape('req')).toBe('E_EXPORT_BAD_REQUEST')
  })
  it('intent 非法透传 intent 的错误码', () => {
    expect(
      checkRequestShape({ intent: { ...minimalIntent(), schemaVersion: 9 }, target: { kind: 'pdf' }, suggestedName: 'd' }),
    ).toBe('E_EXPORT_BAD_REQUEST')
  })
})

// ---------------------------------------------------------------------------
// asExportImages
// ---------------------------------------------------------------------------

describe('asExportImages', () => {
  it('校验通过后原样收窄（引用相等）', () => {
    const images = [makeImage(1)]
    expect(asExportImages(images)).toBe(images)
  })
})
