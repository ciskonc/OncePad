// ============================================================================
// platform/electron/syntax/syntax-ipc.test.ts —— M5-3 IPC 契约（方案 §9.1）
//
// 恰好 7 invoke + 1 send；每通道 sender 鉴权（不可信拒绝 + store 零写入）；
// 入参畸形拒绝不抛；import/export stub 对话框；N-7 reset 仅 backupCreated；
// N-8 连续 state 不重扫 safe-regex（verdictCache）；N-5 多字节按字节拒绝。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerSyntaxIpc } from './syntax-ipc'
import { createSyntaxStore } from './syntax-store'
import { SYNTAX_CHANNELS } from '../../../core/syntax/port'
import { clearVerdictCache, type SafeRegexFn } from '../../../core/syntax/regex-scan'

let dir: string
let filePath: string
let savePath: string
let invokeHandlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
let sendHandlers: Map<string, (event: unknown, arg: unknown) => void>
let logs: string[]
let trusted: boolean
let openCanceled: boolean
let openPaths: string[]
let saveCanceled: boolean
let safeCalls: string[]

const fakeEvent = { sender: {}, senderFrame: {} }

function setup (safeRegex: SafeRegexFn = () => true): void {
  invokeHandlers = new Map()
  sendHandlers = new Map()
  logs = []
  trusted = true
  openCanceled = false
  openPaths = []
  saveCanceled = false
  safeCalls = []
  const store = createSyntaxStore({
    filePath,
    utf8ByteLength: (s) => Buffer.byteLength(s, 'utf8'),
    safeRegex: (re) => { safeCalls.push(re.source); return safeRegex(re) },
  })
  registerSyntaxIpc({
    store,
    registerIpc: (ch, h) => { invokeHandlers.set(ch, h as never) },
    registerSend: (ch, h) => { sendHandlers.set(ch, h as never) },
    dialog: {
      showOpenDialog: async () => ({ canceled: openCanceled, filePaths: openPaths }),
      showSaveDialog: async () => ({ canceled: saveCanceled, filePath: saveCanceled ? undefined : savePath }),
    },
    isTrustedSender: () => trusted,
    ownerWindow: () => ({}),
    log: (line) => { logs.push(line) },
  })
}

function pack (over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1, id: 'p.callouts', name: 'C', version: '1.0.0',
    settings: { issueBase: { type: 'string', default: '', maxLength: 256 } },
    blocks: [{ kind: 'container', name: 'note' }],
    inline: [{ id: 'issue', pattern: 'TODO', flags: 'u', action: { type: 'openUrl', url: '{settings.issueBase}$1' } }],
    ...over,
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-ipc-'))
  filePath = path.join(dir, 'syntax-packs.json')
  savePath = path.join(dir, 'export.json')
  clearVerdictCache()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('syntax-ipc —— 通道注册', () => {
  it('恰好 7 invoke + 1 send，通道名与 §5.2 表一致', () => {
    setup()
    expect([...invokeHandlers.keys()].sort()).toEqual([
      SYNTAX_CHANNELS.state, SYNTAX_CHANNELS.upsert, SYNTAX_CHANNELS.update,
      SYNTAX_CHANNELS.remove, SYNTAX_CHANNELS.reset, SYNTAX_CHANNELS.import, SYNTAX_CHANNELS.export,
    ].sort())
    expect([...sendHandlers.keys()]).toEqual([SYNTAX_CHANNELS.report])
  })
})

describe('syntax-ipc —— sender 鉴权', () => {
  it('不可信 sender：invoke 返回 FORBIDDEN_SENDER 且 store 零写入', async () => {
    setup()
    trusted = false
    const r = await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack())
    expect(r).toMatchObject({ ok: false, code: 'E_SYNTAX_FORBIDDEN_SENDER' })
    // store 零写入
    expect(fs.existsSync(filePath)).toBe(false)
    expect(logs.some((l) => l.includes('sender-rejected'))).toBe(true)
  })

  it('不可信 sender：report send 丢弃且不写诊断日志', () => {
    setup()
    trusted = false
    sendHandlers.get(SYNTAX_CHANNELS.report)!(fakeEvent, { kind: 'rule-fused', reason: 'timeout' })
    // sender-rejected 会记一条，但不记 rule-fused 诊断
    expect(logs.filter((l) => l.includes('kind=rule-fused'))).toHaveLength(0)
  })

  it('可信 sender：state 正常返回', async () => {
    setup()
    const r = await invokeHandlers.get(SYNTAX_CHANNELS.state)!(fakeEvent)
    expect(r).toMatchObject({ ok: true })
    expect((r as { state: { packages: unknown[] } }).state.packages).toHaveLength(0)
  })
})

describe('syntax-ipc —— 入参畸形拒绝不抛', () => {
  it('update 缺 id / 超长 id / patch 非对象 → 拒绝', async () => {
    setup()
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.update)!(fakeEvent, '', { enabled: true })).toMatchObject({ ok: false })
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.update)!(fakeEvent, 'x'.repeat(300), { enabled: true })).toMatchObject({ ok: false })
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.update)!(fakeEvent, 'p.callouts', 'not-object')).toMatchObject({ ok: false })
    // 不抛异常即通过
  })

  it('remove/export 非法 id → 拒绝', async () => {
    setup()
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.remove)!(fakeEvent, 123)).toMatchObject({ ok: false })
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.export)!(fakeEvent, '')).toMatchObject({ ok: false })
  })
})

