// ============================================================================
// platform/electron/syntax/syntax-ipc.ts —— M5 L0 语法包 IPC（方案 v2.1 §5.2）
//
// 7 个 invoke 管理通道 + 1 个单向诊断上报 = 8 个 preload 方法。所有 syntax:* 通道
// 在进入业务逻辑前先经 isTrustedSender 鉴权（属主窗口 + 仅主帧）；不通过：invoke
// 返回 E_SYNTAX_FORBIDDEN_SENDER，send 直接忽略，仅记 sender-rejected（不记 URL/路径）。
// 入参逐字段校验（畸形拒绝不抛）；不向渲染层抛原始异常/路径。
//
// 渲染层没有任何文件路径参数：导入导出由主进程对话框自选自读自写（B-P1-1）。
// 导出只含 source（U10，不含 values/enabled/时间戳）。
//
// platform/ 允许 import node:fs；electron 类型经注入抽象保持可测（main.ts 接线真实实现）。
// ============================================================================

import fs from 'node:fs'
import type { SyntaxStore } from './syntax-store'
import { formatSyntaxDiag, formatSenderRejected, formatStoreRejected } from './syntax-log'
import { SyntaxErrorCode, E_SYNTAX_VALIDATION } from '../../../core/syntax/errors'
import { MAX_PACKAGE_BYTES } from '../../../core/syntax/limits'
import { SYNTAX_CHANNELS } from '../../../core/syntax/port'
import type { SyntaxPort } from '../../../core/syntax/port'

/** 结构化 event 子集（IpcMainInvokeEvent / IpcMainEvent） */
export interface SyntaxIpcEvent {
  sender: unknown
  senderFrame: unknown
}

export interface SyntaxDialogPort {
  showOpenDialog: (owner: unknown, opts: unknown) => Promise<{ canceled: boolean; filePaths: string[] }>
  showSaveDialog: (owner: unknown, opts: unknown) => Promise<{ canceled: boolean; filePath?: string }>
}

export interface SyntaxIpcDeps {
  store: SyntaxStore
  /** invoke 注册（main 传 (ch, h) => ipcMain.handle(ch, h)） */
  registerIpc: (channel: string, handler: (event: SyntaxIpcEvent, ...args: unknown[]) => unknown) => void
  /** send 注册（main 传 (ch, h) => ipcMain.on(ch, h)） */
  registerSend: (channel: string, handler: (event: SyntaxIpcEvent, arg: unknown) => void) => void
  dialog: SyntaxDialogPort
  /** sender 鉴权（main 闭包捕获 windows + BrowserWindow.fromWebContents） */
  isTrustedSender: (event: SyntaxIpcEvent) => boolean
  /** 取 event 的属主窗口（dialog owner；main 传 BrowserWindow.fromWebContents） */
  ownerWindow: (event: SyntaxIpcEvent) => unknown
  /** 主进程日志写入（main 注入 writeErrorLog 等价） */
  log: (line: string) => void
}

const MAX_ID_LENGTH = 256

function validId (id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= MAX_ID_LENGTH
}

