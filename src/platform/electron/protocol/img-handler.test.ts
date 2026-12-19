// ============================================================================
// img-handler.test.ts —— oncepad-img 协议 handler（M3-a，方案 §1.1）
//
// 覆盖（依赖注入假 readBytes，不碰真实文件系统；fsReadBytes 单独用临时目录验）：
//   - 200 + 响应头：Content-Type 按扩展名、nosniff、no-store、不返回 ACAO
//   - SVG 额外 Content-Security-Policy: sandbox
//   - 403：路径穿越（编码变体）、非图片扩展名（note 与 doc）、非法 host
//   - 404：文件不存在 / 是目录（readBytes 返回 null）
//   - ENOTDIR：noteRoot/<noteId> 是文件（非目录）→ 路径含非目录段 → 404（P3-2）
//   - 500：readBytes 抛非 ENOENT 类错误（如 EACCES）
//   - 413：文件超过 maxBytes 上限（P2-1 大小护栏；注入小上限 + 小文件触发，
//     不造真大文件）；恰等于上限放行；超限不读文件体（spy 断言 readFile 未调）
//   - note 分支交给 readBytes 的绝对路径 = resolve(noteRoot, noteId, fileName)
//   - fsReadBytes：正常文件 / 不存在 / 目录
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fsp from 'node:fs/promises'
import { createImgHandler, fsReadBytes } from './img-handler'

const NOTE_ROOT = path.join(os.tmpdir(), 'oncepad-img-handler-test-assets')