describe('syntax-ipc —— import（stub 对话框）', () => {
  it('取消 → {ok:true, canceled:true}', async () => {
    setup()
    openCanceled = true
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.import)!(fakeEvent)).toMatchObject({ ok: true, canceled: true })
  })

  it('选定文件 → 读文本返回（主进程自读）', async () => {
    setup()
    const src = path.join(dir, 'pack.json')
    fs.writeFileSync(src, JSON.stringify(pack()))
    openPaths = [src]
    const r = await invokeHandlers.get(SYNTAX_CHANNELS.import)!(fakeEvent) as { ok: boolean; text?: string; fileName?: string }
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.text!).id).toBe('p.callouts')
    expect(r.fileName).toBe('pack.json')
  })

  it('超限文件 → TOO_LARGE', async () => {
    setup()
    const big = path.join(dir, 'big.json')
    fs.writeFileSync(big, 'x'.repeat(300 * 1024))
    openPaths = [big]
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.import)!(fakeEvent)).toMatchObject({ ok: false, code: 'E_SYNTAX_TOO_LARGE' })
  })
})

describe('syntax-ipc —— export（U10 仅 source）', () => {
  it('取消 → 不写文件', async () => {
    setup()
    await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack())
    saveCanceled = true
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.export)!(fakeEvent, 'p.callouts')).toMatchObject({ ok: true, canceled: true })
    expect(fs.existsSync(savePath)).toBe(false)
  })

  it('成功 → 仅写 source 规范 JSON（不含 values/enabled）', async () => {
    setup()
    await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack())
    await invokeHandlers.get(SYNTAX_CHANNELS.update)!(fakeEvent, 'p.callouts', { values: { issueBase: 'https://a.com/' } })
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.export)!(fakeEvent, 'p.callouts')).toMatchObject({ ok: true, canceled: false, fileName: 'export.json' })
    const exported = JSON.parse(fs.readFileSync(savePath, 'utf-8'))
    expect(exported.id).toBe('p.callouts')
    expect(exported).not.toHaveProperty('values') // U10：不含参数值
    expect(exported).not.toHaveProperty('enabled')
    expect(exported).not.toHaveProperty('installedAt')
  })

  it('NOT_FOUND：导出不存在的 id', async () => {
    setup()
    expect(await invokeHandlers.get(SYNTAX_CHANNELS.export)!(fakeEvent, 'nonexistent')).toMatchObject({ ok: false, code: 'E_SYNTAX_NOT_FOUND' })
  })
})

describe('syntax-ipc —— N-7 reset 响应', () => {
  it('reset 响应仅含 backupCreated，不含路径', async () => {
    setup()
    await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack())
    const r = await invokeHandlers.get(SYNTAX_CHANNELS.reset)!(fakeEvent) as Record<string, unknown>
    expect(r.ok).toBe(true)
    expect(typeof r.backupCreated).toBe('boolean')
    expect(r).not.toHaveProperty('path')
    expect(r).not.toHaveProperty('filePath')
    expect(r).not.toHaveProperty('backupPath')
    expect(JSON.stringify(r)).not.toContain(dir)
  })

  it('reset 写空态失败 → STORE_WRITE（P2-2：store 抛出不假成功）', async () => {
    setup()
    await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack())
    // 原子写 rename 失败（模拟磁盘满）；store.reset() 抛出 → IPC catch 转 STORE_WRITE
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device')
    })
    try {
      const r = await invokeHandlers.get(SYNTAX_CHANNELS.reset)!(fakeEvent) as Record<string, unknown>
      expect(r.ok).toBe(false)
      expect(r.code).toBe('E_SYNTAX_STORE_WRITE')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('syntax-ipc —— N-8 verdictCache（连续 state 不重扫）', () => {
  it('两次 state → 每个唯一 pattern 的 safe-regex 只调用一次', async () => {
    setup()
    await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack()) // pattern 'TODO'
    await invokeHandlers.get(SYNTAX_CHANNELS.state)!(fakeEvent)
    await invokeHandlers.get(SYNTAX_CHANNELS.state)!(fakeEvent)
    // 'TODO' 只应被扫描一次（verdictCache 命中）
    expect(safeCalls.filter((s) => s === 'TODO')).toHaveLength(1)
  })
})

describe('syntax-ipc —— N-5 多字节按字节拒绝', () => {
  it('字符数未超但 UTF-8 字节超 → 校验拒绝（外层 E_SYNTAX_VALIDATION + issues 含 TOO_LARGE）', async () => {
    setup()
    // name 用中文填充：字符数 < 256Ki 但字节 ≈ 3× 超 256 KiB（Buffer.byteLength 计量）
    const cn = '中'.repeat(90 * 1024)
    const r = await invokeHandlers.get(SYNTAX_CHANNELS.upsert)!(fakeEvent, pack({ name: cn })) as
      { ok: boolean; code: string; issues?: { code: string }[] }
    expect(r.ok).toBe(false)
    // upsert 校验失败外层信封 E_SYNTAX_VALIDATION（§5.2）；TOO_LARGE 在 issues 内
    expect(r.code).toBe('E_SYNTAX_VALIDATION')
    expect(r.issues?.some((i) => i.code === 'E_SYNTAX_TOO_LARGE')).toBe(true)
  })
})