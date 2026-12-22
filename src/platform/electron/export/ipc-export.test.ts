// ============================================================================
// platform/electron/export/ipc-export.test.ts —— 导出 IPC 契约（方案 v1 §4.4 / §11.1）
//
// 必测：恰注册 1 个 invoke（通道 = export:run）；非属主 → FORBIDDEN 且零副作用；
// 入参畸形各错误码；busy；三 target 分派（含 pdf 先打印后对话框）；取消零写盘；
// IO 错误码；日志白名单（不含标题 / 路径 / 正文探针串）。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runExport, registerExportIpc, type ExportIpcEnv, type ExportIpcEvent } from './ipc-export'
import { resolveExportImages } from './resolve-images'
import { BUNDLE_FILES_PLACEHOLDER, ExportError } from '../../../core/export/images'
import { MAX_EXPORT_CHARS } from '../../../core/export/limits'
import { EXPORT_CHANNELS } from '../../../core/export/port'
import type { ExportRequest, ExportResult } from '../../../core/export/types'

const NONCE = 'abcdef0123456789'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1])
const alias1 = `oncepad-export-img://${NONCE}/1`

const fakeEvent: ExportIpcEvent = { sender: {}, senderFrame: {} }

interface CallRecord {
  resolve: number
  writeSingle: number
  writeBundle: number
  renderPdf: number
  dialog: number
  atomic: number
  order: string[]
  bundleFiles: number
  atomicBytes: Uint8Array | null
  dialogOpts: Record<string, unknown> | null
  bundleHtml: string | null
  singleHtml: string | null
  renderPdfHtml: string | null
}

let dir: string
let invokeHandlers: Map<string, (event: ExportIpcEvent, ...args: unknown[]) => unknown>
let logs: string[]
let trusted: boolean
let saveCanceled: boolean
let savePath: string
let calls: CallRecord
let writtenFiles: Map<string, Uint8Array>
let holdResolve: boolean
let releaseResolve: (() => void) | null
let nowCounter: number

function makeImages(n: number): Array<{ alias: string; mime: string; ext: string; bytes: Uint8Array }> {
  return Array.from({ length: n }, (_, i) => ({
    alias: `oncepad-export-img://${NONCE}/${i + 1}`,
    mime: 'image/png',
    ext: 'png',
    bytes: PNG,
  }))
}

function makeRequest(overrides: Record<string, unknown> = {}): ExportRequest {
  return {
    intent: {
      schemaVersion: 1,
      title: 'SECRET_TITLE',
      lang: 'zh-CN',
      bodyHtml: `<p>SECRET_BODY</p><img src="${alias1}">`,
      style: { mode: 'theme', cssVars: { '--a': '#ffffff' }, css: '', pageCss: '' },
      images: [{ alias: alias1, mime: 'image/png', ext: 'png', bytes: PNG }],
      notices: [{ kind: 'img-unreadable', count: 1 }],
      stats: { chars: 5, images: 1, diagrams: 0, diagramsDegraded: 0, mathTokens: 0, katex: false },
    },
    target: { kind: 'html-single' },
    suggestedName: 'SECRET_PATH doc',
    ...overrides,
  } as ExportRequest
}