function makeHandler(readBytes: (p: string) => Promise<Uint8Array | null>) {
  return createImgHandler({ noteRoot: NOTE_ROOT, readBytes })
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

// ============================================================================
// 200 与响应头
// ============================================================================

describe('img handler — 200 与响应头', () => {
  it('note PNG → 200 + Content-Type/nosniff/no-store，body 一致', async () => {
    const readBytes = vi.fn(async () => PNG_BYTES)
    const handler = makeHandler(readBytes)
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    // 契约：不返回 Access-Control-Allow-Origin
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG_BYTES)
    // 交给 readBytes 的是 noteRoot 下的解析路径
    expect(readBytes).toHaveBeenCalledWith(path.resolve(NOTE_ROOT, 'n1', 'a.png'))
  })

  it('SVG → 额外 Content-Security-Policy: sandbox', async () => {
    const handler = makeHandler(async () => new Uint8Array([1]))
    const res = await handler(new Request('oncepad-img://note/n1/a.svg'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(res.headers.get('Content-Security-Policy')).toBe('sandbox')
  })

  it('非 SVG 不带 CSP sandbox 头', async () => {
    const handler = makeHandler(async () => PNG_BYTES)
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.headers.get('Content-Security-Policy')).toBeNull()
  })

  it('各扩展名 Content-Type 映射', async () => {
    const handler = makeHandler(async () => PNG_BYTES)
    const cases: Array<[string, string]> = [
      ['a.png', 'image/png'],
      ['a.jpg', 'image/jpeg'],
      ['a.jpeg', 'image/jpeg'],
      ['a.gif', 'image/gif'],
      ['a.webp', 'image/webp'],
      ['a.bmp', 'image/bmp'],
      ['a.avif', 'image/avif'],
      ['a.ico', 'image/x-icon'],
    ]
    for (const [file, mime] of cases) {
      const res = await handler(new Request(`oncepad-img://note/n1/${file}`))
      expect(res.status).toBe(200)
      expect(res.headers.get('Content-Type'), file).toBe(mime)
    }
  })

  it('大写扩展名 → 200 且 Content-Type 按小写映射', async () => {
    const handler = makeHandler(async () => PNG_BYTES)
    const res = await handler(new Request('oncepad-img://note/n1/PHOTO.PNG'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
  })

  it('doc URI → 200，readBytes 收到解码后的绝对路径', async () => {
    const abs = 'C:/Users/x/我的 图片.png'
    const readBytes = vi.fn(async () => PNG_BYTES)
    const handler = makeHandler(readBytes)
    const res = await handler(new Request(`oncepad-img://doc/${encodeURIComponent(abs)}`))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(readBytes).toHaveBeenCalledWith(abs)
  })
})

// ============================================================================
// 403 / 404 / 500
// ============================================================================

describe('img handler — 错误状态码', () => {
  it('note 编码穿越 %2e%2e%2f → 403 且不读文件', async () => {
    const readBytes = vi.fn(async () => PNG_BYTES)
    const handler = makeHandler(readBytes)
    const res = await handler(new Request('oncepad-img://note/n1/%2e%2e%2fsecret.png'))
    expect(res.status).toBe(403)
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('note 反斜杠穿越 ..%5c → 403', async () => {
    const handler = makeHandler(async () => PNG_BYTES)
    const res = await handler(new Request('oncepad-img://note/n1/..%5csecret.png'))
    expect(res.status).toBe(403)
  })

  it('note 非图片扩展名 → 403 且不读文件', async () => {
    const readBytes = vi.fn(async () => PNG_BYTES)
    const handler = makeHandler(readBytes)
    const res = await handler(new Request('oncepad-img://note/n1/evil.exe'))
    expect(res.status).toBe(403)
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('doc 非图片扩展名 → 403', async () => {
    const readBytes = vi.fn(async () => PNG_BYTES)
    const handler = makeHandler(readBytes)
    const res = await handler(new Request(`oncepad-img://doc/${encodeURIComponent('C:/x/a.exe')}`))
    expect(res.status).toBe(403)
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('非法 host → 403', async () => {
    const handler = makeHandler(async () => PNG_BYTES)
    const res = await handler(new Request('oncepad-img://foo/a.png'))
    expect(res.status).toBe(403)
  })

  it('note 文件不存在（readBytes null）→ 404', async () => {
    const handler = makeHandler(async () => null)
    const res = await handler(new Request('oncepad-img://note/n1/missing.png'))
    expect(res.status).toBe(404)
  })

  it('note 目标是目录（readBytes null）→ 404', async () => {
    const handler = makeHandler(async () => null)
    const res = await handler(new Request('oncepad-img://note/n1/subdir.png'))
    expect(res.status).toBe(404)
  })

  it('doc 不存在 / 是目录（readBytes null）→ 404', async () => {
    const handler = makeHandler(async () => null)
    const res = await handler(new Request(`oncepad-img://doc/${encodeURIComponent('/home/x/gone.png')}`))
    expect(res.status).toBe(404)
  })

  it('readBytes 抛 EACCES → 500（不向渲染层泄漏细节，状态码兜底）', async () => {
    const err = Object.assign(new Error('permission denied'), { code: 'EACCES' })
    const handler = makeHandler(async () => {
      throw err
    })
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.status).toBe(500)
  })
})

// ============================================================================
// 413 大小护栏（P2-1）：默认 readBytes（真实 fsReadBytes）+ 注入小 maxBytes，
// 用 20 字节小文件触发，不造真大文件
// ============================================================================

describe('img handler — 413 大小护栏（P2-1）', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-img-max-'))
    await fsp.mkdir(path.join(dir, 'n1'))
  })

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })

  it('文件超过 maxBytes → 413（错误响应头与现有一致：nosniff / no-store）', async () => {
    await fsp.writeFile(path.join(dir, 'n1', 'a.png'), new Uint8Array(20))
    const handler = createImgHandler({ noteRoot: dir, maxBytes: 10 })
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.status).toBe(413)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('恰等于 maxBytes → 200 放行（上限是 > 拒绝，= 放行）', async () => {
    await fsp.writeFile(path.join(dir, 'n1', 'a.png'), new Uint8Array(20))
    const handler = createImgHandler({ noteRoot: dir, maxBytes: 20 })
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.status).toBe(200)
    expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(20)
  })

  it('超限不读文件体：EBIGFILE 在 readFile 之前抛出（readFile 未被调用）', async () => {
    await fsp.writeFile(path.join(dir, 'n1', 'a.png'), new Uint8Array(20))
    const spy = vi.spyOn(fsp, 'readFile')
    try {
      const handler = createImgHandler({ noteRoot: dir, maxBytes: 10 })
      const res = await handler(new Request('oncepad-img://note/n1/a.png'))
      expect(res.status).toBe(413)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

// ============================================================================
// ENOTDIR 覆盖（P3-2）：noteRoot/<noteId> 是文件（非目录）→ 真实 fs 的 stat
// 抛 ENOTDIR（路径含非目录段）→ fsReadBytes 返回 null → 404。
// 锚定用例：若把 ENOTDIR 变异为抛错（→ 500），此用例应变红。
// ============================================================================

describe('img handler — ENOTDIR（noteId 段是文件）', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-enotdir-'))
  })

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })

  it('noteRoot/<noteId> 是文件 → 请求 note/<noteId>/a.png → 404', async () => {
    await fsp.writeFile(path.join(dir, 'n1'), 'not-a-directory')
    const handler = createImgHandler({ noteRoot: dir }) // 默认 fsReadBytes（真实 fs）
    const res = await handler(new Request('oncepad-img://note/n1/a.png'))
    expect(res.status).toBe(404)
  })

  it('fsReadBytes：路径含非目录段（ENOTDIR）→ null', async () => {
    const file = path.join(dir, 'afile')
    await fsp.writeFile(file, 'not-a-directory')
    expect(await fsReadBytes(path.join(file, 'inner.png'))).toBeNull()
  })
})

// ============================================================================
// fsReadBytes 默认实现（真实临时目录）
// ============================================================================

describe('fsReadBytes 默认实现', () => {
  let dir: string

  async function setup(): Promise<void> {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-fsread-'))
  }

  it('正常文件 → 字节一致', async () => {
    await setup()
    const file = path.join(dir, 'a.png')
    await fsp.writeFile(file, PNG_BYTES)
    const bytes = await fsReadBytes(file)
    expect(bytes).toEqual(PNG_BYTES)
  })

  it('不存在 → null', async () => {
    await setup()
    expect(await fsReadBytes(path.join(dir, 'nope.png'))).toBeNull()
  })

  it('目录 → null', async () => {
    await setup()
    const sub = path.join(dir, 'subdir.png')
    await fsp.mkdir(sub)
    expect(await fsReadBytes(sub)).toBeNull()
  })
})
