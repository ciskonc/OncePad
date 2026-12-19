// ============================================================================
// core/model/index.ts —— 数据模型单一数据源（设计书 §3.1 model/）
//
// 从 src/src/types.d.ts 迁出的平台无关数据模型。原路径 types.d.ts 改为
// 再导出（import type + export type），既有 `import ... from '../types'`
// 不必改动（迁移策略 = 移动 + 兼容再导出）。
//
// 平台 / IPC 契约类型（FileContent / SaveFileResult / SaveAsResult / AppInfo /
// ElectronAPI）仍留在 types.d.ts —— 它们依赖 preload 桥，M0b 随 PlatformPorts 收敛。
// ============================================================================

// ===== 笔记存储相关类型 =====

// 笔记颜色标记
export type NoteColor = 'default' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'
// 笔记类型：草稿 / 收藏
export type NoteType = 'draft' | 'pin'
// 笔记格式：纯文本 / Markdown
export type NoteFormat = 'plain' | 'md'

// 笔记完整数据结构
export interface Note {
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

// 笔记索引条目（用于列表展示，避免加载全部正文）
export interface NoteIndexEntry {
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

// 工作区
export interface Workspace {
  id: string
  name: string
  icon: string            // emoji 图标
  createdAt: string
}

// 标签
export interface Tag {
  id: string
  name: string
  color: string
  usageCount: number
}

// 笔记查询过滤参数
export interface NoteQuery {
  workspaceId?: string
  type?: NoteType
  tagId?: string
  searchKeyword?: string
}

// 历史记录条目
export interface HistoryEntry {
  id: string
  text: string
  createdAt: string
}

// ===== 回收站条目类型（回收站机制新增） =====
export interface TrashNoteEntry {
  id: string
  title: string
  type: NoteType
  color: NoteColor
  tags: string[]
  workspace: string
  format: NoteFormat
  deletedAt: string
  expiresAt: string
}

// ===== 应用配置（§3.1 config/ 的 schema 源；M0b 起接入校验器） =====
export interface AppConfig {
  shortcut: string
  newShortcut: string
  copyShortcut: string
  // v1.3.0 需求 3：历史文件面板快捷键（默认 Control+Shift+O）
  recentFilesShortcut?: string
  alwaysOnTop: boolean
  indentType: 'space' | 'tab'
  indentSize: number
  fontEn: string
  fontCn: string
  fontSize: number
  fontSplit: boolean
  uiScale: number
  language: string
  windowBounds?: { x: number; y: number; width: number; height: number }
  closeLastWindowBehavior?: 'hide' | 'confirm' | 'quit'
  draftTtlDays?: number
  autoLaunch?: boolean
  autoLaunchHidden?: boolean
  // v1.4.0：显示系统原生标题栏（重启生效）；false=内置 WinUI 3 风格标题栏
  showSystemWindow?: boolean
  blurToHide?: boolean
  // Ported from upstream v1.3.2: copy all editor text to the clipboard when the
  // window is hidden (Alt+Q toggle). Default ON; only an explicit `false`
  // disables it (consumer-side check is `copyOnHide !== false`, so a missing
  // key -- e.g. the default branch -- is treated as enabled).
  copyOnHide?: boolean
  // ★ M2-c（设计书 §7.3）：自动加载重内容开关。文档命中图片 / 图表 / 公式等
  //   重内容特征时，是否静默 await import() 对应渲染模块。默认开；仅显式
  //   `false` 关闭（消费侧 check 是 `autoLoadHeavy !== false`，缺键 = 开）。
  //   关闭后 useFeatureLazyLoad 只规划（planned），等待手动加载入口（M3+）。
  autoLoadHeavy?: boolean
  defaultWorkspaceId?: string
  showLineNumbers?: boolean
  lineNumberMode?: 'logical' | 'visual'
  // ★ M1 ④：Typora 式空行（普通段落 Enter 插空行=真·新段落；默认 false，D11 / §5.2）
  typoraBlankLine?: boolean
  editorLineHeight?: number
  editorPadding?: number
  showMinimap?: boolean
  // 导航栏按钮显示/隐藏配置
  navbarButtons?: {
    pin: boolean
    color: boolean
    newBtn: boolean
    copy: boolean
    notes: boolean
    settings: boolean
    // v1.3.0 需求 3：最近打开文件按钮（用户可在导航栏设置里隐藏）
    // ★ M1 收尾（统一配置模型）：recentFiles / copyPath 改为可选，以可选性表达
    //   历史形态 —— 「磁盘为空走缺省分支」持久化的 navbarButtons 只有上面 6 键
    //   （config-store.test.ts 锁定），旧版 config.json 也可能缺这两键。
    //   规范化（platform normalizeConfig）输出时仍回填全部 8 键；磁盘行为零变化。
    recentFiles?: boolean
    // v1.3.0 后续 3：复制文件路径按钮（用户可在导航栏设置里隐藏）
    copyPath?: boolean
  }
  // v1.1.0：是否显示调试面板（默认 false）
  showDebugTab?: boolean
  // v1.1.0：序号补全开关（VS Code 风格 inline suggestion，默认 false）
  enableSequenceSuggestion?: boolean
  // v1.1.0：序号补全接受方式（方案 B：仅 Tab/Enter，移除"继续输入即接受"）
  seqAcceptOnTab?: boolean
  seqAcceptOnEnter?: boolean
  // v1.2.0 P0-A：链接点击行为（direct=直接系统浏览器打开，ask=弹窗询问）
  linkClickBehavior?: 'direct' | 'ask'
  // v1.2.0 P0-B：已启用的文件关联分组 ID 列表（动态注册到注册表）
  fileAssociationGroups?: string[]
}