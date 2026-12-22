// ============================================================================
// core/export/images.test.ts —— 别名生成 / 替换 / MIME 回退 / bundle 命名
// （方案 v1 §4.3 别名规则、§5.3 替换、§6.3 文件名；§11.1 images 行）
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  ALIAS_PREFIX,
  ALIAS_SCHEME,
  ExportError,
  assignBundleNames,
  effectiveMime,
  generateAliases,
  isValidAlias,
  isValidNonce,
  makeAlias,
  replaceAliases,
} from './images'
import { contentTypeForExt } from '../image/mime'
import type { ExportImage } from './types'

const NONCE = 'a1b2c3d4e5f60718'
const BAD_NONCE = 'A1B2C3D4E5F60718' // 大写非法

function img(alias: string, mime = 'image/png', ext = 'png', bytes = [0, 1, 2]): ExportImage {
  return { alias, mime, ext, bytes: new Uint8Array(bytes) }
}

describe('别名生成', () => {
  it('makeAlias 产出 §4.3 规则形态（oncepad-export-img://<nonce>/<n>）', () => {
    expect(makeAlias(NONCE, 1)).toBe(`${ALIAS_SCHEME}${NONCE}/1`)
    expect(makeAlias(NONCE, 42)).toBe(`${ALIAS_SCHEME}${NONCE}/42`)
  })
  it('isValidNonce：16 小写 hex 合法；大写 / 长度不符 / 非法字符拒绝', () => {
    expect(isValidNonce(NONCE)).toBe(true)
    expect(isValidNonce(BAD_NONCE)).toBe(false)
    expect(isValidNonce('a1b2c3d4e5f6071')).toBe(false) // 15 字符
    expect(isValidNonce('a1b2c3d4e5f607188')).toBe(false) // 17 字符
    expect(isValidNonce('zzzzzzzzzzzzzzzz')).toBe(false)
    expect(isValidNonce('')).toBe(false)
  })
  it('makeAlias：非法 nonce / 非法序号 → ExportError(E_EXPORT_BAD_REQUEST)', () => {
    expect(() => makeAlias(BAD_NONCE, 1)).toThrow(ExportError)
    expect(() => makeAlias(BAD_NONCE, 1)).toThrow(expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }))
    expect(() => makeAlias(NONCE, 0)).toThrow(expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }))
    expect(() => makeAlias(NONCE, 1.5)).toThrow(expect.objectContaining({ code: 'E_EXPORT_BAD_REQUEST' }))
  })
  it('generateAliases：默认序号 1..count；start 偏移；互不相同', () => {
    const three = generateAliases(3, NONCE)
    expect(three).toEqual([`${ALIAS_SCHEME}${NONCE}/1`, `${ALIAS_SCHEME}${NONCE}/2`, `${ALIAS_SCHEME}${NONCE}/3`])
    expect(new Set(three).size).toBe(3)
    const offset = generateAliases(3, NONCE, 5)
    expect(offset).toEqual([`${ALIAS_SCHEME}${NONCE}/5`, `${ALIAS_SCHEME}${NONCE}/6`, `${ALIAS_SCHEME}${NONCE}/7`])
    expect(generateAliases(0, NONCE)).toEqual([])
  })
  it('generateAliases：非法 nonce → ExportError', () => {
    expect(() => generateAliases(1, BAD_NONCE)).toThrow(ExportError)
  })
  it('isValidAlias：合法别名通过；非法形态（前缀 / nonce / 序号 / 类型）拒绝', () => {
    expect(isValidAlias(makeAlias(NONCE, 1))).toBe(true)
    expect(isValidAlias('oncepad-img://doc/C%3A%2Fx.png')).toBe(false) // 相邻协议不是导出别名
    expect(isValidAlias(`${ALIAS_SCHEME}${BAD_NONCE}/1`)).toBe(false)
    expect(isValidAlias(`${ALIAS_SCHEME}${NONCE}/0`)).toBe(false)
    expect(isValidAlias(`${ALIAS_SCHEME}${NONCE}/-1`)).toBe(false)
    expect(isValidAlias(`${ALIAS_SCHEME}${NONCE}/`)).toBe(false)
    expect(isValidAlias(42)).toBe(false)
    expect(isValidAlias(null)).toBe(false)
  })
})

