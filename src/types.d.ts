// ============================================================================
// types.d.ts —— 渲染层类型入口（兼容再导出）
//
// 数据模型的单一数据源已迁至 core/model/index.ts（设计书 §3.1）。
// 此处用 import type + export type 再导出，保持既有
// `import type { Note } from '../types'` 等写法不变（移动 + 兼容再导出策略）。
//
// 平台 / IPC 契约类型（FileContent / SaveFileResult / SaveAsResult / AppInfo /
// ElectronAPI）保留在本文件 —— 它们描述 preload 桥，M0b 随 PlatformPorts 收敛。
// ============================================================================

import type {
  NoteColor,
  NoteType,
  NoteFormat,
  Note,
  NoteIndexEntry,
  Workspace,
  Tag,
  NoteQuery,
  HistoryEntry,
  TrashNoteEntry,
  AppConfig,
} from './core/model'
// ★ M0b：保真元数据契约（设计书 §3.2 / §9.3）—— 文件打开/保存 IPC 携带
import type { FileMeta } from './core/kernel/ports/fs'

export type {
  NoteColor,
  NoteType,
  NoteFormat,
  Note,
  NoteIndexEntry,
  Workspace,
  Tag,
  NoteQuery,
  HistoryEntry,
  TrashNoteEntry,
  AppConfig,
  FileMeta,
}

// ===== Task 12: 文件打开/保存相关类型（preload 桥契约，留平台层） =====

// 文件内容返回结构（openFile 的返回值）
// ★ M0b 适配层映射（§9.3）：FsPort.read 的字段名是 text/meta/probe/mtimeMs，
//   既有 IPC 契约用 content —— 为不破坏渲染层既有调用点，主进程在适配层
//   同时返回 content（= text 的兼容别名）与 text/meta/probe/mtimeMs（保真链路）。
//   新代码一律读 text + meta；content 仅为兼容保留（后续里程碑移除）。
export interface FileContent {
  content: string
  fileName: string
  filePath: string
  /** ★ M0b：解码后文本（与 content 同值；BOM 已剥离，行尾保持原样） */
  text?: string
  /** ★ M0b：保真元数据（encoding/eol/bom），保存时原样传回 writeAtomic */
  meta?: FileMeta
  /** ★ M0b：编码探测置信度（'bom'|'strict-utf8'|'ascii'|'icu-gbk'|'fallback'） */
  probe?: string
  /** ★ M0b：文件修改时间（外部变更检测比对用，承接 reload-file 语义） */
  mtimeMs?: number
}

// 文件保存结果（saveFile 的返回值）
export interface SaveFileResult {
  success: boolean
  error?: string
}

// v1.1.0：另存为结果（saveFileAs 的返回值）
export interface SaveAsResult {
  success: boolean
  filePath?: string
  fileName?: string
  error?: string
}

// v1.1.0：应用信息（getAppInfo 的返回值，用于关于对话框）
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
}

export interface ElectronAPI {
  getHistory: () => Promise<HistoryEntry[]>
  saveToHistory: (text: string) => Promise<HistoryEntry[]>
  deleteHistoryEntry: (id: string) => Promise<HistoryEntry[]>
  copyToClipboard: (text: string) => Promise<void>
  syncText: (text: string) => Promise<void>
  getConfig: () => Promise<AppConfig>
  setShortcut: (shortcut: string) => Promise<boolean>
  setLocalShortcut: (name: 'new' | 'copy' | 'recentFiles', shortcut: string) => Promise<boolean>
  setAlwaysOnTop: (alwaysOnTop: boolean) => Promise<boolean>
  setIndent: (indentType: string, indentSize: number) => Promise<void>
  getSystemFonts: () => Promise<string[]>
  setFontEn: (fontEn: string) => Promise<boolean>
  setFontCn: (fontCn: string) => Promise<boolean>
  setFontSize: (fontSize: number) => Promise<boolean>
  setFontSplit: (fontSplit: boolean) => Promise<boolean>
  setUiScale: (uiScale: number) => Promise<boolean>
  setLanguage: (language: string) => Promise<boolean>
  hideWindow: () => Promise<void>
  closeWindow: () => Promise<void>
  setCloseLastWindowBehavior: (behavior: string) => Promise<boolean>

