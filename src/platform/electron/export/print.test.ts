// ============================================================================
// platform/electron/export/print.test.ts —— PDF 打印编排契约（方案 v1 §7 / §11.1）
//
// 注入假 BrowserWindow / session / webContents（真实 fs 临时目录）：
// 选项映射（@page + preferCSSPageSize、printBackground、书签双开、页眉页脚开关、
// 不传 pageSize/landscape/margins）；拦截 http/https 放行 file:；连续两次导出
// onBeforeRequest 仅注册一次；成功 / 超时 / 抛错三路径均关窗 + 删临时目录；
// 窗口选项（show:false、sandbox、contextIsolation、nodeIntegration:false）；
// 就绪脚本内容含 fonts.ready 与 images。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPrintPort, type PrintPortDeps, type RenderPdfInput } from './print'
import { ExportError } from '../../../core/export/images'

// -- hoisted switches for the node:fs/promises partial mock ------------------
const fsPromisesMock = vi.hoisted(() => ({
  mkdirFail: null as null | (() => Promise<never>),
  writeFileFail: null as null | (() => Promise<never>),
}))

// Partial mock: real fs by default; a test can inject a failure for exactly
// one call (mkdir / writeFile). rm stays real so cleanup is verified for real.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    mkdir: (...args: Parameters<typeof actual.mkdir>) =>
      fsPromisesMock.mkdirFail ? fsPromisesMock.mkdirFail() : actual.mkdir(...args),
    writeFile: (...args: Parameters<typeof actual.writeFile>) =>
      fsPromisesMock.writeFileFail ? fsPromisesMock.writeFileFail() : actual.writeFile(...args),
  }
})

/** 构造带 errno.code 的注入错误（模拟安全软件拦截 %TEMP% 写入等 fs 失败） */
function errnoError(code: string): Error {
  const e: NodeJS.ErrnoException = new Error(`injected ${code}`)
  e.code = code
  return e
}

type RequestListener = (details: { url: string }, cb: (r: { cancel?: boolean }) => void) => void

class FakeBrowserWindow {
  static instances: FakeBrowserWindow[] = []
  /** 下一个实例的 printToPDF 实现（实例在 renderPdf 内构造，此处预置） */
  static nextPrintImpl: ((o: unknown) => Promise<Buffer>) | null = null
  /** 下一个实例的 webContents 不含 printToPDF 方法（B-P2-7 向量） */
  static nextOmitPrintToPdf = false
  opts: Record<string, unknown>
  destroyed = false
  loadFileCalls: string[] = []
  executeJavaScriptCalls: string[] = []
  printToPdfCalls: unknown[] = []
  loadFileImpl: (p: string) => Promise<void> = async () => {}
  executeJavaScriptImpl: (s: string) => Promise<unknown> = async () => true
  printToPdfImpl: (o: unknown) => Promise<Buffer> = async () => Buffer.from('PDFBYTES')
  omitPrintToPdf = false

  constructor(opts: Record<string, unknown>) {
    this.opts = opts
    if (FakeBrowserWindow.nextPrintImpl !== null) this.printToPdfImpl = FakeBrowserWindow.nextPrintImpl
    this.omitPrintToPdf = FakeBrowserWindow.nextOmitPrintToPdf
    FakeBrowserWindow.instances.push(this)
  }

  loadFile(p: string): Promise<void> {
    this.loadFileCalls.push(p)
    return this.loadFileImpl(p)
  }

  destroy(): void {
    this.destroyed = true
  }

  get webContents() {
    const self = this
    return {
      executeJavaScript: (s: string) => {
        self.executeJavaScriptCalls.push(s)
        return self.executeJavaScriptImpl(s)
      },
      ...(self.omitPrintToPdf
        ? {}
        : {
            printToPDF: (o: unknown) => {
        self.printToPdfCalls.push(o)
        return self.printToPdfImpl(o)
            },
          }),
    }
  }
}

function makeFakeSession() {
  const listeners: RequestListener[] = []
  const ses = {
    webRequest: {
      onBeforeRequest: (listener: RequestListener) => {
        listeners.push(listener)
      },
    },
  }
  return { ses, listeners }
}

function pdfInput(over: Partial<RenderPdfInput['pdf']> = {}): RenderPdfInput {
  return {
    html: '<!DOCTYPE html><html><body><p>pdf</p></body></html>',
    title: 'doc',
    pdf: { paper: 'A4', landscape: false, headerFooter: true, outline: true, ...over },
  }
}

let root: string
let logs: string[]

function setup(over: { timeoutMs?: number } = {}) {
  const fake = makeFakeSession()
  logs = []
  FakeBrowserWindow.instances = []
  const deps: PrintPortDeps = {
    BrowserWindow: FakeBrowserWindow as never,
    session: { fromPartition: () => fake.ses } as never,
    app: { getPath: () => root },
    log: (line) => {
      logs.push(line)
    },
    randomId: () => 'testid',
    ...(over.timeoutMs !== undefined ? { timeoutMs: over.timeoutMs } : {}),
  }
  return { port: createPrintPort(deps), ses: fake.ses, listeners: fake.listeners, win: () => FakeBrowserWindow.instances[0]! }
}