describe('replaceAliases（§5.3 纯字符串替换）', () => {
  const a1 = makeAlias(NONCE, 1)
  const a2 = makeAlias(NONCE, 2)

  it('多别名多次出现全部替换，计数正确', () => {
    const html = `<p><img src="${a1}"><img src="${a1}"></p><div style="background:url(${a2})"></div>`
    const result = replaceAliases(html, [img(a1), img(a2)], (image) => `data:${image.mime};base64,AAEC`)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.count).toBe(3)
      expect(result.html).toBe('<p><img src="data:image/png;base64,AAEC"><img src="data:image/png;base64,AAEC"></p><div style="background:url(data:image/png;base64,AAEC)"></div>')
    }
  })
  it('替换后零残留 oncepad-export-img:', () => {
    const html = `<img src="${a1}">${a1}`
    const result = replaceAliases(html, [img(a1)], () => 'x.png')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.html.includes(ALIAS_PREFIX)).toBe(false)
  })
  it('清单中别名出现 0 次 → E_EXPORT_IMG_ALIAS（每个别名至少出现 1 次）', () => {
    const result = replaceAliases('<p>no images here</p>', [img(a1)], () => 'x.png')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('E_EXPORT_IMG_ALIAS')
  })
  it('html 含清单外别名（拼写不一致）→ 零残留断言兜底 E_EXPORT_IMG_ALIAS', () => {
    const ghost = `${ALIAS_SCHEME}${NONCE}/9`
    const html = `<img src="${a1}"><img src="${ghost}">`
    const result = replaceAliases(html, [img(a1)], () => 'x.png')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('E_EXPORT_IMG_ALIAS')
  })
  it('空清单 + 无别名 html → ok（0 次替换合法）', () => {
    const result = replaceAliases('<p>t</p>', [], () => 'x.png')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.count).toBe(0)
  })
  it('替换串含正则元字符也安全（纯字符串 split/join，非 regex replace）', () => {
    const weird = `${ALIAS_SCHEME}${NONCE}/1(?)`
    // weird 不是合法别名，但 replaceAliases 只做字符串查找 —— 记录行为边界
    const result = replaceAliases(`a${weird}b`, [img(weird)], () => '$&$1')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.html).toBe('a$&$1b')
  })
})

describe('replaceAliases：≥10 张别名前缀包含（A-P0-1）', () => {
  /** 替换标记按序号唯一，且标记之间无前缀包含关系（`#` 封边） */
  const resolve = (image: ExportImage): string => {
    const n = image.alias.slice(image.alias.lastIndexOf('/') + 1)
    return `RESOLVED#${n}#`
  }
  const at = (n: number): ExportImage => img(makeAlias(NONCE, n))

  it('12 张、清单乱序（/1 先于 /10 /11 /12 处理）：全部替换恰 1 次、零残留、长别名替换内容完整', () => {
    const order = [1, 10, 11, 12, 2, 3, 4, 5, 6, 7, 8, 9]
    const images = order.map(at)
    const body = images.map((im) => `<img src="${im.alias}">`).join('')
    const expected = order.map((n) => `<img src="RESOLVED#${n}#">`).join('')
    // 修复前按清单序处理：/1 命中 /10 /11 /12 的前缀（留下 `…#0` 类残尾），
    // 随后 /10 命中 0 次 → { ok:false, code:'E_EXPORT_IMG_ALIAS' }
    const result = replaceAliases(body, images, resolve)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.count).toBe(12)
      expect(result.html).toBe(expected)
      expect(result.html.includes(ALIAS_PREFIX)).toBe(false)
    }
  })

  it('105 张、清单升序（渲染层真实顺序，/1 /10 /100 共存）：全部替换恰 1 次、零残留', () => {
    const total = 105
    const images = Array.from({ length: total }, (_, i) => at(i + 1))
    const body = images.map((im) => `<img src="${im.alias}">`).join('')
    const result = replaceAliases(body, images, resolve)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.count).toBe(total)
      expect(result.html.includes(ALIAS_PREFIX)).toBe(false)
      for (let n = 1; n <= total; n++) {
        const marker = `RESOLVED#${n}#`
        expect(result.html.split(marker).length - 1).toBe(1)
      }
      expect(result.html).toContain('<img src="RESOLVED#10#">')
      expect(result.html).toContain('<img src="RESOLVED#100#">')
    }
  })
})