  // ===== Task 4: 笔记相关方法 =====
  getNotes: (query?: NoteQuery) => Promise<NoteIndexEntry[]>
  getNote: (id: string) => Promise<Note | null>
  saveNote: (note: Note) => Promise<NoteIndexEntry[]>
  // v1.1.2 修复 Bug S-1：同步保存笔记（beforeunload 场景使用）
  saveNoteSync: (note: Note) => boolean
  deleteNote: (id: string) => Promise<NoteIndexEntry[]>
  pinNote: (id: string) => Promise<Note | null>
  setNotePinned: (id: string, pinned: boolean) => Promise<NoteIndexEntry[]>

  // ===== 回收站相关方法（回收站机制新增） =====
  getTrashNotes: () => Promise<TrashNoteEntry[]>
  restoreNote: (id: string) => Promise<NoteIndexEntry[]>
  permanentlyDeleteNote: (id: string) => Promise<TrashNoteEntry[]>
  emptyTrash: () => Promise<TrashNoteEntry[]>
  setDraftTtlDays: (days: number) => Promise<boolean>
  setAutoLaunch: (enabled: boolean, hidden: boolean) => Promise<boolean>
  setBlurToHide: (enabled: boolean) => Promise<boolean>
  // v1.4.0：显示系统原生标题栏开关（重启生效）
  setShowSystemWindow: (enabled: boolean) => Promise<boolean>
  // v1.4.0：WinUI 3 内置标题栏窗口控制
  minimizeWindow: () => Promise<void>
  toggleMaximizeWindow: () => Promise<boolean>
  isWindowMaximized: () => Promise<boolean>
  onWindowMaximizeChange: (callback: (maximized: boolean) => void) => () => void
  // v1.4.1：同步 WCO 原生窗口按钮配色（跟随主题）
  setTitleBarOverlay: (colors: { color?: string; symbolColor?: string; height?: number }) => Promise<boolean>
  setShowLineNumbers: (enabled: boolean) => Promise<boolean>
  setLineNumberMode: (mode: 'logical' | 'visual') => Promise<boolean>
  // ★ M1 ④：Typora 式空行设置（默认关，D11 / §5.2）
  setTyporaBlankLine: (enabled: boolean) => Promise<boolean>
  setEditorLineHeight: (value: number) => Promise<boolean>
  setEditorPadding: (value: number) => Promise<boolean>
  setShowMinimap: (enabled: boolean) => Promise<boolean>
  // 导航栏按钮显示/隐藏（key: pin/color/newBtn/copy/notes/settings）
  setNavbarButton: (key: string, enabled: boolean) => Promise<boolean>
  // v1.1.0：显示/隐藏调试面板
  setShowDebugTab: (enabled: boolean) => Promise<boolean>
  // v1.1.0：序号补全开关（VS Code 风格 inline suggestion）
  setEnableSequenceSuggestion: (enabled: boolean) => Promise<boolean>
  // v1.1.0：序号补全接受方式（key: seqAcceptOnTab / seqAcceptOnEnter）
  setSeqAcceptMode: (key: string, enabled: boolean) => Promise<boolean>
  // v1.2.0 P0-A：链接点击行为设置（direct=直接打开，ask=弹窗询问）
  setLinkClickBehavior: (behavior: 'direct' | 'ask') => Promise<boolean>
  // v1.2.0 P0-B：获取可选文件关联分组列表及当前启用状态
  getFileAssociationGroups: () => Promise<Array<{ id: string; name: string; description: string; exts: string[]; enabled: boolean }>>
  // v1.2.0 P0-B：设置文件关联分组（动态注册/注销 Windows 注册表）
  setFileAssociationGroup: (groupId: string, enabled: boolean) => Promise<{ success: boolean; error?: string; dev?: boolean }>
  // 导航栏按钮配置
  navbarButtons?: {
    pin: boolean
    color: boolean
    newBtn: boolean
    copy: boolean
    notes: boolean
    settings: boolean
  }

