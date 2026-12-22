import { app, BrowserWindow, globalShortcut, ipcMain, clipboard, dialog, Menu, Tray, nativeImage, protocol, screen, session, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { exec, execFile } from 'node:child_process'
import os from 'node:os'
import fontList from 'font-list'
// ★ M0a 审查 P1-2：跨进程结果码（§3.3 / §14）—— 渲染层不再与主进程用中文字面量耦合
//   （core/ 位于 src/src/core/，主进程入口在 src/electron/，故路径为 ../src/core/…）
import { ResultCode } from '../src/core/model/result-codes'
// ★ M7 D-M7-08: the M7 result codes (E_WINDOW_NOT_FOUND / E_INTERNAL_ERROR) live in
//   core/model/result-codes.ts (single source of truth shared with the renderer).
// ★ M0b：平台端口实现 + CSP 注入 + schema 校验器 + 保真元数据契约
//   （设计书 §3.1 platform/electron / §9.3 保真保存 / §10.5 CSP / §3.3 schema 校验）
import { createFsPort } from '../src/platform/electron/fs-port'
import { installCsp } from '../src/platform/electron/csp'
// ★ M3-a：oncepad-img:// 特权协议 + 内部图库 + assets IPC（设计书 §9.1 / 方案 §1.1 / §1.3）。
//   协议注册（registerSchemesAsPrivileged）必须在 app.whenReady() 之前；handler 与图库
//   在 whenReady 内、窗口创建前接线。详见 src/platform/electron/protocol/ 与 assets/。
import { createImgHandler, fsReadBytes } from '../src/platform/electron/protocol/img-handler'
import { createAssetStore } from '../src/platform/electron/assets/asset-store'
import { registerAssetsIpc } from '../src/platform/electron/assets/ipc-assets'
// ★ M1 收尾：StorePort 收敛 —— 设置域模块（§3.4 platform/electron 按域分模块）。
//   配置模型/规范化、StorePort 文件实现、设置类 IPC 注册均落在 settings/ 下。
import { createConfigStore, type ConfigStore } from '../src/platform/electron/settings/config-store'
import { registerSettingsIpc } from '../src/platform/electron/settings/ipc-settings'
// ★ M5 L0：语法包域 —— 存储（<userData>/syntax-packs.json 原子写 + 校验门禁）、
//   IPC（7 invoke + 1 send + sender 鉴权 属主窗口+主帧）、白名单诊断日志。
//   safe-regex 仅校验期注入（运行时预览/分析路径零调用）；主进程字节计量用 Buffer.byteLength。
import safeRegex from 'safe-regex'
import { createSyntaxStore } from '../src/platform/electron/syntax/syntax-store'
import { registerSyntaxIpc } from '../src/platform/electron/syntax/syntax-ipc'
import { isTrustedSyntaxSender, isTrustedOwnerSender } from '../src/platform/electron/syntax/sender'
// ★ M6：导出域 —— 隐藏窗口离线打印端口（print.ts）、恰 1 invoke 的导出 IPC
//   （ipc-export.ts，主进程二次校验 + busy 单飞 + 白名单日志）、图片落地
//   （resolve-images.ts，别名→data:/bundle 相对路径）、HTML 两形态落盘
//   （write-html.ts，原子写 / 文件夹包）。依赖全部注入，均已有单测。
import { createPrintPort } from '../src/platform/electron/export/print'
import { registerExportIpc } from '../src/platform/electron/export/ipc-export'
import { resolveExportImages } from '../src/platform/electron/export/resolve-images'
import { writeSingleHtml, writeBundle } from '../src/platform/electron/export/write-html'
import { normalizeFontName, DEFAULT_SHORTCUT, shouldCopyOnHide } from '../src/platform/electron/settings/config-normalize'
import type { AppConfig } from '../src/core/model/index'
import { validateNote } from '../src/core/config/schema'
import type { FileMeta } from '../src/core/kernel/ports/fs'
// ★ 对抗审查 P1-1/P1-3：meta 缺失时的编码探测 + iconv 往返校验（替代盲写）
import { detectEncoding, detectEol } from '../src/core/util/encoding'
import { decode, roundTripOk } from '../src/platform/electron/file-codec'
// ★ M1 收尾：history.json → notes/ 迁移核心提取至 platform/electron/migration.ts
//   （依赖注入、可在 vitest 中用临时目录驱动真实文件系统验证），本文件改为薄包装。
//   提取动机与行为零变化说明详见 migration.ts 头注释。
import { migrateHistoryToNotes as runMigrateHistoryToNotes } from '../src/platform/electron/migration'
import { wcoFallbackFor } from '../src/core/theme/schemes'
import { TAG_COLOR_PRESETS, DEFAULT_TAG_COLOR } from '../src/core/theme/note-colors'
// ★ M7：文件关联域 —— 分组定义（英文兜底文案 / Linux MIME 映射）、win32 注册表
//   逻辑（自本文件内联段抽取，行为不变）、Linux mimeapps/.desktop、os 域 IPC
//   纯分派器、快捷键注册守卫（D-M7-10/11/12/12b/12c）。
import { FILE_ASSOCIATION_GROUPS } from '../src/platform/electron/file-association/types'
import { setWin32Group, clearWin32Associations } from '../src/platform/electron/file-association/win32'
import { createLinuxAdapter } from '../src/platform/electron/file-association/linux'
import {
  getFileAssociationGroupStates,
  setFileAssociationGroupState,
  clearAllFileAssociations,
  buildRuntimeStatus,
  type FileAssociationIpcDeps,
  type FileAssociationAdapter,
} from '../src/platform/electron/file-association/ipc-file-association'
import { registerShortcutWithGuard } from '../src/platform/electron/file-association/shortcut-guard'
// ★ M7：主进程原生对话框 / 菜单文案（D-M7-07，主进程唯一用户语言数据文件）
import { createNativeT } from './native-i18n'

process.env.DIST = path.join(__dirname, '../dist-renderer')

// ===== 多窗口管理器（Task 12-13 新增） =====
// 窗口集合：以 BrowserWindow.id 为键
const windows = new Map<number, BrowserWindow>()
// 托盘实例：全局持有，避免被垃圾回收导致托盘消失
let tray: Tray | null = null
// 每个窗口对应的编辑器文本（替代原全局 currentText）
const windowTexts = new Map<number, string>()
// 每个窗口加载的文件路径（通过双击 .md 文件打开的窗口才有值）
const windowFiles = new Map<number, string>()
// v1.1.0：强制关闭标记（用户确认未保存对话框后，跳过未保存检查直接关闭）
const forceClose = new Set<number>()

// ★ M0b：FsPort 实现（文件读写走编码探测 + FileMeta 字符串级还原，§9.3）。
//   替代旧 open-file/save-file handler 的 readFileSync/writeFileSync(path,'utf-8') 盲读写。
const fsPort = createFsPort()

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']

// 调试辅助：dev 模式开启 Chrome DevTools 远程调试端口，便于外部连接检查 DOM 定位
if (VITE_DEV_SERVER_URL) {
  app.commandLine.appendSwitch('remote-debugging-port', '9223')
}

// v1.1.0：支持 --user-data-dir 命令行参数，用于测试版与日常版数据隔离
// 用法：OncePad.exe --user-data-dir=D:\test-data 或 --user-data-dir D:\test-data
// 必须在 app.getPath('userData') 首次调用前设置，否则路径不会生效
const customUserDataDir = app.commandLine.getSwitchValue('user-data-dir')
if (customUserDataDir) {
  app.setPath('userData', customUserDataDir)
} else if (VITE_DEV_SERVER_URL) {
  // v1.1.0 修复：dev 模式自动使用独立 userData 路径，避免与打包版单实例锁冲突
  // 问题根因：requestSingleInstanceLock() 基于 userData 路径创建锁，
  //   打包版和 dev 模式使用相同默认路径时，dev 进程会因获取锁失败而退出。
  // 解决方案：dev 模式自动切换到 OncePad-Dev 路径，实现数据隔离 + 锁隔离。
  // app.getPath('appData') 返回系统级路径（不依赖 userData），此处调用安全。
  const devUserDataPath = path.join(app.getPath('appData'), 'OncePad-Dev')
  app.setPath('userData', devUserDataPath)
}

// Config and history file paths
const configPath = path.join(app.getPath('userData'), 'config.json')
// ★ M1 收敛：设置域 StorePort（统一 KV + schema 校验，设计书 §3.2 / §3.4）。
//   全部设置类配置读写经此端口；写入由 validateAppConfig 做门禁。
const configStore: ConfigStore = createConfigStore({ configPath })
const historyPath = path.join(app.getPath('userData'), 'history.json')

// ★ M7：原生文案查表（每次现读 config.language；切换语言后新建的菜单 / 对话框
//   即刻生效。托盘菜单为创建时快照，登记为已知限制）。
const nativeT = createNativeT(() => {
  try {
    return configStore.readConfig().language
  } catch {
    return 'zh-CN'
  }
})

// ===== 笔记存储路径（Task 1 新增） =====
const notesDir = path.join(app.getPath('userData'), 'notes')
const indexPath = path.join(notesDir, 'index.json')
const workspacesPath = path.join(app.getPath('userData'), 'workspaces.json')
const tagsPath = path.join(app.getPath('userData'), 'tags.json')
// ===== 回收站路径（回收站机制新增） =====
const trashDir = path.join(app.getPath('userData'), 'trash')
const trashIndexPath = path.join(trashDir, 'index.json')
// 回收站自动清理时间：24 小时
const TRASH_TTL_MS = 24 * 60 * 60 * 1000

// ===== v1.1.1 异常日志系统 =====
// 日志存储目录：%APPDATA%\OncePad\logs\
// 日志文件命名：oncepad-YYYY-MM-DD.log（按天分割，便于排查）
// 捕获范围：主进程未捕获异常 / Promise 未处理拒绝 / 渲染进程崩溃 / GPU 崩溃 / 渲染进程前端错误
const logsDir = path.join(app.getPath('userData'), 'logs')

/**
 * 获取当前日期的日志文件路径（按天分割）
 */
function getCurrentLogFile(): string {
  const today = new Date().toISOString().slice(0, 10)
  return path.join(logsDir, `oncepad-${today}.log`)
}

/**
 * 写入错误日志（同步写入，避免日志丢失）
 * 日志格式：[ISO 时间戳] [级别] 消息
 * 安全策略：写入失败时仅 console.error，不再抛出异常（避免递归崩溃）
 */
function writeErrorLog(level: string, message: string): void {
  try {
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true })
    }
    const ts = new Date().toISOString()
    const logLine = `[${ts}] [${level}] ${message}\n`
    fs.appendFileSync(getCurrentLogFile(), logLine)
    // 同时输出到控制台，便于 dev 模式调试
    console.error(logLine)
  } catch (err) {
    // 日志写入失败时仅 console.error，避免递归崩溃
    console.error('Failed to write error log:', err)
  }
}

// v1.2.0 #6：根据 draftTtlDays 计算草稿过期时间（毫秒）
// 支持的值：1/2/3/7/30/365 天，默认 3 天
function getDraftTtlMs(days: number): number {
  const validDays = [1, 2, 3, 7, 30, 365]
  const d = validDays.includes(days) ? days : 3
  return d * 24 * 60 * 60 * 1000
}

// ★ M1 收敛：set-draft-ttl-days 的笔记域副作用 —— TTL 变更时重算所有草稿的
//   expiresAt（原 handler 内逻辑逐字保留）。
//   问题：用户从 3 天改成 1 年后，已有草稿的 expiresAt 仍为 createdAt + 3 天，
//   3 天后仍会被清除。修复：遍历所有草稿，按 createdAt 重算
//   expiresAt = createdAt + newTtl，同时更新笔记文件与索引，确保
//   cleanupExpiredNotes 和 isExpiringSoon 都基于一致的 expiresAt。
function recalcAllDraftExpiry(days: number): void {
  const newTtlMs = getDraftTtlMs(days)
  const index = loadNoteIndex()
  let updated = false
  for (const entry of index) {
    if (entry.type !== 'draft') continue
    try {
      const notePath = path.join(notesDir, `${entry.id}.json`)
      if (!fs.existsSync(notePath)) continue
      const note: Note = JSON.parse(fs.readFileSync(notePath, 'utf-8'))
      if (!note.createdAt) continue
      const newExpiresAt = new Date(new Date(note.createdAt).getTime() + newTtlMs).toISOString()
      note.expiresAt = newExpiresAt
      fs.writeFileSync(notePath, JSON.stringify(note, null, 2))
      entry.expiresAt = newExpiresAt
      updated = true
    } catch (e) {
      console.error(`failed to update expiresAt for draft ${entry.id}:`, e)
    }
  }
  if (updated) {
    saveNoteIndex(index)
    console.log(`draftTtlDays set to ${days}; recalculated expiresAt for all drafts`)
  }
}

// ★ M1 收敛：持久化 Config 模型已迁至设置域，单一真相源为
//   core/model 的 AppConfig（M1 收尾：原 SettingsConfig 已并入统一配置模型）。
//   此处仅保留类型别名，供 createWindow / registerShortcut 等窗口域函数使用。
type Config = AppConfig

interface HistoryEntry {
  id: string
  text: string
  createdAt: string
}


interface RecentFileEntry {
  filePath: string
  fileName: string
  lastOpenedAt: string
  preview: string
}

