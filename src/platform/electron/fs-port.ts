// ============================================================================
// platform/electron/fs-port.ts —— FsPort 的 Electron/Node 实现（设计书 §3.2 / §9.3）
//
// M0b 落地（M0a 审查前置条件 ③ / ⑥）：
//   - read()：读字节 → core detectEncoding 三级探测 → file-codec 解码 →
//     返回 { text, meta: FileMeta, probe, mtimeMs }，替代 main.ts:2609 的
//     readFileSync(path,'utf-8') 盲读（GBK 乱码 / CRLF 静默丢失的根因）。
//   - writeAtomic()：按 meta 做字符串级还原（eol → encoding → BOM，file-codec
//     用 iconv-lite 覆盖 gbk/latin1）→ 临时文件 + rename 原子落盘。
//     unknown 编码禁止静默写回（§9.3 硬规则，返回 UNKNOWN_ENCODING）。
//   - pick*：系统对话框（薄封装，供 open-file-dialog / save-file-as 复用）。
//   - watch()：fs.watch + mtime 比对 + 自写快照判定 origin（§3.4）。
//     注：main.ts 现有 installFileWatcher（500ms 盲窗）暂保留未切换，避免回归；
//     本方法为 §3.4 的目标形态，切换留后续里程碑（见 M0B-IMPLEMENTATION.md）。
//
// 本文件位于 platform/ —— 允许 import electron / node:*（check-arch 门禁只限 core/）。
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { dialog, BrowserWindow } from 'electron'
import type {
  FsPort,
  FsReadResult,
  FsWriteResult,
  FsWatchEvent,
  FileMeta,
} from '../../core/kernel/ports/fs'
import type { Disposable } from '../../core/kernel/contracts'
import { detectEncoding, detectEol } from '../../core/util/encoding'
import { decode, encode, roundTripOk } from './file-codec'

/** 与现有 open-file handler 一致的大小上限（防内存溢出） */
const MAX_FILE_SIZE = 10 * 1024 * 1024

/** writeAtomic 的临时文件后缀（同目录，保证 rename 原子性） */
const TMP_SUFFIX = '.oncepad-tmp'

/** 自写快照窗口（ms）：watch 触发时距最近一次自写小于该值 → origin='self' */
const SELF_WRITE_WINDOW_MS = 800

/** Node 错误 → FsWriteResult.code 枚举（§3.3：跨进程错误用枚举码） */
function mapWriteError(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') return 'ENOENT'
  if (code === 'EACCES') return 'EACCES'
  if (code === 'EPERM') return 'EPERM'
  if (code === 'EBUSY') return 'BUSY'
  return 'UNKNOWN'
}

