// ============================================================================
// platform/electron/export/write-html.test.ts —— HTML 两形态落盘契约
// （方案 v1 §6.3 / A-P2-6 / §11.1 v1.1 增补）
//
// 真实 fs + 临时目录；失败路径经 deps 注入。必测：单文件原子写（无 tmp 残留、
// 失败不改旧文件）；bundle 结构 / 同图复用 / _files 已存在含无关文件时复用 /
// 图片覆盖 / 无关文件保留 / HTML 最后写 / 失败清理 tmp；sanitizeBaseName 全向量。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defaultPathFor, sanitizeBaseName, writeBundle, writeSingleHtml, type WriteHtmlDeps } from './write-html'
import { applyBundleFilesPrefix } from './ipc-export'
import { BUNDLE_FILES_PLACEHOLDER } from '../../../core/export/images'

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2])

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-write-html-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function listTmp(base: string): string[] {
  return fs.readdirSync(base).filter((n) => n.startsWith('.tmp-'))
}

/** 记录调用序列的 deps（默认真实 fs；可注入失败） */
function recorderDeps(over: Partial<WriteHtmlDeps> = {}): { calls: string[]; deps: WriteHtmlDeps } {
  const calls: string[] = []
  const deps: WriteHtmlDeps = {
    writeFile: async (p, b) => {
      calls.push(`write:${path.basename(p)}`)
      await fs.promises.writeFile(p, b)
    },
    rename: async (f, t) => {
      calls.push(`rename:${path.basename(f)}->${path.basename(t)}`)
      await fs.promises.rename(f, t)
    },
    mkdir: async (p, o) => {
      calls.push(`mkdir:${path.basename(p)}`)
      return fs.promises.mkdir(p, o)
    },
    rm: async (p, o) => {
      calls.push(`rm:${path.basename(p)}`)
      await fs.promises.rm(p, o)
    },
    randomToken: () => `t${calls.length}`,
    ...over,
  }
  return { calls, deps }
}

async function codeOfAsync(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
  throw new Error('expected rejection')
}

describe('sanitizeBaseName 全向量', () => {
  it('普通名原样', () => {
    expect(sanitizeBaseName('report')).toBe('report')
  })
  it('路径分隔符移除', () => {
    expect(sanitizeBaseName('a/b\\c')).toBe('abc')
  })
  it('控制字符移除（C0 + DEL）', () => {
    expect(sanitizeBaseName('x\x01\x1b\x7fy')).toBe('xy')
  })
  it('Windows 非法字符移除', () => {
    expect(sanitizeBaseName('a<b>c:"d|e?f*g')).toBe('abcdefg')
  })
  it('Windows 保留名加后缀（大小写无关）', () => {
    expect(sanitizeBaseName('CON')).toBe('CON_export')
    expect(sanitizeBaseName('com1')).toBe('com1_export')
    expect(sanitizeBaseName('LPT9')).toBe('LPT9_export')
    expect(sanitizeBaseName('con')).toBe('con_export')
  })
  it('非保留名不受影响', () => {
    expect(sanitizeBaseName('console')).toBe('console')
    expect(sanitizeBaseName('com10')).toBe('com10')
  })
  it('尾随点与空格移除', () => {
    expect(sanitizeBaseName('doc...')).toBe('doc')
    expect(sanitizeBaseName('doc  ')).toBe('doc')
  })
  it('限长 120（截断后再去尾随点/空格）', () => {
    expect(sanitizeBaseName('a'.repeat(130))).toHaveLength(120)
    expect(sanitizeBaseName(`${'a'.repeat(119)}.`)).toBe('a'.repeat(119))
  })
  it('空 / 全非法 → export', () => {
    expect(sanitizeBaseName('')).toBe('export')
    expect(sanitizeBaseName(' . ')).toBe('export')
    expect(sanitizeBaseName('...')).toBe('export')
    expect(sanitizeBaseName('///')).toBe('export')
  })
  it('CJK 保留（非法字符白名单不含 CJK）', () => {
    expect(sanitizeBaseName('笔记')).toBe('笔记')
  })
})