  // ===== 工作区相关方法 =====
  getWorkspaces: () => Promise<Workspace[]>
  createWorkspace: (name: string, icon: string) => Promise<Workspace[]>
  deleteWorkspace: (id: string) => Promise<Workspace[]>
  // 重命名工作区
  renameWorkspace: (id: string, name: string) => Promise<Workspace[]>
  // 更新工作区图标
  updateWorkspaceIcon: (id: string, icon: string) => Promise<Workspace[]>
  // 移动笔记到指定工作区
  moveNoteToWorkspace: (noteId: string, workspaceId: string) => Promise<NoteIndexEntry[]>
  // 设置默认新建笔记工作区
  setDefaultWorkspace: (workspaceId: string) => Promise<boolean>

  // ===== 标签相关方法 =====
  getTags: () => Promise<Tag[]>
  createTag: (name: string, color: string) => Promise<Tag[]>
  deleteTag: (id: string) => Promise<Tag[]>
  // 重命名标签
  renameTag: (id: string, name: string) => Promise<Tag[]>
  // 更新标签颜色
  updateTagColor: (id: string, color: string) => Promise<Tag[]>

  // ===== 搜索方法 =====
  searchNotes: (keyword: string) => Promise<NoteIndexEntry[]>

  // ===== Task 12: 文件打开/保存方法 =====
  // 打开文件：读取 .md/.markdown 文件内容，返回 { content, fileName, filePath } 或 null
  openFile: (filePath: string) => Promise<FileContent | null>
  // 保存文件：将内容写入指定路径，返回 { success: boolean, error?: string }
  // ★ M0b：meta 可选 —— 传入打开时记录的 FileMeta 则按编码/行尾/BOM 还原写回（§9.3）；
  //   不传则回退旧 utf-8 盲写（兼容路径，新代码不应使用）
  saveFile: (filePath: string, content: string, meta?: FileMeta) => Promise<SaveFileResult>
  // v1.1.0：设置窗口关联文件
  setWindowFile: (filePath: string | null) => Promise<boolean>
  // v1.1.0：打开文件对话框
  openFileDialog: () => Promise<FileContent | null>
  // v1.1.0：另存为（★ M0b：meta 可选，语义同 saveFile）
  saveFileAs: (content: string, suggestedName?: string, meta?: FileMeta) => Promise<SaveAsResult>
  // v1.1.0：获取应用信息
  getAppInfo: () => Promise<AppInfo>
  // v1.1.0：使用系统默认浏览器打开外部链接
  openExternal: (url: string) => Promise<boolean>
  // v1.1.0：强制关闭窗口
  forceCloseWindow: () => Promise<void>
  // v1.3.0 需求 2：文件外部变更（★ M0b：返回值增加 text/meta/probe，语义同 FileContent）
  reloadFile: (filePath: string) => Promise<{ success: boolean; content?: string; text?: string; meta?: FileMeta; probe?: string; mtimeMs?: number; error?: string }>
  onFileExternalChange: (callback: (info: { filePath: string; eventType: string }) => void) => () => void
  // v1.3.0 需求 3：历史打开文件记录
  addRecentFile: (filePath: string, preview: string) => Promise<boolean>
  getRecentFiles: () => Promise<Array<{ filePath: string; fileName: string; lastOpenedAt: string; preview: string }>>
  clearRecentFiles: () => Promise<boolean>
  // v1.1.0：监听主进程关闭请求
  // v1.1.3 修复 Bug M-2：返回移除函数，避免监听器累积
  onRequestClose: (callback: () => void) => () => void
  // v1.1.1：监听主进程"在已有窗口加载文件"请求（双击文件复用窗口）
  // v1.1.3 修复 Bug M-2：返回移除函数，避免监听器累积
  onLoadFileInWindow: (callback: (filePath: string) => void) => () => void
  // v1.1.1：打开日志文件夹（设置界面入口）
  openLogsFolder: () => Promise<boolean>
  // v1.2.0 #7：在系统资源管理器中显示文件所在文件夹（高亮选中文件）
  showFileInFolder: (filePath: string) => Promise<boolean>
  // v1.1.1：获取日志存储路径（设置界面显示）
  getLogsPath: () => Promise<string>
  // v1.1.1：渲染进程写入错误日志（window.onerror 捕获后发送）
  writeErrorLog: (message: string) => Promise<void>

  // ===== 调试日志方法 =====
  writeDebugLog: (message: string) => Promise<string>
  readDebugLog: () => Promise<string>
  clearDebugLog: () => Promise<boolean>
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}