function setup(over: Partial<ExportIpcEnv> = {}): void {
  invokeHandlers = new Map()
  logs = []
  calls = {
    resolve: 0,
    writeSingle: 0,
    writeBundle: 0,
    renderPdf: 0,
    dialog: 0,
    atomic: 0,
    order: [],
    bundleFiles: -1,
    atomicBytes: null,
    dialogOpts: null,
    bundleHtml: null,
    singleHtml: null,
    renderPdfHtml: null,
  }
  writtenFiles = new Map()
  trusted = true
  saveCanceled = false
  savePath = path.join(dir, 'doc.html')
  holdResolve = false
  releaseResolve = null
  nowCounter = 0
  registerExportIpc({
    registerIpc: (ch, h) => {
      invokeHandlers.set(ch, h as never)
    },
    isTrustedSender: () => trusted,
    dialog: {
      showSaveDialog: async (_owner, opts) => {
        calls.dialog += 1
        calls.order.push('dialog')
        calls.dialogOpts = opts as Record<string, unknown>
        return saveCanceled ? { canceled: true } : { canceled: false, filePath: savePath }
      },
    },
    ownerWindow: () => ({ id: 1 }),
    defaultDir: () => dir,
    resolveImages: async (intent, deps, target) => {
      calls.resolve += 1
      calls.order.push('resolve')
      if (holdResolve) await new Promise<void>((r) => { releaseResolve = r })
      return resolveExportImages(intent, deps, target)
    },
    writeSingleHtml: async (o) => {
      calls.writeSingle += 1
      calls.order.push('writeSingle')
      calls.singleHtml = o.html
      return { fileName: `${o.baseName}.html` }
    },
    writeBundle: async (o) => {
      calls.writeBundle += 1
      calls.order.push('writeBundle')
      calls.bundleFiles = o.files.length
      calls.bundleHtml = o.html
      return { fileName: `${o.baseName}.html` }
    },
    renderPdf: async (input) => {
      calls.renderPdf += 1
      calls.order.push('renderPdf')
      calls.renderPdfHtml = input.html
      return new Uint8Array(Buffer.from('PDFX'))
    },
    log: (line) => {
      logs.push(line)
    },
    now: () => {
      nowCounter += 1
      return nowCounter
    },
    pathJoin: (...parts) => path.join(...parts),
    pathDirname: (p) => path.dirname(p),
    pathBasename: (p) => path.basename(p),
    fsWriteFileAtomic: async (p, b) => {
      calls.atomic += 1
      calls.order.push('atomic')
      calls.atomicBytes = b
      writtenFiles.set(p, b)
    },
    ...over,
  })
}

function invoke(req: unknown): Promise<unknown> {
  return invokeHandlers.get(EXPORT_CHANNELS.run)!(fakeEvent, req) as Promise<unknown>
}

