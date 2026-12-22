// ============================================================================
// platform/electron/export/resolve-images.test.ts —— 图片落地与替换契约
// （方案 v1 §11.1 resolve-images 行）
//
// 必测：data: 编码正确；bundle 相对路径与哈希文件名（同内容同名去重）；
// 缺别名 / 多余清单项拒绝；超单文件上限 → E_EXPORT_TOO_LARGE；结果零别名残留；
// mime 兜底 warning；bundle 缺 baseName 拒绝。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { resolveExportImages } from './resolve-images'
import { ALIAS_PREFIX, BUNDLE_FILES_PLACEHOLDER, ExportError } from '../../../core/export/images'
import type { ExportImage, ExportIntent } from '../../../core/export/types'

const NONCE = 'abcdef0123456789'
const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const encodeBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const hash8 = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('hex').slice(0, 8)

function aliasOf(index: number): string {
  return `oncepad-export-img://${NONCE}/${index}`
}

function makeImage(index: number, bytes = PNG_MAGIC, mime = 'image/png', ext = 'png'): ExportImage {
  return { alias: aliasOf(index), mime, ext, bytes }
}

function minimalIntent(overrides: Partial<ExportIntent> = {}): ExportIntent {
  return {
    schemaVersion: 1,
    title: 'doc',
    lang: 'zh-CN',
    bodyHtml: `<p>hello</p><img src="${aliasOf(1)}">`,
    style: { mode: 'theme', cssVars: { '--a': '#ffffff' }, css: '', pageCss: '' },
    images: [makeImage(1)],
    notices: [],
    stats: { chars: 5, images: 1, diagrams: 0, diagramsDegraded: 0, mathTokens: 0, katex: false },
    ...overrides,
  } as ExportIntent
}

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    if (e instanceof ExportError) return e.code
    throw e
  }
  throw new Error('expected ExportError')
}