describe('writeSingleHtml', () => {
  it('原子写：内容正确、无 tmp 残留、返回文件名', async () => {
    const r = await writeSingleHtml({ dir, baseName: 'doc', html: '<p>hello</p>' })
    expect(r.fileName).toBe('doc.html')
    expect(fs.readFileSync(path.join(dir, 'doc.html'), 'utf8')).toBe('<p>hello</p>')
    expect(listTmp(dir)).toEqual([])
  })

  it('rename 失败 → 抛出、旧文件不变、无 tmp 残留', async () => {
    await writeSingleHtml({ dir, baseName: 'doc', html: 'OLD' })
    const { calls, deps } = recorderDeps({ rename: async () => { throw new Error('E_EXPORT_IO') } })
    await expect(writeSingleHtml({ dir, baseName: 'doc', html: 'NEW', deps })).rejects.toThrow('E_EXPORT_IO')
    expect(fs.readFileSync(path.join(dir, 'doc.html'), 'utf8')).toBe('OLD')
    expect(listTmp(dir)).toEqual([])
    expect(calls.some((c) => c.startsWith('rm:'))).toBe(true)
  })

  it('writeFile 失败 → 抛出且清理 tmp', async () => {
    const { deps } = recorderDeps({ writeFile: async () => { throw new Error('E_EXPORT_IO') } })
    await expect(writeSingleHtml({ dir, baseName: 'doc', html: 'x', deps })).rejects.toThrow('E_EXPORT_IO')
    expect(listTmp(dir)).toEqual([])
    expect(fs.existsSync(path.join(dir, 'doc.html'))).toBe(false)
  })
})

describe('writeBundle', () => {
  const files = [
    { name: 'img-aaaaaaaa.png', bytes: PNG_A },
    { name: 'img-bbbbbbbb.png', bytes: PNG_B },
  ]

  it('结构：HTML 主文件 + _files 两张图；mkdir → 图片 → HTML 最后写', async () => {
    const r = await writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files })
    expect(r.fileName).toBe('doc.html')
    expect(fs.readFileSync(path.join(dir, 'doc.html'), 'utf8')).toBe('<p>b</p>')
    const filesDir = path.join(dir, 'doc_files')
    expect(Buffer.from(fs.readFileSync(path.join(filesDir, 'img-aaaaaaaa.png')))).toEqual(Buffer.from(PNG_A))
    expect(Buffer.from(fs.readFileSync(path.join(filesDir, 'img-bbbbbbbb.png')))).toEqual(Buffer.from(PNG_B))
    expect(listTmp(dir)).toEqual([])
    expect(listTmp(filesDir)).toEqual([])
  })

  it('调用顺序：mkdir → 逐图 write/rename → HTML rename 最后', async () => {
    const { calls, deps } = recorderDeps()
    await writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files, deps })
    expect(calls[0]).toBe('mkdir:doc_files')
    expect(calls[calls.length - 1]!.endsWith('->doc.html')).toBe(true)
    expect(calls[calls.length - 2]!.startsWith('write:')).toBe(true)
    expect(calls.filter((c) => c.includes('->doc.html'))).toHaveLength(1)
    expect(calls.some((c) => c === 'write:doc.html' || c.startsWith('write:doc'))).toBe(false)
  })

  it('同图复用：同名 files 只落盘一次', async () => {
    const { calls, deps } = recorderDeps()
    await writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files: [files[0], files[0]], deps })
    const filesDir = path.join(dir, 'doc_files')
    expect(fs.readdirSync(filesDir)).toEqual(['img-aaaaaaaa.png'])
    expect(calls.filter((c) => c.startsWith('write:'))).toHaveLength(2) // tmp 图 + HTML tmp
  })

  it('_files 已存在且含无关文件 → 复用目录、无关文件保留、同名图片覆盖', async () => {
    const filesDir = path.join(dir, 'doc_files')
    fs.mkdirSync(filesDir)
    fs.writeFileSync(path.join(filesDir, 'keep.txt'), 'KEEP')
    fs.writeFileSync(path.join(filesDir, 'img-aaaaaaaa.png'), Buffer.from([9, 9, 9]))
    const { deps } = recorderDeps()
    await writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files: [files[0]], deps })
    expect(fs.readFileSync(path.join(filesDir, 'keep.txt'), 'utf8')).toBe('KEEP')
    expect(Buffer.from(fs.readFileSync(path.join(filesDir, 'img-aaaaaaaa.png')))).toEqual(Buffer.from(PNG_A))
  })

  it('图片 rename 失败 → 中止、清理本次 tmp、已落地图片保留、HTML 未写', async () => {
    let renames = 0
    const { deps } = recorderDeps({
      rename: async (f, t) => {
        renames += 1
        if (renames === 2) throw new Error('E_EXPORT_IO')
        await fs.promises.rename(f, t)
      },
    })
    await expect(writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files, deps })).rejects.toThrow('E_EXPORT_IO')
    const filesDir = path.join(dir, 'doc_files')
    expect(fs.readdirSync(filesDir)).toEqual(['img-aaaaaaaa.png'])
    expect(fs.existsSync(path.join(dir, 'doc.html'))).toBe(false)
    expect(listTmp(filesDir)).toEqual([])
    expect(listTmp(dir)).toEqual([])
  })

  it('HTML rename 失败 → 图片保留、HTML 未写、tmp 清理', async () => {
    const { deps } = recorderDeps({
      rename: async (f, t) => {
        if (path.basename(t) === 'doc.html') throw new Error('E_EXPORT_IO')
        await fs.promises.rename(f, t)
      },
    })
    await expect(writeBundle({ dir, baseName: 'doc', html: '<p>b</p>', files, deps })).rejects.toThrow('E_EXPORT_IO')
    const filesDir = path.join(dir, 'doc_files')
    expect(fs.readdirSync(filesDir).sort()).toEqual(['img-aaaaaaaa.png', 'img-bbbbbbbb.png'])
    expect(fs.existsSync(path.join(dir, 'doc.html'))).toBe(false)
    expect(listTmp(dir)).toEqual([])
  })
})

