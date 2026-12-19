// ============================================================================
// img-uri.test.ts —— parseImgUri 纯函数全变体（M3-a，方案 §1.1）
//
// 覆盖：
//   - note 正常形态（基本 / 含点连字符下划线 / 大写扩展名）
//   - 路径穿越全变体：明文 ..（URL 解析器规范化）、%2e%2e%2f、..%5c、%2f、
//     绝对路径塞进 fileName、noteId 含 ..、NUL、超长 noteId、空段、段数过多
//   - 非法 host / 非 oncepad-img scheme / 畸形 URL
//   - doc：Windows 盘符（正斜杠与反斜杠）、POSIX、编码的中文与空格路径、UNC 拒绝
//     （\\ 与 // 两种形态，P2-2：防 SMB 出站认证 NTLM 泄漏）、
//     非图片扩展名、相对路径、NUL、无扩展名、大写扩展名
//   - isImageExt / normalizeExt / contentTypeForExt 白名单与 MIME 映射
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  parseImgUri,
  isImageExt,
  normalizeExt,
  contentTypeForExt,
  IMAGE_EXT_WHITELIST,
} from './img-uri'

// ============================================================================
// note 正常形态
// ============================================================================

describe('parseImgUri — note 正常形态', () => {
  it('基本 note URI → { kind: note, noteId, fileName }', () => {
    expect(parseImgUri('oncepad-img://note/note1/a.png')).toEqual({
      kind: 'note',
      noteId: 'note1',
      fileName: 'a.png',
    })
  })

  it('noteId 与 fileName 含点 / 连字符 / 下划线', () => {
    expect(parseImgUri('oncepad-img://note/n1-a_b/x.y-c_d.png')).toEqual({
      kind: 'note',
      noteId: 'n1-a_b',
      fileName: 'x.y-c_d.png',
    })
  })

  it('扩展名大小写不敏感（PNG 放行）', () => {
    const r = parseImgUri('oncepad-img://note/note1/PHOTO.PNG')
    expect(r).toEqual({ kind: 'note', noteId: 'note1', fileName: 'PHOTO.PNG' })
  })

  it('文件名形如 <时间戳>-<随机>.<ext>（store 产物形态）', () => {
    const r = parseImgUri('oncepad-img://note/abc123/1734612345678-a1b2c3d4.png')
    expect(r.kind).toBe('note')
    if (r.kind === 'note') expect(r.fileName).toBe('1734612345678-a1b2c3d4.png')
  })
})

// ============================================================================
// note 路径穿越全变体（一律 invalid → handler 403）
// ============================================================================

describe('parseImgUri — note 路径穿越全变体', () => {
  it('明文 .. 段（URL 解析器规范化后段数不符）→ invalid', () => {
    // new URL 会把 /note/a/../b.png 规范化为 /note/b.png（host 变 note，pathname /b.png）
    const r = parseImgUri('oncepad-img://note/a/../b.png')
    expect(r.kind).toBe('invalid')
  })

  it('编码 %2e%2e%2f（../）→ invalid（解码后含 .. 与 /）', () => {
    const r = parseImgUri('oncepad-img://note/note1/%2e%2e%2fsecret.png')
    expect(r.kind).toBe('invalid')
  })

  it('编码 ..%5c（..\\）→ invalid（解码后含 .. 与反斜杠）', () => {
    const r = parseImgUri('oncepad-img://note/note1/..%5csecret.png')
    expect(r.kind).toBe('invalid')
  })

  it('编码 %2f（斜杠塞进 fileName）→ invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/sub%2fimage.png')
    expect(r.kind).toBe('invalid')
  })

  it('绝对路径塞进 fileName → invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/C:%2fWindows%2fwin.ini')
    expect(r.kind).toBe('invalid')
  })

  it('noteId 编码 .. → invalid', () => {
    const r = parseImgUri('oncepad-img://note/%2e%2e/a.png')
    expect(r.kind).toBe('invalid')
  })

  it('noteId 明文 .. 被 URL 解析器规范化 → invalid', () => {
    const r = parseImgUri('oncepad-img://note/../a.png')
    expect(r.kind).toBe('invalid')
  })

  it('fileName 含 NUL（%00）→ invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/a%00.png')
    expect(r.kind).toBe('invalid')
  })

  it('noteId 超长（65 字符）→ invalid', () => {
    const r = parseImgUri(`oncepad-img://note/${'a'.repeat(65)}/a.png`)
    expect(r.kind).toBe('invalid')
  })

  it('noteId 恰 64 字符 → 放行', () => {
    const r = parseImgUri(`oncepad-img://note/${'a'.repeat(64)}/a.png`)
    expect(r.kind).toBe('note')
  })

  it('noteId 为空段 → invalid', () => {
    const r = parseImgUri('oncepad-img://note//a.png')
    expect(r.kind).toBe('invalid')
  })

  it('fileName 为空段 → invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/')
    expect(r.kind).toBe('invalid')
  })

  it('段数过多（三层路径）→ invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/sub/a.png')
    expect(r.kind).toBe('invalid')
  })

  it('noteId 为 . → invalid', () => {
    const r = parseImgUri('oncepad-img://note/./a.png')
    // URL 解析器可能把 /./ 规范化为 /，两种结果都必须是 invalid
    expect(r.kind).toBe('invalid')
  })

  it('fileName 为 .. → invalid', () => {
    const r = parseImgUri('oncepad-img://note/note1/..')
    expect(r.kind).toBe('invalid')
  })
})