const recentFilesPath = path.join(app.getPath('userData'), 'recent-files.json')

function loadRecentFiles(): RecentFileEntry[] {
  try {
    if (fs.existsSync(recentFilesPath)) {
      const data = JSON.parse(fs.readFileSync(recentFilesPath, 'utf-8'))
      if (Array.isArray(data)) return data
    }
  } catch {}
  return []
}

function saveRecentFiles(entries: RecentFileEntry[]) {
  try {
    fs.writeFileSync(recentFilesPath, JSON.stringify(entries, null, 2))
  } catch (e) {
  console.error('failed to save recent-files.json:', e)
  }
}

function pushRecentFile(filePath: string, preview: string) {
  const list = loadRecentFiles().filter(e => e.filePath !== filePath)
  const entry: RecentFileEntry = {
    filePath,
    fileName: path.basename(filePath),
    lastOpenedAt: new Date().toISOString(),
    preview: preview.slice(0, 80),
  }
  list.unshift(entry)
  if (list.length > 50) list.length = 50
  saveRecentFiles(list)
}

interface FileWatcherEntry {
  watcher: fs.FSWatcher
  filePath: string
  lastMtimeMs: number
  ignoreUntilMs: number
}
const fileWatchers = new Map<number, FileWatcherEntry>()

function installFileWatcher(windowId: number, filePath: string) {
  uninstallFileWatcher(windowId)
  if (!filePath) return
  try {
    if (!fs.existsSync(filePath)) return
    const stat = fs.statSync(filePath)
    const watcher = fs.watch(filePath, { persistent: false }, (eventType) => {
      const entry = fileWatchers.get(windowId)
      if (!entry || entry.filePath !== filePath) return
      if (Date.now() < entry.ignoreUntilMs) return
      let curMtime = 0
      try { curMtime = fs.statSync(filePath).mtimeMs } catch { return }
      if (curMtime <= entry.lastMtimeMs) return
      const win = BrowserWindow.fromId(windowId)
      if (!win || win.isDestroyed()) return
      win.webContents.send('file:external-change', { filePath, eventType })
      entry.lastMtimeMs = curMtime
    })
    fileWatchers.set(windowId, {
      watcher,
      filePath,
      lastMtimeMs: stat.mtimeMs,
      ignoreUntilMs: 0,
    })
  } catch (e) {
  console.error('failed to install file watcher:', e)
  }
}

function uninstallFileWatcher(windowId: number) {
  const entry = fileWatchers.get(windowId)
  if (entry) {
    try { entry.watcher.close() } catch {}
    fileWatchers.delete(windowId)
  }
}

function ignoreNextWatcherEvent(windowId: number, filePath: string) {
  const entry = fileWatchers.get(windowId)
  if (entry && entry.filePath === filePath) {
    entry.ignoreUntilMs = Date.now() + 500
    try {
      entry.lastMtimeMs = fs.statSync(filePath).mtimeMs
    } catch {}
  }
}


// ===== 笔记存储相关类型（Task 1 新增，与 src/core/model/index.ts 保持一致） =====
// ★ M1 收尾：补齐 pinned 字段 —— 单一数据源 core/model/index.ts 的 Note/NoteIndexEntry
//   早已带 `pinned?: boolean`（置顶功能），本文件本地镜像接口此前未同步，导致
//   set-note-pinned / 索引重建等处使用 pinned 时类型报错。此处仅补类型声明，零行为变化。
type NoteColor = 'default' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'
type NoteType = 'draft' | 'pin'
type NoteFormat = 'plain' | 'md'

interface Note {
  id: string              // UUID v4
  title: string           // 自动截取首行，可手动修改
  content: string         // 正文内容
  type: NoteType          // 草稿 / 收藏
  tags: string[]          // 标签 ID 数组
  color: NoteColor        // 颜色标记
  workspace: string       // 所属工作区 ID（空字符串=默认区）
  createdAt: string       // ISO 8601
  updatedAt: string       // ISO 8601
  expiresAt: string | null // 草稿=创建时间+3天，收藏=null
  format: NoteFormat      // 纯文本 / Markdown
  pinned?: boolean        // 是否置顶（仅在收藏列表内生效，置顶笔记显示在列表顶部）
}

interface NoteIndexEntry {
  id: string
  title: string
  type: NoteType
  color: NoteColor
  tags: string[]
  workspace: string
  updatedAt: string
  expiresAt: string | null
  pinned?: boolean        // 是否置顶
}

// ===== 回收站条目类型（回收站机制新增） =====
// 笔记删除后移入回收站，保留 24 小时，过期后自动永久删除
interface TrashNoteEntry {
  id: string              // 原笔记 ID
  title: string
  type: NoteType
  color: NoteColor
  tags: string[]
  workspace: string
  format: NoteFormat
  deletedAt: string       // 删除时间（ISO 8601）
  expiresAt: string       // 回收站过期时间（deletedAt + 24h）
}

interface Workspace {
  id: string
  name: string
  icon: string            // emoji 图标
  createdAt: string
}

interface Tag {
  id: string
  name: string
  color: string
  usageCount: number
}

interface NoteQuery {
  workspaceId?: string
  type?: NoteType
  tagId?: string
  searchKeyword?: string
}

// ===== v1.2.0 P0-B / M7：可选文件关联分组 =====
// 分组定义已抽取至 platform/electron/file-association/types.ts（英文兜底文案 +
// Linux MIME 映射，D-M7-12b / 12c）；main.ts 只做装配与 IPC 注册。

// 辅助函数：执行系统命令并返回 Promise（windowsHide 避免弹出 cmd 窗口）
function execAsync(cmd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(cmd, { windowsHide: true }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

// ★ M7：文件关联平台适配器（win32 = 注册表；linux = mimeapps/.desktop）。
//   dev 模式跳过、平台分派、错误枚举化都在 ipc-file-association 分派器内。
const win32Adapter: FileAssociationAdapter = {
  setGroup: (group, enabled) =>
    setWin32Group({ exec: (cmd) => execAsync(cmd), exePath: process.execPath }, group, enabled),
  clearAll: () =>
    clearWin32Associations({ exec: (cmd) => execAsync(cmd), exePath: process.execPath }, FILE_ASSOCIATION_GROUPS),
}
const linuxAdapter = createLinuxAdapter({
  fs,
  homedir: () => os.homedir(),
  env: process.env,
  execPath: process.execPath,
  // B-P2-2: packed tray icon (extraResources) doubles as the hicolor icon
  // source; absent in dev mode -> the copy is skipped inside the adapter.
  iconSourcePath: path.join(process.resourcesPath || '', 'tray-icon.png') || undefined,
  runTool: (cmd, args) =>
    new Promise((resolve, reject) => {
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    }),
  log: (line) => writeErrorLog('INFO', line),
})

const fileAssocDeps: FileAssociationIpcDeps = {
  platform: process.platform,
  isDev: !!VITE_DEV_SERVER_URL,
  readEnabled: () => {
    try {
      return configStore.readConfig().fileAssociationGroups || []
    } catch {
      return []
    }
  },
  writeEnabled: (ids) => {
    const config = configStore.readConfig()
    config.fileAssociationGroups = ids
    configStore.writeConfig(config)
  },
  adapters: { win32: win32Adapter, linux: linuxAdapter },
  log: (line) => writeErrorLog('WARN', line),
}

function loadHistory(): HistoryEntry[] {
  try {
    if (fs.existsSync(historyPath)) {
      return JSON.parse(fs.readFileSync(historyPath, 'utf-8'))
    }
  } catch {}
  return []
}

function saveHistory(history: HistoryEntry[]) {
  fs.writeFileSync(historyPath, JSON.stringify(history, null, 2))
}

// ===== Task 1: notes/ 目录管理函数 =====

// 首次启动时创建 notes/ 目录、空 index.json、workspaces.json（含默认工作区）、tags.json
function initNotesDir() {
  try {
    // 创建 notes/ 目录
    if (!fs.existsSync(notesDir)) {
      fs.mkdirSync(notesDir, { recursive: true })
    }
    // 创建空 index.json
    if (!fs.existsSync(indexPath)) {
      saveNoteIndex([])
    }
    // 创建 workspaces.json（含默认工作区）
    if (!fs.existsSync(workspacesPath)) {
      const defaultWorkspaces: Workspace[] = [
        {
          id: 'default',
          name: 'Default Workspace',
          icon: '📝',
          createdAt: new Date().toISOString(),
        },
      ]
      saveWorkspaces(defaultWorkspaces)
    }
    // 创建空 tags.json
    if (!fs.existsSync(tagsPath)) {
      saveTags([])
    }
    // 创建 trash/ 目录和空 trash/index.json
    if (!fs.existsSync(trashDir)) {
      fs.mkdirSync(trashDir, { recursive: true })
    }
    if (!fs.existsSync(trashIndexPath)) {
      saveTrashIndex([])
    }
  } catch (e) {
    console.error('failed to initialize notes dir:', e)
  }
}

// 读取 index.json
function loadNoteIndex(): NoteIndexEntry[] {
  try {
    if (fs.existsSync(indexPath)) {
      return JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    }
  } catch (e) {
    console.error('failed to read notes index:', e)
  }
  return []
}

// 写入 index.json
function saveNoteIndex(index: NoteIndexEntry[]) {
  try {
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2))
  } catch (e) {
    console.error('failed to write notes index:', e)
  }
}

// 读取 {id}.json
function loadNote(id: string): Note | null {
  // 安全校验：id 必须是合法的 UUID 格式，防止路径遍历攻击
  if (!isValidNoteId(id)) {
  console.error(`invalid note id: ${id}`)
    return null
  }
  try {
    const notePath = path.join(notesDir, `${id}.json`)
    if (fs.existsSync(notePath)) {
      return JSON.parse(fs.readFileSync(notePath, 'utf-8'))
    }
  } catch (e) {
  console.error(`failed to read note ${id}:`, e)
  }
  return null
}

// 写入 {id}.json，同时更新 index.json 中对应条目
function saveNote(note: Note) {
  // 安全校验：note.id 必须是合法的 UUID 格式，防止路径遍历攻击
  if (!isValidNoteId(note.id)) {
  console.error(`invalid note id: ${note.id}`)
    return
  }
  try {
    const notePath = path.join(notesDir, `${note.id}.json`)
    fs.writeFileSync(notePath, JSON.stringify(note, null, 2))
    // 同步更新 index.json
    const index = loadNoteIndex()
    const entry: NoteIndexEntry = {
      id: note.id,
      title: note.title,
      type: note.type,
      color: note.color,
      tags: note.tags,
      workspace: note.workspace,
      updatedAt: note.updatedAt,
      expiresAt: note.expiresAt,
      pinned: note.pinned === true ? true : undefined,
    }
    const existIdx = index.findIndex(e => e.id === note.id)
    if (existIdx >= 0) {
      index[existIdx] = entry
    } else {
      index.unshift(entry)
    }
    saveNoteIndex(index)
  } catch (e) {
  console.error(`failed to save note ${note.id}:`, e)
  }
}

// 删除 {id}.json，从 index.json 移除
function deleteNote(id: string) {
  // 安全校验：id 必须是合法的 UUID 格式，防止路径遍历攻击
  if (!isValidNoteId(id)) {
  console.error(`invalid note id: ${id}`)
    return
  }
  // 回收站机制：删除笔记时移入回收站而非直接删除，24 小时后自动永久清理
  // 如果移入回收站失败（如文件不存在），回退到直接删除
  if (!moveNoteToTrash(id)) {
    try {
      const notePath = path.join(notesDir, `${id}.json`)
      if (fs.existsSync(notePath)) {
        fs.unlinkSync(notePath)
      }
      const index = loadNoteIndex()
      const newIndex = index.filter(e => e.id !== id)
      if (newIndex.length !== index.length) {
        saveNoteIndex(newIndex)
      }
    } catch (e) {
  console.error(`failed to delete note ${id}:`, e)
    }
  }
}

// 读取 workspaces.json
function loadWorkspaces(): Workspace[] {
  try {
    if (fs.existsSync(workspacesPath)) {
      return JSON.parse(fs.readFileSync(workspacesPath, 'utf-8'))
    }
  } catch (e) {
  console.error('failed to read workspaces:', e)
  }
  return []
}

// 写入 workspaces.json
function saveWorkspaces(workspaces: Workspace[]) {
  try {
    fs.writeFileSync(workspacesPath, JSON.stringify(workspaces, null, 2))
  } catch (e) {
  console.error('failed to write workspaces:', e)
  }
}

// 读取 tags.json
function loadTags(): Tag[] {
  try {
    if (fs.existsSync(tagsPath)) {
      const tags: Tag[] = JSON.parse(fs.readFileSync(tagsPath, 'utf-8'))
      return tags
    }
  } catch (e) {
  console.error('failed to read tags:', e)
  }
  return []
}

// 读取标签并动态统计每个标签被多少笔记使用（覆盖 usageCount，不持久化）
// 所有返回给前端的 IPC handler 都应使用此函数，保证 usageCount 始终准确
function getTagsWithUsage(): Tag[] {
  const tags = loadTags()
  const index = loadNoteIndex()
  const usageMap = new Map<string, number>()
  for (const entry of index) {
    for (const tagId of entry.tags) {
      usageMap.set(tagId, (usageMap.get(tagId) || 0) + 1)
    }
  }
  return tags.map(tag => ({
    ...tag,
    usageCount: usageMap.get(tag.id) || 0,
  }))
}