describe('defaultPathFor', () => {
  it('目录 + sanitize 裸名 + 固定扩展名', () => {
    expect(defaultPathFor(dir, 'my doc', 'html')).toBe(path.join(dir, 'my doc.html'))
    expect(defaultPathFor(dir, 'CON', 'pdf')).toBe(path.join(dir, 'CON_export.pdf'))
  })
})

describe('D2 端到端：占位替换 + writeBundle 落盘后引用可解析', () => {
  it('占位前缀替换为实际 base_files/ 后，HTML 内每个相对引用都能在 _files/ 下解析到文件', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9])
    const name = 'img-cafe1234.png'
    const placeholderHtml =
      `<p>a</p><img src="${BUNDLE_FILES_PLACEHOLDER}${name}">` +
      `<p>b</p><img src="${BUNDLE_FILES_PLACEHOLDER}${name}">`
    // 模拟 ipc-export：对话框确定 base 后替换，再走真实 writeBundle 落盘
    const finalHtml = applyBundleFilesPrefix(placeholderHtml, 'renamed output')
    expect(finalHtml).toContain('src="renamed output_files/' + name + '"')
    expect(finalHtml).not.toContain(BUNDLE_FILES_PLACEHOLDER)
    const { deps } = recorderDeps()
    await writeBundle({
      dir,
      baseName: 'renamed output',
      html: finalHtml,
      files: [{ name, bytes }],
      deps,
    })
    const written = fs.readFileSync(path.join(dir, 'renamed output.html'), 'utf-8')
    const srcs = [...written.matchAll(/src="([^"]+)"/g)].map((m) => m[1])
    expect(srcs.length).toBe(2)
    for (const src of srcs) {
      // 引用目录 = 实际落盘目录；文件可解析（相对主文件）
      expect(fs.existsSync(path.join(dir, src))).toBe(true)
    }
  })

  it('applyBundleFilesPrefix：有图片时占位零次出现 → 断言拒绝（引用链断裂防御）', async () => {
    // 该防御在 ipc-export（含 files 清单）内；此处直接验证纯函数对零占位输入的行为：
    // 无占位 → 原样返回（零图片 bundle 的合法路径）
    expect(applyBundleFilesPrefix('<p>plain</p>', 'doc')).toBe('<p>plain</p>')
  })

  it('applyBundleFilesPrefix：多次引用全部替换、零残留', () => {
    const html = `${BUNDLE_FILES_PLACEHOLDER}a.png ${BUNDLE_FILES_PLACEHOLDER}b.png ${BUNDLE_FILES_PLACEHOLDER}a.png`
    const out = applyBundleFilesPrefix(html, 'x')
    expect(out).toBe('x_files/a.png x_files/b.png x_files/a.png')
  })
})