describe('resolveExportImages —— single / pdf（data: 内嵌）', () => {
  it('data: URL 编码正确（mime + base64）且零别名残留', () => {
    const r = resolveExportImages(minimalIntent(), { encodeBase64, hash8 }, { kind: 'html-single' })
    const expected = `data:image/png;base64,${Buffer.from(PNG_MAGIC).toString('base64')}`
    expect(r.html).toContain(`src="${expected}"`)
    expect(r.html.includes(ALIAS_PREFIX)).toBe(false)
    expect(r.files).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('pdf 形态与 single 同为 data: 内嵌', () => {
    const r = resolveExportImages(minimalIntent(), { encodeBase64, hash8 }, { kind: 'pdf' })
    expect(r.html).toContain('data:image/png;base64,')
    expect(r.html.includes(ALIAS_PREFIX)).toBe(false)
  })

  it('mime 缺失 → 按 ext 推断并记 img-mime-unknown warning', () => {
    // ext 未知 → 兜底后仍为 octet-stream（mime 与 ext 双未知）
    const intent = minimalIntent({ images: [makeImage(1, PNG_MAGIC, 'application/octet-stream', 'xyz')] })
    const r = resolveExportImages(intent, { encodeBase64, hash8 }, { kind: 'html-single' })
    expect(r.warnings).toEqual(['img-mime-unknown'])
    expect(r.html).toContain('data:application/octet-stream;base64,')
  })
})

describe('resolveExportImages —— html-bundle（相对路径 + 哈希名）', () => {
  it('别名 → 占位前缀 + img-<hash8>.<ext>（D2：不绑定建议名，files 含字节）', () => {
    const r = resolveExportImages(
      minimalIntent(),
      { encodeBase64, hash8 },
      { kind: 'html-bundle', bundleBaseName: 'doc' },
    )
    const name = `img-${hash8(PNG_MAGIC)}.png`
    expect(r.html).toContain(`src="${BUNDLE_FILES_PLACEHOLDER}${name}"`)
    expect(r.html.includes(ALIAS_PREFIX)).toBe(false)
    expect(r.html.includes('doc_files/')).toBe(false)
    expect(r.files).toEqual([{ name, bytes: PNG_MAGIC }])
  })

  it('同内容两张图 → 同名复用，files 去重为 1', () => {
    const intent = minimalIntent({
      bodyHtml: `<img src="${aliasOf(1)}"><img src="${aliasOf(2)}">`,
      images: [makeImage(1), makeImage(2)],
    })
    const r = resolveExportImages(intent, { encodeBase64, hash8 }, { kind: 'html-bundle', bundleBaseName: 'doc' })
    expect(r.files).toHaveLength(1)
    expect(r.html.match(new RegExp(BUNDLE_FILES_PLACEHOLDER.replace(/[/]/g, '\\/'), 'g'))).toHaveLength(2)
  })

  it('D2：HTML 前缀与 bundleBaseName（建议名）无关（改名场景不断链）', () => {
    const a = resolveExportImages(minimalIntent(), { encodeBase64, hash8 }, { kind: 'html-bundle', bundleBaseName: 'doc' })
    const b = resolveExportImages(minimalIntent(), { encodeBase64, hash8 }, { kind: 'html-bundle', bundleBaseName: 'totally-renamed' })
    expect(b.html).toBe(a.html)
  })

  it('bundle 缺 baseName → E_EXPORT_BAD_REQUEST', () => {
    const fn = () => resolveExportImages(minimalIntent(), { encodeBase64, hash8 }, { kind: 'html-bundle' })
    expect(codeOf(fn)).toBe('E_EXPORT_BAD_REQUEST')
  })
})

describe('resolveExportImages —— 拒绝路径', () => {
  it('缺别名（正文有别名但清单无）→ E_EXPORT_IMG_ALIAS', () => {
    const intent = minimalIntent({ images: [] })
    expect(codeOf(() => resolveExportImages(intent, { encodeBase64, hash8 }, { kind: 'html-single' }))).toBe(
      'E_EXPORT_IMG_ALIAS',
    )
  })

  it('多余清单项（清单项正文零命中）→ E_EXPORT_IMG_ALIAS', () => {
    const intent = minimalIntent({ images: [makeImage(1), makeImage(2)] })
    expect(codeOf(() => resolveExportImages(intent, { encodeBase64, hash8 }, { kind: 'html-single' }))).toBe(
      'E_EXPORT_IMG_ALIAS',
    )
  })

  it('超单文件上限（2×40MB×1.37 > 100MB）→ E_EXPORT_TOO_LARGE', () => {
    const big = new Uint8Array(40 * 1024 * 1024)
    const intent = minimalIntent({ images: [makeImage(1, big), makeImage(2, big)] })
    expect(codeOf(() => resolveExportImages(intent, { encodeBase64, hash8 }, { kind: 'html-single' }))).toBe(
      'E_EXPORT_TOO_LARGE',
    )
  })
})

describe('resolveExportImages —— 单文件上限豁免（html-bundle 不内嵌图片）', () => {
  // 2×40MB×1.37 ≈ 109.6MB > 100MB（单文件上限）；80MB < 200MB（意图字节上限，各形态照常）
  const big1 = new Uint8Array(40 * 1024 * 1024).fill(1)
  const big2 = new Uint8Array(40 * 1024 * 1024).fill(2)
  function bigIntent(): ExportIntent {
    return minimalIntent({
      bodyHtml: `<img src="${aliasOf(1)}"><img src="${aliasOf(2)}">`,
      images: [makeImage(1, big1), makeImage(2, big2)],
    })
  }

  it('html-single：内嵌预估超 100MB → E_EXPORT_TOO_LARGE', () => {
    expect(
      codeOf(() => resolveExportImages(bigIntent(), { encodeBase64, hash8 }, { kind: 'html-single' })),
    ).toBe('E_EXPORT_TOO_LARGE')
  })

  it('pdf：同为内嵌形态 → 受单文件上限', () => {
    expect(
      codeOf(() => resolveExportImages(bigIntent(), { encodeBase64, hash8 }, { kind: 'pdf' })),
    ).toBe('E_EXPORT_TOO_LARGE')
  })

  it('html-bundle：不内嵌 → 豁免单文件上限，正常产出 files', () => {
    const r = resolveExportImages(bigIntent(), { encodeBase64, hash8 }, { kind: 'html-bundle', bundleBaseName: 'doc' })
    expect(r.files).toHaveLength(2)
    expect(r.html).toContain(`${BUNDLE_FILES_PLACEHOLDER}img-`)
    expect(r.html.includes(ALIAS_PREFIX)).toBe(false)
  })
})