// 写入 tags.json
function saveTags(tags: Tag[]) {
  try {
    fs.writeFileSync(tagsPath, JSON.stringify(tags, null, 2))
  } catch (e) {
  console.error('failed to write tags:', e)
  }
}

// ===== 回收站管理函数（回收站机制新增） =====

// 读取 trash/index.json
function loadTrashIndex(): TrashNoteEntry[] {
  try {
    if (fs.existsSync(trashIndexPath)) {
      return JSON.parse(fs.readFileSync(trashIndexPath, 'utf-8'))
    }
  } catch (e) {
  console.error('failed to read trash index:', e)
  }
  return []
}

// 写入 trash/index.json
function saveTrashIndex(trash: TrashNoteEntry[]) {
  try {
    fs.writeFileSync(trashIndexPath, JSON.stringify(trash, null, 2))
  } catch (e) {
  console.error('failed to write trash index:', e)
  }
}

// 将笔记移入回收站：移动 {id}.json 到 trash/，在 trash/index.json 添加条目
function moveNoteToTrash(id: string): boolean {
  if (!isValidNoteId(id)) {
  console.error(`invalid note id: ${id}`)
    return false
  }
  try {
    const notePath = path.join(notesDir, `${id}.json`)
    if (!fs.existsSync(notePath)) return false
    // 读取笔记内容以构建回收站条目
    const note: Note = JSON.parse(fs.readFileSync(notePath, 'utf-8'))
    const now = new Date()
    const deletedAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + TRASH_TTL_MS).toISOString()
    const trashEntry: TrashNoteEntry = {
      id: note.id,
      title: note.title,
      type: note.type,
      color: note.color,
      tags: note.tags,
      workspace: note.workspace,
      format: note.format,
      deletedAt,
      expiresAt,
    }
    // 移动文件到 trash/ 目录
    const trashNotePath = path.join(trashDir, `${id}.json`)
    fs.renameSync(notePath, trashNotePath)
    // 添加到回收站索引
    const trashIndex = loadTrashIndex()
    trashIndex.unshift(trashEntry)
    saveTrashIndex(trashIndex)
    // 从笔记索引中移除
    const index = loadNoteIndex()
    const newIndex = index.filter(e => e.id !== id)
    if (newIndex.length !== index.length) {
      saveNoteIndex(newIndex)
    }
    return true
  } catch (e) {
  console.error(`failed to move note to trash ${id}:`, e)
    return false
  }
}

// 从回收站恢复笔记：将 {id}.json 移回 notes/，重建索引条目，从 trash/index.json 移除
function restoreNoteFromTrash(id: string): boolean {
  if (!isValidNoteId(id)) {
  console.error(`invalid note id: ${id}`)
    return false
  }
  try {
    const trashNotePath = path.join(trashDir, `${id}.json`)
    if (!fs.existsSync(trashNotePath)) return false
    // 读取笔记内容
    const note: Note = JSON.parse(fs.readFileSync(trashNotePath, 'utf-8'))
    // 移回 notes/ 目录
    const notePath = path.join(notesDir, `${id}.json`)
    fs.renameSync(trashNotePath, notePath)
    // 重建笔记索引条目
    const index = loadNoteIndex()
    const entry: NoteIndexEntry = {
      id: note.id,
      title: note.title,
      type: note.type,
      color: note.color,
      tags: note.tags,
      workspace: note.workspace,
      updatedAt: note.updatedAt,
      expiresAt: note.expiresAt,
      pinned: note.pinned === true ? true : undefined,
    }
    // 如果索引中已存在（不应发生但防御性处理），更新而非重复添加
    const existIdx = index.findIndex(e => e.id === note.id)
    if (existIdx >= 0) {
      index[existIdx] = entry
    } else {
      index.unshift(entry)
    }
    saveNoteIndex(index)
    // 从回收站索引中移除
    const trashIndex = loadTrashIndex()
    const newTrashIndex = trashIndex.filter(e => e.id !== id)
    if (newTrashIndex.length !== trashIndex.length) {
      saveTrashIndex(newTrashIndex)
    }
    return true
  } catch (e) {
  console.error(`failed to restore note from trash ${id}:`, e)
    return false
  }
}

// 永久删除回收站中的笔记：删除 trash/{id}.json，从 trash/index.json 移除
function permanentlyDeleteNote(id: string): boolean {
  if (!isValidNoteId(id)) {
  console.error(`invalid note id: ${id}`)
    return false
  }
  try {
    const trashNotePath = path.join(trashDir, `${id}.json`)
    if (fs.existsSync(trashNotePath)) {
      fs.unlinkSync(trashNotePath)
    }
    const trashIndex = loadTrashIndex()
    const newTrashIndex = trashIndex.filter(e => e.id !== id)
    if (newTrashIndex.length !== trashIndex.length) {
      saveTrashIndex(newTrashIndex)
    }
    return true
  } catch (e) {
  console.error(`failed to permanently delete ${id}:`, e)
    return false
  }
}

// 清空回收站：删除 trash/ 下所有 {id}.json，清空 trash/index.json
function emptyTrash(): boolean {
  try {
    // 删除 trash/ 下所有 .json 文件（排除 index.json）
    const files = fs.readdirSync(trashDir).filter(f => f.endsWith('.json') && f !== 'index.json')
    for (const file of files) {
      fs.unlinkSync(path.join(trashDir, file))
    }
    saveTrashIndex([])
    return true
  } catch (e) {
  console.error('failed to empty trash:', e)
    return false
  }
}

// ===== 品牌升级数据迁移（one-time-editor → oncepad）=====
// 检测旧应用名残留目录，自动迁移所有用户数据到新路径。
// 幂等设计：新路径已有笔记文件时跳过文件迁移，但始终校验并修复 index.json。
function migrateFromOldAppName() {
  try {
    const oldUserDataPath = path.join(app.getPath('appData'), 'one-time-editor')
    const newUserDataPath = app.getPath('userData')
    const newNotesDir = path.join(newUserDataPath, 'notes')

    // 判断旧路径是否存在（决定是否需要执行文件迁移）
    const oldPathExists = fs.existsSync(oldUserDataPath)

    // 判断新路径是否已有笔记文件（决定是否跳过文件迁移）
    let newNotesCount = 0
    if (fs.existsSync(newNotesDir)) {
      newNotesCount = fs.readdirSync(newNotesDir).filter(f => f.endsWith('.json') && f !== 'index.json').length
    }

    // 仅在旧路径存在且新路径无笔记时执行文件迁移
    if (oldPathExists && newNotesCount === 0) {
  console.log(`[OncePad] legacy app data dir detected: ${oldUserDataPath}; migrating to ${newUserDataPath}`)

      // 需要迁移的用户数据文件清单
      const filesToMigrate = [
        'config.json',
        'history.json',
        'tags.json',
        'workspaces.json',
        'debug.log',
      ]
      // 需要迁移的目录清单
      const dirsToMigrate = ['notes', 'trash']

      // 迁移单个文件（用户数据文件优先使用旧路径版本覆盖新路径）
      // 注意：config.json 等用户数据文件包含用户真实设置，应覆盖新路径的默认生成版本
      for (const fileName of filesToMigrate) {
        const srcFile = path.join(oldUserDataPath, fileName)
        const dstFile = path.join(newUserDataPath, fileName)
        if (!fs.existsSync(srcFile)) continue
        try {
          // 用户数据文件：旧路径存在则覆盖新路径（旧路径是用户真实数据）
          fs.copyFileSync(srcFile, dstFile)
  console.log(`[OncePad] migrating file: ${fileName}`)
        } catch (e) {
  console.error(`[OncePad] failed to migrate file ${fileName}:`, e)
        }
      }

      // 迁移目录（递归复制，已存在的文件跳过）
      for (const dirName of dirsToMigrate) {
        const srcDir = path.join(oldUserDataPath, dirName)
        const dstDir = path.join(newUserDataPath, dirName)
        if (!fs.existsSync(srcDir)) continue
        try {
          if (!fs.existsSync(dstDir)) {
            fs.mkdirSync(dstDir, { recursive: true })
          }
          copyDirRecursive(srcDir, dstDir)
  console.log(`[OncePad] migrating dir: ${dirName}/`)
        } catch (e) {
  console.error(`[OncePad] failed to migrate dir ${dirName}/:`, e)
        }
      }

      // 迁移完成后在旧目录写入迁移标记，便于排查
      try {
        const migrationMark = path.join(oldUserDataPath, '.migrated-to-oncepad')
        fs.writeFileSync(migrationMark, new Date().toISOString())
      } catch {}

  console.log('[OncePad] data migration finished')
    }

    // 始终校验并修复 index.json：扫描 notes/ 目录所有笔记文件，重建索引
    // 解决 copyDirRecursive 跳过已存在文件导致 index.json 未覆盖的问题
    // 也用于修复其他原因导致的 index.json 不一致
    if (fs.existsSync(newNotesDir)) {
      try {
        const noteFiles = fs.readdirSync(newNotesDir).filter(f => f.endsWith('.json') && f !== 'index.json')
        const currentIndex = loadNoteIndex()
        // 笔记文件数与索引条目数不匹配时重建
        if (noteFiles.length !== currentIndex.length) {
  console.log(`[OncePad] index.json out of sync (files ${noteFiles.length}, index ${currentIndex.length}); rebuilding`)
          const rebuiltIndex: NoteIndexEntry[] = []
          for (const file of noteFiles) {
            try {
              const notePath = path.join(newNotesDir, file)
              const note: Note = JSON.parse(fs.readFileSync(notePath, 'utf-8'))
              rebuiltIndex.push({
                id: note.id,
                title: note.title,
                type: note.type,
                color: note.color,
                tags: note.tags,
                workspace: note.workspace,
                updatedAt: note.updatedAt,
                expiresAt: note.expiresAt,
                pinned: note.pinned === true ? true : undefined,
              })
            } catch (e) {
  console.error(`[OncePad] failed to read note while rebuilding index ${file}:`, e)
            }
          }
          saveNoteIndex(rebuiltIndex)
  console.log(`[OncePad] notes/index.json rebuilt with ${rebuiltIndex.length} notes`)
        }
      } catch (e) {
  console.error('[OncePad] failed to rebuild notes/index.json:', e)
      }
    }
  } catch (e) {
  console.error('[OncePad] data migration failed:', e)
    // 迁移失败不阻塞应用启动，用户可手动迁移
  }
}

// 递归复制目录（已存在的文件跳过，避免覆盖新路径已有数据）
function copyDirRecursive(src: string, dst: string) {
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(dst, { recursive: true })
  }
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const dstPath = path.join(dst, entry.name)
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath)
    } else {
      if (fs.existsSync(dstPath)) continue  // 已存在则跳过
      fs.copyFileSync(srcPath, dstPath)
    }
  }
}

// ===== Task 2: 旧数据迁移逻辑 =====

// 检测 history.json 存在且 notes/ 目录不存在时触发迁移
function migrateHistoryToNotes() {
  // ★ M1 收尾（真实 bug 修复）：原实现在此引用了未定义的 `config` 变量（TS2304），
  //   migrateHistoryToNotes 执行到 TTL 计算即抛 ReferenceError，被外层 catch 吞掉，
  //   导致旧 history.json 迁移静默失败——该函数自 2026-07-10 起从未成功执行过。
  //   现 TTL 改经 configStore.readConfig() 读取（StorePort 收敛后的单一真相源，与
  //   本文件其余 6+ 处取配置方式一致），draftTtlDays 缺省回退 3 天。
  //   迁移核心逻辑已逐字提取至 src/platform/electron/migration.ts（依赖注入，配
  //   migration.test.ts 用临时目录驱动真实文件系统做单元覆盖）；此处仅做依赖装配，
  //   函数签名（无参 void）与调用点（app.whenReady 内）均不变，行为零变化。
  runMigrateHistoryToNotes({
    notesDir,
    historyPath,
    backupPath: path.join(app.getPath('userData'), 'history.json.bak'),
    readDraftTtlDays: () => configStore.readConfig().draftTtlDays,
    getDraftTtlMs,
    saveNoteIndex,
    initNotesDir,
    // 日志文案由主进程提供（platform/ 层保持零硬编码中文，遵循架构门禁 ③）；
    // 文案与迁移函数原实现逐字一致，运行时输出不变。
onMigrated: (count) => console.log(`migration done: moved ${count} history records to notes/`),
onIndexRebuildItemFailed: (file, err) => console.error(`failed to read note while rebuilding index ${file}:`, err),
onMigrationFailed: (err) => console.error('failed to migrate history.json to notes/:', err),
  })
}

// ===== Task 3: 草稿过期清理机制 =====

