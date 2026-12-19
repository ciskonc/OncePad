// ============================================================================
// lib/image-insert.test.ts —— ★ M3-c 粘贴 / 拖拽图片落盘并插入引用：纯逻辑单测
//   （m3-plan §2 M3-c；设计书 §9.2）
//
// 覆盖 src/lib/image-insert.ts 的五个纯函数：
//   - extFromImageFile：MIME 优先 → 扩展名兜底；白名单外 null；
//   - baseNameFromImageFile：去扩展名 / 去路径 / 字符清洗 / 64 截断 / 空兜底；
//   - buildImageMarkdown：![alt](ref) 与 alt 转义（] ) [ \ 换行）；
//   - insertImageRef：假 EditorHandle 断言 applyPatch 的 from / to / text 单事务
//     （薄封装，委托 insertImageRefs 的单张形态）；
//   - insertImageRefs：批量按输入顺序拼接为单事务插入（P2-1 多张拖拽顺序）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  extFromImageFile,
  baseNameFromImageFile,
  buildImageMarkdown,
  insertImageRef,
  insertImageRefs,
} from './image-insert'

// ---------------------------------------------------------------------------
// extFromImageFile
// ---------------------------------------------------------------------------

describe('extFromImageFile · MIME 优先、扩展名兜底、白名单外 null', () => {
  it('MIME 映射命中全部白名单类型', () => {
    expect(extFromImageFile({ type: 'image/png' })).toBe('png')
    expect(extFromImageFile({ type: 'image/jpeg' })).toBe('jpeg')
    expect(extFromImageFile({ type: 'image/gif' })).toBe('gif')
    expect(extFromImageFile({ type: 'image/webp' })).toBe('webp')
    expect(extFromImageFile({ type: 'image/bmp' })).toBe('bmp')
    expect(extFromImageFile({ type: 'image/x-ms-bmp' })).toBe('bmp')
    expect(extFromImageFile({ type: 'image/avif' })).toBe('avif')
    expect(extFromImageFile({ type: 'image/svg+xml' })).toBe('svg')
    expect(extFromImageFile({ type: 'image/x-icon' })).toBe('ico')
    expect(extFromImageFile({ type: 'image/vnd.microsoft.icon' })).toBe('ico')
  })

  it('MIME 大小写不敏感', () => {
    expect(extFromImageFile({ type: 'image/PNG' })).toBe('png')
    expect(extFromImageFile({ type: 'Image/SVG+XML' })).toBe('svg')
  })

  it('MIME 优先于扩展名（即使扩展名不同）', () => {
    expect(extFromImageFile({ name: 'photo.tiff', type: 'image/png' })).toBe('png')
    expect(extFromImageFile({ name: 'a.gif', type: 'image/jpeg' })).toBe('jpeg')
  })

  it('MIME 为空 → 扩展名兜底（大小写不敏感、带路径）', () => {
    expect(extFromImageFile({ name: 'photo.PNG' })).toBe('png')
    expect(extFromImageFile({ name: 'a.b.JPEG' })).toBe('jpeg')
    expect(extFromImageFile({ name: 'C:\\x\\y\\snap.webp' })).toBe('webp')
    expect(extFromImageFile({ name: '', type: '' } as { name: string; type: string }, )).toBeNull()
  })

  it('MIME 未映射（非白名单 image/*）→ 扩展名兜底', () => {
    expect(extFromImageFile({ name: 'photo.png', type: 'image/tiff' })).toBe('png')
  })

  it('白名单外 → null', () => {
    expect(extFromImageFile({ name: 'archive.tar' })).toBeNull()
    expect(extFromImageFile({ name: 'doc.pdf' })).toBeNull()
    expect(extFromImageFile({ name: 'photo.tiff' })).toBeNull()
    expect(extFromImageFile({ name: 'noext' })).toBeNull()
    expect(extFromImageFile({ type: 'image/tiff' })).toBeNull()
  })

  it('name 与 type 均缺失 → null', () => {
    expect(extFromImageFile({})).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// baseNameFromImageFile
// ---------------------------------------------------------------------------

describe('baseNameFromImageFile · 去扩展名 / 去路径 / 清洗 / 截断 / 空兜底', () => {
  it('去最后一个扩展名（保留中间点）', () => {
    expect(baseNameFromImageFile({ name: 'photo.png' })).toBe('photo')
    expect(baseNameFromImageFile({ name: 'my.image.png' })).toBe('my.image')
    expect(baseNameFromImageFile({ name: 'noext' })).toBe('noext')
  })

  it('去路径分隔符（Windows 反斜杠与 POSIX 斜杠）', () => {
    expect(baseNameFromImageFile({ name: 'C:\\Users\\me\\photo.png' })).toBe('photo')
    expect(baseNameFromImageFile({ name: '/home/u/pics/snap.jpg' })).toBe('snap')
  })

  it('只留 [A-Za-z0-9._-]：空格与符号剔除', () => {
    expect(baseNameFromImageFile({ name: 'my pic@2024!.png' })).toBe('mypic2024')
    // 空格 / @ / ! 均被剔除（非替换为连字符）：'a b-c_d.e-f' → 'ab-c_d.e-f'
    expect(baseNameFromImageFile({ name: 'a b-c_d.e-f.png' })).toBe('ab-c_d.e-f')
  })

  it('清洗后为空 → image 兜底（含纯中文 / 纯符号文件名）', () => {
    expect(baseNameFromImageFile({ name: '图片*.png' })).toBe('image')
    expect(baseNameFromImageFile({ name: '***.png' })).toBe('image')
    expect(baseNameFromImageFile({ name: '' })).toBe('image')
    expect(baseNameFromImageFile({})).toBe('image')
    expect(baseNameFromImageFile({ name: '.png' })).toBe('image')
  })

  it('最长 64 字符截断', () => {
    const long = 'a'.repeat(100) + '.png'
    const out = baseNameFromImageFile({ name: long })
    expect(out).toHaveLength(64)
    expect(out).toBe('a'.repeat(64))
  })
})

// ---------------------------------------------------------------------------
// buildImageMarkdown
// ---------------------------------------------------------------------------

describe('buildImageMarkdown · ![alt](ref) 与 alt 转义', () => {
  it('基本形态', () => {
    expect(buildImageMarkdown('pic', 'oncepad-img://note/n1/a.png')).toBe(
      '![pic](oncepad-img://note/n1/a.png)',
    )
    expect(buildImageMarkdown('alt', 'assets/my%20pic')).toBe('![alt](assets/my%20pic)')
    expect(buildImageMarkdown('', 'assets/a')).toBe('![](assets/a)')
  })

  it('alt 中的 ] 与 ) 转义（不破坏语法）', () => {
    expect(buildImageMarkdown('a]b', 'r')).toBe('![a\\]b](r)')
    expect(buildImageMarkdown('a)b', 'r')).toBe('![a\\)b](r)')
    expect(buildImageMarkdown('a[b', 'r')).toBe('![a\\[b](r)')
  })

  it('alt 中的换行 → 空格（LF / CRLF / CR）', () => {
    expect(buildImageMarkdown('a\nb', 'r')).toBe('![a b](r)')
    expect(buildImageMarkdown('a\r\nb', 'r')).toBe('![a b](r)')
    expect(buildImageMarkdown('a\rb', 'r')).toBe('![a b](r)')
  })

  it('alt 中的反斜杠先转义（避免与后续转义叠加错乱）', () => {
    // 输入 a\]b（4 字符）→ 反斜杠先成 \\ → ] 再成 \] → a\\\]b（6 字符）
    expect(buildImageMarkdown('a\\]b', 'r')).toBe('![a\\\\\\]b](r)')
  })
})

// ---------------------------------------------------------------------------
// insertImageRef（假 EditorHandle：只实现 getSelection / applyPatch）
// ---------------------------------------------------------------------------

describe('insertImageRef · 单事务 applyPatch 插入 / 替换选区', () => {
  function fakeEditor(sel: { from: number; to: number }) {
    const calls: Array<{ from: number; to: number; text: string }> = []
    return {
      calls,
      getSelection: () => sel,
      applyPatch: (patches: Array<{ from: number; to: number; text: string }>) => {
        calls.push(...patches)
      },
    }
  }

  it('有选区：替换选区为图片引用（单事务、from/to/text 精确）', () => {
    const ed = fakeEditor({ from: 2, to: 5 })
    const ok = insertImageRef(ed, 'assets/a.png', 'pic')
    expect(ok).toBe(true)
    expect(ed.calls).toEqual([{ from: 2, to: 5, text: '![pic](assets/a.png)' }])
  })

  it('无选区（from === to）：光标处插入', () => {
    const ed = fakeEditor({ from: 3, to: 3 })
    const ok = insertImageRef(ed, 'oncepad-img://note/n1/x.gif', 'g')
    expect(ok).toBe(true)
    expect(ed.calls).toEqual([{ from: 3, to: 3, text: '![g](oncepad-img://note/n1/x.gif)' }])
  })

  it('alt 转义在插入链路同样生效', () => {
    const ed = fakeEditor({ from: 0, to: 0 })
    insertImageRef(ed, 'r', 'a]b')
    expect(ed.calls[0]!.text).toBe('![a\\]b](r)')
  })

  it('editor 为 null → false 且不触达 applyPatch', () => {
    expect(insertImageRef(null, 'r', 'a')).toBe(false)
    expect(insertImageRef(undefined, 'r', 'a')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// insertImageRefs（批量：假 EditorHandle 记录 applyPatch，断言按输入顺序拼接）
// ---------------------------------------------------------------------------

describe('insertImageRefs · 批量单事务按输入顺序拼接（P2-1 多张拖拽顺序）', () => {
  function fakeEditor(sel: { from: number; to: number }) {
    const calls: Array<{ from: number; to: number; text: string }> = []
    return {
      calls,
      getSelection: () => sel,
      applyPatch: (patches: Array<{ from: number; to: number; text: string }>) => {
        calls.push(...patches)
      },
    }
  }

  it('3 张引用单事务按输入顺序拼接（后插入不排到前面）', () => {
    const ed = fakeEditor({ from: 0, to: 0 })
    const ok = insertImageRefs(ed, [
      { ref: '1.png', alt: 'a' },
      { ref: '2.png', alt: 'b' },
      { ref: '3.png', alt: 'c' },
    ])
    expect(ok).toBe(true)
    // 单事务：仅 1 个 patch，text 按输入顺序拼接（P2-1：拖 3 张顺序不颠倒）
    expect(ed.calls).toEqual([
      { from: 0, to: 0, text: '![a](1.png)![b](2.png)![c](3.png)' },
    ])
  })

  it('有选区：替换选区为批量拼接文本（单事务）', () => {
    const ed = fakeEditor({ from: 2, to: 5 })
    const ok = insertImageRefs(ed, [
      { ref: 'x.png', alt: 'p' },
      { ref: 'y.png', alt: 'q' },
    ])
    expect(ok).toBe(true)
    expect(ed.calls).toEqual([
      { from: 2, to: 5, text: '![p](x.png)![q](y.png)' },
    ])
  })

  it('空数组 → false 且不触达 applyPatch', () => {
    const ed = fakeEditor({ from: 0, to: 0 })
    expect(insertImageRefs(ed, [])).toBe(false)
    expect(ed.calls).toHaveLength(0)
  })

  it('editor 为 null / undefined → false', () => {
    expect(insertImageRefs(null, [{ ref: 'r', alt: 'a' }])).toBe(false)
    expect(insertImageRefs(undefined, [{ ref: 'r', alt: 'a' }])).toBe(false)
  })
})