// ============================================================================
// 协议层非法输入
// ============================================================================

describe('parseImgUri — 协议层非法输入', () => {
  it('非法 host（foo）→ invalid', () => {
    expect(parseImgUri('oncepad-img://foo/a.png').kind).toBe('invalid')
  })

  it('host 大小写变体（NOTE）→ invalid（非 special scheme 的 host 不小写化，严格匹配）', () => {
    // oncepad-img 非 special scheme：WHATWG URL 保留 host 原样大小写（实测 'NOTE'）。
    // 渲染层 resolveImageSrc 只生成小写 host，大写视为非法 —— 更严格的匹配是安全属性。
    const r = parseImgUri('oncepad-img://NOTE/note1/a.png')
    expect(r.kind).toBe('invalid')
  })

  it('空 host → invalid', () => {
    expect(parseImgUri('oncepad-img:/a.png').kind).toBe('invalid')
  })

  it('非 oncepad-img scheme → invalid', () => {
    expect(parseImgUri('http://note/note1/a.png').kind).toBe('invalid')
    expect(parseImgUri('file:///C:/a.png').kind).toBe('invalid')
  })

  it('畸形 URL → invalid（不抛异常）', () => {
    expect(parseImgUri('not a url').kind).toBe('invalid')
    expect(parseImgUri('').kind).toBe('invalid')
  })

  it('缺少 pathname → invalid', () => {
    expect(parseImgUri('oncepad-img://note').kind).toBe('invalid')
  })
})

// ============================================================================
// doc 正常形态
// ============================================================================

describe('parseImgUri — doc 正常形态', () => {
  it('Windows 盘符（正斜杠）', () => {
    const abs = 'C:/Users/x/pic.png'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r).toEqual({ kind: 'doc', absPath: abs })
  })

  it('Windows 盘符（反斜杠）保留原样', () => {
    const abs = 'D:\\docs\\pic.jpg'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r).toEqual({ kind: 'doc', absPath: abs })
  })

  it('POSIX 绝对路径', () => {
    const abs = '/home/x/pic.gif'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r).toEqual({ kind: 'doc', absPath: abs })
  })

  it('编码的中文与空格路径', () => {
    const abs = 'C:/Users/张三/我的 图片.bmp'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r).toEqual({ kind: 'doc', absPath: abs })
  })

  it('大写扩展名放行（大小写不敏感）', () => {
    const abs = 'C:/pics/PHOTO.PNG'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r.kind).toBe('doc')
  })

  it('未编码的盘符路径也接受（pathname 原样解码）', () => {
    const r = parseImgUri('oncepad-img://doc/C:/Users/x/a.png')
    expect(r).toEqual({ kind: 'doc', absPath: 'C:/Users/x/a.png' })
  })
})