async function resultOf(pending: Promise<unknown>): Promise<ExportResult> {
  return (await pending) as ExportResult
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-ipc-export-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('通道注册（D-M6-11）', () => {
  it('恰注册 1 个 invoke，通道名 = export:run', () => {
    setup()
    expect(invokeHandlers.size).toBe(1)
    expect([...invokeHandlers.keys()]).toEqual([EXPORT_CHANNELS.run])
    expect(EXPORT_CHANNELS.run).toBe('export:run')
  })
})

describe('sender 鉴权（§4.4）', () => {
  it('不可信 → E_EXPORT_FORBIDDEN_SENDER 且零副作用（零写盘 / 零对话框 / 零打印）', async () => {
    setup()
    trusted = false
    const r = await resultOf(invoke(makeRequest()))
    expect(r).toEqual({ ok: false, code: 'E_EXPORT_FORBIDDEN_SENDER' })
    expect(calls.resolve).toBe(0)
    expect(calls.writeSingle).toBe(0)
    expect(calls.writeBundle).toBe(0)
    expect(calls.renderPdf).toBe(0)
    expect(calls.dialog).toBe(0)
    expect(calls.atomic).toBe(0)
    expect(writtenFiles.size).toBe(0)
    expect(logs).toEqual(['[export] kind=sender-rejected channel=export:run'])
  })
})

describe('入参校验（§9：不信任渲染层）', () => {
  it('非对象 / schemaVersion≠1 / kind 非法 / suggestedName 非字符串 → E_EXPORT_BAD_REQUEST', async () => {
    setup()
    expect(await resultOf(invoke(null))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(await resultOf(invoke('str'))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    const badVersion = makeRequest()
    ;(badVersion.intent as unknown as Record<string, unknown>).schemaVersion = 2
    expect(await resultOf(invoke(badVersion))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(await resultOf(invoke(makeRequest({ target: { kind: 'png' } })))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(await resultOf(invoke(makeRequest({ suggestedName: 5 })))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
  })

  it('别名格式坏 → E_EXPORT_IMG_ALIAS', async () => {
    setup()
    const req = makeRequest()
    req.intent.images = [{ alias: 'not-an-alias', mime: 'image/png', ext: 'png', bytes: PNG }]
    expect(await resultOf(invoke(req))).toMatchObject({ ok: false, code: 'E_EXPORT_IMG_ALIAS' })
  })

  it('图片数量 201 / 单图超 20MB → E_EXPORT_TOO_LARGE', async () => {
    setup()
    const many = makeRequest()
    many.intent.images = makeImages(201)
    expect(await resultOf(invoke(many))).toMatchObject({ ok: false, code: 'E_EXPORT_TOO_LARGE' })
    const big = makeRequest()
    big.intent.images = [{ alias: alias1, mime: 'image/png', ext: 'png', bytes: new Uint8Array(20 * 1024 * 1024 + 1) }]
    expect(await resultOf(invoke(big))).toMatchObject({ ok: false, code: 'E_EXPORT_TOO_LARGE' })
  })

  it('pdf 缺 pdf 选项 / pdf 选项畸形 → E_EXPORT_BAD_REQUEST', async () => {
    setup()
    expect(await resultOf(invoke(makeRequest({ target: { kind: 'pdf' } })))).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(
      await resultOf(invoke(makeRequest({ target: { kind: 'pdf', pdf: { paper: 'A4', landscape: 'x', headerFooter: true, outline: true } } }))),
    ).toMatchObject({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
  })

  it('意图字节超 200MB（byteLength 上界近似）→ E_EXPORT_TOO_LARGE 且零副作用', async () => {
    // 真实分配 8 字节的 Uint8Array 子类，覆写 byteLength 报 210MB：
    // 单图 length 校验（≤20MB）照常通过，命中 runExport 入口的意图字节校验
    class FakeHugeBytes extends Uint8Array {
      get byteLength(): number {
        return 210 * 1024 * 1024
      }
    }
    setup()
    const req = makeRequest()
    req.intent.images = [{ alias: alias1, mime: 'image/png', ext: 'png', bytes: new FakeHugeBytes(8) }]
    const r = await resultOf(invoke(req))
    expect(r).toEqual({ ok: false, code: 'E_EXPORT_TOO_LARGE' })
    expect(calls.resolve).toBe(0)
    expect(calls.dialog).toBe(0)
    expect(calls.renderPdf).toBe(0)
    expect(calls.atomic).toBe(0)
    expect(writtenFiles.size).toBe(0)
    expect(logs[0]).toContain('code=E_EXPORT_TOO_LARGE')
  })
})

describe('busy 单飞（D-M6-11）', () => {
  it('进行中再次调用 → E_EXPORT_BUSY；首次完成后复位', async () => {
    setup()
    holdResolve = true
    const first = invoke(makeRequest({ target: { kind: 'html-bundle' } }))
    const second = await resultOf(invoke(makeRequest()))
    expect(second).toEqual({ ok: false, code: 'E_EXPORT_BUSY' })
    expect(logs.some((l) => l.includes('code=E_EXPORT_BUSY') && l.includes('fmt=html-single'))).toBe(true)
    releaseResolve!()
    holdResolve = false
    await first
    const third = await resultOf(invoke(makeRequest()))
    expect(third.ok).toBe(true)
  })
})

describe('三 target 分派', () => {
  it('html-single：resolve → dialog → writeSingle；dialog filters/defaultPath 正确', async () => {
    setup()
    const r = (await resultOf(invoke(makeRequest()))) as Extract<ExportResult, { ok: true; canceled: false }>
    expect(r.ok).toBe(true)
    expect(r.canceled).toBe(false)
    expect(r.fileName).toBe('doc.html')
    expect(calls.order).toEqual(['resolve', 'dialog', 'writeSingle'])
    expect(calls.dialogOpts).toMatchObject({ filters: [{ name: 'HTML', extensions: ['html'] }] })
    // suggestedName 中间空格合法保留；defaultDir = 测试临时目录
    expect(calls.dialogOpts!.defaultPath).toBe(path.join(dir, 'SECRET_PATH doc.html'))
    expect(logs[0]).toMatch(/^\[export\] fmt=html-single mode=theme bytes=\d+ imgs=1 diag=0 ms=\d+ code=ok$/)
  })

  it('html-bundle：writeBundle 收 files；不触碰 writeSingleHtml', async () => {
    setup({
      writeSingleHtml: async () => {
        throw new Error('should not be called')
      },
    })
    savePath = path.join(dir, 'bundle.html')
    const r = await resultOf(invoke(makeRequest({ target: { kind: 'html-bundle' } })))
    expect(r).toMatchObject({ ok: true, canceled: false, fileName: 'bundle.html' })
    expect(calls.order).toEqual(['resolve', 'dialog', 'writeBundle'])
    expect(calls.bundleFiles).toBe(1)
  })

  it('D2 改名：保存对话框改名后 writeBundle 收到的 HTML 引用实际 base_files/ 且零占位', async () => {
    setup()
    savePath = path.join(dir, 'renamed-output.html')
    const r = await resultOf(invoke(makeRequest({ target: { kind: 'html-bundle' } })))
    expect(r).toMatchObject({ ok: true })
    const imgName = `img-${createHash('sha1').update(PNG).digest('hex').slice(0, 8)}.png`
    expect(calls.bundleHtml).toContain(`src="renamed-output_files/${imgName}"`)
    expect(calls.bundleHtml).not.toContain(BUNDLE_FILES_PLACEHOLDER)
    // 建议名（SECRET_PATH doc）不得残留在引用目录里
    expect(calls.bundleHtml).not.toContain('SECRET_PATH doc_files/')
  })

  it('D2 不改名：引用目录 = 建议名 sanitize 后的 base_files/（不回归）', async () => {
    setup()
    savePath = path.join(dir, 'SECRET_PATH doc.html')
    await resultOf(invoke(makeRequest({ target: { kind: 'html-bundle' } })))
    const imgName = `img-${createHash('sha1').update(PNG).digest('hex').slice(0, 8)}.png`
    expect(calls.bundleHtml).toContain(`src="SECRET_PATH doc_files/${imgName}"`)
    expect(calls.bundleHtml).not.toContain(BUNDLE_FILES_PLACEHOLDER)
  })

  it('D2 零图片 bundle：HTML 无占位可正常写出', async () => {
    setup()
    const req = makeRequest({ target: { kind: 'html-bundle' } })
    req.intent.bodyHtml = '<p>no images</p>'
    req.intent.images = []
    const r = await resultOf(invoke(req))
    expect(r).toMatchObject({ ok: true })
    expect(calls.bundleHtml).not.toContain(BUNDLE_FILES_PLACEHOLDER)
    expect(calls.bundleHtml).toContain('<p>no images</p>')
  })

  it('pdf：先 renderPdf 再 dialog 再原子写（§7.4）', async () => {
    setup()
    savePath = path.join(dir, 'doc.pdf')
    const req = makeRequest({
      target: { kind: 'pdf', pdf: { paper: 'A4', landscape: false, headerFooter: true, outline: true } },
    })
    const r = (await resultOf(invoke(req))) as Extract<ExportResult, { ok: true; canceled: false }>
    expect(r.ok).toBe(true)
    expect(r.fileName).toBe('doc.pdf')
    expect(calls.order).toEqual(['resolve', 'renderPdf', 'dialog', 'atomic'])
    expect(Array.from(calls.atomicBytes!)).toEqual(Array.from(Buffer.from('PDFX')))
    expect(writtenFiles.size).toBe(1)
    expect(logs[0]).toMatch(/^\[export\] fmt=pdf mode=theme bytes=4 imgs=1 diag=0 ms=\d+ code=ok$/)
  })

  it('用户改名后错误扩展名被剥离并固定追加正确扩展名', async () => {
    setup()
    savePath = path.join(dir, 'weird.name.pdf')
    const r = (await resultOf(invoke(makeRequest()))) as Extract<ExportResult, { ok: true; canceled: false }>
    expect(r.fileName).toBe('weird.name.html')
  })
})

describe('取消与失败', () => {
  it('对话框取消 → { ok:true, canceled:true } 且零写盘', async () => {
    setup()
    saveCanceled = true
    const r = await resultOf(invoke(makeRequest()))
    expect(r).toEqual({ ok: true, canceled: true })
    expect(calls.writeSingle).toBe(0)
    expect(calls.atomic).toBe(0)
    expect(logs[0]).toContain('code=ok')
  })

  it('写盘抛普通 Error → E_EXPORT_IO', async () => {
    setup({
      writeSingleHtml: async () => {
        throw new Error('disk dead')
      },
    })
    const r = await resultOf(invoke(makeRequest()))
    expect(r).toEqual({ ok: false, code: 'E_EXPORT_IO' })
    expect(logs[0]).toContain('code=E_EXPORT_IO')
  })

  it('resolveImages 抛 ExportError → 错误码直透', async () => {
    setup({
      resolveImages: () => {
        throw new ExportError('E_EXPORT_IMG_ALIAS')
      },
    })
    const r = await resultOf(invoke(makeRequest()))
    expect(r).toEqual({ ok: false, code: 'E_EXPORT_IMG_ALIAS' })
    expect(logs[0]).toContain('code=E_EXPORT_IMG_ALIAS')
  })
})

describe('日志白名单（§4.4 / §9）', () => {
  it('成功日志不含标题 / 正文 / 路径 / 别名探针串', async () => {
    setup()
    await resultOf(invoke(makeRequest()))
    const all = logs.join('\n')
    expect(all).not.toContain('SECRET_TITLE')
    expect(all).not.toContain('SECRET_BODY')
    expect(all).not.toContain('SECRET_PATH')
    expect(all).not.toContain(alias1)
  })
})

describe('runExport 直调（绕过 busy 包装）', () => {
  it('shape 校验失败返回错误码（防御自包含）', async () => {
    const logLines: string[] = []
    const env = { log: (l: string) => { logLines.push(l) }, now: () => 0 } as unknown as Parameters<typeof runExport>[1]
    const r = await runExport(null as unknown as ExportRequest, env, fakeEvent)
    expect(r).toEqual({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(logLines[0]).toContain('fmt=invalid')
  })
})

describe('终审 R1 修复（A-P2-1 / A-P2-4）', () => {
  it('A-P2-1：stats.chars 恰 MAX_EXPORT_CHARS 通过；+1 → E_EXPORT_BAD_REQUEST 且零副作用', async () => {
    setup()
    const okReq = makeRequest()
    okReq.intent.stats = { ...okReq.intent.stats, chars: MAX_EXPORT_CHARS }
    const ok = await resultOf(invoke(okReq))
    expect(ok.ok).toBe(true)
    expect(calls.resolve).toBe(1)

    setup()
    const badReq = makeRequest()
    badReq.intent.stats = { ...badReq.intent.stats, chars: MAX_EXPORT_CHARS + 1 }
    const bad = await resultOf(invoke(badReq))
    expect(bad).toEqual({ ok: false, code: 'E_EXPORT_BAD_REQUEST' })
    expect(calls.resolve).toBe(0)
    expect(calls.dialog).toBe(0)
    expect(calls.renderPdf).toBe(0)
    expect(calls.atomic).toBe(0)
    expect(writtenFiles.size).toBe(0)
    expect(logs[0]).toContain('code=E_EXPORT_BAD_REQUEST')
  })

  it('A-P2-4：日志 diag= 取 stats.diagrams（图表数），不再取 notices.length', async () => {
    setup()
    const req = makeRequest()
    req.intent.stats = { ...req.intent.stats, diagrams: 5 }
    await resultOf(invoke(req))
    expect(logs[0]).toMatch(/^\[export\] fmt=html-single mode=theme bytes=\d+ imgs=1 diag=5 ms=\d+ code=ok$/)
  })
})

describe('终审 R2 修复（B-P2-1：pageCss 不信任渲染层）', () => {
  it('pdf：产物 @page 规则由 pdf 选项重建，渲染层注入的 pageCss 整体失效', async () => {
    setup()
    savePath = path.join(dir, 'doc.pdf')
    const req = makeRequest({
      target: { kind: 'pdf', pdf: { paper: 'Letter', landscape: true, headerFooter: false, outline: false } },
    })
    req.intent.style.pageCss = '@page { size: A4 portrait; } </style><script>alert(1)</script><style>@page{}</style>'
    await resultOf(invoke(req))
    expect(calls.renderPdfHtml).not.toBeNull()
    expect(calls.renderPdfHtml).toContain('@page { size: Letter landscape; margin: 18mm 16mm; }')
    expect(calls.renderPdfHtml).not.toContain('</style><script>')
    expect(calls.renderPdfHtml).not.toContain('size: A4 portrait')
    expect(calls.renderPdfHtml!.split('@page')).toHaveLength(2)
  })

  it('html-single：非 PDF 形态 pageCss 置空，注入内容不进产物', async () => {
    setup()
    const req = makeRequest()
    req.intent.style.pageCss = '@page { size: A4 portrait; } </style><script>alert(1)</script>'
    await resultOf(invoke(req))
    expect(calls.singleHtml).not.toBeNull()
    expect(calls.singleHtml).not.toContain('@page')
    expect(calls.singleHtml).not.toContain('</style><script>')
  })
})