export function createFsPort(): FsPort {
  /** 最近自写路径 → 完成时间戳（origin 判定用；§3.4 写入快照比对） */
  const recentSelfWrites = new Map<string, number>()

  return {
    async read(filePath: string): Promise<FsReadResult | null> {
      try {
        const resolved = path.resolve(filePath)
        if (!fs.existsSync(resolved)) return null
        const stat = fs.statSync(resolved)
        if (stat.size > MAX_FILE_SIZE) return null
        const bytes = new Uint8Array(fs.readFileSync(resolved))
        // ★ 对抗审查 P1-3：注入 iconv 往返校验钩子 —— GBK 解码"成功"但无法
        //   忠实编码还原的字节序列判 unknown（禁静默写回），而非交付乱码。
        const probe = detectEncoding(bytes, { roundTrip: roundTripOk })
        if (probe.encoding === 'unknown') {
          // §9.3 硬规则：不可识别编码 → 不交付文本（渲染层提示用户选编码/转存 UTF-8）
          return null
        }
        const text0 = decode(bytes, probe.encoding, true)
        const eol = detectEol(text0)
        // ★ 行尾规范化为 LF 再交付：编辑器内核（textarea / CM6）统一以 LF 工作，
        //   原始行尾由 meta.eol 记录，保存时 writeAtomic 经 restoreEol 还原（§9.3 字符串级还原）。
        //   渲染层因此永远拿到 LF —— App.tsx 的 normalizeText（防 textarea caret 错位）得以安全移除。
        //   与 CM6 行为对齐：EditorState.create 的 DefaultSplit 同样把 CRLF/CR 规范化为 LF。
        const text = text0.replace(/\r\n?|\n/g, '\n')
        const meta: FileMeta = { encoding: probe.encoding, eol, bom: probe.bom }
        return { text, meta, probe: probe.confidence, mtimeMs: stat.mtimeMs }
      } catch {
        return null
      }
    },

    async writeAtomic(filePath: string, text: string, meta: FileMeta): Promise<FsWriteResult> {
      let tmp: string | null = null
      try {
        if ((meta.encoding as string) === 'unknown') {
          return { success: false, code: 'UNKNOWN_ENCODING' }
        }
        const resolved = path.resolve(filePath)
        const bytes = Buffer.from(encode(text, meta))

        // ★ 对抗审查 P1-2 ①：符号链接解析 —— 若目标是 symlink，写其**指向的真实
        //   文件**，而非替换链接本身（rename 覆盖 symlink 路径会破坏链接语义）。
        let target = resolved
        try {
          const lst = fs.lstatSync(resolved)
          if (lst.isSymbolicLink()) {
            const linkTarget = fs.readlinkSync(resolved)
            target = path.resolve(path.dirname(resolved), linkTarget)
          }
        } catch { /* 目标不存在（新文件）→ 直接写 resolved */ }

        // ★ P1-2 ②：tmp 名加随机后缀（pid + 时间 + 随机串），避免并发写入互覆。
        tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}${TMP_SUFFIX}`

        // ★ P1-2 ③：保留原文件权限（若目标已存在）。
        let mode: number | null = null
        try { mode = fs.statSync(target).mode } catch { /* 新文件无权限可继承 */ }

        // ★ P1-2 ④：写入 + fsync 落盘后再 rename（原子性 + 持久性；初版缺 fsync，
        //   断电/崩溃时 rename 可能指向未落盘数据）。
        const fd = fs.openSync(tmp, 'w')
        try {
          fs.writeFileSync(fd, bytes)
          fs.fsyncSync(fd)
        } finally {
          fs.closeSync(fd)
        }
        if (mode !== null) {
          try { fs.chmodSync(tmp, mode) } catch { /* 权限保留失败不致命 */ }
        }
        fs.renameSync(tmp, target)
        tmp = null
        recentSelfWrites.set(resolved, Date.now())
        return { success: true }
      } catch (e) {
        if (tmp) {
          try { fs.unlinkSync(tmp) } catch { /* tmp 可能未创建 */ }
        }
        return { success: false, code: mapWriteError(e) }
      }
    },

    async pickOpenFile(): Promise<(FsReadResult & { fileName: string; filePath: string }) | null> {
      // 说明：M0b 阶段 main.ts 的 'open-file-dialog' handler 使用自带 dialog（含中文文案，
      // 位于 src/electron/，不在本门禁扫描范围）；本方法为 FsPort 接口完整性保留。
      // 文案参数化 + 英文默认，避免在 platform/ 引入中文字面量（check:arch 规则③）；
      // 未来若由渲染层驱动，应传入 i18n 标题与 filters。
      const win = BrowserWindow.getFocusedWindow() ?? undefined
      const result = await dialog.showOpenDialog(win as BrowserWindow, {
        title: 'Open File',
        filters: [
          { name: 'Common Text', extensions: ['md', 'markdown', 'txt', 'text', 'log'] },
          { name: 'Code Files', extensions: ['js', 'ts', 'jsx', 'tsx', 'json', 'css', 'html', 'xml', 'py', 'java', 'c', 'cpp', 'go', 'rs', 'sh', 'bat', 'ps1'] },
          { name: 'Config Files', extensions: ['yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      })
      if (result.canceled || result.filePaths.length === 0) return null
      const read = await this.read(result.filePaths[0])
      if (!read) return null
      return { ...read, fileName: path.basename(result.filePaths[0]), filePath: path.resolve(result.filePaths[0]) }
    },

    async pickSavePath(suggestedName?: string): Promise<string | null> {
      // 同 pickOpenFile：文案参数化 + 英文默认（platform/ 避免中文字面量，check:arch 规则③）
      const win = BrowserWindow.getFocusedWindow() ?? undefined
      const result = await dialog.showSaveDialog(win as BrowserWindow, {
        title: 'Save As',
        defaultPath: suggestedName || 'untitled.md',
        filters: [
          { name: 'Common Text', extensions: ['md', 'markdown', 'txt', 'text', 'log'] },
          { name: 'Code Files', extensions: ['js', 'ts', 'jsx', 'tsx', 'json', 'css', 'html', 'xml', 'py', 'java', 'c', 'cpp', 'go', 'rs', 'sh', 'bat', 'ps1'] },
          { name: 'Config Files', extensions: ['yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      })
      if (result.canceled || !result.filePath) return null
      return result.filePath
    },

    watch(filePath: string, cb: (e: FsWatchEvent) => void): Disposable {
      let watcher: fs.FSWatcher | null = null
      let lastMtimeMs = 0
      try {
        const resolved = path.resolve(filePath)
        if (!fs.existsSync(resolved)) return { dispose() { /* noop */ } }
        lastMtimeMs = fs.statSync(resolved).mtimeMs
        watcher = fs.watch(resolved, { persistent: false }, () => {
          let curMtime = 0
          try { curMtime = fs.statSync(resolved).mtimeMs } catch { return }
          if (curMtime <= lastMtimeMs) return
          lastMtimeMs = curMtime
          // §3.4：写入快照比对判定 origin（替代 500ms 盲窗的精确化）
          const selfAt = recentSelfWrites.get(resolved) ?? 0
          const origin = Date.now() - selfAt < SELF_WRITE_WINDOW_MS ? 'self' : 'external'
          const e: FsWatchEvent = { filePath: resolved, origin, eventType: 'change' }
          cb(e)
        })
      } catch { /* 监听失败不致命 */ }
      return {
        dispose() {
          try { watcher?.close() } catch { /* noop */ }
          watcher = null
        },
      }
    },
  }
}