export function registerSyntaxIpc (deps: SyntaxIpcDeps): void {
  const { store, registerIpc, registerSend, dialog, isTrustedSender, ownerWindow, log } = deps

  // 统一鉴权包装：不通过 → invoke 返回 FORBIDDEN_SENDER + 记日志；send 忽略 + 记日志
  function guardInvoke (channel: string, event: SyntaxIpcEvent): boolean {
    if (isTrustedSender(event)) return true
    log(formatSenderRejected(channel))
    return false
  }

  // ----- syntax:state -----
  registerIpc(SYNTAX_CHANNELS.state, (event) => {
    if (!guardInvoke(SYNTAX_CHANNELS.state, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    try {
      const state = store.read()
      return { ok: true, state: { schemaVersion: state.schemaVersion, packages: state.packages }, ...(state.storeError ? { storeError: state.storeError } : {}) }
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:upsert -----
  registerIpc(SYNTAX_CHANNELS.upsert, (event, source, replace) => {
    if (!guardInvoke(SYNTAX_CHANNELS.upsert, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    if (replace !== undefined && typeof replace !== 'boolean') return { ok: false, code: SyntaxErrorCode.TYPE }
    try {
      const result = store.upsert(source, replace === true)
      if (result.ok) return { ok: true, id: result.id }
      if (result.code === E_SYNTAX_VALIDATION) return { ok: false, code: E_SYNTAX_VALIDATION, issues: (result as { issues: unknown[] }).issues }
      // 存储侧拒绝：记码（席 B P2-4：统一走 formatStoreRejected 的码格式校验，
      // 当前码来自内部枚举，防御未来自由文本码入日志）
      log(formatStoreRejected(result.code))
      return { ok: false, code: result.code }
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:update -----
  registerIpc(SYNTAX_CHANNELS.update, (event, id, patch) => {
    if (!guardInvoke(SYNTAX_CHANNELS.update, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    if (!validId(id)) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, code: SyntaxErrorCode.TYPE }
    const p = patch as { enabled?: unknown; values?: unknown }
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') return { ok: false, code: SyntaxErrorCode.TYPE }
    if (p.values !== undefined && (typeof p.values !== 'object' || p.values === null || Array.isArray(p.values))) {
      return { ok: false, code: SyntaxErrorCode.TYPE }
    }
    try {
      const result = store.update(id, { enabled: p.enabled as boolean | undefined, values: p.values as Record<string, string | boolean> | undefined })
      if (!result.ok) log(formatStoreRejected(result.code))
      return result
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:delete -----
  registerIpc(SYNTAX_CHANNELS.remove, (event, id) => {
    if (!guardInvoke(SYNTAX_CHANNELS.remove, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    if (!validId(id)) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
    try {
      const result = store.remove(id)
      if (!result.ok) log(formatStoreRejected(result.code))
      return result
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:reset -----
  registerIpc(SYNTAX_CHANNELS.reset, (event) => {
    if (!guardInvoke(SYNTAX_CHANNELS.reset, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    try {
      const result = store.reset()
      return { ok: true, backupCreated: result.backupCreated }
    } catch {
      return { ok: false, code: SyntaxErrorCode.STORE_WRITE }
    }
  })

  // ----- syntax:import（主进程自选自读；不把路径交渲染层）-----
  registerIpc(SYNTAX_CHANNELS.import, async (event) => {
    if (!guardInvoke(SYNTAX_CHANNELS.import, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    try {
      const owner = ownerWindow(event)
      const res = await dialog.showOpenDialog(owner, {
        properties: ['openFile'],
        // filter name 用英文：check:arch ③ 禁 platform/ 新增中文字面量（方案 §5.2
        // 原写中文 filter name，与门禁冲突，改英文并记录偏差于 M5-IMPLEMENTATION）
        filters: [
          { name: 'OncePad Syntax Pack', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      })
      if (res.canceled || !res.filePaths || res.filePaths.length === 0) return { ok: true, canceled: true }
      const filePath = res.filePaths[0]
      // 主进程自己 stat（> MAX_PACKAGE_BYTES → TOO_LARGE）
      let stat: fs.Stats
      try {
        stat = fs.statSync(filePath)
      } catch {
        log(`[syntax] kind=store-rejected code=${SyntaxErrorCode.IO}`)
        return { ok: false, code: SyntaxErrorCode.IO }
      }
      if (stat.size > MAX_PACKAGE_BYTES) return { ok: false, code: SyntaxErrorCode.TOO_LARGE }
      let text: string
      try {
        text = fs.readFileSync(filePath, 'utf-8')
      } catch {
        return { ok: false, code: SyntaxErrorCode.IO }
      }
      const fileName = filePath.split(/[\\/]/).pop() ?? ''
      return { ok: true, canceled: false, text, fileName }
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:export（只含 source，U10；取消不写）-----
  registerIpc(SYNTAX_CHANNELS.export, async (event, id) => {
    if (!guardInvoke(SYNTAX_CHANNELS.export, event)) return { ok: false, code: SyntaxErrorCode.FORBIDDEN_SENDER }
    if (!validId(id)) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
    try {
      const state = store.read()
      const entry = state.packages.find((e) => e.source.id === id)
      if (!entry) return { ok: false, code: SyntaxErrorCode.NOT_FOUND }
      const owner = ownerWindow(event)
      const res = await dialog.showSaveDialog(owner, {
        defaultPath: `${id}.oncepad-syntax.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (res.canceled || !res.filePath) return { ok: true, canceled: true }
      // 原子写规范 JSON（仅 source；不含 values/enabled/时间戳）
      const content = JSON.stringify(entry.source, null, 2)
      const tmp = `${res.filePath}.${process.pid}.${Date.now()}.tmp`
      try {
        const fd = fs.openSync(tmp, 'w')
        try {
          fs.writeFileSync(fd, content)
          fs.fsyncSync(fd)
        } finally {
          fs.closeSync(fd)
        }
        fs.renameSync(tmp, res.filePath)
      } catch {
        try { fs.unlinkSync(tmp) } catch { /* noop */ }
        log(`[syntax] kind=store-rejected code=${SyntaxErrorCode.STORE_WRITE}`)
        return { ok: false, code: SyntaxErrorCode.STORE_WRITE }
      }
      const fileName = res.filePath.split(/[\\/]/).pop() ?? ''
      return { ok: true, canceled: false, fileName }
    } catch {
      return { ok: false, code: SyntaxErrorCode.IO }
    }
  })

  // ----- syntax:report（单向 send；白名单格式化后写日志）-----
  registerSend(SYNTAX_CHANNELS.report, (event, arg) => {
    if (!isTrustedSender(event)) {
      log(formatSenderRejected(SYNTAX_CHANNELS.report))
      return
    }
    const line = formatSyntaxDiag(arg)
    if (line) log(line)
  })
}

export type { SyntaxPort }