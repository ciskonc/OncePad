// ============================================================================
// core/image/resolve.test.ts —— ★ M3-b resolveImageSrc 规则表逐条单测
//
// 契约：docs/working/m3-plan-20261219.md §1.2；设计书 §9.1。
// 纯字符串函数，node 环境即可（无需 jsdom）。
// 覆盖：http/https/oncepad-img: 原样；file:// 转换（Windows/POSIX）；
//       Windows 盘符 / UNC / POSIX 绝对；相对路径 × {有 docPath、无 docPath}；
//       .. 折叠（含越出根）；my%20pic.png；sub\dir\x.png；空串；
//       data: 原样返回（无论 docPath 有无，交由 DOMPurify；★ P3-1）；
//       oncepad-img://doc/... 不二次编码。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { resolveImageSrc, type ImageContext } from './resolve'

const NONE: ImageContext = { docPath: null, noteId: null }
const WIN: ImageContext = { docPath: 'C:\\docs\\n.md', noteId: null }
const WIN_SUB: ImageContext = { docPath: 'C:\\docs\\sub\\n.md', noteId: null }
const POSIX: ImageContext = { docPath: '/home/x/n.md', noteId: null }

describe('规则 1/2：原样透传', () => {
  it('空串 → 原样', () => {
    expect(resolveImageSrc('', WIN)).toBe('')
  })
  it('http:// 原样', () => {
    expect(resolveImageSrc('http://a.example/b.png', WIN)).toBe('http://a.example/b.png')
  })
  it('https:// 原样', () => {
    expect(resolveImageSrc('https://a.example/b.png', NONE)).toBe('https://a.example/b.png')
  })
  it('oncepad-img://note/... 原样（内部图库）', () => {
    expect(resolveImageSrc('oncepad-img://note/n1/a.png', WIN)).toBe('oncepad-img://note/n1/a.png')
  })
  it('oncepad-img://doc/... 不二次编码', () => {
    expect(resolveImageSrc('oncepad-img://doc/C%3A%2Fx.png', WIN)).toBe('oncepad-img://doc/C%3A%2Fx.png')
  })
})

describe('规则 3：file:// 去 scheme', () => {
  it('file:///C:/a.png → Windows 盘符绝对', () => {
    expect(resolveImageSrc('file:///C:/a.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fa.png')
  })
  it('file:///home/x/a.png → POSIX 绝对', () => {
    expect(resolveImageSrc('file:///home/x/a.png', NONE)).toBe('oncepad-img://doc/%2Fhome%2Fx%2Fa.png')
  })
  it('file:// 内 %20 先解码再编码', () => {
    expect(resolveImageSrc('file:///C:/my%20pic.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fmy%20pic.png')
  })
  it('file:// 内非法 % 序列不抛异常（decode 回退原样）', () => {
    expect(() => resolveImageSrc('file:///C:/x%zz.png', NONE)).not.toThrow()
  })
})

describe('规则 4/5：绝对路径 → doc URI', () => {
  it('Windows 盘符 + 反斜杠', () => {
    expect(resolveImageSrc('C:\\docs\\x.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })
  it('Windows 盘符 + 正斜杠', () => {
    expect(resolveImageSrc('C:/docs/x.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })
  it('UNC \\\\server\\share 保留 //server/share 形态', () => {
    expect(resolveImageSrc('\\\\server\\share\\x.png', NONE)).toBe(
      'oncepad-img://doc/%2F%2Fserver%2Fshare%2Fx.png',
    )
  })
  it('POSIX 绝对', () => {
    expect(resolveImageSrc('/home/x/a.png', NONE)).toBe('oncepad-img://doc/%2Fhome%2Fx%2Fa.png')
  })
  it('绝对路径含 . / .. 段折叠', () => {
    expect(resolveImageSrc('C:/docs/./sub/../x.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })
  it('绝对路径越界 .. 折叠进根（path.resolve 语义）', () => {
    expect(resolveImageSrc('/../../etc/x.png', NONE)).toBe('oncepad-img://doc/%2Fetc%2Fx.png')
  })
  it('重复分隔符折叠', () => {
    expect(resolveImageSrc('C://docs\\\\x.png', NONE)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })
})

describe('规则 6：相对路径 × docPath', () => {
  it('有 docPath（Windows）→ 拼接解析', () => {
    expect(resolveImageSrc('x.png', WIN)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fx.png')
  })
  it('有 docPath（POSIX）→ 拼接解析', () => {
    expect(resolveImageSrc('pic.png', POSIX)).toBe('oncepad-img://doc/%2Fhome%2Fx%2Fpic.png')
  })
  it('无 docPath → 原样返回（无法解析）', () => {
    expect(resolveImageSrc('x.png', NONE)).toBe('x.png')
  })
  it('noteId 有值但 docPath null → 仍原样', () => {
    expect(resolveImageSrc('x.png', { docPath: null, noteId: 'n1' })).toBe('x.png')
  })
  it('.. 折叠（越出根折叠进根）', () => {
    expect(resolveImageSrc('../../../x.png', WIN_SUB)).toBe('oncepad-img://doc/C%3A%2Fx.png')
  })
  it('URL 编码相对路径 my%20pic.png 先解码', () => {
    expect(resolveImageSrc('my%20pic.png', WIN)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fmy%20pic.png')
  })
  it('反斜杠相对路径 sub\\dir\\x.png 统一分隔符', () => {
    expect(resolveImageSrc('sub\\dir\\x.png', WIN)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fsub%2Fdir%2Fx.png')
  })
  it('相对路径内重复分隔符折叠', () => {
    expect(resolveImageSrc('sub//dir/x.png', WIN)).toBe('oncepad-img://doc/C%3A%2Fdocs%2Fsub%2Fdir%2Fx.png')
  })
})

describe('data: 与边界', () => {
  it('★ P3-1：data: 有专门分支，docPath 有值也原样返回（不当相对路径拼到文档目录下）', () => {
    const v = 'data:image/png;base64,iVBORw0KGgo='
    // 修复前：data: 无专门分支，落入相对路径分支 → docPath 有值时被拼到文档目录下
    // → oncepad-img://doc/...（无效 doc URI，图片加载失败）。修复后与 docPath 解耦。
    expect(resolveImageSrc(v, WIN)).toBe(v)
    expect(resolveImageSrc(v, POSIX)).toBe(v)
  })
  it('data: docPath null 时同样原样返回（交由 DOMPurify；与 docPath 有值行为一致）', () => {
    const v = 'data:image/png;base64,iVBORw0KGgo='
    expect(resolveImageSrc(v, NONE)).toBe(v)
  })
  it('非法 % 序列的相对路径（docPath null）原样返回、不抛异常', () => {
    expect(resolveImageSrc('x%zz.png', NONE)).toBe('x%zz.png')
  })
})