// 读取 index.json，筛选 type='draft' 且 expiresAt < now 的条目，移入回收站
// 同时清理回收站中超过 24 小时的条目（永久删除）
function cleanupExpiredNotes() {
  try {
    const index = loadNoteIndex()
    if (index.length > 0) {
      const now = Date.now()
      const expiredIds: string[] = []
      for (const entry of index) {
        if (entry.type === 'draft' && entry.expiresAt) {
          const expiresTime = new Date(entry.expiresAt).getTime()
          if (Number.isFinite(expiresTime) && expiresTime < now) {
            expiredIds.push(entry.id)
          }
        }
      }
      if (expiredIds.length > 0) {
        // 过期草稿移入回收站（而非直接永久删除），给用户最后的恢复机会
        for (const id of expiredIds) {
          moveNoteToTrash(id)
        }
  console.log(`expired drafts cleaned: moved ${expiredIds.length} to trash`)
      }
    }
    // 清理回收站中超过 24 小时的条目（永久删除）
    cleanupExpiredTrash()
  } catch (e) {
  console.error('failed to clean expired drafts:', e)
  }
}

// 清理回收站中过期的条目（expiresAt < now）
function cleanupExpiredTrash() {
  try {
    const trashIndex = loadTrashIndex()
    if (trashIndex.length === 0) return
    const now = Date.now()
    const expiredIds: string[] = []
    for (const entry of trashIndex) {
      const expiresTime = new Date(entry.expiresAt).getTime()
      if (Number.isFinite(expiresTime) && expiresTime < now) {
        expiredIds.push(entry.id)
      }
    }
    if (expiredIds.length === 0) return
    // 永久删除过期的回收站条目
    for (const id of expiredIds) {
      try {
        const trashNotePath = path.join(trashDir, `${id}.json`)
        if (fs.existsSync(trashNotePath)) {
          fs.unlinkSync(trashNotePath)
        }
      } catch (e) {
  console.error(`failed to clean trash file ${id}:`, e)
      }
    }
    // 从 trash/index.json 中移除
    const newTrashIndex = trashIndex.filter(e => !expiredIds.includes(e.id))
    saveTrashIndex(newTrashIndex)
  console.log(`trash cleaned: permanently deleted ${expiredIds.length}`)
  } catch (e) {
  console.error('failed to clean trash:', e)
  }
}

// ===== Task 12-13: 文件打开处理与多窗口辅助函数 =====

// 支持的文件扩展名（v1.1.0 扩展：覆盖常见文本/代码/配置格式）
const SUPPORTED_EXTS = [
  // 文档类
  '.md', '.markdown', '.txt', '.text', '.log',
  // 代码类
  '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs', '.json', '.css', '.scss', '.sass', '.less',
  '.html', '.htm', '.xml', '.svg', '.vue', '.svelte',
  '.py', '.rb', '.php', '.java', '.c', '.cpp', '.h', '.hpp', '.cs',
  '.go', '.rs', '.swift', '.kt', '.scala', '.clj', '.ex', '.exs',
  '.sh', '.bash', '.zsh', '.fish', '.bat', '.cmd', '.ps1',
  // 配置类
  '.yml', '.yaml', '.toml', '.ini', '.conf', '.cfg', '.properties',
  '.env', '.editorconfig', '.gitignore', '.gitattributes',
  // 数据类
  '.csv', '.tsv', '.sql',
  // 其他文本类
  '.diff', '.patch', '.rtf',
]

/**
 * 检测文件内容是否为纯文本（v1.1.0 新增）
 * 用于处理后缀名未收录的文件：只要内容是纯文本就允许打开
 *
 * 检测策略：
 * 1. 读取文件前 8KB 字节
 * 2. 检测是否包含 NULL 字节（二进制文件标志）
 * 3. 检测是否包含大量非打印字符
 *
 * @param filePath 文件路径
 * @returns true=纯文本，false=二进制文件
 */
function isPlainTextFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r')
    const buffer = Buffer.alloc(8192)
    const bytesRead = fs.readSync(fd, buffer, 0, 8192, 0)
    fs.closeSync(fd)
    const slice = buffer.subarray(0, bytesRead)
    // 二进制文件标志：包含 NULL 字节
    if (slice.includes(0)) return false
    // 检测非打印字符比例（排除常见的 \r \n \t）
    let nonPrintable = 0
    for (let i = 0; i < bytesRead; i++) {
      const byte = slice[i]
      // 允许：\t(9) \n(10) \r(13) 32-126(ASCII 可打印) 128-255(UTF-8 多字节)
      if (byte < 9 || (byte > 13 && byte < 32)) {
        nonPrintable++
      }
    }
    // 非打印字符超过 5% 判定为二进制
    if (bytesRead > 0 && nonPrintable / bytesRead > 0.05) return false
    return true
  } catch {
    return false
  }
}

// 从命令行参数中提取文件路径（用于双击文件打开场景）
// v1.1.0 扩展：支持所有文本类文件，后缀名未收录时检测内容是否为纯文本
function extractFilePathFromArgs(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]
    // 跳过以 - 或 -- 开头的参数（electron 开发模式参数）
    if (arg.startsWith('-')) continue
    // 解析为绝对路径
    const resolved = path.resolve(arg)
    if (!fs.existsSync(resolved)) continue
    // 后缀名在支持清单中 → 直接通过
    const ext = path.extname(arg).toLowerCase()
    if (SUPPORTED_EXTS.includes(ext)) {
      return resolved
    }
    // 后缀名未收录 → 检测内容是否为纯文本
    if (isPlainTextFile(resolved)) {
      return resolved
    }
  }
  return null
}

// 获取最后活动的窗口（优先返回当前聚焦窗口，否则返回最后创建的窗口）
function getLastWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && windows.has(focused.id)) {
    return focused
  }
  const wins = Array.from(windows.values())
  return wins.length > 0 ? wins[wins.length - 1] : null
}

// 路径安全校验：仅允许 .md/.markdown 扩展名，解析为绝对路径并检查存在性
// UUID v4 格式校验（防止路径遍历攻击：id 拼接到文件路径前必须验证）
// 标准格式：xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx（小写十六进制）
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function isValidNoteId(id: string): boolean {
  return typeof id === 'string' && UUID_REGEX.test(id)
}

function validateFilePath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase()
  const resolved = path.resolve(filePath)
  if (!fs.existsSync(resolved)) {
    return null
  }
  // 后缀名在支持清单中 → 直接通过
  if (SUPPORTED_EXTS.includes(ext)) {
    return resolved
  }
  // v1.1.0 新增：后缀名未收录时，检测文件内容是否为纯文本
  // 只要内容是纯文本（如 .log 变体、无后缀文件、代码文件等），就允许打开
  if (isPlainTextFile(resolved)) {
    return resolved
  }
  return null
}

// ★ 对抗审查 P1-1：meta 缺失时的编码探测辅助 —— 探测现有文件的
//   encoding/eol/bom（走 core detectEncoding + iconv 往返校验，§9.3），
//   探测不出（文件不存在 / 非文件 / 过大 / unknown 编码）返回 null，
//   调用方据此**拒绝盲写**（初版在 meta 缺失时 writeFileSync 强制 utf-8，
//   非原子且绕过 unknown 守卫）。
function probeFileMeta(filePath: string): FileMeta | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return null
    if (stat.size > 10 * 1024 * 1024) return null
    const bytes = new Uint8Array(fs.readFileSync(filePath))
    const probe = detectEncoding(bytes, { roundTrip: roundTripOk })
    if (probe.encoding === 'unknown') return null
    const text = decode(bytes, probe.encoding, true)
    return { encoding: probe.encoding, eol: detectEol(text), bom: probe.bom }
  } catch {
    return null
  }
}

// 创建新窗口加载指定文件（用于 second-instance 场景）
function loadFileToNewWindow(filePath: string) {
  const resolved = validateFilePath(filePath)
  if (!resolved) {
  console.error('file path invalid or does not exist')
    return
  }
  const config = configStore.readConfig()
  createWindow(config, resolved)
}

// 创建系统托盘图标和菜单
// 功能：单击托盘显示窗口、右键菜单（显示/退出）、防止应用在所有窗口隐藏时退出
function createTray() {
  // 托盘图标加载策略（extraResources 方案）：
  // 通过 package.json 的 extraResources 配置，图标文件被复制到 asar 外部的 resources/ 目录
  // 避免了 asar 虚拟文件系统导致 nativeImage 加载失败的问题
  // 打包后路径：process.resourcesPath/tray-icon.png
  // 开发模式路径：build/icon.iconset/icon_32x32.png
  let trayImage: Electron.NativeImage = nativeImage.createEmpty()
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray-icon.png')
    : path.join(__dirname, '../../build/icon.iconset/icon_32x32.png')

  try {
    // 直接用 createFromPath 读取 asar 外部文件（不存在 asar 路径问题）
    trayImage = nativeImage.createFromPath(iconPath)
    // 如果失败，尝试用 fs.readFileSync + createFromBuffer
    if (trayImage.isEmpty()) {
      const buf = fs.readFileSync(iconPath)
      trayImage = nativeImage.createFromBuffer(buf)
    }
    // 全部失败，使用空图标
    if (trayImage.isEmpty()) {
      trayImage = nativeImage.createEmpty()
    }
  } catch {
    trayImage = nativeImage.createEmpty()
  }

  tray = new Tray(trayImage)
  tray.setToolTip('OncePad')

  // 右键菜单：显示窗口 / 新建笔记 / 退出
  const contextMenu = Menu.buildFromTemplate([
    {
      label: nativeT('native.tray.showWindow'),
      click: () => {
        // 显示第一个可见窗口，或恢复第一个隐藏窗口
        const wins = Array.from(windows.values())
        if (wins.length === 0) {
          createWindow(configStore.readConfig())
          return
        }
        const visible = wins.find(w => w.isVisible())
        if (visible) {
          visible.focus()
        } else {
          wins[0].show()
          wins[0].focus()
        }
      },
    },
    {
      label: nativeT('native.tray.newNote'),
      click: () => {
        createWindow(configStore.readConfig())
      },
    },
    { type: 'separator' },
    {
      label: nativeT('native.tray.quit'),
      click: () => {
        // 销毁托盘并退出应用
        if (tray) {
          tray.destroy()
          tray = null
        }
        app.quit()
      },
    },
  ])
  tray.setContextMenu(contextMenu)

  // 单击托盘图标：显示窗口
  tray.on('click', () => {
    const wins = Array.from(windows.values())
    if (wins.length === 0) {
      createWindow(configStore.readConfig())
      return
    }
    const visible = wins.find(w => w.isVisible())
    if (visible) {
      // 已有可见窗口，聚焦它
      visible.focus()
    } else {
      // 所有窗口都隐藏，显示第一个并聚焦
      wins[0].show()
      wins[0].focus()
    }
  })
}