describe('effectiveMime（mime 按扩展名回退，§5.3）', () => {
  it('具体 mime 原样保留', () => {
    expect(effectiveMime({ mime: 'image/png', ext: 'png' })).toBe('image/png')
    expect(effectiveMime({ mime: 'image/svg+xml', ext: 'svg' })).toBe('image/svg+xml')
  })
  it('mime 缺失 / octet-stream → contentTypeForExt(ext)', () => {
    expect(effectiveMime({ mime: '', ext: 'svg' })).toBe('image/svg+xml')
    expect(effectiveMime({ mime: 'application/octet-stream', ext: 'webp' })).toBe('image/webp')
    expect(effectiveMime({ mime: 'application/octet-stream', ext: '.PNG' })).toBe('image/png')
  })
  it('两者皆未知 → octet-stream（contentTypeForExt 语义）', () => {
    expect(effectiveMime({ mime: '', ext: 'xyz' })).toBe(contentTypeForExt('xyz'))
  })
})

describe('assignBundleNames（§6.3 img-<hash8>.<ext>，同图同名）', () => {
  const sha8 = (bytes: Uint8Array): string => {
    // 稳定注入哈希：内容求和（测试用，真实实现为主进程 sha1-8）
    let sum = 0
    for (const b of bytes) sum = (sum + b) % 0xffffffff
    return sum.toString(16).padStart(8, '0')
  }

  it('相同 bytes → 同名（复用）；不同 bytes → 异名', () => {
    const names = assignBundleNames(
      [img('a1'), img('a2'), img('a3', 'image/jpeg', 'jpg', [9, 9, 9])],
      sha8,
    )
    expect(names.get('a1')).toBe(names.get('a2'))
    expect(names.get('a3')).not.toBe(names.get('a1'))
    expect(names.get('a1')).toMatch(/^img-[0-9a-f]{8}\.png$/)
    expect(names.get('a3')).toMatch(/^img-[0-9a-f]{8}\.jpg$/)
  })
  it('同一输入两次调用结果一致（稳定）', () => {
    const images = [img('a1'), img('a2', 'image/gif', 'gif', [4, 5])]
    const r1 = assignBundleNames(images, sha8)
    const r2 = assignBundleNames(images, sha8)
    expect([...r1.entries()]).toEqual([...r2.entries()])
  })
  it('ext 归一（.PNG → png）；空 ext → bin 兜底', () => {
    const names = assignBundleNames([img('a1', 'image/png', '.PNG'), img('a2', '', '', [7])], sha8)
    expect(names.get('a1')).toMatch(/\.png$/)
    expect(names.get('a2')).toMatch(/\.bin$/)
  })
  it('alias → 文件名保序且覆盖全部清单项', () => {
    const images = [img('a1'), img('a2', 'image/gif', 'gif', [4, 5]), img('a3', '', '', [7])]
    const names = assignBundleNames(images, sha8)
    expect(names.size).toBe(3)
    expect([...names.keys()]).toEqual(['a1', 'a2', 'a3'])
  })
})

describe('ExportError', () => {
  it('携带 code；缺省 message = code', () => {
    const err = new ExportError('E_EXPORT_IMG_ALIAS')
    expect(err.code).toBe('E_EXPORT_IMG_ALIAS')
    expect(err.message).toBe('E_EXPORT_IMG_ALIAS')
    expect(err.name).toBe('ExportError')
    const err2 = new ExportError('E_EXPORT_BAD_REQUEST', 'bad nonce')
    expect(err2.message).toBe('bad nonce')
  })
})