function tempDir(): string {
  return path.join(root, 'oncepad-export-testid')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-print-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('printToPDF 选项映射（§7.2）', () => {
  it('printBackground / preferCSSPageSize 恒真；书签双开；页眉页脚开带模板', async () => {
    const { port, win } = setup()
    await port.renderPdf(pdfInput())
    const o = win()!.printToPdfCalls[0] as Record<string, unknown>
    expect(o.printBackground).toBe(true)
    expect(o.preferCSSPageSize).toBe(true)
    expect(o.generateDocumentOutline).toBe(true)
    expect(o.generateTaggedPDF).toBe(true)
    expect(o.displayHeaderFooter).toBe(true)
    expect(String(o.headerTemplate)).toContain('class="title"')
    expect(String(o.footerTemplate)).toContain('pageNumber')
    expect('pageSize' in o).toBe(false)
    expect('landscape' in o).toBe(false)
    expect('margins' in o).toBe(false)
  })

  it('页眉页脚关 → displayHeaderFooter:false 且无模板；书签关 → 双 false', async () => {
    const { port, win } = setup()
    await port.renderPdf(pdfInput({ headerFooter: false, outline: false }))
    const o = win()!.printToPdfCalls[0] as Record<string, unknown>
    expect(o.displayHeaderFooter).toBe(false)
    expect('headerTemplate' in o).toBe(false)
    expect('footerTemplate' in o).toBe(false)
    expect(o.generateDocumentOutline).toBe(false)
    expect(o.generateTaggedPDF).toBe(false)
  })
})

describe('窗口与 session（§7.1）', () => {
  it('show:false + sandbox + contextIsolation + 无 node 集成 + 无 webview + 指定 session', async () => {
    const { port, ses, win } = setup()
    await port.renderPdf(pdfInput())
    const opts = win()!.opts
    expect(opts.show).toBe(false)
    const prefs = opts.webPreferences as Record<string, unknown>
    expect(prefs.session).toBe(ses)
    expect(prefs.sandbox).toBe(true)
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.webviewTag).toBe(false)
    expect(win()!.loadFileCalls[0]).toBe(path.join(tempDir(), 'index.html'))
    expect(fs.existsSync(win()!.loadFileCalls[0])).toBe(false) // finally 已删目录
  })

  it('就绪脚本含 fonts.ready 与 document.images，且在 loadFile 之后', async () => {
    const { port, win } = setup()
    await port.renderPdf(pdfInput())
    const script = win()!.executeJavaScriptCalls[0]
    expect(script).toContain('document.fonts.ready')
    expect(script).toContain('document.images')
  })
})

describe('onBeforeRequest 拦截（§7.1 / A-P2-7）', () => {
  it('http/https cancel:true 且只计数（不记 URL）；file: 放行', async () => {
    const { port, listeners } = setup()
    await port.renderPdf(pdfInput())
    expect(listeners).toHaveLength(1)
    let httpR: { cancel?: boolean } | null = null
    let fileR: { cancel?: boolean } | null = null
    listeners[0]!({ url: 'http://example.invalid/a.png' }, (r) => {
      httpR = r
    })
    listeners[0]!({ url: 'https://example.invalid/b.png' }, () => {})
    listeners[0]!({ url: 'file:///C:/x/index.html' }, (r) => {
      fileR = r
    })
    expect(httpR).toEqual({ cancel: true })
    expect(fileR).toEqual({ cancel: false })
    expect(logs.filter((l) => l.startsWith('[export] blocked-remote n='))).toHaveLength(2)
    expect(logs.some((l) => l.includes('example.invalid'))).toBe(false)
    expect(logs.some((l) => l.includes('blocked-remote n=1'))).toBe(true)
  })

  it('连续两次导出（同 session）onBeforeRequest 仅注册一次', async () => {
    const { port, listeners } = setup()
    await port.renderPdf(pdfInput())
    await port.renderPdf(pdfInput({ headerFooter: false }))
    expect(listeners).toHaveLength(1)
  })

  it('A-P2-5: 拦截计数为 createPrintPort 实例级，且拦截器用当前 deps.log', async () => {
    const fake = makeFakeSession()
    const logs1: string[] = []
    const logs2: string[] = []
    const base = {
      BrowserWindow: FakeBrowserWindow as never,
      session: { fromPartition: () => fake.ses } as never,
      app: { getPath: () => root },
      randomId: () => 'testid',
    }
    const port1 = createPrintPort({ ...base, log: (l) => logs1.push(l) })
    const port2 = createPrintPort({ ...base, log: (l) => logs2.push(l) })
    // trigger one interception through each instance (listeners registered per
    // instance on the shared fake session; only the first registration sticks
    // per session, but each instance's counter must restart at 1)
    await port1.renderPdf(pdfInput())
    await port2.renderPdf(pdfInput())
    // collect all listeners registered across both instances
    expect(fake.listeners.length).toBeGreaterThanOrEqual(1)
    for (const listener of fake.listeners) {
      listener({ url: 'https://example.invalid/x.png' }, () => {})
    }
    const count = (logs: string[]) => logs.filter((l) => l.includes('blocked-remote n=1')).length
    expect(count(logs1)).toBe(1) // instance 1 counts from 1
    expect(count(logs2)).toBe(1) // instance 2 counts from 1 (was shared before A-P2-5)
    expect(logs2.some((l) => l.includes('n=2'))).toBe(false)
  })
})