function createWindow(config: Config, filePath?: string) {
  // 检测 --hidden 命令行参数（开机自启隐藏模式）
  const startHidden = process.argv.includes('--hidden')
  // 使用保存的窗口尺寸/位置，若无则使用默认值 700x500
  const bounds = config.windowBounds
  let width = bounds?.width || 700
  let height = bounds?.height || 500
  let x = bounds?.x
  let y = bounds?.y

  // 校验窗口位置是否在可见屏幕范围内
  // 修复：若保存的坐标超出所有显示器范围（如外接显示器拔出后），重置到主屏居中
  if (x !== undefined && y !== undefined) {
    const centerX = x + width / 2
    const centerY = y + height / 2
    const displays = screen.getAllDisplays()
    const isVisible = displays.some(d =>
      centerX >= d.bounds.x && centerX <= d.bounds.x + d.bounds.width &&
      centerY >= d.bounds.y && centerY <= d.bounds.y + d.bounds.height
    )
    if (!isVisible) {
      // 窗口中心不在任何显示器内，重置到主屏居中并限制尺寸
      const primaryDisplay = screen.getPrimaryDisplay()
      width = Math.min(width, primaryDisplay.workAreaSize.width)
      height = Math.min(height, primaryDisplay.workAreaSize.height)
      x = Math.max(0, Math.floor((primaryDisplay.workAreaSize.width - width) / 2))
      y = Math.max(0, Math.floor((primaryDisplay.workAreaSize.height - height) / 2))
    }
  }

  const newWin = new BrowserWindow({
    width,
    height,
    x,
    y,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 15, y: 15 },
    // v1.4.1：显示系统窗口=Windows 原生窗口控制按钮（Window Controls Overlay）叠加在应用顶栏上；
    //         关闭=应用内置 WinUI 3 标题栏按钮。两种模式都无系统标题栏（frame:false），仅窗口按钮来源不同。
    frame: false,
    titleBarOverlay: config.showSystemWindow === true
      ? { ...wcoFallbackFor('night'), height: 44 }
      : false,
    show: false,
    skipTaskbar: false,
    alwaysOnTop: config.alwaysOnTop,
    // 窗口图标：开发模式下从 build/icon.png 加载，打包后由 electron-builder 自动嵌入
    icon: path.join(__dirname, '../../build/icon.png'),
  })

  const winId = newWin.id
  // 注册到多窗口管理器
  windows.set(winId, newWin)
  windowTexts.set(winId, '')
  if (filePath) {
    windowFiles.set(winId, filePath)
  }

  newWin.on('ready-to-show', () => {
    // --hidden 模式下不显示窗口，仅隐藏到后台
    if (startHidden) {
      // skipTaskbar 已设为 false，这里仅不调用 show()
      // 窗口保持隐藏状态，用户通过快捷键唤出
      return
    }
    newWin.show()
    newWin.focus()
  })

  // v1.4.0：最大化状态变化广播（内置标题栏切换 最大化/还原图标）
  newWin.on('maximize', () => newWin.webContents.send('window:maximize-changed', true))
  newWin.on('unmaximize', () => newWin.webContents.send('window:maximize-changed', false))

  // 窗口尺寸/位置变化时持久化（防抖：500ms 内只保存一次）
  let boundsSaveTimer: ReturnType<typeof setTimeout> | null = null
  const saveBoundsDebounced = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer)
    boundsSaveTimer = setTimeout(() => {
      try {
        const currentBounds = newWin.getNormalBounds()
        const cfg = configStore.readConfig()
        cfg.windowBounds = { x: currentBounds.x, y: currentBounds.y, width: currentBounds.width, height: currentBounds.height }
        configStore.writeConfig(cfg)
      } catch {}
    }, 500)
  }
  newWin.on('resize', saveBoundsDebounced)
  newWin.on('move', saveBoundsDebounced)

  // 失焦自动隐藏：窗口失去焦点时自动隐藏到托盘（可配置）
  newWin.on('blur', () => {
    const cfg = configStore.readConfig()
    if (cfg.blurToHide === true) {
      newWin.hide()
    }
  })

  newWin.on('close', (event) => {
    // v1.1.0：文件模式下检查未保存修改
    // 如果窗口有关联文件且未在强制关闭集合中，拦截关闭并通知渲染进程处理
    const filePath = windowFiles.get(winId)
    if (filePath && !forceClose.has(winId)) {
      event.preventDefault()
      // 通知渲染进程执行关闭流程（含未保存检查）
      newWin.webContents.send('request-close')
      return
    }
    // 关闭时立即保存窗口尺寸/位置
    try {
      const currentBounds = newWin.getNormalBounds()
      const cfg = configStore.readConfig()
      cfg.windowBounds = { x: currentBounds.x, y: currentBounds.y, width: currentBounds.width, height: currentBounds.height }
      configStore.writeConfig(cfg)
    } catch {}
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer)
    // 关闭时复制该窗口文本到剪贴板并保存到历史
    const text = windowTexts.get(winId) || ''
    copyText(text)
    saveTextToHistory(text)
    // 清理强制关闭标记
    forceClose.delete(winId)
  })

  newWin.on('closed', () => {
    // 从管理器移除
    windows.delete(winId)
    windowTexts.delete(winId)
    windowFiles.delete(winId)
    forceClose.delete(winId)
  })

  // 编辑器右键菜单：剪切/复制/粘贴/全选（原生 Electron Menu）
  // ★ M1 收尾（真实 bug 修复）：Electron 44 起主进程 clipboard 全部异步化（官方
  //   breaking change：readText/writeText 等返回 Promise，对齐 W3C Clipboard API）。
  //   原代码 `clipboard.readText().length` 取的是 Promise.length（undefined），使
  //   hasClipboard 恒为 false，右键菜单"粘贴"项被永久禁用——M0b"Electron 升 45"
  //   时漏改的调用点。修复：handler 改 async + await readText()。
  //   另两处类型/语义对齐：剪切/复制的 enabled 用 Boolean(hasSelection) && canCut 显式
  //   布尔（主 agent 裁决：保持"无选区即禁用"的原意，避免空串 "" 泄漏到 enabled?: boolean
  //   被 Electron 按"未设置→默认可用"处理）；popup 改用 Electron 45 的 PopupOptions 签名
  //   （context-menu 触发时 newWin 即焦点窗口，与 Electron 文档"默认为焦点窗口"语义等价）。
  newWin.webContents.on('context-menu', async (_event, params) => {
    const hasSelection = params.selectionText && params.selectionText.length > 0
    // ★ Batch 4 路 F1（M1 遗留）：Electron 44+ 剪贴板异步化后，readText 失败会令本
    //   async handler 产生未处理 rejection。加 try/catch：失败按「无剪贴板内容」降级
    //   （粘贴项禁用，菜单其余项不受影响），细节仅记主进程日志。
    let hasClipboard = false
    try {
      hasClipboard = (await clipboard.readText()).length > 0
    } catch (err) {
      writeErrorLog('ERROR', `context-menu: clipboard.readText failed: ${err}`)
    }
    const menu = Menu.buildFromTemplate([
      { label: nativeT('native.contextMenu.cut'), role: 'cut', enabled: Boolean(hasSelection) && params.editFlags.canCut },
      { label: nativeT('native.contextMenu.copy'), role: 'copy', enabled: Boolean(hasSelection) && params.editFlags.canCopy },
      { label: nativeT('native.contextMenu.paste'), role: 'paste', enabled: hasClipboard && params.editFlags.canPaste },
      { type: 'separator' },
      { label: nativeT('native.contextMenu.selectAll'), role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ])
    menu.popup({ window: newWin })
  })

  // v1.2.0 P0-A Layer 1：拦截窗口内导航（根本防御）
  // 根因：MD 预览区 <a href> 点击时 Electron 默认在当前窗口内加载网页，无返回按钮导致卡死
  // 修复：所有非应用内部页面加载（file:// 加载 index.html）一律阻止，阻止后由渲染层走 openExternal
  newWin.webContents.on('will-navigate', (event, url) => {
    // 允许应用内部页面加载（file:// 协议加载 dist-renderer/index.html）
    if (url.startsWith('file://')) return
    // 允许 dev server 热更新导航（仅开发模式）
    if (VITE_DEV_SERVER_URL && url.startsWith(VITE_DEV_SERVER_URL)) return
    // 阻止所有其他导航（http/https/mailto/ftp/自定义协议等）
    event.preventDefault()
    writeErrorLog('WARN', `Blocked in-app navigation: ${url}`)
  })

  // v1.2.0 P0-A Layer 2：禁用窗口内新窗口打开（防御嵌套）
  // 阻止 target="_blank" 或 window.open() 在应用内创建新 BrowserWindow
  newWin.webContents.setWindowOpenHandler(({ url }) => {
    // 所有 window.open 调用一律拒绝在应用内打开
    // 渲染层应通过 openExternal IPC 走系统浏览器
    writeErrorLog('WARN', `Blocked in-app window open: ${url}`)
    return { action: 'deny' }
  })

  // v1.1.1：渲染进程崩溃捕获（Electron 28+ 使用 render-process-gone 事件）
  newWin.webContents.on('render-process-gone', (_event, details) => {
    writeErrorLog('FATAL', `Renderer process gone: reason=${details.reason}, exitCode=${details.exitCode}`)
  })

  // v1.1.1：渲染进程无响应捕获
  newWin.on('unresponsive', () => {
    writeErrorLog('WARN', `Window unresponsive: id=${newWin.id}`)
  })

  // 加载 URL：如果有 filePath，通过 query parameter 传递给渲染进程
  if (VITE_DEV_SERVER_URL) {
    if (filePath) {
      const url = new URL(VITE_DEV_SERVER_URL)
      url.searchParams.set('file', filePath)
      newWin.loadURL(url.toString())
    } else {
      newWin.loadURL(VITE_DEV_SERVER_URL)
    }
  } else {
    if (filePath) {
      newWin.loadFile(path.join(process.env.DIST!, 'index.html'), {
        query: { file: filePath },
      })
    } else {
      newWin.loadFile(path.join(process.env.DIST!, 'index.html'))
    }
  }

  // dev 模式自动打开 DevTools（调试中文输入法问题）
  if (VITE_DEV_SERVER_URL) {
    newWin.webContents.openDevTools({ mode: 'detach' })
  }

  return newWin
}

function toggleWindow() {
  if (windows.size === 0) {
    createWindow(configStore.readConfig())
    return
  }
  // 检查是否有可见窗口
  const allWindows = Array.from(windows.values())
  const visibleWindows = allWindows.filter(w => w.isVisible())
  if (visibleWindows.length > 0) {
    // 有可见窗口 → 隐藏所有窗口
    // Ported from upstream v1.3.2: the copy-on-hide step is gated by the
    // copyOnHide switch (default on; only an explicit false disables it, see
    // shouldCopyOnHide). When off, hiding no longer overwrites the clipboard.
    // No other hide path changes (blur-to-hide / hide-window IPC / close-window
    // never copied text; the close event still copies on a real close).
    const lastWin = getLastWindow()
    if (lastWin && shouldCopyOnHide(configStore.readConfig())) {
      const text = windowTexts.get(lastWin.id) || ''
      copyText(text)
    }
    if (process.platform === 'darwin') {
      app.hide()
    } else {
      for (const w of visibleWindows) {
        w.hide()
      }
    }
  } else {
    // 所有窗口都隐藏 → 显示所有窗口，聚焦最后一个
    for (const w of allWindows) {
      w.show()
    }
    const lastWin = getLastWindow()
    if (lastWin) {
      lastWin.focus()
    }
  }
}

function copyText(text: string) {
  if (text.trim()) {
    // Electron 44+: clipboard.writeText returns a Promise (async clipboard API).
    // Handle the rejection by logging it so a clipboard failure never becomes an
    // unhandled rejection / uncaught exception. Fire-and-forget (no await) keeps
    // the existing hide/close timing unchanged.
    void clipboard.writeText(text).catch((err) => {
      writeErrorLog('ERROR', `copyText: clipboard.writeText failed: ${err}`)
    })
  }
}

function saveTextToHistory(text: string) {
  if (!text.trim()) return
  const history = loadHistory()
  const entry: HistoryEntry = {
    id: Date.now().toString(),
    text,
    createdAt: new Date().toISOString(),
  }
  history.unshift(entry)
  if (history.length > 100) {
    history.splice(100)
  }
  saveHistory(history)
}

// ★ M7 D-M7-10：快捷键注册守卫（抽出纯函数 registerShortcutWithGuard）。
//   globalShortcut.register 返回 false 或抛错都视为失败并回退默认键；两次都
//   失败 → 日志 [shortcut] register-failed accelerator=<key>（只记按键组合）
//   + 运行态 shortcutRegistrationFailed（经 get-runtime-status 暴露）；注册
//   成功（含回退成功）清除失败态。
let shortcutRegistrationFailed = false
let shortcutAccelerator = ''

function registerShortcut(config: Config) {
  const outcome = registerShortcutWithGuard({
    unregisterAll: () => globalShortcut.unregisterAll(),
    register: (accelerator) => {
      try {
        return globalShortcut.register(accelerator, toggleWindow)
      } catch {
        return false
      }
    },
    primary: config.shortcut,
    fallback: DEFAULT_SHORTCUT,
  })
  // 空字符串 = 用户禁用（新建/复制默认为空），不注册也不置失败态
  if (!outcome.attempted) {
    shortcutAccelerator = ''
    shortcutRegistrationFailed = false
    return
  }
  shortcutAccelerator = outcome.accelerator
  if (outcome.registered) {
    shortcutRegistrationFailed = false
    if (outcome.fallbackUsed) {
      writeErrorLog('WARN', `[shortcut] register-failed accelerator=${outcome.accelerator} reason=fallback-used`)
    }
  } else {
    shortcutRegistrationFailed = true
    writeErrorLog('WARN', `[shortcut] register-failed accelerator=${outcome.accelerator}`)
  }
}

// ===== Task 12: 单实例锁 + 文件打开处理 =====

// 启动时从命令行参数提取文件路径（双击 .md 文件启动场景）
const initialFilePath = extractFilePathFromArgs(process.argv)

// 请求单实例锁：确保只有一个应用实例运行
const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  // 获取锁失败，说明已有实例运行，直接退出
  app.quit()
} else {
  // 监听 second-instance 事件：应用已运行时再次双击文件触发
  app.on('second-instance', (_event, commandLine, _workingDirectory) => {
    const filePath = extractFilePathFromArgs(commandLine)

    if (filePath) {
      // v1.1.1：优先复用已有窗口加载文件，避免创建新窗口的开销
      const lastWin = getLastWindow()
      if (lastWin) {
        // 聚焦已有窗口
        if (lastWin.isMinimized()) lastWin.restore()
        lastWin.show()
        lastWin.focus()
        // 通知渲染进程在已有窗口中加载文件（渲染进程会先检查未保存修改）
        lastWin.webContents.send('load-file-in-window', filePath)
      } else {
        // 没有窗口则创建新窗口加载文件
        loadFileToNewWindow(filePath)
      }
    } else {
      // 无文件参数：聚焦最后一个活动窗口
      const lastWin = getLastWindow()
      if (lastWin) {
        if (lastWin.isMinimized()) lastWin.restore()
        lastWin.show()
        lastWin.focus()
      } else {
        // 没有窗口则创建新窗口
        createWindow(configStore.readConfig())
      }
    }
  })
} // end of else (gotTheLock)

// ===== v1.1.1 进程级异常捕获 =====
// 必须在 app.whenReady() 之前注册，确保启动阶段的异常也能被捕获
process.on('uncaughtException', (err: Error) => {
  const stack = err.stack || err.message || String(err)
  writeErrorLog('FATAL', `Uncaught Exception: ${stack}`)
})

process.on('unhandledRejection', (reason: unknown) => {
  const detail = reason instanceof Error
    ? (reason.stack || reason.message)
    : String(reason)
  writeErrorLog('ERROR', `Unhandled Rejection: ${detail}`)
})

app.on('child-process-gone', (_event, details) => {
  writeErrorLog('ERROR', `Child process gone: reason=${details.reason}, exitCode=${details.exitCode}, name=${details.name}`)
})