// ============================================================================
// doc 非法形态
// ============================================================================

describe('parseImgUri — doc 非法形态', () => {
  // P2-2：UNC 网络路径一律拒绝。主进程 fs 访问 UNC 会触发 SMB 客户端向目标主机
  // 认证（NTLM hash 可被捕获 / 内网探测），便签场景不做内网共享盘用图。
  it('UNC 反斜杠形态 \\\\server\\share\\a.png → invalid', () => {
    const abs = '\\\\server\\share\\a.png'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r.kind).toBe('invalid')
  })

  it('UNC 正斜杠形态 //server/share/a.png → invalid', () => {
    const abs = '//server/share/a.png'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r.kind).toBe('invalid')
  })

  it('单 / 开头的 POSIX 本地路径不受 UNC 拒绝影响（放行）', () => {
    const abs = '/home/x/a.png'
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`)
    expect(r).toEqual({ kind: 'doc', absPath: abs })
  })

  it('非图片扩展名 → invalid（403 面）', () => {
    for (const ext of ['exe', 'js', 'html', 'md', 'txt', 'php', 'sh']) {
      const abs = `C:/x/a.${ext}`
      expect(parseImgUri(`oncepad-img://doc/${encodeURIComponent(abs)}`).kind).toBe('invalid')
    }
  })

  it('相对路径 → invalid（非绝对）', () => {
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent('relative/pic.png')}`)
    expect(r.kind).toBe('invalid')
  })

  it('相对路径带 .. → invalid', () => {
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent('../pic.png')}`)
    expect(r.kind).toBe('invalid')
  })

  it('含 NUL → invalid', () => {
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent('C:/a\0.png')}`)
    expect(r.kind).toBe('invalid')
  })

  it('无扩展名 → invalid', () => {
    const r = parseImgUri(`oncepad-img://doc/${encodeURIComponent('C:/noext')}`)
    expect(r.kind).toBe('invalid')
  })

  it('空 pathname → invalid', () => {
    expect(parseImgUri('oncepad-img://doc/').kind).toBe('invalid')
  })

  it('解码失败（孤立 % ）→ invalid 不抛异常', () => {
    expect(parseImgUri('oncepad-img://doc/%E0%A4%A').kind).toBe('invalid')
  })
})

// ============================================================================
// 白名单 / 规范化 / MIME 映射
// ============================================================================

describe('图片扩展名白名单与 MIME', () => {
  it('白名单为 png jpg jpeg gif webp bmp avif svg ico', () => {
    expect([...IMAGE_EXT_WHITELIST].sort()).toEqual(
      ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp'].sort(),
    )
  })

  it('isImageExt 大小写不敏感', () => {
    expect(isImageExt('png')).toBe(true)
    expect(isImageExt('PNG')).toBe(true)
    expect(isImageExt('Jpeg')).toBe(true)
    expect(isImageExt('exe')).toBe(false)
    expect(isImageExt('')).toBe(false)
    expect(isImageExt('pNg'.toLowerCase() as string)).toBe(true)
  })

  it('normalizeExt 去前导点并小写', () => {
    expect(normalizeExt('.PNG')).toBe('png')
    expect(normalizeExt('JPG')).toBe('jpg')
    expect(normalizeExt('svg')).toBe('svg')
    expect(normalizeExt(undefined)).toBe('')
    expect(normalizeExt(null)).toBe('')
    expect(normalizeExt(123)).toBe('')
  })

  it('contentTypeForExt 按扩展名映射', () => {
    expect(contentTypeForExt('png')).toBe('image/png')
    expect(contentTypeForExt('jpg')).toBe('image/jpeg')
    expect(contentTypeForExt('jpeg')).toBe('image/jpeg')
    expect(contentTypeForExt('gif')).toBe('image/gif')
    expect(contentTypeForExt('webp')).toBe('image/webp')
    expect(contentTypeForExt('bmp')).toBe('image/bmp')
    expect(contentTypeForExt('avif')).toBe('image/avif')
    expect(contentTypeForExt('svg')).toBe('image/svg+xml')
    expect(contentTypeForExt('ico')).toBe('image/x-icon')
  })
})