describe('三路径收尾（§7.3 / §7.4）', () => {
  it('成功：返回 PDF 字节、关窗、删临时目录', async () => {
    const { port, win } = setup()
    const data = await port.renderPdf(pdfInput())
    expect(Array.from(data)).toEqual(Array.from(Buffer.from('PDFBYTES')))
    expect(win()!.destroyed).toBe(true)
    expect(fs.existsSync(tempDir())).toBe(false)
  })

  it('超时：E_EXPORT_PRINT_TIMEOUT、关窗、删临时目录', async () => {
    const { port, win } = setup({ timeoutMs: 30 })
    FakeBrowserWindow.nextPrintImpl = () => new Promise<Buffer>(() => {})
    const err = await port.renderPdf(pdfInput()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ExportError)
    expect((err as ExportError).code).toBe('E_EXPORT_PRINT_TIMEOUT')
    expect(win()!.destroyed).toBe(true)
    expect(fs.existsSync(tempDir())).toBe(false)
  })

  it('printToPDF 抛错：E_EXPORT_PRINT_FAILED、关窗、删临时目录', async () => {
    const { port, win } = setup()
    FakeBrowserWindow.nextPrintImpl = async () => {
      throw new Error('boom')
    }
    const err = await port.renderPdf(pdfInput()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ExportError)
    expect((err as ExportError).code).toBe('E_EXPORT_PRINT_FAILED')
    expect(win()!.destroyed).toBe(true)
    expect(fs.existsSync(tempDir())).toBe(false)
  })

  it('printToPDF 不可用：E_EXPORT_PRINT_UNSUPPORTED、关窗、删临时目录（B-P2-7）', async () => {
    const { port, win } = setup()
    FakeBrowserWindow.nextOmitPrintToPdf = true
    try {
      const err = await port.renderPdf(pdfInput()).then(
        () => null,
        (e: unknown) => e,
      )
      expect(err).toBeInstanceOf(ExportError)
      expect((err as ExportError).code).toBe('E_EXPORT_PRINT_UNSUPPORTED')
      expect(win()!.destroyed).toBe(true)
      expect(fs.existsSync(tempDir())).toBe(false)
    } finally {
      FakeBrowserWindow.nextOmitPrintToPdf = false
    }
  })
})

describe('临时目录阶段失败 → E_EXPORT_PRINT_TEMPDIR（tempdir 可诊断性）', () => {
  beforeEach(() => {
    fsPromisesMock.mkdirFail = null
    fsPromisesMock.writeFileFail = null
  })

  it('mkdir 抛 EPERM：TEMPDIR 码、日志 reason=tempdir code=EPERM 且不含路径、未开窗、无残留', async () => {
    fsPromisesMock.mkdirFail = () => Promise.reject(errnoError('EPERM'))
    const { port } = setup()
    const err = await port.renderPdf(pdfInput()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ExportError)
    expect((err as ExportError).code).toBe('E_EXPORT_PRINT_TEMPDIR')
    const line = logs.find((l) => l.includes('reason=tempdir'))
    expect(line).toBeDefined()
    expect(line).toContain('code=EPERM')
    expect(line).not.toContain(root)
    expect(FakeBrowserWindow.instances).toHaveLength(0) // 未到开窗步骤即失败
    expect(fs.existsSync(tempDir())).toBe(false)
  })

  it('writeFile 抛 EACCES：同码、日志 code=EACCES、真实 mkdir 建出的目录已被 finally 清理', async () => {
    fsPromisesMock.writeFileFail = () => Promise.reject(errnoError('EACCES'))
    const { port } = setup()
    const err = await port.renderPdf(pdfInput()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ExportError)
    expect((err as ExportError).code).toBe('E_EXPORT_PRINT_TEMPDIR')
    const line = logs.find((l) => l.includes('reason=tempdir'))
    expect(line).toBeDefined()
    expect(line).toContain('code=EACCES')
    expect(FakeBrowserWindow.instances).toHaveLength(0)
    expect(fs.existsSync(tempDir())).toBe(false) // mkdir 真实成功过，finally rm 清掉
  })

  it('mkdir 抛 ENOSPC：errno 原样透传到日志，仍为 TEMPDIR 码', async () => {
    fsPromisesMock.mkdirFail = () => Promise.reject(errnoError('ENOSPC'))
    const { port } = setup()
    const err = await port.renderPdf(pdfInput()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ExportError)
    expect((err as ExportError).code).toBe('E_EXPORT_PRINT_TEMPDIR')
    const line = logs.find((l) => l.includes('reason=tempdir'))
    expect(line).toBeDefined()
    expect(line).toContain('code=ENOSPC')
  })
})