// ===== ★ M3-a：oncepad-img:// 特权协议注册（设计书 §9.1 / 方案 §1.1）=====
// 必须在 app.whenReady() 之前调用（Electron 硬性要求）。privileges 口径逐字对齐
// 方案 §1.1：standard + secure + supportFetchAPI + corsEnabled（§20.7 已全链路实测）。
// 不关闭 webSecurity、不用 file://；handler 在 whenReady 内用 protocol.handle 接线。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'oncepad-img',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
])

app.whenReady().then(() => {
  // ===== BUG5 修复：移除默认应用菜单 =====
  // 默认菜单的 Edit 子菜单含 role:'find'（绑定 Ctrl+F）与 role:'replace'（绑定 Ctrl+H），
  // 会在原生层拦截按键，导致渲染进程接收不到 Ctrl+F/Ctrl+H，搜索面板无法呼出。
  // 移除后按键事件直达渲染进程，由渲染进程的 window 捕获监听处理。
  Menu.setApplicationMenu(null)

  // ===== 品牌升级数据迁移（one-time-editor → oncepad）=====
  // 原因：package.json name 从 one-time-editor 改为 oncepad，
  // 导致 Electron app.getPath('userData') 路径变更，用户数据无法访问。
  // 启动时检测旧路径，自动迁移所有用户数据到新路径，避免用户数据丢失。
  migrateFromOldAppName()

  // Task 2: 旧数据迁移（history.json → notes/）
  migrateHistoryToNotes()
  // Task 1: 初始化 notes/ 目录结构（迁移后补全缺失文件）
  initNotesDir()
  // Task 3: 清理过期草稿
  cleanupExpiredNotes()

  // ★ M0b：CSP 注入（§10.5 / R12）—— 必须在窗口加载前注册。
  //   dev（VITE_DEV_SERVER_URL）放宽内联脚本与 ws HMR；prod（file://）用严格策略。
  //   §20.7 已实测 onHeadersReceived 对 file:// 主文档触发。
  installCsp(!!VITE_DEV_SERVER_URL)

  // ===== ★ M3-a：oncepad-img:// 协议 handler + 内部图库（设计书 §9.1 / 方案 §1.1 / §1.3）=====
  // 必须在任何窗口加载图片前完成接线。noteRoot 与 asset-store 的图库根一致
  // （userData/assets）；handler 无状态，只做 parseImgUri 解析 + 读字节（fsReadBytes）。
  const assetStore = createAssetStore(app.getPath('userData'))
  protocol.handle(
    'oncepad-img',
    createImgHandler({
      noteRoot: path.join(app.getPath('userData'), 'assets'),
      readBytes: fsReadBytes,
    }),
  )

  const config = configStore.readConfig()
  // 如果启动时带有文件路径参数，创建窗口时加载该文件
  createWindow(config, initialFilePath || undefined)
  registerShortcut(config)
  // 创建系统托盘（支持隐藏到托盘、失焦自动隐藏、单击托盘恢复窗口）
  createTray()

  // ★ M1 收敛：设置类 IPC 统一注册到设置域模块（platform/electron/settings/）。
  //   存储读写经 configStore（StorePort + validateAppConfig 门禁）；
  //   窗口 / 系统 / 笔记域的副作用通过下列回调注入（行为与原 handler 一致）。
  registerSettingsIpc({
    store: configStore,
    registerIpc: (channel, handler) => {
      ipcMain.handle(channel, handler)
    },
    applyShortcut: (config) => {
      registerShortcut(config)
    },
    applyAlwaysOnTop: (value) => {
      // 应用到所有窗口
      for (const w of windows.values()) w.setAlwaysOnTop(value)
    },
    rebuildWindow: (event, config) => {
      // v1.4.2：立即重建窗口使新窗口按钮模式生效（无需手动重启应用）
      const oldWin = BrowserWindow.fromWebContents(event.sender)
      if (oldWin) {
        setImmediate(() => {
          try {
            createWindow(config)
            oldWin.destroy()
          } catch {
            // 重建失败时保留原窗口
          }
        })
      }
    },
    applyLoginItem: (enabled, hidden) => {
      // ★ M7 D-M7-11：平台守卫 —— 非 win32/darwin 一律 no-op（XDG autostart 登记
      //   为后续项）；设置页经 get-runtime-status.supportsLoginItem 显示禁用态。
      if (process.platform !== 'win32' && process.platform !== 'darwin') {
        writeErrorLog('WARN', '[login-item] skipped reason=UNSUPPORTED_PLATFORM')
        return
      }
      // 调用 Electron 系统 API 设置登录项
      app.setLoginItemSettings({
        openAtLogin: enabled,
        args: enabled && hidden ? ['--hidden'] : [],
      })
    },
    recalcDraftExpiry: (days) => {
      recalcAllDraftExpiry(days)
    },
  })

  // ★ M3-a：assets 域 IPC（assets:save / assets:list / assets:delete，方案 §1.3）。
  //   存储走内部图库 assetStore（userData/assets/<noteId>/）；归属规则与只读降级
  //   逻辑在 platform/electron/assets/ipc-assets.ts（纯处理函数，已单测）。
  registerAssetsIpc({
    store: assetStore,
    registerIpc: (channel, handler) => {
      ipcMain.handle(channel, handler)
    },
  })

  // ★ M5 L0：syntax 域 IPC 接线（方案 §5.2）。存储原子写 + 校验门禁；sender 鉴权
  //   （属主窗口 + 主帧）；诊断日志白名单（writeErrorLog 等价，不经渲染层通用通道）；
  //   safe-regex 仅校验期注入；导入导出由主进程对话框自选自读自写（渲染层无路径）。
  const syntaxStore = createSyntaxStore({
    filePath: path.join(app.getPath('userData'), 'syntax-packs.json'),
    utf8ByteLength: (s) => Buffer.byteLength(s, 'utf8'),
    safeRegex: (re) => safeRegex(re),
  })
  registerSyntaxIpc({
    store: syntaxStore,
    registerIpc: (channel, handler) => {
      ipcMain.handle(channel, handler)
    },
    registerSend: (channel, handler) => {
      ipcMain.on(channel, handler)
    },
    dialog: {
      showOpenDialog: (owner, opts) => dialog.showOpenDialog(owner as BrowserWindow, opts as never),
      showSaveDialog: (owner, opts) => dialog.showSaveDialog(owner as BrowserWindow, opts as never),
    },
    isTrustedSender: (event) => isTrustedSyntaxSender(event, windows, (wc) => BrowserWindow.fromWebContents(wc as never)),
    ownerWindow: (event) => BrowserWindow.fromWebContents(event.sender as never),
    log: (line) => writeErrorLog('WARN', line),
  })

  // ★ M6：导出域 IPC 接线（方案 §4.4）。渲染层产 ExportIntent（lib/export/plan），
  //   主进程二次校验（形状 / 字节上限 / 别名单射，§9 不信任渲染层）→ 图片落地 →
  //   文档组装 → PDF 离线打印（先打印后对话框）或 HTML 保存对话框 → 原子写。
  //   sender 鉴权与 syntax 同口径（属主窗口 + 主帧；isTrustedOwnerSender 为同一
  //   引用，共用 windows Map 与 fromWebContents 注入）；日志走 writeErrorLog
  //   白名单行（字段全过滤，不记标题 / 路径 / 正文）。
  const exportPrintPort = createPrintPort({
    BrowserWindow,
    session,
    app,
    log: (line) => writeErrorLog('WARN', line),
    randomId: () => crypto.randomUUID(),
  })
  registerExportIpc({
    registerIpc: (channel, handler) => {
      ipcMain.handle(channel, handler)
    },
    isTrustedSender: (event) => isTrustedOwnerSender(event, windows, (wc) => BrowserWindow.fromWebContents(wc as never)),
    ownerWindow: (event) => BrowserWindow.fromWebContents(event.sender as never),
    dialog: {
      showSaveDialog: (owner, opts) => dialog.showSaveDialog(owner as BrowserWindow, opts as never),
    },
    resolveImages: resolveExportImages,
    writeSingleHtml,
    writeBundle,
    renderPdf: (input) => exportPrintPort.renderPdf(input),
    log: (line) => writeErrorLog('WARN', line),
    now: () => Date.now(),
    pathJoin: (...parts) => path.join(...parts),
    pathDirname: (p) => path.dirname(p),
    pathBasename: (p) => path.basename(p),
    defaultDir: () => app.getPath('downloads'),
    // 原子写（PDF 落盘；与 write-html 同范式）：.tmp-<rand> → rename，失败清理 tmp
    fsWriteFileAtomic: async (filePath, bytes) => {
      const tmp = `${filePath}.tmp-${crypto.randomBytes(6).toString('hex')}`
      try {
        await fs.promises.writeFile(tmp, bytes)
        await fs.promises.rename(tmp, filePath)
      } catch (e) {
        await fs.promises.rm(tmp, { force: true }).catch(() => undefined)
        throw e
      }
    },
  })

  // IPC handlers
  ipcMain.handle('get-history', () => {
    return loadHistory()
  })

  ipcMain.handle('save-to-history', (_event, text: string) => {
    if (!text.trim()) return loadHistory()
    const history = loadHistory()
    const entry: HistoryEntry = {
      id: Date.now().toString(),
      text,
      createdAt: new Date().toISOString(),
    }
    history.unshift(entry)
    // Keep up to 100 entries
    if (history.length > 100) {
      history.splice(100)
    }
    saveHistory(history)
    return history
  })

  ipcMain.handle('delete-history-entry', (_event, id: string) => {
    let history = loadHistory()
    history = history.filter(h => h.id !== id)
    saveHistory(history)
    return history
  })

  // ★ Batch 4 路 F1（M1 遗留）：Electron 44+ writeText 返回 Promise —— 原实现
  //   fire-and-forget，写剪贴板失败时产生未处理 rejection。改 async + await 并捕获：
  //   失败仅记主进程日志（渲染层 copyToClipboard 契约为 Promise<void>，无失败通道，
  //   不向渲染层抛错）。与 copyText（窗口隐藏时复制）的既有 .catch 口径一致。
  ipcMain.handle('copy-to-clipboard', async (_event, text: string) => {
    try {
      await clipboard.writeText(text)
    } catch (err) {
      writeErrorLog('ERROR', `copy-to-clipboard: clipboard.writeText failed: ${err}`)
    }
  })

  ipcMain.handle('sync-text', (event, text: string) => {
    // 按窗口 ID 跟踪文本（支持多窗口各自独立）
    windowTexts.set(event.sender.id, text)
  })







  ipcMain.handle('get-system-fonts', async () => {
    try {
      const fonts = await fontList.getFonts()
      // v1.2.0 #5：规范化字体名，去除 font-list 返回的首尾引号（如 '"宋体"' → '宋体'）
      const normalized = fonts.map((f) => normalizeFontName(f)).filter((f) => f.length > 0)
      // 去重后排序
      return [...new Set(normalized)].sort((a, b) => a.localeCompare(b))
    } catch {
      return []
    }
  })







  ipcMain.handle('hide-window', (event) => {
    // 隐藏发起请求的窗口（支持多窗口）
    BrowserWindow.fromWebContents(event.sender)?.hide()
  })

  ipcMain.handle('close-window', async (event) => {
    // 关闭发起请求的窗口（支持多窗口手动关闭）
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return

    // v1.1.0 修复 Bug 1：渲染进程已做未保存检查，添加 forceClose 标记
    // 避免 close 事件再次拦截 request-close 导致死循环（程序卡死）
    forceClose.add(win.id)

    // 检查是否为最后一个窗口
    // windows Map 中的窗口数（排除当前正在关闭的窗口）
    const otherWindows = Array.from(windows.values()).filter(w => w.id !== win.id)
    if (otherWindows.length > 0) {
      // 还有其他窗口，直接关闭当前窗口
      win.close()
      return
    }

    // 是最后一个窗口，根据配置决定行为
    const config = configStore.readConfig()
    const behavior = config.closeLastWindowBehavior || 'hide'

    if (behavior === 'hide') {
      // 隐藏到托盘，不退出
      win.hide()
      // hide 不触发 close 事件，手动清理 forceClose
      forceClose.delete(win.id)
    } else if (behavior === 'quit') {
      // 直接退出应用
      win.close()
    } else {
      // confirm：弹窗询问用户
      const choice = await dialog.showMessageBox(win, {
        type: 'question',
        title: nativeT('native.closeConfirm.title'),
        message: nativeT('native.closeConfirm.message'),
        detail: nativeT('native.closeConfirm.detail'),
        buttons: [
          nativeT('native.closeConfirm.hide'),
          nativeT('native.closeConfirm.quit'),
          nativeT('native.closeConfirm.cancel'),
        ],
        defaultId: 0,
        cancelId: 2,
      })
      if (choice.response === 0) {
        win.hide()
        forceClose.delete(win.id)
      } else if (choice.response === 1) {
        win.close()
      } else {
        // 用户取消，清理 forceClose
        forceClose.delete(win.id)
      }
    }
  })

  // ===== Task 4: 笔记相关 IPC handler =====

  // 获取笔记列表（可选过滤参数：workspaceId, type, tagId, searchKeyword）
  ipcMain.handle('get-notes', (_event, query?: NoteQuery) => {
    let index = loadNoteIndex()
    if (!query) return index
    if (query.workspaceId !== undefined && query.workspaceId !== '') {
      index = index.filter(e => e.workspace === query.workspaceId)
    }
    if (query.type) {
      index = index.filter(e => e.type === query.type)
    }
    if (query.tagId) {
      index = index.filter(e => e.tags.includes(query.tagId!))
    }
    if (query.searchKeyword) {
      const kw = query.searchKeyword.toLowerCase()
      index = index.filter(e => e.title.toLowerCase().includes(kw))
    }
    return index
  })

  // 获取单个笔记详情
  ipcMain.handle('get-note', (_event, id: string) => {
    return loadNote(id)
  })

  // 保存笔记，返回更新后的 NoteIndexEntry[]
  // ★ M0b：schema 校验闸（§3.3「外部输入经 schema 校验」）—— 非法笔记拒绝落盘并记日志
  ipcMain.handle('save-note', (_event, note: Note) => {
    const check = validateNote(note)
    if (!check.ok) {
      writeErrorLog('ERROR', `save-note rejected by schema: ${check.issues.map(i => i.message).join('; ')}`)
      return loadNoteIndex()
    }
    saveNote(note)
    return loadNoteIndex()
  })

  // v1.1.2 修复 Bug S-1：同步保存笔记（beforeunload 场景使用，避免异步保存未完成窗口已关闭）
  ipcMain.on('save-note-sync', (event, note: Note) => {
    try {
      // ★ M0b：schema 校验闸（§3.3）—— 同步路径同样拦截非法结构
      const check = validateNote(note)
      if (!check.ok) {
        writeErrorLog('ERROR', `save-note-sync rejected by schema: ${check.issues.map(i => i.message).join('; ')}`)
        event.returnValue = false
        return
      }
      saveNote(note)
      event.returnValue = true
    } catch (err) {
      writeErrorLog('ERROR', `save-note-sync failed: ${err}`)
      event.returnValue = false
    }
  })

  // 删除笔记，返回更新后的 NoteIndexEntry[]
  ipcMain.handle('delete-note', (_event, id: string) => {
    deleteNote(id)
    return loadNoteIndex()
  })

  // 收藏笔记：draft 转 pin，清除 expiresAt，返回 Note
  ipcMain.handle('pin-note', (_event, id: string) => {
    const note = loadNote(id)
    if (!note) return null
    note.type = 'pin'
    note.expiresAt = null
    note.updatedAt = new Date().toISOString()
    saveNote(note)
    return note
  })

  // 设置笔记置顶状态：仅对收藏笔记生效，置顶笔记在列表顶部显示
  ipcMain.handle('set-note-pinned', (_event, id: string, pinned: boolean) => {
    const note = loadNote(id)
    if (!note) return loadNoteIndex()
    // 仅收藏笔记可置顶，草稿忽略
    if (note.type !== 'pin') return loadNoteIndex()
    note.pinned = pinned === true ? true : undefined
    note.updatedAt = new Date().toISOString()
    saveNote(note)
    return loadNoteIndex()
  })

  // ===== 回收站相关 IPC handler（回收站机制新增） =====

  // 获取回收站笔记列表
  ipcMain.handle('get-trash-notes', () => {
    return loadTrashIndex()
  })

  // 从回收站恢复笔记：移回 notes/ 目录，重建索引，返回更新后的笔记索引
  ipcMain.handle('restore-note', (_event, id: string) => {
    restoreNoteFromTrash(id)
    return loadNoteIndex()
  })

  // 永久删除回收站中的笔记：删除 trash/{id}.json，从 trash/index.json 移除，返回更新后的回收站索引
  ipcMain.handle('permanently-delete-note', (_event, id: string) => {
    permanentlyDeleteNote(id)
    return loadTrashIndex()
  })

  // 清空回收站：删除所有 trash/{id}.json，清空 trash/index.json，返回空数组
  ipcMain.handle('empty-trash', () => {
    emptyTrash()
    return loadTrashIndex()
  })





  // v1.4.0：WinUI 3 内置标题栏窗口控制（最小化/最大化切换/查询）
  ipcMain.handle('minimize-window', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle('toggle-maximize-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
    return win.isMaximized()
  })
  ipcMain.handle('is-maximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })

  // v1.4.1：同步 WCO 原生窗口按钮配色（跟随日间/夜间主题）
  ipcMain.handle('set-title-bar-overlay', (event, colors: { color?: string; symbolColor?: string; height?: number }) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || process.platform !== 'win32') return false
    try {
      win.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor, height: colors.height ?? 44 })
      return true
    } catch {
      return false
    }
  })










  // ★ M7 D-M7-12b / 12c：获取可选文件关联分组（name / description 为英文兜底，
  //   渲染层按 id 用 t() 本地化；Linux 附 linuxUnsupportedExts）。
  ipcMain.handle('get-file-association-groups', async () => {
    return getFileAssociationGroupStates(fileAssocDeps)
  })

  // ★ M7 D-M7-12：设置文件关联分组 —— 按平台分派（win32 注册表 / linux
  //   mimeapps+.desktop / 其它平台 UNSUPPORTED_PLATFORM；dev 模式跳过实际写入）。
  //   跨进程只返回枚举码，无中文 detail（D-M7-08）。
  ipcMain.handle('set-file-association-group', async (_event, groupId: string, enabled: boolean) => {
    return setFileAssociationGroupState(fileAssocDeps, groupId, enabled)
  })

  // ★ M7：清除本应用拥有的全部文件关联（契约：不支持平台 no-op 成功；
  //   dev 模式跳过实际清除）。
  ipcMain.handle('clear-file-associations', async () => {
    return clearAllFileAssociations(fileAssocDeps)
  })

  // ★ M7 D-M7-10 / 11：运行态（快捷键注册失败态 / 平台能力）。
  ipcMain.handle('get-runtime-status', () => {
    return buildRuntimeStatus({
      platform: process.platform,
      shortcutRegistrationFailed,
      shortcutAccelerator,
    })
  })



  // ===== 工作区相关 IPC handler =====

  ipcMain.handle('get-workspaces', () => {
    return loadWorkspaces()
  })

  // 创建工作区，返回更新后的 Workspace[]
  ipcMain.handle('create-workspace', (_event, name: string, icon: string) => {
    if (typeof name !== 'string' || !name.trim()) return loadWorkspaces()
    const workspaces = loadWorkspaces()
    const workspace: Workspace = {
      id: crypto.randomUUID(),
      name: name.trim(),
      icon: typeof icon === 'string' && icon ? icon : '📝',
      createdAt: new Date().toISOString(),
    }
    workspaces.push(workspace)
    saveWorkspaces(workspaces)
    return workspaces
  })

  // 删除工作区，该工作区下的笔记 workspace 设为''，返回更新后的 Workspace[]
  ipcMain.handle('delete-workspace', (_event, id: string) => {
    let workspaces = loadWorkspaces()
    workspaces = workspaces.filter(w => w.id !== id)
    saveWorkspaces(workspaces)
    // 将该工作区下的笔记 workspace 设为''（默认区）
    const index = loadNoteIndex()
    for (const entry of index) {
      if (entry.workspace === id) {
        const note = loadNote(entry.id)
        if (note) {
          note.workspace = ''
          note.updatedAt = new Date().toISOString()
          saveNote(note)
        }
      }
    }
    // 如果默认工作区被删除，重置为''
    const config = configStore.readConfig()
    if (config.defaultWorkspaceId === id) {
      config.defaultWorkspaceId = ''
      configStore.writeConfig(config)
    }
    return workspaces
  })

  // 重命名工作区，返回更新后的 Workspace[]
  ipcMain.handle('rename-workspace', (_event, id: string, name: string) => {
    if (typeof name !== 'string' || !name.trim()) return loadWorkspaces()
    const workspaces = loadWorkspaces()
    const ws = workspaces.find(w => w.id === id)
    if (!ws) return workspaces
    ws.name = name.trim()
    saveWorkspaces(workspaces)
    return workspaces
  })

  // 更新工作区图标，返回更新后的 Workspace[]
  ipcMain.handle('update-workspace-icon', (_event, id: string, icon: string) => {
    const workspaces = loadWorkspaces()
    const ws = workspaces.find(w => w.id === id)
    if (!ws) return workspaces
    ws.icon = typeof icon === 'string' && icon ? icon : '📝'
    saveWorkspaces(workspaces)
    return workspaces
  })

  // 移动笔记到指定工作区，返回更新后的 NoteIndexEntry[]
  ipcMain.handle('move-note-to-workspace', (_event, noteId: string, workspaceId: string) => {
    const note = loadNote(noteId)
    if (!note) return loadNoteIndex()
    note.workspace = typeof workspaceId === 'string' ? workspaceId : ''
    note.updatedAt = new Date().toISOString()
    saveNote(note)
    return loadNoteIndex()
  })


  // ===== 标签相关 IPC handler =====

  // get-tags：动态统计每个标签被多少笔记使用，覆盖 tags.json 中的 usageCount
  // 这样无论添加/删除标签、添加/删除笔记，返回的 usageCount 始终准确
  ipcMain.handle('get-tags', () => {
    return getTagsWithUsage()
  })

  // 创建标签，返回更新后的 Tag[]（带使用次数统计）
  ipcMain.handle('create-tag', (_event, name: string, color: string) => {
    if (typeof name !== 'string' || !name.trim()) return getTagsWithUsage()
    const tags = loadTags()
    const tag: Tag = {
      id: crypto.randomUUID(),
      name: name.trim(),
      color: typeof color === 'string' && color ? color : (TAG_COLOR_PRESETS[0] ?? DEFAULT_TAG_COLOR),
      usageCount: 0,
    }
    tags.push(tag)
    saveTags(tags)
    return getTagsWithUsage()
  })

  // 删除标签，从所有笔记的 tags 数组中移除，返回更新后的 Tag[]（带使用次数统计）
  ipcMain.handle('delete-tag', (_event, id: string) => {
    let tags = loadTags()
    tags = tags.filter(t => t.id !== id)
    saveTags(tags)
    // 从所有笔记的 tags 数组中移除该标签
    const index = loadNoteIndex()
    for (const entry of index) {
      if (entry.tags.includes(id)) {
        const note = loadNote(entry.id)
        if (note) {
          note.tags = note.tags.filter(t => t !== id)
          note.updatedAt = new Date().toISOString()
          saveNote(note)
        }
      }
    }
    return getTagsWithUsage()
  })

  // 重命名标签，返回更新后的 Tag[]（带使用次数统计）
  ipcMain.handle('rename-tag', (_event, id: string, name: string) => {
    if (typeof name !== 'string' || !name.trim()) return getTagsWithUsage()
    const tags = loadTags()
    const tag = tags.find(t => t.id === id)
    if (!tag) return getTagsWithUsage()
    tag.name = name.trim()
    saveTags(tags)
    return getTagsWithUsage()
  })

  // 更新标签颜色，返回更新后的 Tag[]（带使用次数统计）
  ipcMain.handle('update-tag-color', (_event, id: string, color: string) => {
    if (typeof color !== 'string' || !color) return getTagsWithUsage()
    const tags = loadTags()
    const tag = tags.find(t => t.id === id)
    if (!tag) return getTagsWithUsage()
    tag.color = color
    saveTags(tags)
    return getTagsWithUsage()
  })

  // ===== 搜索 IPC handler =====

  // 搜索笔记（搜索 title 和 content），返回匹配的 NoteIndexEntry[]
  ipcMain.handle('search-notes', (_event, keyword: string) => {
    if (typeof keyword !== 'string' || !keyword.trim()) return []
    const kw = keyword.toLowerCase()
    const index = loadNoteIndex()
    const result: NoteIndexEntry[] = []
    for (const entry of index) {
      // 先检查 title 是否匹配（无需读文件）
      if (entry.title.toLowerCase().includes(kw)) {
        result.push(entry)
        continue
      }
      // title 不匹配则读取文件检查 content
      const note = loadNote(entry.id)
      if (note && note.content.toLowerCase().includes(kw)) {
        result.push(entry)
      }
    }
    return result
  })

  // ===== Task 12: 文件打开/保存 IPC handler =====

  // 打开文件：读取 .md/.markdown 文件内容，返回 { content, fileName, filePath } 或 null
  // ★ M0b：读取走 FsPort.read —— 编码探测（BOM→UTF-8→GBK 三级）+ FileMeta + 行尾保真（§9.3）。
  //   替代 readFileSync(resolved,'utf-8') 盲读（GBK 乱码 / CRLF 静默丢失的根因）。
  //   返回同时携带 content（兼容旧渲染层）与 text/meta/probe/mtimeMs（保真链路）。
  ipcMain.handle('open-file', async (_event, filePath: string) => {
    try {
      // 路径安全校验
      const resolved = validateFilePath(filePath)
      if (!resolved) {
        console.error('file path invalid or does not exist')
        return null
      }
      const read = await fsPort.read(resolved)
      if (!read) {
        // null 含两种情形：文件过大 / 编码不可识别（unknown 禁止静默交付，§9.3）
        return null
      }
      const fileName = path.basename(resolved)
      return {
        content: read.text,
        text: read.text,
        meta: read.meta,
        probe: read.probe,
        mtimeMs: read.mtimeMs,
        fileName,
        filePath: resolved,
      }
    } catch (e) {
  console.error('open-file failed:', e)
      return null
    }
  })

  // 保存文件：将内容写入指定路径，返回 { success: boolean, error?: string }
  // v1.1.0 扩展：允许保存为任意后缀名（用户可选择保存为 .txt/.log/.json 等）
  // ★ M0b：meta 可选 —— 渲染层传入打开时记录的 FileMeta 则走 fsPort.writeAtomic
  //   按编码/行尾/BOM 字符串级还原（§9.3）。
  // ★ 对抗审查 P1-1 修复：移除 meta 缺失时的 writeFileSync 盲写降级（非原子 +
  //   强制 utf-8 + 绕过 unknown 守卫）。现 meta 缺失时先探测现有文件（probeFileMeta），
  //   探测不出则**拒绝写**（返回 META_PROBE_FAILED，UI 提示用户）；并补
  //   validateFilePath（与 open-file/reload-file 一致的路径安全校验）。
  ipcMain.handle('save-file', async (event, filePath: string, content: string, meta?: FileMeta) => {
    try {
      const resolved = validateFilePath(filePath)
      if (!resolved) {
  console.error('save path invalid or file does not exist')
        return { success: false, error: 'INVALID_PATH' }
      }
      let writeMeta = meta
      if (!writeMeta) {
        // ★ M1 收尾（纯类型修正）：probeFileMeta 返回 FileMeta | null，writeMeta 声明为
        //   FileMeta | undefined；?? undefined 把 null 收窄为 undefined（对后续真值判断
        //   语义等价），零行为变化。
        writeMeta = probeFileMeta(resolved) ?? undefined
        if (!writeMeta) {
          // 探测不出编码 → 拒绝盲写（§9.3：unknown/不可识别禁止静默写回）
          return { success: false, error: 'META_PROBE_FAILED' }
        }
      }
      const result = await fsPort.writeAtomic(resolved, content, writeMeta)
      if (!result.success) {
        return { success: false, error: result.code ?? ResultCode.WRITE_FAILED }
      }
      const win = BrowserWindow.fromWebContents(event.sender)
      if (win) ignoreNextWatcherEvent(win.id, resolved)
      return { success: true }
    } catch (e) {
    console.error('save-file failed:', e)
    return { success: false, error: ResultCode.INTERNAL_ERROR }
    }
  })

  // ===== v1.1.0：文件菜单相关 IPC =====

  // 设置窗口关联文件（渲染进程打开/关闭文件时调用，保持 windowFiles 同步）
  ipcMain.handle('set-window-file', (event, filePath: string | null) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return false
    if (filePath) {
      windowFiles.set(win.id, filePath)
      installFileWatcher(win.id, filePath)
    } else {
      windowFiles.delete(win.id)
      uninstallFileWatcher(win.id)
    }
    return true
  })

  // ===== v1.3.0：需求 3 - 历史打开文件记录 =====
  ipcMain.handle('add-recent-file', (_event, filePath: string, preview: string) => {
    pushRecentFile(filePath, preview)
    return true
  })

  ipcMain.handle('get-recent-files', () => {
    return loadRecentFiles()
  })

  ipcMain.handle('clear-recent-files', () => {
    saveRecentFiles([])
    return true
  })

  // ===== v1.3.0：需求 2 - 读取最新文件内容（外部变更弹窗"重载"调用） =====
  // ★ M0b：走 FsPort.read（编码探测 + FileMeta + mtimeMs，§9.3 / M0a P2-b）
  ipcMain.handle('reload-file', async (_event, filePath: string) => {
    try {
      const resolved = validateFilePath(filePath)
      if (!resolved) return { success: false, error: 'invalid path' }
      const read = await fsPort.read(resolved)
      if (!read) return { success: false, error: 'read failed or unsupported encoding' }
      return {
        success: true,
        content: read.text,
        text: read.text,
        meta: read.meta,
        probe: read.probe,
        mtimeMs: read.mtimeMs,
      }
    } catch (e) {
      return { success: false, error: ResultCode.INTERNAL_ERROR }
    }
  })

  // 打开文件对话框：弹出系统选择对话框，读取选中的 .md/.markdown 文件
  ipcMain.handle('open-file-dialog', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      title: nativeT('native.openDialog.title'),
      filters: [
        { name: nativeT('native.filters.commonText'), extensions: ['md', 'markdown', 'txt', 'text', 'log'] },
        { name: nativeT('native.filters.code'), extensions: ['js', 'ts', 'jsx', 'tsx', 'json', 'css', 'html', 'xml', 'py', 'java', 'c', 'cpp', 'go', 'rs', 'sh', 'bat', 'ps1'] },
        { name: nativeT('native.filters.config'), extensions: ['yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties'] },
        { name: nativeT('native.filters.allFiles'), extensions: ['*'] },
      ],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const filePath = result.filePaths[0]
    // 复用 open-file handler 的读取逻辑
    try {
      const resolved = validateFilePath(filePath)
      if (!resolved) return null
      // ★ M0b：走 FsPort.read（编码探测 + FileMeta，§9.3；大小上限在 FsPort 内一致执行）
      const read = await fsPort.read(resolved)
      if (!read) return null
      const fileName = path.basename(resolved)
      // 更新窗口关联文件
      windowFiles.set(win.id, resolved)
      return {
        content: read.text,
        text: read.text,
        meta: read.meta,
        probe: read.probe,
        mtimeMs: read.mtimeMs,
        fileName,
        filePath: resolved,
      }
    } catch (e) {
      console.error('open-file-dialog failed:', e)
      return null
    }
  })

  // 另存为：弹出系统保存对话框，将内容写入用户选择的路径
  // v1.1.0 扩展：支持保存为多种文本格式，移除后缀名限制
  // ★ M0b：meta 可选 —— 传入 FileMeta 走 writeAtomic 保真写回（§9.3）；不传回退 utf-8
  ipcMain.handle('save-file-as', async (event, content: string, suggestedName?: string, meta?: FileMeta) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { success: false, error: ResultCode.WINDOW_NOT_FOUND }
    const result = await dialog.showSaveDialog(win, {
      title: nativeT('native.saveDialog.title'),
      defaultPath: suggestedName || 'untitled.md',
      filters: [
        { name: nativeT('native.filters.commonText'), extensions: ['md', 'markdown', 'txt', 'text', 'log'] },
        { name: nativeT('native.filters.code'), extensions: ['js', 'ts', 'jsx', 'tsx', 'json', 'css', 'html', 'xml', 'py', 'java', 'c', 'cpp', 'go', 'rs', 'sh', 'bat', 'ps1'] },
        { name: nativeT('native.filters.config'), extensions: ['yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties'] },
        { name: nativeT('native.filters.allFiles'), extensions: ['*'] },
      ],
    })
    if (result.canceled || !result.filePath) return { success: false, error: ResultCode.USER_CANCELLED }
    try {
      // ★ 对抗审查 P1-1 修复：移除 meta 缺失时的 writeFileSync 盲写降级。
      //   - 目标已存在 → 探测其编码（probeFileMeta），探测不出拒绝写；
      //   - 目标不存在（另存为新文件）→ 无保真约束，用默认 UTF-8 meta，
      //     但仍走 writeAtomic（原子 + fsync），不再是盲写。
      let writeMeta = meta
      if (!writeMeta) {
        let exists = false
        try { fs.statSync(result.filePath); exists = true } catch { /* 新文件 */ }
        if (exists) {
          // ★ M1 收尾（纯类型修正）：同 save-file —— probeFileMeta 返回 FileMeta | null，
          //   ?? undefined 收窄到声明类型 FileMeta | undefined，零行为变化。
          writeMeta = probeFileMeta(result.filePath) ?? undefined
          if (!writeMeta) {
            return { success: false, error: 'META_PROBE_FAILED' }
          }
        } else {
          writeMeta = { encoding: 'utf-8', eol: 'lf', bom: false }
        }
      }
      const writeResult = await fsPort.writeAtomic(result.filePath, content, writeMeta)
      if (!writeResult.success) return { success: false, error: writeResult.code ?? 'write failed' }
      // 更新窗口关联文件
      windowFiles.set(win.id, result.filePath)
      return { success: true, filePath: result.filePath, fileName: path.basename(result.filePath) }
    } catch (e) {
      console.error('save-file-as failed:', e)
      return { success: false, error: ResultCode.INTERNAL_ERROR }
    }
  })

  // 获取应用信息（关于对话框使用）
  ipcMain.handle('get-app-info', () => {
    return {
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    }
  })

  // v1.1.0：使用系统默认浏览器打开外部链接（避免在 Electron 内部打开）
  // v1.2.0 P0-A Layer 4：扩展协议白名单，支持 http/https/mailto/ftp
  //   拒绝 file://（防止读取本地文件）、javascript:（防止 XSS）、data:（防止数据 URL 攻击）
  ipcMain.handle('open-external', async (_event, url: string) => {
    if (typeof url !== 'string' || url.length === 0) return false
    // 协议白名单校验
    const allowedProtocols = ['https:', 'http:', 'mailto:', 'ftp:']
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      writeErrorLog('WARN', `open-external rejected invalid URL: ${url}`)
      return false
    }
    if (!allowedProtocols.includes(parsedUrl.protocol)) {
      writeErrorLog('WARN', `open-external rejected protocol "${parsedUrl.protocol}": ${url}`)
      return false
    }
    await shell.openExternal(url)
    return true
  })

  // v1.1.1：异常日志 IPC
  // 打开日志文件夹（用户在设置中点击"打开日志文件夹"按钮时调用）
  ipcMain.handle('open-logs-folder', async () => {
    try {
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true })
      }
      await shell.openPath(logsDir)
      return true
    } catch (err) {
      writeErrorLog('ERROR', `Failed to open logs folder: ${err}`)
      return false
    }
  })

  // v1.2.0 #7：在系统文件资源管理器中显示指定文件所在文件夹（高亮选中文件）
  // 仅在文件模式下可用，调用 Electron shell.showItemInFolder API
  ipcMain.handle('show-file-in-folder', (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) return false
    try {
      shell.showItemInFolder(filePath)
      return true
    } catch (err) {
      writeErrorLog('ERROR', `Failed to show file in folder: ${err}`)
      return false
    }
  })

  // 获取日志存储路径（用于设置界面显示）
  ipcMain.handle('get-logs-path', () => {
    return logsDir
  })

  // 渲染进程写入错误日志（前端 window.onerror / unhandledrejection 捕获后通过 IPC 发送）
  ipcMain.handle('write-error-log', (_event, message: string) => {
    writeErrorLog('ERROR', `[Renderer] ${message}`)
  })

  // 强制关闭窗口（用户确认未保存对话框后调用，跳过未保存检查）
  ipcMain.handle('force-close-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    forceClose.add(win.id)
    win.close()
  })

  // ===== 调试日志 IPC =====
  // v1.1.0：dev 模式下日志写入 d:\AOS\05_CACHE\oncepad_debug.log，方便自动化读取
  // 打包模式写入 userData/debug.log
  const debugLogPath = VITE_DEV_SERVER_URL
    ? 'd:\\AOS\\05_CACHE\\oncepad_debug.log'
    : path.join(app.getPath('userData'), 'debug.log')
  // debug.log 文件大小上限：1MB，超过则自动轮转（保留最后 200 行）
  const DEBUG_LOG_MAX_SIZE = 1024 * 1024
  ipcMain.handle('write-debug-log', (_event, message: string) => {
    // 消息长度限制：防止恶意或异常调用写入过大内容（上限 10KB）
    const MAX_MSG_LEN = 10000
    const msg = typeof message === 'string' ? message.slice(0, MAX_MSG_LEN) : String(message).slice(0, MAX_MSG_LEN)
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    const line = `[${ts}] ${msg}\n`
    try {
      // 文件大小检查：超过上限时自动轮转，保留最后 200 行
      if (fs.existsSync(debugLogPath)) {
        const stat = fs.statSync(debugLogPath)
        if (stat.size > DEBUG_LOG_MAX_SIZE) {
          const content = fs.readFileSync(debugLogPath, 'utf-8')
          const lines = content.split('\n').filter(Boolean)
          const kept = lines.slice(-200).join('\n') + '\n'
          fs.writeFileSync(debugLogPath, kept, 'utf-8')
        }
      }
      fs.appendFileSync(debugLogPath, line, 'utf-8')
    } catch (e) {
      console.error('failed to write debug log:', e)
    }
    return debugLogPath
  })

  ipcMain.handle('read-debug-log', () => {
    try {
      const content = fs.readFileSync(debugLogPath, 'utf-8')
      // 返回最后 100 行
      const lines = content.split('\n').filter(Boolean)
      return lines.slice(-100).join('\n')
    } catch {
      return ''
    }
  })

  ipcMain.handle('clear-debug-log', () => {
    try {
      fs.writeFileSync(debugLogPath, '', 'utf-8')
      return true
    } catch {
      return false
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  // macOS: 点击 dock 图标时，如果没有窗口则创建新窗口，否则聚焦最后一个窗口
  if (windows.size === 0) {
    createWindow(configStore.readConfig())
  } else {
    const lastWin = getLastWindow()
    if (lastWin) {
      lastWin.show()
      lastWin.focus()
    }
  }
})

app.on('will-quit', () => {
  // 各窗口的文本已在 close 事件中保存到历史，此处仅注销快捷键
  globalShortcut.unregisterAll()
  // 销毁托盘，避免退出后托盘图标残留
  if (tray) {
    tray.destroy()
    tray = null
  }
})
