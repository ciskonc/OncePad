import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { applyLanguage } from './i18n'
// ★ M0a 审查 P1-2：跨进程结果码 —— 不再与主进程用中文字面量比较（§3.3 / §14）
import { ResultCode } from './core/model/result-codes'
import type { Note, NoteIndexEntry, NoteColor, NoteType, NoteFormat, Workspace, Tag, NoteQuery, TrashNoteEntry, AppInfo, FileMeta } from './types'
import { renderMarkdown, detectMarkdownSyntax } from './lib/markdown'
// ★ P0-2 / P1-11：搜索正则构造单一来源（core），预览态高亮复用
import { buildSearchRegExp } from './core/kernel/cm6/search'
import { matchShortcut, formatShortcut, detectShortcutConflict, matchesShortcutString } from './lib/shortcuts'
import { sortNotes, isExpiringSoon, getDraftTtlMs, type SortBy } from './lib/notes'
import { DEFAULT_TOGGLE_SHORTCUT, DEFAULT_NEW_SHORTCUT, DEFAULT_COPY_SHORTCUT, NOTE_COLORS, COLOR_HEX } from './lib/constants'
import { normalizeFontName } from './lib/format'
// ★ M5 P2-3b：重新检测「受理才触发」判定（纯函数；被拒时不再白白重跑全文档分析）
import { planSyntaxRecheck } from './lib/syntax-recheck'
import { useAutoSave } from './hooks/useAutoSave'
  // ★ M5 L0：导出对话框错误边界复用 —— SettingsPanel 为本文件的静态 import，
  //   直接复用其导出的 SyntaxPacksErrorBoundary 兜底导出懒 chunk 加载失败
  //   （零额外 chunk 开销，不改 SettingsPanel）。
import { SettingsPanel, SyntaxPacksErrorBoundary, type SettingsTab, type ShortcutTarget } from './components/SettingsPanel'
// ★ M7：页内提示组件（替代原生 alert/confirm，A-P2-8）+ getRuntimeStatus 运行态规整（任务 5）
import { InlineNotice } from './components/InlineNotice'
import { toRuntimeStatus, fetchRuntimeStatus, type RuntimeStatus } from './components/runtime-status'
// ★ M5 L0：语法包运行态单源（B-P1-6）—— App 调 syntax.state() 拉取并持有；
//   设置面板受控传入，写后经 onSyntaxRefresh 重拉；预览不读盘（单源在此）。
//   type-only import 不进运行时静态图（面板/校验器仍走各自懒 chunk）。
import type { SyntaxRuntime } from './core/syntax/preview-renderer'
// ★ M5 L0：语法预览协调器 + 提示类型。协调器/preview-renderer/analyzer/worker 经
//   dynamic import 懒加载（有启用包 + preview 模式才进懒 chunk），均不进首屏 bundle；
//   此处仅 type-only import（编译期 erased，零运行时依赖）。
import type { SyntaxNotice } from './core/syntax/types'
import type { PreviewCoordinator } from './core/syntax/preview-coordinator'

// v1.4.2 → M1 前置 7（§3.3 色值单一数据源）：配色方案 → WCO 原生窗口按钮配色的
// 唯一数据源 = core/theme/schemes.ts（原 SCHEME_WCO_COLORS 手写表已收敛为
// wcoColorsFor()，8 套方案值逐项一致；default 返回 null → 走日/夜主题 fallback）
import { COLOR_SCHEMES, wcoColorsFor, wcoFallbackFor, mermaidThemeFor, type ColorSchemeId } from './core/theme/schemes'
import { DEFAULT_TAG_COLOR } from './core/theme/note-colors'
import { NotesPanel, type NoteFilter } from './components/NotesPanel'
import { EditorArea, type OutlineItem } from './components/EditorArea'
import { createDraftDocumentId } from './components/CodeMirrorEditor'
import type { EditorHandle } from './components/CodeMirrorEditor'
// ★ M3-c：粘贴 / 拖拽图片落盘并插入引用的纯逻辑（扩展名判定 / 基名清洗 / 单事务插入）
import { extFromImageFile, baseNameFromImageFile, insertImageRefs } from './lib/image-insert'
import { SearchReplacePanel } from './components/SearchReplacePanel'
import { useSearchReplace } from './hooks/useSearchReplace'
// ★ M1 ⑥：静默懒加载入口（探测 → 规划 → 动态 import，§7.1 / §24.4 前置 9）
import { useFeatureLazyLoad, type LazyFeatureId, type LazyFeatureState, type LazyFeatureStates } from './hooks/useFeatureLazyLoad'
// ★ M4-a：loader 失败收敛包装（P2-1）—— 细节进主进程日志，UI 只收固定通用码
import {
  convergeLoaderFailure,
  writeRendererErrorLog,
  LAZY_LOAD_GENERIC_ERROR,
} from './lib/lazy-load-convergence'
// ★ KaTeX Batch 1 / 方案 §1.4.1（安全 P1）：单文档公式数量门禁共享真源
//   （与预览 renderMarkdown 的 isMathBudgetAllowed 同一函数/常量；live 与预览同口径）
import { countMathTokens, MAX_MATH_TOKENS } from './core/math/scan'
// ★ KaTeX Batch 2（方案 v3 §4.5）：预览渲染器实例 / DI 契约类型（type-only；运行时
//   渲染器经动态 import('./lib/katex-renderer') + import('katex')，不进首屏静态链）
import type { KatexRenderer, KatexLike } from './lib/katex-renderer'
import { ExternalChangeDialog } from './components/ExternalChangeDialog'
import { RecentFilesPalette, type RecentFileEntry } from './components/RecentFilesPalette'

// P1-1：fused/retry 快照浅比较 —— refreshSyntaxFuseState 在每次预览渲染/重检后调用；
// 快照内容未变时保留旧对象引用，避免设置面板无谓重渲染（受控 props 身份稳定）。
function sameStringRecord (a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => a[k] === b[k])
}

function sameRetryRecord (
  a: Record<string, { attempts: number; lastAttemptAt: number }>,
  b: Record<string, { attempts: number; lastAttemptAt: number }>,
): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => a[k].attempts === b[k].attempts && a[k].lastAttemptAt === b[k].lastAttemptAt)
}

// ============================================================================
// ★ M3-d：Lightbox 懒加载接线（设计书 §4.2 进入懒加载 / §9.2；方案 m3-plan §1.4）
//
// - LAZY_LOADERS 为**模块级常量**（引用稳定，满足 hook `loaders` 契约；hook 内部
//   仅在引用变化时经 effect 重新注册）。image 的 loader = 动态 import Lightbox。
// - React.lazy 与 loader 指向**同一** `import('./components/Lightbox')`：Rollup 合并
//   为同一 chunk；useFeatureLazyLoad 探测到图片特征时先经 loader 预取该 chunk，
//   用户点开图片时 React.lazy 命中已加载模块，不会二次请求。
// - **首屏关键 chunk 不含 Lightbox**（红线③ / §4.2 首屏 gzip ≤ 450 KB 门禁；
//   容器 build 后 dist-renderer/assets/ 出现独立 Lightbox chunk 即为此验证点）。
// ============================================================================
const LAZY_LOADERS: Partial<Record<LazyFeatureId, () => Promise<unknown>>> = {
  image: () => import('./components/Lightbox'),
  // ★ M4-a：mermaid loader —— 动态 import 路 D 渲染器模块（lib/mermaid-renderer，
  //   独立 chunk）。失败收敛包装（P2-1）：动态 import 失败时细节经
  //   writeRendererErrorLog 进主进程日志，仅抛固定通用码 'lazy-load-failed'
  //   （不含 path/URL/盘符/node_modules）；UI 侧据此投影为既有本地化文案。
  mermaid: convergeLoaderFailure('mermaid', () => import('./lib/mermaid-renderer'), {
    writeErrorLog: writeRendererErrorLog,
  }),
  // ★ KaTeX Batch 1：katex loader —— 动态 import 渲染器模块 + katex 实体（两者均独立
  //   chunk；Promise.all 确保 katex 实体进入模块缓存，CodeMirrorEditor 的 katexReady
  //   effect 再 import 即命中）。失败收敛包装（P2-1）同 mermaid：细节经
  //   writeRendererErrorLog 进主进程日志，仅抛固定通用码 'lazy-load-failed'。
  katex: convergeLoaderFailure(
    'katex',
    async () => {
      await Promise.all([import('./lib/katex-renderer'), import('katex')])
      return import('./lib/katex-renderer')
    },
    { writeErrorLog: writeRendererErrorLog },
  ),
}
const Lightbox = lazy(() => import('./components/Lightbox'))
// ★ M6：导出对话框懒加载（方案 §8.1）。独立 chunk——导出管线（lib/export/plan、
//   mermaid-batch、KaTeX CSS 与字体 data:）只在点开「导出」时加载，不进首屏关键 chunk。
const LazyExportDialog = lazy(() => import('./components/ExportDialog'))

/**
 * ★ Batch 4 路 F2（M3 遗留 §五「草稿期图片存 draft-draft-N」）：草稿期图片归属
 * 内部图库时的 noteId 派生。draftDocumentId 形如 `draft:N`（createDraftDocumentId
 * 生成，自带 draft: 前缀），非法字符替换为连字符后即为 `draft-N` —— 此前再拼
 * 字面量 `'draft-'` 会产生 `draft-draft-N` 双重前缀目录，现去掉多余拼接。结果须
 * 满足 asset-store 的 noteId 约束 [A-Za-z0-9_-]{1,64}（截断 40 留余量）。
 */
export function draftGalleryNoteId(draftDocumentId: string): string {
  return draftDocumentId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 40)
}

function App() {
  const { t, i18n } = useTranslation()
  // === 编辑器状态 ===
  // ★ M0b（设计书 §9.3 / §15 / §16 M0b 验收项）：normalizeText 已删除。
  //   v1 时代 textarea 依赖它把 CRLF/CR 归一为 LF（否则 match.start 偏移 > ta.value.length
  //   → setSelectionRange 被 clamp → caret 错位）。现在行尾保真改走 FileMeta 链路：
  //   主进程 FsPort.read 交付前已把行尾规范化为 LF（原始行尾记录在 meta.eol），保存时
  //   writeAtomic 按 meta.eol 还原 —— 渲染层永远只接触 LF，无需再 normalize。
  //   （CM6 接入后行为一致：EditorState 的 DefaultSplit 同样把 CRLF/CR 规范化为 LF。）
  const [text, setText] = useState('')
  // === 编辑器模式：code=代码编辑模式，preview=MD 渲染阅读模式 ===
  const [editorMode, setEditorMode] = useState<'code' | 'preview'>('code')
  // === 当前编辑器内容的格式：plain=纯文本，md=Markdown ===
  const [editorFormat, setEditorFormat] = useState<NoteFormat>('plain')
  // === 文件模式状态（通过双击 .md 文件打开时） ===
  const [fileInfo, setFileInfo] = useState<{ filePath: string; fileName: string } | null>(null)
  // ★ M0b：打开文件时记录的保真元数据（encoding/eol/bom，§9.3）—— 保存时原样传回
  //   writeAtomic 做字符串级还原；非文件模式（笔记）为 null。
  const [fileMeta, setFileMeta] = useState<FileMeta | null>(null)

  // v1.3.0 需求 2：文件外部变更检测
  // 检测到外部修改时弹出 dialog，用户选"重载"或"保留我的修改"
  const [externalChange, setExternalChange] = useState<{ filePath: string; fileName: string } | null>(null)
  // v1.3.0 需求 3：历史打开文件记录
  const [recentFilesOpen, setRecentFilesOpen] = useState(false)
  const [recentFiles, setRecentFiles] = useState<RecentFileEntry[]>([])
  // === 笔记状态 ===
  const [notes, setNotes] = useState<NoteIndexEntry[]>([])
  const [currentNote, setCurrentNote] = useState<Note | null>(null)
  const [currentNoteId, setCurrentNoteId] = useState<string | null>(null)
  // ★ M1 对抗审查 P1 修复：当前「未持久化草稿」的编辑会话 id（draft:N），作为编辑器
  //   documentId 的兜底值。每次「新建」换新值（保证连续新建之间一定触发文档切换重建）；
  //   草稿首次保存拿到真实笔记 id 时不换 —— 那是身份升级，不是切换文档。
  const [draftDocumentId, setDraftDocumentId] = useState(() => createDraftDocumentId())
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('draft')
  const [searchKeyword, setSearchKeyword] = useState('')
  const [sortBy, setSortBy] = useState<SortBy>('updated')
  const [showNotes, setShowNotes] = useState(false)
  // 按标签筛选：选中标签 ID 后只显示使用该标签的笔记（空字符串=不筛选）
  const [filterTagId, setFilterTagId] = useState<string>('')
  // === 回收站状态 ===
  const [trashNotes, setTrashNotes] = useState<TrashNoteEntry[]>([])
  // 回收站视图开关：点击侧边栏垃圾桶图标切换
  const [showTrashView, setShowTrashView] = useState(false)
  // === 工作区状态 ===
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('')
  // 默认新建笔记工作区：新建笔记时自动归入此工作区（空字符串=默认工作区）
  const [defaultWorkspaceId, setDefaultWorkspaceId] = useState<string>('')
  const [showNewWorkspace, setShowNewWorkspace] = useState(false)
  const [newWorkspaceName, setNewWorkspaceName] = useState('')
  const [newWorkspaceIcon, setNewWorkspaceIcon] = useState('📁')
  // 工作区右键菜单：{ wsId, x, y } | null
  const [workspaceContextMenu, setWorkspaceContextMenu] = useState<{ wsId: string; wsName: string; x: number; y: number } | null>(null)
  // 笔记列表右键菜单：{ entry, x, y } | null
  const [noteContextMenu, setNoteContextMenu] = useState<{ entry: NoteIndexEntry; x: number; y: number } | null>(null)
  // === M5 L0 语法包运行态（单源，B-P1-6）===
  // App 持有唯一 syntax.state() 结果；设置面板受控传入（不传则容器自管，过渡兼容）；
  // 写操作（upsert/update/remove/reset/import）成功后 onSyntaxRefresh 重拉本单源；
  // 预览渲染只读本单源，不直接读盘。revision 单调递增供预览协调器识别版本。
  const [syntaxRuntime, setSyntaxRuntime] = useState<SyntaxRuntime>({ loaded: false, revision: 0, packages: [] })
  const syntaxRevRef = useRef(0)
  // === M5 L0 P1-1：会话熔断/重检状态（模块 analyzer 只读快照；预览渲染/重检后刷新）===
  // 设置面板据此显示熔断徽标与「重新检测」按钮（含冷却/每会话上限禁用态）。
  const [syntaxFused, setSyntaxFused] = useState<Record<string, string>>({})
  const [syntaxRecheckInfo, setSyntaxRecheckInfo] = useState<Record<string, { attempts: number; lastAttemptAt: number }>>({})
  // 面板冷却倒计时时钟：缺省 Date.now；协调器 chunk 加载后换为模块 syntaxNow
  // （与 analyzer retryState.lastAttemptAt 同基准，避免两种时钟量级差误判冷却）。
  const [syntaxClock, setSyntaxClock] = useState<() => number>(() => Date.now)
  // 重检 nonce：recheck 受理后递增并加入预览 effect 依赖 → 当前文档重新分析
  // （规则已从 fusedSession 删除，下次 analyze 重跑；再超时则重新熔断）。
  const [syntaxNonce, setSyntaxNonce] = useState(0)
  // === 标签状态 ===
  const [tags, setTags] = useState<Tag[]>([])
  const [tagInput, setTagInput] = useState('')
  const [showTagSuggest, setShowTagSuggest] = useState(false)
  // === 颜色选择器 ===
  const [showColorPicker, setShowColorPicker] = useState(false)
  // === 大纲（标题跳转列表） ===
  const [showOutline, setShowOutline] = useState(false)
  // === 设置/通用状态（保留） ===
  const [showSettings, setShowSettings] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
  const [toggleShortcut, setToggleShortcut] = useState('')
  const [toggleShortcutInput, setToggleShortcutInput] = useState('')
  const [newShortcut, setNewShortcut] = useState('')
  const [newShortcutInput, setNewShortcutInput] = useState('')
  const [copyShortcut, setCopyShortcut] = useState('')
  const [copyShortcutInput, setCopyShortcutInput] = useState('')
  // v1.3.0 需求 3：历史文件面板快捷键（默认 Ctrl+Shift+O）
  const [recentFilesShortcut, setRecentFilesShortcut] = useState('Control+Shift+O')
  const [recentFilesShortcutInput, setRecentFilesShortcutInput] = useState('Control+Shift+O')
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  // 关闭最后一个窗口时的行为：hide=隐藏到托盘，confirm=弹窗确认退出，quit=直接退出
  const [closeLastWindowBehavior, setCloseLastWindowBehavior] = useState<'hide' | 'confirm' | 'quit'>('hide')
  // 草稿自动清理时长（天）：1/2/3/7，默认 3 天
  const [draftTtlDays, setDraftTtlDays] = useState<number>(3)
  // 开机自启：默认关闭
  const [autoLaunch, setAutoLaunch] = useState(false)
  // 开机自启后隐藏到后台
  const [autoLaunchHidden, setAutoLaunchHidden] = useState(false)
  // 失焦自动隐藏：窗口失去焦点时自动隐藏到托盘
  const [blurToHide, setBlurToHide] = useState(false)
  // Ported from upstream v1.3.2: copy all editor text to clipboard when the
  // window is hidden (Alt+Q toggle). Default on; only an explicit false disables.
  const [copyOnHide, setCopyOnHide] = useState(true)
  // ★ M2-c（设计书 §7.3）：自动加载重内容开关。默认开；仅显式 false 关闭。
  //   关闭后 useFeatureLazyLoad 只规划重内容特征（planned），不自动加载。
  const [autoLoadHeavy, setAutoLoadHeavy] = useState(true)
  // ★ M2 竞态修复（Batch 1 路 A / 方案 §四 #1）：「配置已加载」门。autoLoadHeavy
  //   配置经 settings.get() 异步读取，首帧默认 true；配置返回前不得按 autoLoadHeavy
  //   自动触发（否则用户配置为关、而配置尚未返回时，会误加载重内容）。配置返回后
  //   置 true 开门；与 hook 的 autoLoad false→true 补加载 effect 配合，把门控期间已
  //   规划（planned）的特征接手加载。
  const [configLoaded, setConfigLoaded] = useState(false)
  // 行号显示：在编辑区最左侧显示行号（默认关闭）
  const [showLineNumbers, setShowLineNumbers] = useState(false)
  // 行号模式：logical=逻辑行号（按换行符分割），visual=视觉行号（软换行后每行都编号）
  const [lineNumberMode, setLineNumberMode] = useState<'logical' | 'visual'>('logical')
  // ★ M1 ①：live preview 开关（默认开=装饰层所见即所得编辑，§4.3；Ctrl+/ 切换 live/source）
  const [livePreview, setLivePreview] = useState(true)
  // ★ M1 ④：Typora 式空行（普通段落 Enter 插空行=真·新段落；默认关，D11 / §5.2）
  const [typoraBlankLine, setTyporaBlankLine] = useState(false)
  // 编辑器行高（默认 1.7，范围 1.2-2.4）
  const [editorLineHeight, setEditorLineHeight] = useState(1.7)
  // 编辑器内边距（默认 24，范围 8-48）
  const [editorPadding, setEditorPadding] = useState(24)
  // 缩略图（minimap）：编辑区右侧显示文档缩略图，支持快速跳转
  const [showMinimap, setShowMinimap] = useState(false)
  // 导航栏按钮显示/隐藏配置（用户可自定义导航栏上哪些按钮可见）
  const [navbarButtons, setNavbarButtons] = useState({
    pin: true, color: true, newBtn: true,
    copy: true, notes: true, settings: true,
    // v1.3.0 需求 3：最近打开文件按钮（用户可在导航栏设置里隐藏）
    recentFiles: true,
    // v1.3.0 后续 3：复制文件路径按钮（默认隐藏，不常用；用户在导航栏设置里开启）
    copyPath: false,
  })
  // v1.1.0：调试面板显示开关（默认 false，管理标签页→高级中启用）
  const [showDebugTab, setShowDebugTab] = useState(false)
  // v1.1.0：序号补全开关（VS Code 风格 inline suggestion，默认 false，用户在设置中手动开启）
  const [enableSequenceSuggestion, setEnableSequenceSuggestion] = useState(false)
  // v1.1.0：序号补全接受方式（方案 B：仅 Tab/Enter，移除"继续输入即接受"）
  const [seqAcceptOnTab, setSeqAcceptOnTab] = useState(true)
  const [seqAcceptOnEnter, setSeqAcceptOnEnter] = useState(true)
  // v1.2.0 P0-A：链接点击行为（direct=直接系统浏览器打开，ask=弹窗询问）
  const [linkClickBehavior, setLinkClickBehavior] = useState<'direct' | 'ask'>('direct')
  // v1.2.0 P0-B：可选文件关联分组列表（用户在设置面板中手动开启/关闭）
  // ★ M7：契约冻结后含 linuxUnsupportedExts（仅 Linux）；name/description 为英文兜底
  const [fileAssociationGroups, setFileAssociationGroups] = useState<Array<{ id: string; name: string; description: string; exts: string[]; enabled: boolean; linuxUnsupportedExts?: string[] }>>([])
  // v1.1.0：文件菜单下拉
  const [showFileMenu, setShowFileMenu] = useState(false)
  // v1.1.0：关于对话框
  const [showAboutDialog, setShowAboutDialog] = useState(false)
  // v1.1.0：应用信息（关于对话框使用）
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  // v1.1.0：未保存修改对话框（文件模式下关闭/新建/打开时触发）
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false)
  // v1.1.0：上次保存到文件的内容（用于检测 dirty 状态）
  const [lastSavedText, setLastSavedText] = useState('')
  const [recordingTarget, setRecordingTarget] = useState<ShortcutTarget | null>(null)
  const [copyFeedback, setCopyFeedback] = useState(false)
  // Toast 消息：用于编辑区内的操作反馈（如复制成功）
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  // ★ M7 终审（B-P1-2）：保存失败提示单源——不自动消失，需手动关闭的页内错误条
  const [saveFailure, setSaveFailure] = useState<string | null>(null)
  // ★ M7（A-P2-8）：页内确认单源——所有原 window.confirm 的人口（取消零写入）
  const [inlineConfirm, setInlineConfirm] = useState<{ message: string; onConfirm: () => void } | null>(null)
  // ★ M7（D-M7-10）：快捷键冲突页内提示（替代原生 alert，显示在设置面板快捷键页签顶部）
  const [shortcutConflictNotice, setShortcutConflictNotice] = useState<string | null>(null)
  // ★ M7：设置页运行态（getRuntimeStatus；失败按保守默认，不崩）
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null)
  // ★ M7 终审（B-P2-3）：快捷键保存成功后主动重拉运行态（effect 依赖此计数）
  const [runtimeStatusRefresh, setRuntimeStatusRefresh] = useState(0)
  const [indentType, setIndentType] = useState<'space' | 'tab'>('space')
  const [indentSize, setIndentSize] = useState(2)
  const [fontEn, setFontEn] = useState('SF Mono')
  const [fontCn, setFontCn] = useState('Microsoft YaHei')
  const [fontSize, setFontSize] = useState(14)
  const [fontSplit, setFontSplit] = useState(false)
  const [uiScale, setUiScale] = useState(100)
  // uiScalePreview 用于滑块拖动时的即时预览值，不触发实际缩放
  const [uiScalePreview, setUiScalePreview] = useState(100)
  const [systemFonts, setSystemFonts] = useState<string[]>([])
  const [language, setLanguage] = useState('zh-CN')
  // v1.4.0 主题体系：模式（日间/夜间/跟随系统）× 日间/夜间配色方案（Notepad++ 风格编辑器配色）
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'system'>(() => {
    // 兼容旧版 theme 键：迁移 dark/light → mode
    const saved = localStorage.getItem('themeMode') as 'light' | 'dark' | 'system' | null
    if (saved) return saved
    return localStorage.getItem('theme') === 'light' ? 'light' : 'dark'
  })
  const [dayScheme, setDayScheme] = useState<string>(() => {
    // v1.4.4：classic 与 default-day 调色板相同，统一迁移为 default
    const saved = localStorage.getItem('dayScheme')
    return saved === 'classic' || !saved ? 'default' : saved
  })
  const [nightScheme, setNightScheme] = useState<string>(() => {
    const saved = localStorage.getItem('nightScheme')
    return saved === 'classic' || !saved ? 'default' : saved
  })
  // 系统亮暗偏好（跟随系统模式使用，matchMedia 监听）
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  // v1.4.0：显示系统原生窗口按钮（Telegram「显示系统窗口」同款，重启生效）
  const [showSystemWindow, setShowSystemWindow] = useState(false)
  // v1.4.2：WCO 原生窗口按钮是否可见（运行时真实状态，用于原生按钮配色同步与顶栏避让）
  // v1.4.4：WCO 判定以配置为准（窗口重建机制下二者必然一致），API 仅作初始参考
  const [wcoVisible, setWcoVisible] = useState(
    () => !!(navigator as unknown as { windowControlsOverlay?: { visible: boolean } }).windowControlsOverlay?.visible
  )
  // ★ M0b：textarea → CM6 EditorHandle（CodeMirrorEditor 的命令式句柄）
  const editorRef = useRef<EditorHandle | null>(null)
  // ★ M2 修复（P1-1 保存竞态）：handleSaveAs 记下的「刚保存的文本」（仅当路径确实
  //   变化才记）。另存为成功后 documentId 变化 → CodeMirrorEditor 的同步 effect 会
  //   kernel.open 把基线重置为**最新** props.text（若等待落盘期间用户继续输入，该
  //   文本含未落盘输入 → dirty 误判 false）。下方消费 useEffect 在子组件 effect
  //   （kernel.open）之后执行，用 markSaved(saved) 把基线拉回落盘文本。
  const pendingSavedTextRef = useRef<string | null>(null)
  // MD 预览区引用，用于切换模式时同步滚动位置
  const previewRef = useRef<HTMLDivElement>(null)
  // 搜索替换功能 hook（v1.3.0；★ M0b 高亮渲染改 CM6 Decoration，overlayRef 移除）
  const searchReplace = useSearchReplace({
    text,
    editorRef,
    // v1.3.2 P1 修复：传入 editorMode 让 hook 在 preview 模式下用 navAnchor 计算 navigate
    editorMode,
  })
  // ★ M1 ⑥：静默懒加载 hook（onFeaturesDetected 接 CodeMirrorEditor 的 detectFeatures 回调）
  // ★ M2-b：states 投影同时注入编辑内核（原子块三态显示，§7.1）
  // ★ M2-c：autoLoad 接设置项 autoLoadHeavy（§7.3）。配置异步读取：首帧默认开，
  //   加载完成后取配置值；onFeaturesDetected 自动路径对已探测能力经 triggeredRef 去重，
  //   不重复触发。
  // ★ M2 竞态修复（方案 §四 #1）：autoLoad 传 autoLoadHeavy && configLoaded —— 配置未
  //   返回前 configLoaded=false 门控自动触发；配置返回且 autoLoadHeavy=true 时 autoLoad
  //   false→true，hook 补加载 effect 接手加载门控期间已规划（planned）的特征。
  //   load（显式加载 / 重试）透传给 SettingsPanel 作为手动加载入口（§7.3）。
  // ★ M3-d：loaders 注入 image 的真实 loader（模块级常量 LAZY_LOADERS，引用稳定）；
  //   探测到图片特征 → 状态机 ensure → 预取 Lightbox chunk → ready 后方可打开 lightbox。
  const { onFeaturesDetected, load: loadLazyFeature, states: lazyFeatureStates } = useFeatureLazyLoad({ autoLoad: autoLoadHeavy && configLoaded, loaders: LAZY_LOADERS })
  // ★ M2-b：懒加载 UI 文案注入内核（i18n → kernel.setLazyLabels；core 不含文案字符串）
  const lazyLabels = useMemo(
    () => ({ loading: t('editor.lazyLoading'), failed: t('editor.lazyLoadFailed') }),
    [t],
  )
  // ★ M4：mermaid 降级文案（失败 / 超时 / 超长 / 队列满；App i18n 生成后注入渲染器
  //   创建处；core 与 lib 均不含用户可见文案，11 份 locale 同步）。
  const mermaidLabels = useMemo(
    () => ({
      failed: t('editor.mermaidRenderFailed'),
      timeout: t('editor.mermaidRenderTimeout'),
      tooLong: t('editor.mermaidTooLong'),
      queueFull: t('editor.mermaidQueueFull'),
    }),
    [t],
  )
  // ★ KaTeX Batch 1：katex 降级文案（渲染失败 / 源码过长；App i18n 生成后注入渲染器
  //   创建处与 setLabels；core 与 lib 均不含用户可见文案，11 份 locale 同步）。
  const katexLabels = useMemo(
    () => ({
      failed: t('editor.katexRenderFailed'),
      tooLong: t('editor.katexTooLong'),
    }),
    [t],
  )
  // ★ KaTeX Batch 1 / 方案 §1.4.1（安全 P1）：单文档公式数量门禁（all-or-nothing）。
  //   与预览 renderMarkdown 的 isMathBudgetAllowed 同一函数/常量（core/math/scan.ts）。
  //   超阈值 → mathBudgetExceeded 经 EditorArea → CodeMirrorEditor → kernel.
  //   setMathBudgetExceeded → 行内层零替换 + 原子块 math 中性源码占位（live 与预览
  //   同语义：全部字面/源码，不渲前 N 个）。
  const mathBudgetAllowed = useMemo(() => countMathTokens(text) <= MAX_MATH_TOKENS, [text])
  // ★ KaTeX Batch 2（方案 v3 §4.5）：预览渲染器实例 —— 与 CodeMirrorEditor 内 live
  //   渲染器相互独立，共用同一 createKatexRenderer 工厂 / katex 模块缓存 / CSS 字体；
  //   LRU **不共享** —— 有意取舍（P2⑤：避免跨组件生命周期耦合；缓存总量 2×100 有界、
  //   各自 dispose）。null = 未就绪 / 失败 / 加载中 → 预览保持字面（renderedHtml 的
  //   math 选项为 undefined）。
  const [katexPreviewRenderer, setKatexPreviewRenderer] = useState<KatexRenderer | null>(null)
  //   预览渲染器创建：katex ready 时动态 import 渲染器模块 + katex 实体（命中
  //   LAZY_LOADERS.katex 已预取的 chunk），createKatexRenderer 写 state；renderedHtml
  //   经 useMemo 依赖重算。cleanup 取消 + dispose；cancelled 竞态守卫（import 完成前
  //   组件卸载 / katex 转非 ready → 不写 state）。
  const katexPreviewReady = lazyFeatureStates.katex.status === 'ready'
  useEffect(() => {
    if (!katexPreviewReady) return
    let cancelled = false
    let renderer: KatexRenderer | null = null
    void (async () => {
      try {
        const [rendererMod, katexMod] = await Promise.all([
          import('./lib/katex-renderer'),
          import('katex'),
        ])
        if (cancelled) return
        renderer = rendererMod.createKatexRenderer({
          // katex 0.19 经 default 导出 API 对象（含 renderToString）；KatexLike 是注入
          // 解耦的最小结构契约，运行时兼容；类型层因参数逆变差异经断言桥接（同 Batch 1
          // CodeMirrorEditor 的 mermaid/katex 接线）。
          katex: (katexMod.default ?? katexMod) as unknown as KatexLike,
          // 初始 labels 取最新 katexLabels（创建前的变化由下方 setLabels effect 兜底：
          // 创建即最新值；创建后变化走 setLabels，不重建）
          labels: katexLabels,
          writeErrorLog: writeRendererErrorLog,
        })
        setKatexPreviewRenderer(renderer)
      } catch (err) {
        // 渲染器模块加载失败：细节进主进程日志，UI 不显示（预览保持字面；能力状态由
        // loadRegistry 管理）
        writeRendererErrorLog(
          '[katex] preview renderer wiring failed: ' +
            (err instanceof Error ? err.message : String(err)),
        )
      }
    })()
    return () => {
      cancelled = true
      setKatexPreviewRenderer(null)
      renderer?.dispose()
    }
  }, [katexPreviewReady])
  //   语言切换 → 预览渲染器 setLabels（降级文案随新语言刷新；与 live 渲染器 setLabels
  //   同型，不重建 —— 方案 §4.5）。
  useEffect(() => {
    katexPreviewRenderer?.setLabels(katexLabels)
  }, [katexPreviewRenderer, katexLabels])
  // ★ M4-a P2-1：loader 失败通用码投影 —— reason === 'lazy-load-failed' 的条目剥掉
  //   reason（细节只在主进程日志），UI 只显示既有本地化 editor.lazyLoadFailed「加载
  //   失败」，不拼接原始 message/path。status 保持不变（failed 仍是 failed）。
  const projectedLazyStates = useMemo<LazyFeatureStates>(() => {
    const project = (s: LazyFeatureState): LazyFeatureState =>
      s.reason === LAZY_LOAD_GENERIC_ERROR ? { status: s.status } : s
    return {
      mermaid: project(lazyFeatureStates.mermaid),
      katex: project(lazyFeatureStates.katex),
      image: project(lazyFeatureStates.image),
    }
  }, [lazyFeatureStates])
  // ★ M3-d：lightbox 状态（点击图片打开；null = 关闭）。src/alt 取自被点的 <img>。
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null)
  const closeLightbox = useCallback(() => setLightboxImage(null), [])
  // ★ M6：导出对话框开关（标题栏「导出」按钮；始终显示，不受工具栏按钮配置控制，A-P1-3）
  const [exportOpen, setExportOpen] = useState(false)
  // ★ M3-e：图片解析上下文 —— 与 renderMarkdown 的 imageContext **同源同引用**
  //   （useMemo 稳定引用，依赖 [fileInfo?.filePath, currentNoteId]）；经 EditorArea →
  //   CodeMirrorEditor → kernel.setImageContext 注入编辑内核，供 live 模式图片 widget
  //   的 src 经 resolveImageSrc 解析（§9.1：外部文档相对/绝对路径 → oncepad-img://doc/…）。
  const imageContext = useMemo(
    () => ({ docPath: fileInfo?.filePath ?? null, noteId: currentNoteId ?? null }),
    [fileInfo?.filePath, currentNoteId],
  )
  // ★ M3-e：live 模式图片点击 → 打开 lightbox（与预览区点击委托同一契约：仅当
  //   lazyFeatureStates.image.status === 'ready' 才打开，否则不打开、不弹提示）。
  //   useCallback 依赖仅状态字符串（与 M3-d 预览委托 effect 的依赖口径一致）。
  const imageOpener = useCallback(
    (src: string, alt: string) => {
      if (lazyFeatureStates.image.status !== 'ready') return
      setLightboxImage({ src, alt })
    },
    [lazyFeatureStates.image.status],
  )
  // ★ M3-d：预览区点击委托（方案 §1.4 / 任务书契约 §2；EditorArea 不改）。
  //   在 previewRef 容器上挂原生 click 监听（冒泡阶段，先于 React 根容器的合成事件）：
  //   - target.tagName === 'IMG' 且 lazyFeatureStates.image.status === 'ready' → 打开
  //     lightbox；未 ready 不打开、不弹提示（契约）；
  //   - target.closest('a') 且 href 以 oncepad-img: / file: 开头 → preventDefault（禁止
  //     导航到协议 URI）+ stopPropagation（阻止 EditorArea 既有 onClick 对协议 URI 调
  //     openExternal —— 系统浏览器无法处理该协议，属无效导航）；
  //   - 其余链接（http/https 等）不拦截，仍走 EditorArea 的 openExternal 链路。
  //   依赖 editorMode：预览容器仅在 preview 模式渲染，ref 随模式变化挂载/卸载。
  useEffect(() => {
    const preview = previewRef.current
    if (!preview) return
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target || typeof target.closest !== 'function') return
      // 协议 / file: 链接拦截（禁止导航到协议 URI）
      const anchor = target.closest('a')
      if (anchor) {
        const href = anchor.getAttribute('href') ?? ''
        if (href.startsWith('oncepad-img:') || href.startsWith('file:')) {
          e.preventDefault()
          e.stopPropagation()
          return
        }
      }
      // 点击图片 → 打开 lightbox（仅当 image 能力 ready）
      if (target.tagName === 'IMG' && lazyFeatureStates.image.status === 'ready') {
        e.preventDefault()
        e.stopPropagation()
        const img = target as HTMLImageElement
        setLightboxImage({
          src: img.getAttribute('src') ?? '',
          alt: img.getAttribute('alt') ?? '',
        })
      }
    }
    preview.addEventListener('click', onClick)
    return () => preview.removeEventListener('click', onClick)
  }, [editorMode, lazyFeatureStates.image.status])
  // BUG5 修复：Ctrl+F/Ctrl+H 使用 window 捕获阶段监听，确保任何焦点状态下都能呼出。
  // 根因：React onKeyDown 仅在事件冒泡经过 React 根容器时触发；搜索面板关闭后焦点落到 <body>，
  //       keydown 不经过 React 根，Ctrl+F 无法再触发。捕获阶段监听与焦点位置无关。
  useEffect(() => {
    const onGlobalKeydown = (e: KeyboardEvent) => {
      const isMac = navigator.userAgent.includes('Mac')
      // Ctrl+F / Cmd+F：打开搜索（仅搜索框）
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        searchReplace.openSearch(false)
        return
      }
      // Ctrl+H（非 Mac）：打开替换（含替换框）
      if (!isMac && e.ctrlKey && e.key.toLowerCase() === 'h' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        e.stopPropagation()
        searchReplace.openSearch(true)
        return
      }
      // Cmd+Alt+F（Mac）：打开替换（避免 Cmd+H 被系统占用）
      if (isMac && e.metaKey && e.altKey && e.key.toLowerCase() === 'f' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        searchReplace.openSearch(true)
        return
      }
    }
    window.addEventListener('keydown', onGlobalKeydown, true)
    return () => window.removeEventListener('keydown', onGlobalKeydown, true)
  }, [searchReplace.openSearch])

  // v1.3.0 需求 3：动态监听 recentFilesShortcut（用户可在设置里改）
  // 使用 ref 镜像 state，避免每次 state 变化重建 listener 丢事件
  const recentFilesShortcutRef = useRef(recentFilesShortcut)
  useEffect(() => { recentFilesShortcutRef.current = recentFilesShortcut }, [recentFilesShortcut])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const sc = recentFilesShortcutRef.current
      if (!sc) return
      if (!matchesShortcutString(e, sc)) return
      // 不在 textarea 编辑模式时触发：避免破坏搜索框（搜索框是 input 也接收 ctrl+o 但优先级低）
      // 这里采用最简策略：直接拦截（用户可改快捷键避开冲突）
      e.preventDefault()
      e.stopPropagation()
      setRecentFilesOpen(true)
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [])
  // 光标行号跟踪（用于模式切换时定位）
  const cursorLineRef = useRef<number>(0)
  // v1.3.2 P5 修复：searchReplace ref（让 toggleEditorMode 等 useCallback 始终引用最新 searchReplace）
  const searchReplaceRef = useRef(searchReplace)
  useEffect(() => { searchReplaceRef.current = searchReplace }, [searchReplace])
  // v1.3.2 P5 修复：match.start 直接定位字符位置（避免 markdown 空行干扰）
  const matchStartRef = useRef<number>(-1)
  // 高亮行号（切换模式后短暂高亮，自动消失）
  const [highlightLine, setHighlightLine] = useState<number>(-1)
  // 预览区高亮带Y坐标（用于模式切换时显示位置指示）
  const [highlightBandY, setHighlightBandY] = useState<number>(-1)
  // 编辑区行高亮Y坐标（预览→编辑切换时，高亮目标行，与预览模式高亮效果对齐）
  const [editorHighlightY, setEditorHighlightY] = useState<number>(-1)
  // 编辑区行高亮信息（用于 scroll 时动态更新高亮条位置，使其跟随内容滚动）
  const editorHighlightInfoRef = useRef<{ line: number; lineHeight: number; paddingTop: number } | null>(null)
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // searchKeyword 的 ref，供 reloadNotes 读取最新值而无需进入依赖
  const searchKeywordRef = useRef('')
  // v1.1.0：未保存对话框确认后要执行的回调（close/new/open 等）
  const pendingActionRef = useRef<(() => void) | null>(null)

  // === 定时器泄漏防护：统一跟踪所有 setTimeout/requestAnimationFrame，组件卸载时清理 ===
  const pendingTimeoutsRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  const pendingRafsRef = useRef<Set<number>>(new Set())
  // 安全 setTimeout：自动记录 ID，卸载时统一清理
  const safeTimeout = useCallback((fn: () => void, delay: number) => {
    const id = setTimeout(() => {
      pendingTimeoutsRef.current.delete(id)
      fn()
    }, delay)
    pendingTimeoutsRef.current.add(id)
    return id
  }, [])
  // 安全 requestAnimationFrame：自动记录 ID，卸载时统一清理
  const safeRaf = useCallback((fn: () => void) => {
    const id = requestAnimationFrame(() => {
      pendingRafsRef.current.delete(id)
      fn()
    })
    pendingRafsRef.current.add(id)
    return id
  }, [])

  // ★ M7（A-P2-8）：页内确认入口——替代原生 window.confirm；取消 = 不设置即零副作用。
  //   确认动作以闭包持有（挂起期间界面其余部分保持可用，不再阻塞主线程）。
  const requestInlineConfirm = useCallback((message: string, onConfirm: () => void) => {
    setInlineConfirm({ message, onConfirm })
  }, [])

  // ★ M7（任务 5）：打开设置页时拉取运行态；IPC 失败 → 保守默认（全 false / 不支持），不崩。
  // ★ M7 终审（B-P2-3）：失败重试一次；两次都失败置未知态（unavailable 标记）。
  useEffect(() => {
    if (!showSettings) return
    let cancelled = false
    fetchRuntimeStatus(() => window.electronAPI.getRuntimeStatus())
      .then((s) => { if (!cancelled) setRuntimeStatus(s) })
    return () => { cancelled = true }
  }, [showSettings, runtimeStatusRefresh])

  // 检测当前内容是否包含 Markdown 语法（用于决定是否显示模式切换按钮）
  // 笔记已标记为 md 格式 或 内容检测到 MD 语法时，都应显示按钮
  const hasMarkdownSyntax = useMemo(() => detectMarkdownSyntax(text), [text])

  // === 调试系统 ===
  const [debugMode, setDebugMode] = useState(false)
  const [debugLogs, setDebugLogs] = useState<string[]>([])
  const debugLogsRef = useRef<string[]>([])
  const debugLog = useCallback((msg: string) => {
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    const entry = `[${ts}] ${msg}`
    // 仅在 debugMode 开启时写入文件和更新 UI，避免每次按键都触发文件 I/O
    if (!debugMode) return
    try {
      window.electronAPI.writeDebugLog(msg)
    } catch {}
    debugLogsRef.current = [...debugLogsRef.current, entry]
    if (debugLogsRef.current.length > 200) {
      debugLogsRef.current = debugLogsRef.current.slice(-200)
    }
    setDebugLogs([...debugLogsRef.current])
  }, [debugMode])

  useEffect(() => {
    searchKeywordRef.current = searchKeyword
  }, [searchKeyword])

  // 组件卸载时清理所有待处理的定时器，防止内存泄漏
  useEffect(() => {
    return () => {
      pendingTimeoutsRef.current.forEach(id => clearTimeout(id))
      pendingTimeoutsRef.current.clear()
      pendingRafsRef.current.forEach(id => cancelAnimationFrame(id))
      pendingRafsRef.current.clear()
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current)
        searchTimerRef.current = null
      }
    }
  }, [])

  // 有效模式：跟随系统时按系统亮暗偏好解析
  const effectiveMode: 'light' | 'dark' =
    themeMode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : themeMode
  // 有效配色方案：日间/夜间各一个，按当前有效模式取用（Telegram 日夜双配色模型）
  const effectiveScheme: string = effectiveMode === 'light' ? dayScheme : nightScheme
  // ★ M4-c：mermaid 主题 —— 配色方案 id → 'dark' | 'default'（core/theme/schemes.ts
  //   mermaidThemeFor 单一来源；亮色方案 purewhite/solarizedLight → 'default'，其余
  //   深色 → 'dark'）。经 EditorArea → CodeMirrorEditor → kernel.setBlockTheme 注入，
  //   mermaid 渲染器随主题切换重渲染。
  const mermaidTheme = useMemo(
    () => mermaidThemeFor(effectiveScheme as ColorSchemeId),
    [effectiveScheme],
  )

  // 跟随系统模式：监听系统亮暗偏好变化
  useEffect(() => {
    if (themeMode !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [themeMode])

  // 应用主题：root className = 模式（light）+ 配色方案（scheme-*）
  useEffect(() => {
    document.documentElement.className = [
      effectiveMode === 'light' ? 'light' : '',
      effectiveScheme !== 'default' ? `scheme-${effectiveScheme}` : '',
    ]
      .filter(Boolean)
      .join(' ')
    localStorage.setItem('themeMode', themeMode)
    localStorage.setItem('dayScheme', dayScheme)
    localStorage.setItem('nightScheme', nightScheme)
  }, [effectiveMode, effectiveScheme, themeMode, dayScheme, nightScheme])

  // 动态应用字体：根据 fontSplit 开关选择统一字体或分离字体
  // v1.2.0 #5：使用 normalizeFontName 去除字体名首尾引号，避免 CSS 双重引号解析失败
  useEffect(() => {
    const root = document.documentElement
    const styleId = 'oncepad-font-face'
    let style = document.getElementById(styleId) as HTMLStyleElement | null

    // 规范化字体名：去除 font-list 返回的首尾引号
    const enFont = normalizeFontName(fontEn)
    const cnFont = normalizeFontName(fontCn)

    if (fontSplit) {
      if (!style) {
        style = document.createElement('style')
        style.id = styleId
        document.head.appendChild(style)
      }
      style.textContent = `
        @font-face {
          font-family: 'OncePadEditor';
          src: local('${enFont}');
          unicode-range: U+0000-007F, U+00A0-00FF, U+2000-206F, U+2E00-2E7F, U+1E00-1EFF;
        }
        @font-face {
          font-family: 'OncePadEditor';
          src: local('${cnFont}');
          unicode-range: U+3000-303F, U+4E00-9FFF, U+FF00-FFEF, U+3400-4DBF, U+20000-2A6DF, U+2A700-2B73F, U+2B740-2B81F, U+2B820-2CEAF, U+3040-309F, U+30A0-30FF, U+AC00-D7AF;
        }
      `
      root.style.setProperty('--editor-font', "'OncePadEditor', monospace")
    } else {
      if (style) {
        style.textContent = ''
      }
      root.style.setProperty('--editor-font', `'${cnFont}', sans-serif`)
    }

    root.style.setProperty('--editor-font-size', `${fontSize}px`)

    // v2 (port of upstream v1.3.2): the preview (reading mode) follows the
    // user-configured CJK font via --preview-font, falling back to the system
    // UI stack; previously .md-preview hardcoded the system stack and ignored
    // the user setting (upstream "preview mode ignored custom fonts" fix).
    root.style.setProperty(
      '--preview-font',
      `'${cnFont}', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`
    )
  }, [fontEn, fontCn, fontSize, fontSplit])

  // 动态应用编辑器行高和内边距（通过 CSS 变量传递给 .editor 和 .editor-gutter）
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--editor-line-height', String(editorLineHeight))
    root.style.setProperty('--editor-padding-y', `${editorPadding}px`)
  }, [editorLineHeight, editorPadding])

  // 全局 UI 缩放：仅在 main-area 上生效，标题栏不受影响（防止 zoom 干扰 CSS Grid 行高计算）
  // 根因：document.documentElement.style.zoom 会缩放整个文档，导致 Grid 的 minmax(0,1fr) 行计算异常
  //       当 textarea 加载大量内容时，标题栏行（44px）被推出视口
  // 修复：zoom 仅作用于 main-area，标题栏始终保持原始 44px 高度
  const [mainAreaZoom, setMainAreaZoom] = useState('100%')
  useEffect(() => {
    setMainAreaZoom(`${uiScale}%`)
  }, [uiScale])

  // ★ M5 L0：拉取语法包运行态单源（syntax.state()）。写操作（设置面板 upsert/update/
  // remove/reset/import）成功后亦调它重拉；revision 单调递增供预览协调器识别版本。
  // loaded 表示已完成一次拉取（失败也置 true：packages 空 + storeError，面板显示横幅）。
  const refreshSyntaxRuntime = useCallback(async () => {
    const api = window.electronAPI?.syntax
    if (!api) return
    try {
      const result = await api.state()
      syntaxRevRef.current += 1
      const revision = syntaxRevRef.current
      if (result.ok) {
        setSyntaxRuntime({ loaded: true, revision, packages: result.state.packages, storeError: result.storeError })
      } else {
        setSyntaxRuntime({ loaded: true, revision, packages: [], storeError: result.code })
      }
    } catch {
      syntaxRevRef.current += 1
      setSyntaxRuntime({ loaded: true, revision: syntaxRevRef.current, packages: [], storeError: 'E_SYNTAX_IO' })
    }
  }, [])

  // 初始化：加载语法包运行态（单源；预览只读本单源，不直接读盘）
  useEffect(() => {
    void refreshSyntaxRuntime()
  }, [refreshSyntaxRuntime])

  // ★ M5 P1-1：刷新熔断/重检快照（模块 analyzer 只读查询）。动态 import 协调器
  //（与预览渲染同一懒 chunk，模块缓存命中后零成本）；懒加载失败保持当前状态。
  // 时钟换为模块 syntaxNow（与 analyzer lastAttemptAt 同引用基准，供面板冷却倒计时）。
  const refreshSyntaxFuseState = useCallback(async () => {
    try {
      const mod = await import('./core/syntax/preview-coordinator')
      setSyntaxClock(() => mod.syntaxNow)
      const nextFused = mod.listFusedRules()
      const nextRetry = mod.listRetryRules()
      setSyntaxFused((prev) => (sameStringRecord(prev, nextFused) ? prev : nextFused))
      setSyntaxRecheckInfo((prev) => (sameRetryRecord(prev, nextRetry) ? prev : nextRetry))
    } catch {
      // 懒 chunk 加载失败（极端）：保持当前快照，不崩溃设置面板
    }
  }, [])

  // ★ M5 P1-1：用户点「重新检测」（设置面板按钮）。analyzer 冷却/次数检查受理后：
  // ① 立即刷新 retry 快照（按钮冷却/上限禁用态实时）；② nonce 递增触发当前文档
  // 重新分析（规则已移出 fusedSession；若再超时重新熔断，渲染后刷新会捕获）。
  const handleSyntaxRecheck = useCallback((ruleKey: string) => {
    void (async () => {
      let accepted = false
      try {
        const mod = await import('./core/syntax/preview-coordinator')
        accepted = mod.recheckRule(ruleKey)
      } catch {
        // 懒 chunk 加载失败：不重检，保持当前状态
        accepted = false
      }
      // P2-3b：受理才递增 nonce（被拒：冷却 / 次数上限 / analyzer 未创建时不重跑分析）；
      // 快照始终刷新（按钮冷却 / 上限禁用态实时）
      const plan = planSyntaxRecheck(accepted)
      await refreshSyntaxFuseState()
      if (plan.reanalyze) setSyntaxNonce((n) => n + 1)
    })()
  }, [refreshSyntaxFuseState])

  // 初始化：加载工作区、标签、配置（不再加载旧 history）
  useEffect(() => {
    window.electronAPI.getWorkspaces().then(setWorkspaces)
    window.electronAPI.getTags().then(setTags)
    window.electronAPI.settings.get().then((config) => {
      setToggleShortcut(config.shortcut)
      setToggleShortcutInput(config.shortcut)
      setNewShortcut(config.newShortcut)
      setNewShortcutInput(config.newShortcut)
      setCopyShortcut(config.copyShortcut)
      setCopyShortcutInput(config.copyShortcut)
      // v1.3.0 需求 3：历史文件面板快捷键（默认 Control+Shift+O）
      // Ported from upstream v1.3.2 fix: use ?? so an explicit '' (user cleared =
      // disabled) is preserved; || would fall it back to the default shortcut.
      const rfShortcut = config.recentFilesShortcut ?? 'Control+Shift+O'
      setRecentFilesShortcut(rfShortcut)
      setRecentFilesShortcutInput(rfShortcut)
      setAlwaysOnTop(config.alwaysOnTop)
      setCloseLastWindowBehavior(config.closeLastWindowBehavior || 'hide')
      setDraftTtlDays(config.draftTtlDays || 3)
      setAutoLaunch(config.autoLaunch === true)
      setAutoLaunchHidden(config.autoLaunchHidden === true)
      setShowSystemWindow(config.showSystemWindow === true)
      // v1.4.4：窗口重建机制下配置值与窗口真实状态必然一致，WCO 判定以配置为准
      setWcoVisible(config.showSystemWindow === true)
      setBlurToHide(config.blurToHide === true)
      // Ported from upstream v1.3.2: copy-on-hide (default on, only explicit false disables)
      setCopyOnHide(config.copyOnHide !== false)
      // ★ M2-c：自动加载重内容（默认开，仅显式 false 关）
      setAutoLoadHeavy(config.autoLoadHeavy !== false)
      setShowLineNumbers(config.showLineNumbers === true)
      setLineNumberMode(config.lineNumberMode === 'visual' ? 'visual' : 'logical')
      // ★ M1 ④：Typora 式空行（默认关，D11）
      setTyporaBlankLine(config.typoraBlankLine === true)
      setEditorLineHeight(config.editorLineHeight ?? 1.7)
      setEditorPadding(config.editorPadding ?? 24)
      setShowMinimap(config.showMinimap === true)
      // v1.1.0：序号补全开关（默认关闭，用户在设置中手动开启）
      setEnableSequenceSuggestion(config.enableSequenceSuggestion === true)
      // v1.1.0：序号补全接受方式（方案 B：仅 Tab/Enter）
      setSeqAcceptOnTab(config.seqAcceptOnTab !== false)
      setSeqAcceptOnEnter(config.seqAcceptOnEnter !== false)
      // v1.2.0 P0-A：链接点击行为（默认 direct 直接打开）
      setLinkClickBehavior(config.linkClickBehavior === 'ask' ? 'ask' : 'direct')
      // v1.2.0 P0-B：加载可选文件关联分组（从主进程读取注册表当前状态）
      window.electronAPI.getFileAssociationGroups().then(setFileAssociationGroups)
      // 导航栏按钮配置（兼容旧配置，缺失字段默认 true）
      setNavbarButtons({
        pin: config.navbarButtons?.pin !== false,
        color: config.navbarButtons?.color !== false,
        newBtn: config.navbarButtons?.newBtn !== false,
        copy: config.navbarButtons?.copy !== false,
        notes: config.navbarButtons?.notes !== false,
        settings: config.navbarButtons?.settings !== false,
        // v1.3.0 需求 3：最近打开文件按钮（默认显示）
        recentFiles: config.navbarButtons?.recentFiles !== false,
        // v1.3.0 后续 3：复制文件路径按钮（默认隐藏）
        copyPath: config.navbarButtons?.copyPath === true,
      })
      // v1.1.0：加载调试面板显示配置
      setShowDebugTab(config.showDebugTab === true)
      setDefaultWorkspaceId(config.defaultWorkspaceId || '')
      setIndentType(config.indentType)
      setIndentSize(config.indentSize)
      setFontEn(config.fontEn)
      setFontCn(config.fontCn)
      setFontSize(config.fontSize)
      setFontSplit(config.fontSplit)
      setUiScale(config.uiScale)
      setUiScalePreview(config.uiScale)
      setLanguage(config.language)
      // ★ M0a 审查 P1-1：先确保语言包就位再切语言，否则会闪一次原始 i18n key
      void applyLanguage(config.language)
      // ★ M2 竞态修复（方案 §四 #1）：配置已加载并应用 → 打开自动加载门。
      //   若 autoLoadHeavy=true，hook 的 autoLoad 随之 false→true，其补加载 effect
      //   接手加载门控期间已规划（planned）的特征。
      setConfigLoaded(true)
    })
    window.electronAPI.getSystemFonts().then(setSystemFonts)
  }, [])

  // === Task 12: 文件模式启动检测 ===
  // 检测 URL query parameter ?file=xxx，如果有则通过 IPC 加载文件内容
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const filePath = params.get('file')
    if (filePath) {
      // v1.1.0：文件模式 — 加载文本文件内容到编辑区（支持任意纯文本格式）
      window.electronAPI.openFile(filePath).then((result) => {
        if (result) {
          // ★ M0b：主进程已做行尾 LF 规范化，直接 setText；记录 FileMeta 供保存还原（§9.3）
          setText(result.text ?? result.content)
          setFileMeta(result.meta ?? null)
          // v1.1.0：根据文件后缀名判断格式（md/markdown 为 MD 格式，其他为纯文本）
          const ext = result.fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] || ''
          const isMd = ext === 'md' || ext === 'markdown'
          setEditorFormat(isMd ? 'md' : 'plain')
          // v1.1.0：MD 文件默认浏览模式（用户打开 MD 首要意图是浏览），其他格式默认编辑模式
          setEditorMode(isMd ? 'preview' : 'code')
          setFileInfo({ filePath: result.filePath, fileName: result.fileName })
          // v1.1.0：记录已保存内容（启动时加载的文件视为已保存状态）
          setLastSavedText(result.content)
          window.electronAPI.setWindowFile(result.filePath)
          // v1.3.0 需求 3：记入最近打开文件记录
          window.electronAPI.addRecentFile(result.filePath, result.content).catch(() => {})
        }
      })
    }
  }, [])

  useEffect(() => {
    window.electronAPI.syncText(text)
    // 调试：监控布局状态 + 检查标题栏是否被覆盖（始终记录到文件）
    const titlebar = document.querySelector('.titlebar') as HTMLElement
    if (titlebar) {
      const rect = titlebar.getBoundingClientRect()
      const centerX = rect.left + rect.width / 2
      const centerY = rect.top + rect.height / 2
      const elementsAtPoint = document.elementsFromPoint(centerX, centerY)
      const topElement = elementsAtPoint.length > 0 ? elementsAtPoint[0] : null
      const topElementInfo = topElement
        ? `${topElement.tagName}${topElement.className ? '.' + topElement.className.toString().split(' ').join('.') : ''}`
        : 'null'
      const isCovered = topElement !== titlebar && !titlebar.contains(topElement)
      debugLog(`text.length=${text.length} titlebar.h=${titlebar.offsetHeight} top=${rect.top} visible=${rect.top >= 0 && rect.top < window.innerHeight} topElement=${topElementInfo} covered=${isCovered} elemCount=${elementsAtPoint.length}`)
    }
  }, [text])

  // 调试：定期检查标题栏状态（每3秒）
  // v1.1.2 修复 Bug M-4：用 debugMode 包裹，生产环境不运行（避免每3秒 DOM 测量 + IPC 写入）
  useEffect(() => {
    if (!debugMode) return
    const interval = setInterval(() => {
      const titlebar = document.querySelector('.titlebar') as HTMLElement
      if (!titlebar) {
        debugLog(`PERIODIC: titlebar element not found in DOM!`)
        return
      }
      const rect = titlebar.getBoundingClientRect()
      const centerX = rect.left + rect.width / 2
      const centerY = rect.top + rect.height / 2
      const elementsAtPoint = document.elementsFromPoint(centerX, centerY)
      const topElement = elementsAtPoint.length > 0 ? elementsAtPoint[0] : null
      const topElementInfo = topElement
        ? `${topElement.tagName}${topElement.className ? '.' + topElement.className.toString().split(' ').join('.') : ''}`
        : 'null'
      const isCovered = topElement !== titlebar && !titlebar.contains(topElement)
      const computedStyle = window.getComputedStyle(titlebar)
      debugLog(`PERIODIC: editorMode=${editorMode} titlebar.h=${titlebar.offsetHeight} top=${rect.top} display=${computedStyle.display} visibility=${computedStyle.visibility} opacity=${computedStyle.opacity} zIndex=${computedStyle.zIndex} bgColor=${computedStyle.backgroundColor} topElement=${topElementInfo} covered=${isCovered}`)
    }, 3000)
    return () => clearInterval(interval)
  }, [editorMode, debugMode])

  // === 跟踪光标行号（用于模式切换时定位） ===
  const updateCursorLine = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    cursorLineRef.current = editor.getCursorLine()
    // v1.3.2 P7 修复：用户手动移动光标后重置 navAnchor，
    //   下次 navigateMatch 基于新的 caret 计算（VS Code 风格）
    searchReplaceRef.current?.resetNavAnchor?.()
  }, [])

  useEffect(() => {
    if (!showNotes && !showSettings) {
      editorRef.current?.focus()
    }
  }, [showNotes, showSettings])

  // === 重新加载笔记列表 ===
  // keywordOverride 用于搜索时传入最新关键词（绕过 state 异步更新）
  const reloadNotes = useCallback(async (keywordOverride?: string) => {
    const kw = keywordOverride !== undefined ? keywordOverride : searchKeywordRef.current
    if (kw.trim()) {
      // 搜索模式：调用全文搜索，再按当前标签页+标签筛选过滤
      let results = await window.electronAPI.searchNotes(kw.trim())
      results = results.filter(n => n.type === noteFilter)
      if (filterTagId) {
        results = results.filter(n => n.tags.includes(filterTagId))
      }
      setNotes(sortNotes(results, sortBy))
      return
    }
    // 普通模式：按工作区 + 类型 + 标签查询
    const query: NoteQuery = {
      type: noteFilter,
      workspaceId: selectedWorkspaceId || undefined,
      tagId: filterTagId || undefined,
    }
    const list = await window.electronAPI.getNotes(query)
    setNotes(sortNotes(list, sortBy))
  }, [noteFilter, selectedWorkspaceId, sortBy, filterTagId])

  // 当面板可见或筛选/排序/工作区/标签筛选变化时重新加载笔记
  useEffect(() => {
    if (showNotes) reloadNotes()
  }, [showNotes, noteFilter, sortBy, selectedWorkspaceId, filterTagId, reloadNotes])

  // === 确保存在当前笔记（工具栏操作前置：无当前笔记时先把草稿文本落盘） ===
  const ensureCurrentNote = useCallback(async (): Promise<Note | null> => {
    if (currentNote) return currentNote
    if (!text.trim()) return null
    const now = new Date()
    // 新建笔记工作区分配：优先当前选中工作区，若为"全部"则使用默认工作区
    const noteWorkspace = selectedWorkspaceId || defaultWorkspaceId
    const newNote: Note = {
      id: crypto.randomUUID(),
      title: text.trim().split('\n')[0].slice(0, 100),
      content: text,
      type: 'draft',
      tags: [],
      color: 'default',
      workspace: noteWorkspace,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + getDraftTtlMs(draftTtlDays)).toISOString(),
      format: editorFormat,
    }
    await window.electronAPI.saveNote(newNote)
    setCurrentNote(newNote)
    setCurrentNoteId(newNote.id)
    await reloadNotes()
    return newNote
  }, [currentNote, text, selectedWorkspaceId, defaultWorkspaceId, editorFormat, reloadNotes])

  // === 保存当前笔记（更新或新建） ===
  const saveCurrentNote = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed) return
    const now = new Date()
    if (currentNote) {
      // 内容未变化则跳过，避免无谓写入与时间戳抖动
      const newTitle = trimmed.split('\n')[0].slice(0, 100)
      if (text === currentNote.content && newTitle === currentNote.title) return
      const updated: Note = {
        ...currentNote,
        title: newTitle,
        content: text,
        updatedAt: now.toISOString(),
      }
      await window.electronAPI.saveNote(updated)
      setCurrentNote(updated)
    } else {
      // 新建草稿：工作区分配同 ensureCurrentNote
      const noteWorkspace = selectedWorkspaceId || defaultWorkspaceId
      const newNote: Note = {
        id: crypto.randomUUID(),
        title: trimmed.split('\n')[0].slice(0, 100),
        content: text,
        type: 'draft',
        tags: [],
        color: 'default',
        workspace: noteWorkspace,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + getDraftTtlMs(draftTtlDays)).toISOString(),
        format: editorFormat,
      }
      await window.electronAPI.saveNote(newNote)
      setCurrentNote(newNote)
      setCurrentNoteId(newNote.id)
    }
    await reloadNotes()
  }, [text, currentNote, selectedWorkspaceId, defaultWorkspaceId, editorFormat, reloadNotes])

  // === 自动保存（定时防抖 + beforeunload 强制保存）===
  useAutoSave({
    text,
    fileInfo,
    currentNote,
    selectedWorkspaceId,
    editorFormat,
    draftTtlDays,
    saveCurrentNote,
  })

  // v1.1.0：文件是否已修改（dirty 状态检测）
  // ★ M2-e：dirty 真相源 = 内核 kernel.dirty()（EditorHandle.dirty() 透出，当前文本
  //   !== 保存基线）。保存基线由各保存点 markSaved() 刷新、打开/切换文档由 kernel.open
  //   重置。编辑器未挂载（首帧 editorRef.current=null）时回退 text!==lastSavedText，
  //   挂载前语义不变；setLastSavedText 保留用于触发重渲染。
  const isFileDirty = fileInfo && (editorRef.current?.dirty() ?? (text !== lastSavedText))

  // v1.1.3 修复 Bug M-2：state ref 镜像，让 checkUnsavedAndExecute 读取最新 state 而非闭包捕获值
  // 根因：checkUnsavedAndExecute 依赖 [fileInfo, isFileDirty, currentNote, text, saveCurrentNote]，
  //   每次 state 变化都会重建，导致依赖它的 loadFileFromExternal/handleCloseWithCheck 也重建，
  //   进而触发 useEffect 重新注册 IPC 监听器。即使已修复监听器移除，频繁重建仍浪费性能。
  //   改用 ref 后 checkUnsavedAndExecute 依赖稳定（空数组），监听器只注册一次。
  // v1.1.3 第二次重新发布：将此块从第 1377 行移到 useAutoSave 之后，解决 handleSelectNote/togglePin
  //   前向引用 checkUnsavedAndExecute 导致的 TS2448 编译错误
  const fileInfoRef = useRef(fileInfo)
  const isFileDirtyRef = useRef(isFileDirty)
  const currentNoteRef = useRef(currentNote)
  const textRef = useRef(text)
  const saveCurrentNoteRef = useRef(saveCurrentNote)
  useEffect(() => {
    fileInfoRef.current = fileInfo
    isFileDirtyRef.current = isFileDirty
    currentNoteRef.current = currentNote
    textRef.current = text
    saveCurrentNoteRef.current = saveCurrentNote
  })

  // v1.1.3 修复 Bug 2：检查未保存修改并执行动作
  // 设计原则：笔记模式（草稿/收藏）永远实时保存，不弹窗、不丢弃
  // - 文件模式（fileInfo 存在）且有修改：弹窗询问是否保存文件
  // - 笔记模式（fileInfo 为空）且有内容（currentNote 存在且内容变化，或 currentNote 为 null 但有内容）：自动保存笔记后执行 action（不弹窗）
  // - 无修改：直接执行 action
  // v1.1.3 修复 Bug M-2：改用 ref 读取最新 state，依赖数组稳定为空，避免闭包捕获过期 state
  // v1.1.3 第二次重新发布：笔记模式分支优化，处理 currentNote 为 null 但 text 有内容的情况（刚输入未自动保存的草稿）
  const checkUnsavedAndExecute = useCallback((action: () => void) => {
    const fi = fileInfoRef.current
    const dirty = isFileDirtyRef.current
    const cn = currentNoteRef.current
    const tx = textRef.current
    if (fi && dirty) {
      // 文件模式且有修改：弹窗询问是否保存文件
      pendingActionRef.current = action
      setShowUnsavedDialog(true)
    } else if (!fi && tx && tx.trim() && (cn ? tx !== cn.content : true)) {
      // 笔记模式且有内容（currentNote 存在且内容变化，或 currentNote 为 null 但有内容）：自动保存笔记（不弹窗，不丢弃）
      saveCurrentNoteRef.current().then(() => action())
    } else {
      action()
    }
  }, [])

  const handleNew = useCallback(async () => {
    // v1.1.3 修复：文件模式下不新建草稿（避免把文件内容误存为笔记）
    // 只有笔记模式下才调用 saveCurrentNote 保存当前笔记
    if (!fileInfo) {
      await saveCurrentNote()
    }
    setText('')
    setCurrentNote(null)
    setCurrentNoteId(null)
    setEditorFormat('plain')
    setEditorMode('code')
    setFileInfo(null) // 清除文件模式
    setFileMeta(null) // ★ M0b：清除保真元数据
    // ★ M1 对抗审查 P1 修复：新建 = 新文档，换一个新鲜的草稿会话 id。
    //   否则「当前也是未保存草稿」时 documentId 不变（draft:N → draft:N），组件不会
    //   重建 state，上一篇草稿的撤销栈会残留（Ctrl+Z 能把它撤回来）。
    setDraftDocumentId(createDraftDocumentId())
    editorRef.current?.focus()
  }, [saveCurrentNote, fileInfo])

  const handleCopy = useCallback(async () => {
    if (!text.trim()) return
    await window.electronAPI.copyToClipboard(text)
    setCopyFeedback(true)
    // 编辑区内 toast 反馈
    setToastMessage(t('editor.copied'))
    safeTimeout(() => {
      setCopyFeedback(false)
      setToastMessage(null)
    }, 1500)
  }, [text, t])

  // === 选中笔记：加载完整内容到编辑区 ===
  // v1.1.3 第二次重新发布：用 checkUnsavedAndExecute 包装，文件模式下有未保存修改时弹窗询问
  //   根因：原代码文件模式下直接加载笔记内容，不弹窗询问，导致文件未保存的修改丢失
  //   修复：文件模式且有修改时弹窗；笔记模式自动保存当前笔记后加载新笔记（不丢弃）
  const handleSelectNote = useCallback(async (id: string) => {
    checkUnsavedAndExecute(async () => {
      const note = await window.electronAPI.getNote(id)
      if (note) {
        setText(note.content)
        setCurrentNote(note)
        setCurrentNoteId(note.id)
        setEditorFormat(note.format)
        setEditorMode('code')
        setFileInfo(null) // 清除文件模式
        setFileMeta(null) // ★ M0b：清除保真元数据（笔记模式无文件元数据）
        // 加载后从顶部开始浏览，而非跳到末尾
        // focus() 默认将光标置于文本末尾导致滚动到底部，需显式重置光标和滚动位置
        safeTimeout(() => {
          const editor = editorRef.current
          if (editor) {
            editor.setSelection(0, 0)
            editor.setScrollTop(0)
            editor.focus()
          }
        }, 0)
      }
    })
  }, [checkUnsavedAndExecute])

  // === 删除笔记 ===
  const handleDeleteNote = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    // ★ M7（A-P2-8）：删除确认改页内确认（移入回收站，可恢复）；取消零写入
    requestInlineConfirm(t('notes.deleteConfirm'), () => {
      void (async () => {
        await window.electronAPI.deleteNote(id)
        // 若删除的是当前笔记，清空编辑器
        if (currentNoteId === id) {
          setText('')
          setCurrentNote(null)
          setCurrentNoteId(null)
        }
        await reloadNotes()
      })()
    })
  }, [currentNoteId, reloadNotes, t])

  // === 回收站相关处理函数（回收站机制新增） ===

  // 加载回收站笔记列表
  const reloadTrashNotes = useCallback(async () => {
    const trash = await window.electronAPI.getTrashNotes()
    setTrashNotes(trash)
  }, [])

  // 从回收站恢复笔记
  const handleRestoreNote = useCallback(async (id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    await window.electronAPI.restoreNote(id)
    await reloadTrashNotes()
    await reloadNotes()
  }, [reloadTrashNotes, reloadNotes])

  // 永久删除回收站中的笔记
  const handlePermanentDelete = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    // ★ M7（A-P2-8）：永久删除确认改页内确认（不可恢复，取消零写入）
    requestInlineConfirm(t('trash.deleteConfirm'), () => {
      void (async () => {
        await window.electronAPI.permanentlyDeleteNote(id)
        await reloadTrashNotes()
      })()
    })
  }, [reloadTrashNotes, t])

  // 清空回收站
  const handleEmptyTrash = useCallback(() => {
    // ★ M7（A-P2-8）：清空回收站确认改页内确认（取消零写入）
    requestInlineConfirm(t('trash.emptyConfirm'), () => {
      void (async () => {
        await window.electronAPI.emptyTrash()
        await reloadTrashNotes()
      })()
    })
  }, [reloadTrashNotes, t])

  // 清空所有草稿：批量移入回收站
  const handleClearAllDrafts = useCallback(() => {
    // ★ M7（A-P2-8）：清空草稿确认改页内确认（批量移入回收站，取消零写入）
    requestInlineConfirm(t('notes.clearAllDraftsConfirm'), () => {
      void (async () => {
        // 获取当前所有草稿（notes 已经过滤为草稿列表）
        for (const entry of notes) {
          await window.electronAPI.deleteNote(entry.id)
        }
        // 若当前笔记是草稿之一，清空编辑器
        if (currentNoteId && notes.some(n => n.id === currentNoteId)) {
          setText('')
          setCurrentNote(null)
          setCurrentNoteId(null)
        }
        await reloadNotes()
      })()
    })
  }, [notes, currentNoteId, reloadNotes])

  // 切换到回收站视图时加载回收站数据
  useEffect(() => {
    if (showNotes && showTrashView) {
      reloadTrashNotes()
    }
  }, [showNotes, showTrashView, reloadTrashNotes])

  // 点击垃圾桶图标：切换回收站视图
  const handleToggleTrash = useCallback(() => {
    setShowTrashView(prev => !prev)
  }, [])

  // === 收藏 / 取消收藏（编辑器工具栏按钮） ===
  // v1.1.3 第二次重新发布：用 checkUnsavedAndExecute 包装，文件模式下有未保存修改时弹窗询问
  //   根因：原代码文件模式下直接调用 ensureCurrentNote，不弹窗询问，导致文件未保存的修改被意外存为草稿/收藏
  //   修复：文件模式且有修改时弹窗询问；笔记模式自动保存当前笔记后执行收藏（不丢弃）
  const togglePin = useCallback(async () => {
    checkUnsavedAndExecute(async () => {
      const note = await ensureCurrentNote()
      if (!note) return
      if (note.type === 'draft') {
        // 草稿转收藏：调用 pinNote，后端清除 expiresAt
        const pinned = await window.electronAPI.pinNote(note.id)
        if (pinned) {
          setCurrentNote(pinned)
        }
      } else {
        // 收藏转草稿：重新设置过期时间为 now + 3 天，清除置顶状态
        const now = new Date()
        const updated: Note = {
          ...note,
          type: 'draft',
          expiresAt: new Date(now.getTime() + getDraftTtlMs(draftTtlDays)).toISOString(),
          updatedAt: now.toISOString(),
          pinned: undefined,
        }
        await window.electronAPI.saveNote(updated)
        setCurrentNote(updated)
      }
      await reloadNotes()
    })
  }, [checkUnsavedAndExecute, ensureCurrentNote, reloadNotes])

  // === 修改颜色标记 ===
  const changeColor = useCallback(async (color: NoteColor) => {
    const note = await ensureCurrentNote()
    if (!note) return
    const now = new Date().toISOString()
    const updated: Note = { ...note, color, updatedAt: now }
    await window.electronAPI.saveNote(updated)
    setCurrentNote(updated)
    setShowColorPicker(false)
    await reloadNotes()
  }, [ensureCurrentNote, reloadNotes])

  // === 添加标签（自动补全 + 回车创建） ===
  const addTag = useCallback(async (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const note = await ensureCurrentNote()
    if (!note) return
    // 标签是全局的：按名称查找已有标签（不区分工作区）
    let tag = tags.find(tg => tg.name.toLowerCase() === trimmed.toLowerCase())
    if (!tag) {
      // 创建新标签（全局生效）
      const updatedTags = await window.electronAPI.createTag(trimmed, DEFAULT_TAG_COLOR)
      setTags(updatedTags)
      tag = updatedTags.find(tg => tg.name.toLowerCase() === trimmed.toLowerCase())
    }
    if (!tag) return
    if (note.tags.includes(tag.id)) {
      setTagInput('')
      setShowTagSuggest(false)
      return
    }
    const now = new Date().toISOString()
    const updated: Note = { ...note, tags: [...note.tags, tag.id], updatedAt: now }
    await window.electronAPI.saveNote(updated)
    setCurrentNote(updated)
    setTagInput('')
    setShowTagSuggest(false)
    await reloadNotes()
    // 重新加载标签以刷新 usageCount（后端动态统计）
    const refreshedTags = await window.electronAPI.getTags()
    setTags(refreshedTags)
  }, [ensureCurrentNote, tags, reloadNotes])

  // === 移除标签 ===
  const removeTag = useCallback(async (tagId: string) => {
    if (!currentNote) return
    const now = new Date().toISOString()
    const updated: Note = { ...currentNote, tags: currentNote.tags.filter(tg => tg !== tagId), updatedAt: now }
    await window.electronAPI.saveNote(updated)
    setCurrentNote(updated)
    await reloadNotes()
    // 重新加载标签以刷新 usageCount（后端动态统计）
    const refreshedTags = await window.electronAPI.getTags()
    setTags(refreshedTags)
  }, [currentNote, reloadNotes])

  // === 搜索输入（防抖 250ms） ===
  const handleSearchChange = useCallback((value: string) => {
    setSearchKeyword(value)
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    searchTimerRef.current = setTimeout(() => reloadNotes(value), 250)
  }, [reloadNotes])

  // === 标签自动补全建议（全局，不按工作区过滤） ===
  const tagSuggestions = useMemo(() => {
    const q = tagInput.trim().toLowerCase()
    if (!q) return []
    return tags.filter(tg =>
      tg.name.toLowerCase().includes(q) &&
      !currentNote?.tags.includes(tg.id)
    ).slice(0, 5)
  }, [tagInput, tags, currentNote])

  // === 新建工作区 ===
  const handleCreateWorkspace = useCallback(async () => {
    const name = newWorkspaceName.trim()
    if (!name) return
    const icon = newWorkspaceIcon.trim() || '📁'
    const updated = await window.electronAPI.createWorkspace(name, icon)
    setWorkspaces(updated)
    setShowNewWorkspace(false)
    setNewWorkspaceName('')
    setNewWorkspaceIcon('📁')
    // 自动选中新工作区
    const created = updated.find(w => w.name === name)
    if (created) setSelectedWorkspaceId(created.id)
  }, [newWorkspaceName, newWorkspaceIcon])

  // 工作区右键菜单：记录鼠标位置和工作区信息
  const handleWorkspaceContextMenu = useCallback((e: React.MouseEvent, ws: Workspace) => {
    e.preventDefault()
    e.stopPropagation()
    setWorkspaceContextMenu({ wsId: ws.id, wsName: ws.name, x: e.clientX, y: e.clientY })
  }, [])

  // 删除工作区：后端会将该工作区下的笔记 workspace 字段置空（移到默认区）
  const handleDeleteWorkspace = useCallback((wsId: string, wsName: string) => {
    setWorkspaceContextMenu(null)
    // ★ M7（A-P2-8）：删除工作区确认改页内确认（笔记移至默认区，取消零写入）
    requestInlineConfirm(t('workspace.deleteConfirm', { name: wsName }), () => {
      void (async () => {
        const updated = await window.electronAPI.deleteWorkspace(wsId)
        setWorkspaces(updated)
        // 若删除的是当前选中工作区，切换回默认区
        if (selectedWorkspaceId === wsId) {
          setSelectedWorkspaceId('')
        }
        // 若删除的是默认工作区，重置为空
        if (defaultWorkspaceId === wsId) {
          setDefaultWorkspaceId('')
        }
        // 重新加载标签（删除工作区会将其下标签移至默认区）
        const updatedTags = await window.electronAPI.getTags()
        setTags(updatedTags)
        await reloadNotes()
      })()
    })
  }, [selectedWorkspaceId, defaultWorkspaceId, reloadNotes, t])

  // === 工作区管理：重命名 ===
  const handleRenameWorkspace = useCallback(async (id: string, name: string) => {
    const updated = await window.electronAPI.renameWorkspace(id, name)
    setWorkspaces(updated)
  }, [])

  // === 工作区管理：更换图标 ===
  const handleUpdateWorkspaceIcon = useCallback(async (id: string, icon: string) => {
    const updated = await window.electronAPI.updateWorkspaceIcon(id, icon)
    setWorkspaces(updated)
  }, [])

  // === 工作区管理：设置默认工作区 ===
  const handleSetDefaultWorkspace = useCallback(async (workspaceId: string) => {
    setDefaultWorkspaceId(workspaceId)
    await window.electronAPI.settings.set('defaultWorkspaceId', workspaceId)
  }, [])

  // === 移动笔记到工作区 ===
  const handleMoveNoteToWorkspace = useCallback(async (noteId: string, workspaceId: string) => {
    const updatedNotes = await window.electronAPI.moveNoteToWorkspace(noteId, workspaceId)
    // 重新加载笔记列表（由 reloadNotes 内部处理 query）
    await reloadNotes()
    // 若移动的是当前笔记，更新 currentNote 的 workspace 字段
    if (currentNoteId === noteId && currentNote) {
      setCurrentNote({ ...currentNote, workspace: workspaceId })
    }
  }, [reloadNotes, currentNoteId, currentNote])

  // === 标签管理：重命名 ===
  const handleRenameTag = useCallback(async (id: string, name: string) => {
    const updated = await window.electronAPI.renameTag(id, name)
    setTags(updated)
  }, [])

  // === 标签管理：更换颜色 ===
  const handleUpdateTagColor = useCallback(async (id: string, color: string) => {
    const updated = await window.electronAPI.updateTagColor(id, color)
    setTags(updated)
  }, [])

  // === 标签管理：删除标签（设置面板中） ===
  const handleDeleteTagFromSettings = useCallback((id: string, name: string) => {
    // ★ M7（A-P2-8）：删除标签确认改页内确认（取消零写入）
    requestInlineConfirm(t('tag.deleteConfirm', { name }), () => {
      void (async () => {
        const updated = await window.electronAPI.deleteTag(id)
        setTags(updated)
        await reloadNotes()
      })()
    })
  }, [reloadNotes, t])

  // 笔记列表右键菜单
  const handleNoteContextMenu = useCallback((e: React.MouseEvent, entry: NoteIndexEntry) => {
    e.preventDefault()
    e.stopPropagation()
    setNoteContextMenu({ entry, x: e.clientX, y: e.clientY })
  }, [])

  // 从右键菜单操作：根据笔记状态执行不同操作
  // 草稿 → 收藏（type: draft→pin）
  // 收藏且未置顶 → 置顶（pinned: false→true）
  // 收藏且已置顶 → 取消置顶（pinned: true→false）
  const handleTogglePinFromMenu = useCallback(async (entry: NoteIndexEntry) => {
    setNoteContextMenu(null)
    if (entry.type === 'draft') {
      // 草稿 → 收藏
      await window.electronAPI.pinNote(entry.id)
    } else if (entry.pinned === true) {
      // 收藏且已置顶 → 取消置顶（不影响收藏状态）
      await window.electronAPI.setNotePinned(entry.id, false)
    } else {
      // 收藏且未置顶 → 置顶
      await window.electronAPI.setNotePinned(entry.id, true)
    }
    await reloadNotes()
  }, [reloadNotes])

  // 从右键菜单删除笔记
  const handleDeleteNoteFromMenu = useCallback((entry: NoteIndexEntry) => {
    setNoteContextMenu(null)
    // ★ M7（A-P2-8）：删除确认改页内确认（移入回收站，取消零写入）
    requestInlineConfirm(t('notes.deleteConfirm'), () => {
      void (async () => {
        await window.electronAPI.deleteNote(entry.id)
        if (currentNoteId === entry.id) {
          setText('')
          setCurrentNote(null)
          setCurrentNoteId(null)
        }
        await reloadNotes()
      })()
    })
  }, [currentNoteId, reloadNotes, t])

  // 笔记列表键盘导航：上下箭头切换选中项，Enter 打开笔记
  const handleNoteListKeyDown = useCallback((e: React.KeyboardEvent, index: number) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const nextIndex = Math.min(index + 1, notes.length - 1)
      const nextNote = notes[nextIndex]
      if (nextNote) handleSelectNote(nextNote.id)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const prevIndex = Math.max(index - 1, 0)
      const prevNote = notes[prevIndex]
      if (prevNote) handleSelectNote(prevNote.id)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const note = notes[index]
      if (note) handleSelectNote(note.id)
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      const note = notes[index]
      if (note) handleDeleteNote(note.id, e as unknown as React.MouseEvent)
    }
  }, [notes, handleSelectNote, handleDeleteNote])

  // 全局键盘导航：笔记面板打开时，拦截箭头键切换笔记（不依赖焦点在笔记项上）
  useEffect(() => {
    if (!showNotes || showTrashView || notes.length === 0) return
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // 焦点在输入框/textarea 中时不拦截
      const target = e.target as HTMLElement
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Enter' && e.key !== 'Delete') return
      // 找到当前选中笔记的索引
      const currentIndex = notes.findIndex(n => n.id === currentNoteId)
      const index = currentIndex >= 0 ? currentIndex : 0
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const nextIndex = Math.min(index + 1, notes.length - 1)
        if (nextIndex !== index) handleSelectNote(notes[nextIndex].id)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const prevIndex = Math.max(index - 1, 0)
        if (prevIndex !== index) handleSelectNote(notes[prevIndex].id)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        handleSelectNote(notes[index].id)
      } else if (e.key === 'Delete') {
        e.preventDefault()
        handleDeleteNote(notes[index].id, { stopPropagation: () => {} } as unknown as React.MouseEvent)
      }
    }
    document.addEventListener('keydown', handleGlobalKeyDown)
    return () => document.removeEventListener('keydown', handleGlobalKeyDown)
  }, [showNotes, showTrashView, notes, currentNoteId, handleSelectNote, handleDeleteNote])

  // === 标签输入键盘事件 ===
  const handleTagInputKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (tagInput.trim()) addTag(tagInput)
    } else if (e.key === 'Escape') {
      // 阻止事件冒泡，避免 Escape 同时关闭整个笔记面板
      e.stopPropagation()
      setTagInput('')
      setShowTagSuggest(false)
    }
  }, [tagInput, addTag])

  // 标签输入框失焦：延迟关闭建议列表（150ms），允许鼠标点击建议项
  const handleTagInputBlur = useCallback(() => {
    safeTimeout(() => setShowTagSuggest(false), 150)
  }, [safeTimeout])

  const handleShortcutKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (recordingTarget === null) return
    e.preventDefault()
    e.stopPropagation()

    const modifierKeys = ['Control', 'Alt', 'Shift', 'Meta']
    if (modifierKeys.includes(e.key)) return

    const parts: string[] = []
    if (e.metaKey) parts.push('Command')
    if (e.ctrlKey) parts.push('Control')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')

    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key
    parts.push(key)
    const recorded = parts.join('+')

    if (recordingTarget === 'toggle') {
      setToggleShortcutInput(recorded)
    } else if (recordingTarget === 'new') {
      setNewShortcutInput(recorded)
    } else if (recordingTarget === 'copy') {
      setCopyShortcutInput(recorded)
    }
    setRecordingTarget(null)
  }, [recordingTarget])

  const handleSaveToggleShortcut = useCallback(async () => {
    if (toggleShortcutInput.trim()) {
      // 冲突检测：检查是否与 new/copy 快捷键冲突
      const conflict = detectShortcutConflict(toggleShortcutInput, [newShortcut, copyShortcut])
      if (conflict) {
        // ★ M7（A-P2-8）：冲突改页内提示（设置面板快捷键页签顶部 role=alert；替代原生 alert）
        setShortcutConflictNotice(t('settings.shortcutConflict', { conflict: formatShortcut(conflict) }))
        safeTimeout(() => { setShortcutConflictNotice(null) }, 4000)
        return
      }
      const success = await window.electronAPI.settings.set('shortcut', toggleShortcutInput)
      if (success) {
        setToggleShortcut(toggleShortcutInput)
        setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
      }
    }
  }, [toggleShortcutInput, newShortcut, copyShortcut, t])

  const handleSaveNewShortcut = useCallback(async () => {
    // v1.1.0：允许空字符串（禁用快捷键）
    if (newShortcutInput === '' || newShortcutInput.trim()) {
      // 冲突检测：检查是否与 toggle/copy 快捷键冲突（空字符串不冲突）
      if (newShortcutInput.trim()) {
        const conflict = detectShortcutConflict(newShortcutInput, [toggleShortcut, copyShortcut])
        if (conflict) {
          // ★ M7（A-P2-8）：冲突改页内提示（设置面板快捷键页签顶部 role=alert；替代原生 alert）
        setShortcutConflictNotice(t('settings.shortcutConflict', { conflict: formatShortcut(conflict) }))
        safeTimeout(() => { setShortcutConflictNotice(null) }, 4000)
          return
        }
      }
      const success = await window.electronAPI.settings.set('localShortcut', { name: 'new', shortcut: newShortcutInput })
      if (success) {
        setNewShortcut(newShortcutInput)
        setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
      }
    }
  }, [newShortcutInput, toggleShortcut, copyShortcut, t])

  const handleSaveCopyShortcut = useCallback(async () => {
    // v1.1.0：允许空字符串（禁用快捷键）
    if (copyShortcutInput === '' || copyShortcutInput.trim()) {
      // 冲突检测：检查是否与 toggle/new 快捷键冲突（空字符串不冲突）
      if (copyShortcutInput.trim()) {
        const conflict = detectShortcutConflict(copyShortcutInput, [toggleShortcut, newShortcut])
        if (conflict) {
          // ★ M7（A-P2-8）：冲突改页内提示（设置面板快捷键页签顶部 role=alert；替代原生 alert）
        setShortcutConflictNotice(t('settings.shortcutConflict', { conflict: formatShortcut(conflict) }))
        safeTimeout(() => { setShortcutConflictNotice(null) }, 4000)
          return
        }
      }
      const success = await window.electronAPI.settings.set('localShortcut', { name: 'copy', shortcut: copyShortcutInput })
      if (success) {
        setCopyShortcut(copyShortcutInput)
        setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
      }
    }
  }, [copyShortcutInput, toggleShortcut, newShortcut, t])

  // 快捷键恢复默认
  const handleResetToggleShortcut = useCallback(async () => {
    const success = await window.electronAPI.settings.set('shortcut', DEFAULT_TOGGLE_SHORTCUT)
    if (success) {
      setToggleShortcut(DEFAULT_TOGGLE_SHORTCUT)
      setToggleShortcutInput(DEFAULT_TOGGLE_SHORTCUT)
      setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
    }
  }, [])

  const handleResetNewShortcut = useCallback(async () => {
    const success = await window.electronAPI.settings.set('localShortcut', { name: 'new', shortcut: DEFAULT_NEW_SHORTCUT })
    if (success) {
      setNewShortcut(DEFAULT_NEW_SHORTCUT)
      setNewShortcutInput(DEFAULT_NEW_SHORTCUT)
      setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
    }
  }, [])

  const handleResetCopyShortcut = useCallback(async () => {
    const success = await window.electronAPI.settings.set('localShortcut', { name: 'copy', shortcut: DEFAULT_COPY_SHORTCUT })
    if (success) {
      setCopyShortcut(DEFAULT_COPY_SHORTCUT)
      setCopyShortcutInput(DEFAULT_COPY_SHORTCUT)
      setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
    }
  }, [])

  // 快捷键清空
  const handleClearToggleShortcut = useCallback(async () => {
    // 清空输入框但不清空已保存的快捷键（需要保存才生效）
    setToggleShortcutInput('')
  }, [])

  const handleClearNewShortcut = useCallback(async () => {
    setNewShortcutInput('')
  }, [])

  const handleClearCopyShortcut = useCallback(async () => {
    setCopyShortcutInput('')
  }, [])

  // v1.3.0 需求 3：历史文件面板快捷键 handler（默认 Control+Shift+O）
  const handleSaveRecentFilesShortcut = useCallback(async () => {
    if (recentFilesShortcutInput === '' || recentFilesShortcutInput.trim()) {
      // 冲突检测（与 toggle/new/copy 三个对比）
      if (recentFilesShortcutInput.trim()) {
        const conflict = detectShortcutConflict(recentFilesShortcutInput, [toggleShortcut, newShortcut, copyShortcut])
        if (conflict) {
          // ★ M7（A-P2-8）：冲突改页内提示（设置面板快捷键页签顶部 role=alert；替代原生 alert）
        setShortcutConflictNotice(t('settings.shortcutConflict', { conflict: formatShortcut(conflict) }))
        safeTimeout(() => { setShortcutConflictNotice(null) }, 4000)
          return
        }
      }
      const success = await window.electronAPI.settings.set('localShortcut', { name: 'recentFiles', shortcut: recentFilesShortcutInput })
      if (success) {
        setRecentFilesShortcut(recentFilesShortcutInput)
        setRuntimeStatusRefresh((c) => c + 1) // B-P2-3: shortcut registration changed
      }
    }
  }, [recentFilesShortcutInput, toggleShortcut, newShortcut, copyShortcut, t])

  const handleResetRecentFilesShortcut = useCallback(async () => {
    const defaultShortcut = 'Control+Shift+O'
    const success = await window.electronAPI.settings.set('localShortcut', { name: 'recentFiles', shortcut: defaultShortcut })
    if (success) {
      setRecentFilesShortcut(defaultShortcut)
      setRecentFilesShortcutInput(defaultShortcut)
    }
  }, [])

  const handleClearRecentFilesShortcut = useCallback(async () => {
    setRecentFilesShortcutInput('')
  }, [])

  const handleAlwaysOnTopChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.checked
    const applied = await window.electronAPI.settings.set('alwaysOnTop', next)
    setAlwaysOnTop(applied)
  }, [])

  const handleCloseLastWindowBehaviorChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as 'hide' | 'confirm' | 'quit'
    await window.electronAPI.settings.set('closeLastWindowBehavior', next)
    setCloseLastWindowBehavior(next)
  }, [])

  // 草稿自动清理时长变更
  const handleDraftTtlDaysChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = Number(e.target.value)
    const success = await window.electronAPI.settings.set('draftTtlDays', next)
    if (success) {
      setDraftTtlDays(next)
    }
  }, [])

  const handleIndentTypeChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newType = e.target.value as 'space' | 'tab'
    setIndentType(newType)
    await window.electronAPI.settings.set('indent', { indentType: newType, indentSize })
  }, [indentSize])

  const handleIndentSizeChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newSize = Number(e.target.value)
    setIndentSize(newSize)
    await window.electronAPI.settings.set('indent', { indentType, indentSize: newSize })
  }, [indentType])

  // v2 (port of upstream v1.3.2): the font pickers are now FontSelect
  // (searchable); the callbacks receive the font name directly instead of a
  // select change event. Empty strings are rejected (the platform layer also
  // normalizes empty values back to the defaults).
  const handleFontEnChange = useCallback(async (font: string) => {
    if (!font) return
    setFontEn(font)
    await window.electronAPI.settings.set('fontEn', font)
  }, [])

  const handleFontCnChange = useCallback(async (font: string) => {
    if (!font) return
    setFontCn(font)
    await window.electronAPI.settings.set('fontCn', font)
  }, [])

  const handleFontSizeChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const size = Number(e.target.value)
    setFontSize(size)
    await window.electronAPI.settings.set('fontSize', size)
  }, [])

  const handleFontSplitChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.checked
    setFontSplit(next)
    await window.electronAPI.settings.set('fontSplit', next)
  }, [])

  // UI 缩放：onChange 只更新预览值（不触发缩放），onMouseUp/onTouchEnd 才真正应用
  const handleUiScaleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setUiScalePreview(Number(e.target.value))
  }, [])

  const applyUiScale = useCallback(async (scale: number) => {
    setUiScale(scale)
    await window.electronAPI.settings.set('uiScale', scale)
  }, [])

  // 开机自启开关变更（提取自 SettingsPanel JSX 内联 onChange）
  const handleAutoLaunchChange = useCallback((enabled: boolean) => {
    setAutoLaunch(enabled)
    // 关闭开机自启时同步关闭隐藏选项
    if (!enabled) setAutoLaunchHidden(false)
    window.electronAPI.settings.set('autoLaunch', { enabled, hidden: enabled ? autoLaunchHidden : false })
  }, [autoLaunchHidden])

  // 开机自启后隐藏到后台（提取自 SettingsPanel JSX 内联 onChange）
  const handleAutoLaunchHiddenChange = useCallback((hidden: boolean) => {
    setAutoLaunchHidden(hidden)
    window.electronAPI.settings.set('autoLaunch', { enabled: true, hidden })
  }, [])

  // 失焦自动隐藏开关
  const handleBlurToHideChange = useCallback((enabled: boolean) => {
    setBlurToHide(enabled)
    window.electronAPI.settings.set('blurToHide', enabled)
  }, [])

  // Copy-on-hide switch (ported from upstream v1.3.2; default on)
  const handleCopyOnHideChange = useCallback((enabled: boolean) => {
    setCopyOnHide(enabled)
    window.electronAPI.settings.set('copyOnHide', enabled)
  }, [])

  // ★ M2-c：自动加载重内容开关（§7.3；默认开，仅显式 false 关）
  const handleAutoLoadHeavyChange = useCallback((enabled: boolean) => {
    setAutoLoadHeavy(enabled)
    window.electronAPI.settings.set('autoLoadHeavy', enabled)
  }, [])

  // v1.4.0：显示系统窗口开关（持久化，重启应用后生效）
  const handleShowSystemWindowChange = useCallback((enabled: boolean) => {
    setShowSystemWindow(enabled)
    window.electronAPI.settings.set('showSystemWindow', enabled)
  }, [])

  // v1.4.1：WCO 原生窗口按钮配色跟随配色方案（其次日夜主题）——配色方案影响原生标题栏
  useEffect(() => {
    if (!wcoVisible) return
    const schemeWco = COLOR_SCHEMES[effectiveScheme as ColorSchemeId]
      ? wcoColorsFor(effectiveScheme as ColorSchemeId)
      : null
    // M1 收尾：default 方案（schemeWco=null）的日/夜 fallback 取自 schemes.ts wcoFallbackFor()，
    // 消除渲染层颜色字面量（§3.3）；取值与迁移前内联字面量逐一一致。
    const wcoFallback = wcoFallbackFor(effectiveMode === 'light' ? 'day' : 'night')
    const colors = schemeWco
      ? { color: schemeWco.color, symbolColor: schemeWco.symbolColor, height: 44 }
      : { color: wcoFallback.color, symbolColor: wcoFallback.symbolColor, height: 44 }
    window.electronAPI.setTitleBarOverlay(colors).catch(() => {})
  }, [wcoVisible, effectiveMode, effectiveScheme])

  // v1.4.2：WCO 避让——放弃 getTitlebarAreaRect 动态测量（其返回值在最大化/窗口化两种状态下
  // 均出现错误数值：0 或超大 inset），改用确定值 144px（3 × 48px 原生按钮标准宽）
  useEffect(() => {
    const applyInset = (px: number) => {
      document.documentElement.style.setProperty('--wco-inset', `${px}px`)
    }
    applyInset(wcoVisible ? 144 : 0)
  }, [wcoVisible])

  // v1.4.3：标题与工具栏按钮碰撞时自动隐藏标题（窗口过窄场景，ResizeObserver + resize 双触发）
  // v1.4.4：碰撞边界纳入 WCO 原生按钮区（非 DOM 元素，按 144px 避让带判定）
  const titleTextRef = useRef<HTMLSpanElement>(null)
  const [titleHidden, setTitleHidden] = useState(false)
  useEffect(() => {
    const check = () => {
      const text = titleTextRef.current
      const bar = text?.closest('.titlebar')
      if (!text || !bar) return
      const t = text.getBoundingClientRect()
      let collide = false
      bar.querySelectorAll<HTMLElement>('.titlebar-left .btn, .titlebar-buttons .btn').forEach((b) => {
        if (collide) return
        const r = b.getBoundingClientRect()
        if (t.right > r.left && t.left < r.right) collide = true
      })
      // 原生按钮区（WCO 模式下窗口右缘 144px + 16px 内边距）与标题相交也算碰撞
      if (!collide && wcoVisible) {
        const nativeZoneLeft = window.innerWidth - 144 - 16
        if (t.right > nativeZoneLeft) collide = true
      }
      setTitleHidden(collide)
    }
    check()
    window.addEventListener('resize', check)
    const ro = new ResizeObserver(check)
    const barEl = document.querySelector('.titlebar')
    if (barEl) ro.observe(barEl)
    return () => {
      window.removeEventListener('resize', check)
      ro.disconnect()
    }
  }, [fileInfo, showSystemWindow, wcoVisible])

  // 行号显示开关：同步到主进程持久化
  const handleShowLineNumbersChange = useCallback((enabled: boolean) => {
    setShowLineNumbers(enabled)
    window.electronAPI.settings.set('showLineNumbers', enabled)
  }, [])

  // 行号模式切换：同步到主进程持久化
  const handleLineNumberModeChange = useCallback((mode: 'logical' | 'visual') => {
    setLineNumberMode(mode)
    window.electronAPI.settings.set('lineNumberMode', mode)
  }, [])

  // ★ M1 ④：Typora 式空行开关：同步到主进程持久化（默认关，D11 / §5.2）
  const handleTyporaBlankLineChange = useCallback((enabled: boolean) => {
    setTyporaBlankLine(enabled)
    window.electronAPI.settings.set('typoraBlankLine', enabled)
  }, [])

  // ★ M1 ①：live/source 切换（Ctrl+/ 命令回调；CodeMirrorEditor 经 livePreview prop → kernel.setMode）
  const handleToggleLivePreview = useCallback(() => {
    setLivePreview((prev) => !prev)
  }, [])

  // 编辑器行高调整：同步到主进程持久化 + 实时更新 CSS 变量
  const handleEditorLineHeightChange = useCallback((value: number) => {
    setEditorLineHeight(value)
    window.electronAPI.settings.set('editorLineHeight', value)
  }, [])

  // 编辑器内边距调整：同步到主进程持久化 + 实时更新 CSS 变量
  const handleEditorPaddingChange = useCallback((value: number) => {
    setEditorPadding(value)
    window.electronAPI.settings.set('editorPadding', value)
  }, [])

  // 缩略图（minimap）开关：同步到主进程持久化
  const handleShowMinimapChange = useCallback((enabled: boolean) => {
    setShowMinimap(enabled)
    window.electronAPI.settings.set('showMinimap', enabled)
  }, [])

  // 导航栏按钮显示/隐藏：同步到主进程持久化
  const handleNavbarButtonChange = useCallback((key: string, enabled: boolean) => {
    setNavbarButtons(prev => ({ ...prev, [key]: enabled }))
    window.electronAPI.settings.set('navbarButton', { key, enabled })
  }, [])

  // v1.1.0：调试面板显示开关
  const handleShowDebugTabChange = useCallback((enabled: boolean) => {
    setShowDebugTab(enabled)
    window.electronAPI.settings.set('showDebugTab', enabled)
  }, [])

  // v1.1.0：序号补全开关（VS Code 风格 inline suggestion）
  const handleEnableSequenceSuggestionChange = useCallback((enabled: boolean) => {
    setEnableSequenceSuggestion(enabled)
    window.electronAPI.settings.set('enableSequenceSuggestion', enabled)
  }, [])

  // v1.1.0：序号补全接受方式变更（方案 B：仅 tab / enter）
  const handleSeqAcceptModeChange = useCallback((mode: 'tab' | 'enter', enabled: boolean) => {
    if (mode === 'tab') setSeqAcceptOnTab(enabled)
    else if (mode === 'enter') setSeqAcceptOnEnter(enabled)
    window.electronAPI.settings.set('seqAcceptMode', { mode, enabled })
  }, [])

  // v1.2.0 P0-A：链接点击行为变更
  const handleLinkClickBehaviorChange = useCallback((behavior: 'direct' | 'ask') => {
    setLinkClickBehavior(behavior)
    window.electronAPI.settings.set('linkClickBehavior', behavior)
  }, [])

  // v1.2.0 P0-B：文件关联分组切换（乐观更新 + 失败回滚）
  // ★ M7：返回 IPC 结果给设置面板（失败由面板按 ResultCode 显示页内错误；替代原生 alert）
  const handleFileAssociationGroupChange = useCallback(async (groupId: string, enabled: boolean) => {
    setFileAssociationGroups(prev => prev.map(g => g.id === groupId ? { ...g, enabled } : g))
    const result = await window.electronAPI.setFileAssociationGroup(groupId, enabled)
    if (!result.success) {
      // 失败时回滚状态；错误码交面板显示（USER_CANCELLED 静默）
      setFileAssociationGroups(prev => prev.map(g => g.id === groupId ? { ...g, enabled: !enabled } : g))
    }
    return { success: result.success, error: result.error }
  }, [])

  // ★ M7：清除全部文件关联（设置面板页内二次确认后调用；结果交面板显示）
  const handleClearFileAssociations = useCallback(async () => {
    return await window.electronAPI.clearFileAssociations()
  }, [])

  // 调试模式开关（提取自 SettingsPanel JSX 内联 onChange）
  const handleDebugModeChange = useCallback((enabled: boolean) => {
    setDebugMode(enabled)
    if (!enabled) {
      debugLogsRef.current = []
      setDebugLogs([])
    }
  }, [])

  // 清空调试日志（提取自 SettingsPanel JSX 内联 onClick）
  const handleClearDebugLogs = useCallback(() => {
    debugLogsRef.current = []
    setDebugLogs([])
  }, [])

  const handleLanguageChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const lang = e.target.value
    setLanguage(lang)
    // ★ M0a 审查 P1-1/P1-2：先加载语言包再切换；加载失败由 applyLanguage 回退 zh-CN
    await applyLanguage(lang)
    await window.electronAPI.settings.set('language', lang)
  }, [])

  const adjustFontSize = useCallback(async (delta: number) => {
    const newSize = Math.min(24, Math.max(12, fontSize + delta))
    if (newSize === fontSize) return
    setFontSize(newSize)
    await window.electronAPI.settings.set('fontSize', newSize)
  }, [fontSize])

  // === 编辑器滚动监听：高亮期间使高亮条跟随内容滚动 ===
  const handleEditorScroll = useCallback(() => {
    const info = editorHighlightInfoRef.current
    if (!info) return
    const editor = editorRef.current
    if (!editor) return
    const { line, lineHeight, paddingTop } = info
    const newY = paddingTop + line * lineHeight - editor.getScrollTop()
    setEditorHighlightY(newY)
  }, [])

  // === 标记当前笔记为 MD 格式 ===
  const markAsMarkdown = useCallback(() => {
    setEditorFormat('md')
    if (currentNote) {
      setCurrentNote({ ...currentNote, format: 'md' })
    }
  }, [currentNote])

  // === 包裹选中文本（用于粗体、斜体、行内代码快捷标记） ===
  const wrapSelection = useCallback((before: string, after: string, placeholder: string) => {
    const editor = editorRef.current
    if (!editor) return
    const { from: start, to: end } = editor.getSelection()
    const value = editor.getText()
    const selected = value.slice(start, end)
    const content = selected || placeholder
    const newValue = value.slice(0, start) + before + content + after + value.slice(end)
    // ★ M0b：CM6 单事务替换 + 选区（替代 v1 setText + safeRaf 设选区；onChange 自动同步 React state）
    let selAnchor: number
    let selHead: number
    if (selected) {
      // 有选中文本：选中包裹后的整体
      selAnchor = start
      selHead = start + before.length + content.length + after.length
    } else {
      // 无选中：选中占位符文本（方便直接替换）
      selAnchor = start + before.length
      selHead = start + before.length + content.length
    }
    editor.setText(newValue, { anchor: selAnchor, head: selHead })
    markAsMarkdown()
  }, [markAsMarkdown])

  // === 插入链接模板（Ctrl+K） ===
  const insertLink = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const { from: start, to: end } = editor.getSelection()
    const value = editor.getText()
    const selected = value.slice(start, end)
    const placeholder = t('editor.linkPlaceholder')
    if (selected) {
      // 有选中文本：变为 [选中文本](url)，选中 url 部分便于替换
      const newValue = value.slice(0, start) + `[${selected}](url)` + value.slice(end)
      const urlStart = start + selected.length + 3 // `[${selected}](` 的长度
      editor.setText(newValue, { anchor: urlStart, head: urlStart + 3 })
      markAsMarkdown()
    } else {
      // 无选中：插入 [链接文本](url)，选中"链接文本"部分
      const newValue = value.slice(0, start) + `[${placeholder}](url)` + value.slice(end)
      editor.setText(newValue, { anchor: start + 1, head: start + 1 + placeholder.length })
      markAsMarkdown()
    }
  }, [t, markAsMarkdown])

  // ★ M0b：handleTabKey 已删除 —— Tab 缩进由 CM6 的 indentWithTab 承接（CodeMirrorEditor keymap）。
  //   indentType/indentSize 的精确 CM6 集成（indentUnit facet + Shift+Tab 反缩进）留后续里程碑，
  //   见 docs/M0B-IMPLEMENTATION.md 降级清单。

  // === Task 12: 保存到文件（文件模式下 Ctrl+S 保存到原文件路径） ===
  /** B-P1-2：保存失败文案归一（META_PROBE_FAILED 专门文案），失败走常驻错误条 */
  const reportSaveFailure = useCallback((error?: string) => {
    setSaveFailure(error === 'META_PROBE_FAILED'
      ? t('file.saveProbeFailed')
      : t('file.saveFailed', { error: error || 'unknown' }))
  }, [t])

  const handleSaveToFile = useCallback(async () => {
    if (!fileInfo) return
    // ★ M0b：传入 FileMeta → 主进程 writeAtomic 按编码/行尾/BOM 字符串级还原（§9.3）
    const result = await window.electronAPI.saveFile(fileInfo.filePath, text, fileMeta ?? undefined)
    if (!result.success) {
      // 保存失败时提示用户，而非仅 console.error（用户无感知）。
      // ★ M7 终审（B-P1-2）：失败提示改为常驻页内错误条（手动关闭），保留失败原因
      reportSaveFailure(result.error || undefined)
    } else {
      // v1.1.0：更新 lastSavedText 以清除 dirty 状态
      setLastSavedText(text)
      // ★ M1 ⑤：同步内核保存基线（契约 markSaved → kernel.dirty() 归 false）
      // ★ M2 修复（P1-1 保存竞态）：传入发起保存时捕获、实际落盘的文本 —— await
      //   saveFile 期间用户可能继续输入，无参 markSaved 会把基线设成此刻内核文本
      //   （含未落盘输入）→ dirty 误判 false → 静默丢数据。text 正是本回调传给
      //   saveFile 的那个值（useCallback 依赖项，发起保存那一刻的 React 文本）。
      editorRef.current?.markSaved(text)
      // v1.1.1 修复 Bug 2：保存成功后显示 toast 反馈，避免用户无感知
      setToastMessage(t('editor.saved'))
      safeTimeout(() => { setToastMessage(null) }, 1500)
    }
  }, [fileInfo, text, fileMeta, t, reportSaveFailure])

  // v1.1.1：在已有窗口中加载外部文件（双击文件复用窗口场景）
  // 主进程 second-instance 事件中，优先复用已有窗口而非创建新窗口，减少 Electron 进程启动开销
  // v1.1.3 修复 Bug 2/5：清除 currentNote/currentNoteId，避免后续自动保存覆盖旧笔记
  const loadFileFromExternal = useCallback((filePath: string) => {
    checkUnsavedAndExecute(async () => {
      const result = await window.electronAPI.openFile(filePath)
      if (result) {
        // 清除笔记关联，避免后续自动保存用文件内容覆盖旧笔记
        setCurrentNote(null)
        setCurrentNoteId(null)
        // ★ M0b：LF 已规范化，直接 setText；记录 FileMeta（§9.3）
        setText(result.text ?? result.content)
        setFileMeta(result.meta ?? null)
        // 根据文件后缀名判断格式（md/markdown 为 MD 格式，其他为纯文本）
        const ext = result.fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] || ''
        const isMd = ext === 'md' || ext === 'markdown'
        setEditorFormat(isMd ? 'md' : 'plain')
        // MD 文件默认浏览模式，其他格式默认编辑模式
        setEditorMode(isMd ? 'preview' : 'code')
        setFileInfo({ filePath: result.filePath, fileName: result.fileName })
        setLastSavedText(result.content)
        window.electronAPI.setWindowFile(result.filePath)
        // v1.3.0 需求 3：记入最近打开文件记录
        window.electronAPI.addRecentFile(result.filePath, result.content).catch(() => {})
      } else {
        // ★ P1-4：unknown 编码 / 文件过大 / 路径无效 → 提示用户（初版静默失败，
        //   违反 §9.3/D20「提示用户选择编码或显式转存 UTF-8」）。
        setToastMessage(t('file.openFailed'))
        safeTimeout(() => { setToastMessage(null) }, 3000)
      }
    })
  }, [checkUnsavedAndExecute, t, safeTimeout])

  // v1.1.0：未保存对话框 - 保存
  // v1.1.3 修复 Bug 2：区分文件模式和笔记模式
  // - 文件模式：保存到文件
  // - 笔记模式：保存到笔记数据库（理论上不会走到这里，因为 checkUnsavedAndExecute 会自动保存笔记）
  //   但作为防御性代码保留，避免边界情况下数据丢失
  const handleUnsavedDialogSave = useCallback(async () => {
    setShowUnsavedDialog(false)
    if (fileInfo) {
      // ★ M0b：传入 FileMeta（§9.3）
      const result = await window.electronAPI.saveFile(fileInfo.filePath, text, fileMeta ?? undefined)
      if (result.success) {
        setLastSavedText(text)
        // ★ M2-e：documentId 不变（同一文件），kernel.open 不触发；显式刷新内核保存
        //   基线，否则 isFileDirty 仍按旧基线判为 dirty
        // ★ M2 修复（P1-1 保存竞态）：传入实际落盘文本（text = 发起保存时捕获、
        //   传给 saveFile 的值），避免等待期间新输入被误判为已保存
        editorRef.current?.markSaved(text)
      } else {
        // v1.1.2 修复 Bug S-3：保存失败时中止后续动作，避免数据丢失
        // ★ M7 终审（B-P1-2）：失败提示改为常驻页内错误条（中止后续动作保持不变）
        reportSaveFailure(result.error || undefined)
        return
      }
    } else if (currentNote || text.trim()) {
      // 笔记模式：保存到笔记数据库
      await saveCurrentNote()
    }
    const action = pendingActionRef.current
    pendingActionRef.current = null
    if (action) action()
  }, [fileInfo, text, fileMeta, currentNote, saveCurrentNote, reportSaveFailure])

  // v1.1.0：未保存对话框 - 不保存
  const handleUnsavedDialogDiscard = useCallback(() => {
    setShowUnsavedDialog(false)
    const action = pendingActionRef.current
    pendingActionRef.current = null
    if (action) action()
  }, [])

  // v1.1.0：未保存对话框 - 取消
  const handleUnsavedDialogCancel = useCallback(() => {
    setShowUnsavedDialog(false)
    pendingActionRef.current = null
  }, [])

  // v1.1.0：关闭窗口（含未保存检查）
  const handleCloseWithCheck = useCallback(() => {
    checkUnsavedAndExecute(() => {
      window.electronAPI.closeWindow()
    })
  }, [checkUnsavedAndExecute])

  // v1.1.0：通过对话框打开文件
  const handleOpenFileViaDialog = useCallback(async () => {
    checkUnsavedAndExecute(async () => {
      const result = await window.electronAPI.openFileDialog()
      if (result) {
        setCurrentNote(null)
        setCurrentNoteId(null)
        // ★ M0b：LF 已规范化，直接 setText；记录 FileMeta（§9.3）
        setText(result.text ?? result.content)
        setFileMeta(result.meta ?? null)
        // v1.1.0：根据文件后缀名判断格式（md/markdown 为 MD 格式，其他为纯文本）
        const ext = result.fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] || ''
        const isMd = ext === 'md' || ext === 'markdown'
        setEditorFormat(isMd ? 'md' : 'plain')
        // v1.1.0：MD 文件默认浏览模式，其他格式默认编辑模式
        setEditorMode(isMd ? 'preview' : 'code')
        setFileInfo({ filePath: result.filePath, fileName: result.fileName })
        setLastSavedText(result.content)
        window.electronAPI.setWindowFile(result.filePath)
        // v1.3.0 需求 3：菜单打开文件也记入最近打开记录（之前漏了）
        window.electronAPI.addRecentFile(result.filePath, result.content).catch(() => {})
      }
    })
  }, [checkUnsavedAndExecute])

  // v1.3.0 需求 3+：复制当前打开文件的完整路径到剪贴板（菜单入口）
  const handleCopyFilePath = useCallback(async () => {
    if (!fileInfo) return
    try {
      await navigator.clipboard.writeText(fileInfo.filePath)
      setToastMessage(t('editor.pathCopied', '路径已复制'))
      safeTimeout(() => { setToastMessage(null) }, 1500)
    } catch (err) {
        // ★ M7（§3.1）：非测试源码零中文字面量——日志改英文
        console.error('Failed to copy file path:', err)
    }
  }, [fileInfo, t])

  // v1.1.0：另存为
  const handleSaveAs = useCallback(async () => {
    const suggestedName = fileInfo?.fileName || 'untitled.md'
    // ★ M0b：传入 FileMeta —— 另存为保持原编码/行尾/BOM（§9.3）
    const result = await window.electronAPI.saveFileAs(text, suggestedName, fileMeta ?? undefined)
    if (result.success && result.filePath && result.fileName) {
      const prevPath = fileInfo?.filePath
      setFileInfo({ filePath: result.filePath, fileName: result.fileName })
      setLastSavedText(text)
      // ★ M2-e：另存为后 documentId 变化通常会触发 kernel.open 重置基线；显式
      //   markSaved 兜底（documentId 不变的边界），确保 isFileDirty 归 false
      // ★ M2 修复（P1-1 保存竞态）：传入实际落盘文本（text = 发起保存时捕获、传给
      //   saveFileAs 的值）。注意：路径变化时 documentId 变化 → CodeMirrorEditor 的
      //   同步 effect 会 kernel.open({text: props.text}) 把基线重置为**最新**文本 ——
      //   若等待落盘期间用户继续输入，该文本含未落盘输入 → dirty 误判 false。故额外
      //   用 pendingSavedTextRef 记住落盘文本（仅当路径确实变化才记），由下方消费
      //   useEffect 在子组件 effect（kernel.open）之后 markSaved(saved) 把基线拉回
      //   落盘文本（React 保证同一 commit 内子组件 effect 先于父组件 effect 执行）。
      if (result.filePath !== prevPath) {
        pendingSavedTextRef.current = text
      }
      editorRef.current?.markSaved(text)
      window.electronAPI.setWindowFile(result.filePath)
      // v1.1.1 修复 Bug 2：另存为成功后也显示 toast 反馈
      setToastMessage(t('editor.saved'))
      safeTimeout(() => { setToastMessage(null) }, 1500)
    } else if (!result.success && result.error !== ResultCode.USER_CANCELLED) {
      // ★ M7 终审（B-P1-2）：失败提示改为常驻页内错误条（手动关闭），保留失败原因
      reportSaveFailure(result.error || undefined)
    }
  }, [fileInfo, text, fileMeta, t, reportSaveFailure])

  // v1.1.0：关闭文件（退出文件模式，回到笔记模式）
  const handleCloseFile = useCallback(() => {
    checkUnsavedAndExecute(() => {
      setFileInfo(null)
      setFileMeta(null) // ★ M0b：清除保真元数据
      setLastSavedText('')
      setText('')
      setEditorFormat('plain')
      setEditorMode('code')
      window.electronAPI.setWindowFile(null)
    })
  }, [checkUnsavedAndExecute])

  // v1.1.0：显示关于对话框
  const handleAbout = useCallback(async () => {
    const info = await window.electronAPI.getAppInfo()
    setAppInfo(info)
    setShowAboutDialog(true)
  }, [])

  // v1.1.0：新建（含未保存检查，用于文件菜单和标题栏新建按钮）
  const handleNewWithCheck = useCallback(() => {
    checkUnsavedAndExecute(async () => {
      await handleNew()
      setLastSavedText('')
      window.electronAPI.setWindowFile(null)
    })
  }, [checkUnsavedAndExecute, handleNew])

  // v1.1.0：监听主进程的关闭请求（Alt+F4 / 系统关闭按钮触发）
  // 主进程会拦截 close 事件并通过 IPC 通知渲染进程执行未保存检查
  // v1.1.3 修复 Bug M-2：useEffect cleanup 中移除监听器，避免监听器累积
  //   根因：onRequestClose 内部 ipcRenderer.on() 每次注册新监听器，旧监听器不会被移除。
  //   当 checkUnsavedAndExecute 随 state 变化重建时，useEffect 重新执行注册新监听器，
  //   旧监听器闭包捕获过期 state（如 isFileDirty=true），导致后续触发误弹窗。
  useEffect(() => {
    const removeListener = window.electronAPI.onRequestClose(() => {
      handleCloseWithCheck()
    })
    return () => removeListener()
  }, [handleCloseWithCheck])

  // v1.1.1：监听主进程"在已有窗口加载文件"请求（双击文件复用窗口场景）
  // 主进程 second-instance 事件中，优先复用已有窗口而非创建新窗口
  // v1.1.3 修复 Bug M-2：useEffect cleanup 中移除监听器，避免监听器累积（同上）
  useEffect(() => {
    const removeListener = window.electronAPI.onLoadFileInWindow((filePath: string) => {
      loadFileFromExternal(filePath)
    })
    return () => removeListener()
  }, [loadFileFromExternal])

  // v1.1.1：渲染进程全局错误捕获
  // 捕获 window.onerror 和 unhandledrejection，通过 IPC 转发到主进程写入日志文件
  // 主进程已捕获 uncaughtException/unhandledRejection/renderer-process-gone，这里补充前端错误
  useEffect(() => {
    const handleWindowError = (event: ErrorEvent) => {
      const detail = event.error?.stack || event.message || 'Unknown error'
      window.electronAPI.writeErrorLog(`Window Error: ${detail} @ ${event.filename}:${event.lineno}:${event.colno}`)
    }
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason instanceof Error
        ? (event.reason.stack || event.reason.message)
        : String(event.reason)
      window.electronAPI.writeErrorLog(`Unhandled Rejection: ${reason}`)
    }
    window.addEventListener('error', handleWindowError)
    window.addEventListener('unhandledrejection', handleUnhandledRejection)
    return () => {
      window.removeEventListener('error', handleWindowError)
      window.removeEventListener('unhandledrejection', handleUnhandledRejection)
    }
  }, [])

  // === 拖拽文件打开：v1.1.0 扩展，支持拖拽任意文本文件到编辑器区域打开 ===
  // 后缀名未收录时，由主进程 validateFilePath 检测内容是否为纯文本
  // v1.1.3 修复 Bug 2：统一使用 checkUnsavedAndExecute，确保笔记模式下自动保存当前笔记
  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const files = e.dataTransfer?.files
    if (!files || files.length === 0) return
    const file = files[0]
    // Electron 中 File 对象的 path 属性包含文件系统路径
    const filePath = (file as File & { path?: string }).path
    if (!filePath) return
    checkUnsavedAndExecute(async () => {
      const result = await window.electronAPI.openFile(filePath)
      if (result) {
        // 清除笔记关联，避免后续自动保存用文件内容覆盖旧笔记
        setCurrentNote(null)
        setCurrentNoteId(null)
        // ★ M0b：LF 已规范化，直接 setText；记录 FileMeta（§9.3）
        setText(result.text ?? result.content)
        setFileMeta(result.meta ?? null)
        // v1.1.0：根据文件后缀名判断格式（md/markdown 为 MD 格式，其他为纯文本）
        const ext = result.fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] || ''
        const isMd = ext === 'md' || ext === 'markdown'
        setEditorFormat(isMd ? 'md' : 'plain')
        // v1.1.0：MD 文件默认浏览模式，其他格式默认编辑模式
        setEditorMode(isMd ? 'preview' : 'code')
        setFileInfo({ filePath: result.filePath, fileName: result.fileName })
        // v1.1.0：记录已保存内容 + 同步主进程窗口文件状态
        setLastSavedText(result.content)
        window.electronAPI.setWindowFile(result.filePath)
        // v1.3.0 需求 3：拖入文件也记入最近打开记录（之前漏了）
        window.electronAPI.addRecentFile(result.filePath, result.content).catch(() => {})
      } else {
        // ★ P1-4：unknown 编码 / 文件过大 / 路径无效 → 提示（初版静默失败）。
        //   拖拽无"取消"语义，null 必为打开失败，可安全提示。
        setToastMessage(t('file.openFailed'))
        safeTimeout(() => { setToastMessage(null) }, 3000)
      }
    })
  }, [checkUnsavedAndExecute, t, safeTimeout])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    // 必须 preventDefault 才能触发 drop 事件
    e.preventDefault()
  }, [])

  // ★ M3-c：粘贴 / 拖拽图片落盘并插入引用（m3-plan §2.3；设计书 §9.2）
  //   归属规则（同 assets.save IPC 契约）：外部文件（fileInfo.filePath 有值）→
  //   <文档目录>/assets/；内部便签 / 草稿 → 内部图库（noteId）。草稿期图片存在草稿 key
  //   下（已知限制：草稿 key 为会话级 id，笔记保存后引用 URI 仍有效；★ 路 F2 去重后
  //   图库目录名形如 draft-N 单前缀 —— 此前为 draft-draft-N 双重前缀）。
  //   成功 → 单事务插入 ![alt](ref)（可撤销）；文档目录只读降级内部图库
  //   → toast 提示；失败 → toast 提示（code 不直接展示给用户）。
  //   ★ P2-1：多张先收集、循环后一次性单事务插入 —— 逐张循环插入会因 CM6 光标停在
  //   插入点起始位置而全部落在同一锚点、顺序颠倒（详见 lib/image-insert.ts）。
  const handleImageDrop = useCallback((files: File[]) => {
    void (async () => {
      const inserted: Array<{ ref: string; alt: string }> = []
      for (const file of files) {
        const ext = extFromImageFile(file)
        if (!ext) continue // 白名单外跳过（CM drop 层已过滤，此处双保险）
        const baseName = baseNameFromImageFile(file)
        let data: Uint8Array
        try {
          data = new Uint8Array(await file.arrayBuffer())
        } catch {
          setToastMessage(t('editor.imageInsertFailed'))
          safeTimeout(() => { setToastMessage(null) }, 3000)
          continue
        }
        // 归属：外部文件 → docPath（assets/ 目录）；内部便签 / 草稿 → noteId（内部图库）
        const docPath = fileInfo?.filePath ?? null
        const noteId =
          docPath === null
            ? currentNoteId ?? draftGalleryNoteId(draftDocumentId)
            : null
        const result = await window.electronAPI.assets.save({ noteId, docPath, data, ext, baseName })
        if (result.success && result.ref) {
          // 落盘成功才收集（含 READONLY_DIR 降级情形）；循环结束后一次性插入
          inserted.push({ ref: result.ref, alt: baseName })
          if (result.fallback === 'READONLY_DIR') {
            // 文档目录只读 → 已降级存入内部图库，提示用户
            setToastMessage(t('editor.imageSavedToGallery'))
            safeTimeout(() => { setToastMessage(null) }, 3000)
          }
        } else {
          setToastMessage(t('editor.imageInsertFailed'))
          safeTimeout(() => { setToastMessage(null) }, 3000)
        }
      }
      // ★ P2-1：多张一次性单事务插入（顺序天然正确、一次撤销）；单张即原单事务行为
      if (inserted.length > 0) {
        insertImageRefs(editorRef.current, inserted)
      }
    })()
  }, [fileInfo?.filePath, currentNoteId, draftDocumentId, t, safeTimeout])

  // paste：单图（CodeMirrorEditor 已过滤纯图片粘贴；带文本的粘贴不在此路径）
  const handleImagePaste = useCallback((file: File) => {
    handleImageDrop([file])
  }, [handleImageDrop])

  // v1.3.0 需求 2：监听主进程的 file:external-change 事件，弹窗提示用户
  useEffect(() => {
    const off = window.electronAPI.onFileExternalChange(({ filePath }) => {
      // 只在当前打开的文件路径匹配时弹窗
      if (fileInfo && fileInfo.filePath === filePath) {
        setExternalChange({ filePath, fileName: fileInfo.fileName })
      }
    })
    return off
  }, [fileInfo])

  // v1.3.0 需求 3：打开面板时异步加载最近文件
  useEffect(() => {
    if (recentFilesOpen) {
      window.electronAPI.getRecentFiles().then(setRecentFiles).catch(() => setRecentFiles([]))
    }
  }, [recentFilesOpen])

  // v1.3.0 需求 3：重新打开文件时记入 recent files
  // （loadFileFromExternal 末尾 / setFileInfo 处触发即可）

  // v1.3.0 需求 2：外部变更弹窗 - 用户点"重载"（覆盖当前编辑内容为磁盘最新版）
  const handleExternalReload = useCallback(async () => {
    if (!externalChange) return
    const result = await window.electronAPI.reloadFile(externalChange.filePath)
    if (result.success && result.content !== undefined) {
      // ★ M0b：LF 已规范化；刷新 FileMeta（外部文件可能改了编码/行尾，§9.3）
      const reloaded = result.text ?? result.content
      setText(reloaded)
      setFileMeta(result.meta ?? fileMeta)
      setLastSavedText(result.content)
      // ★ M2-e 时序修复：外部重载 documentId 不变（同一文件），kernel.open 不触发，
      //   同文档的文本同步在 CodeMirrorEditor 的 effect 里做（view.dispatch 整体替换，
      //   不重置基线）。若此处直接 markSaved，内核文本仍是重载前的旧文本，基线会被设成
      //   旧文本，随后 effect 把内核换成重载内容 → dirty() 误为 true（下次重渲染即误报
      //   未保存）。故先用 handle.setText 把内核文本对齐到重载内容（写 lastTextRef +
      //   dispatch 整体替换，onChange 同步 React text），再 markSaved 把基线设为重载内容；
      //   随后的同步 effect 因 props.text === view.state.doc.toString() 而跳过。
      editorRef.current?.setText(reloaded)
      // ★ M2 修复（P1-1）：显式传入重载内容作为保存基线（比无参调用更安全 ——
      //   无参版取此刻内核文本，此处等价但意图更明确，且不依赖 setText 的时序）
      editorRef.current?.markSaved(reloaded)
      setExternalChange(null)
      setToastMessage(t('file.externalChange.reloaded'))
      safeTimeout(() => { setToastMessage(null) }, 1500)
    } else {
      setExternalChange(null)
      setToastMessage(t('file.externalChange.reloadFailed', { error: result.error || 'unknown' }))
      safeTimeout(() => { setToastMessage(null) }, 2000)
    }
  }, [externalChange, t])

  // v1.3.0 需求 2：外部变更弹窗 - 用户点"保留我的修改"
  const handleExternalKeep = useCallback(() => {
    if (!externalChange) return
    window.electronAPI.setWindowFile(null)
    setExternalChange(null)
    setToastMessage(t('file.externalChange.kept'))
    safeTimeout(() => { setToastMessage(null) }, 1500)
  }, [externalChange, t])

  // v1.3.0 需求 3：最近文件面板 - 选择某条记录
  const handleRecentFileSelect = useCallback((filePath: string) => {
    setRecentFilesOpen(false)
    loadFileFromExternal(filePath)
  }, [loadFileFromExternal])

  // v1.3.0 需求 3：最近文件面板 - 清空
  const handleRecentFilesClear = useCallback(async () => {
    await window.electronAPI.clearRecentFiles()
    setRecentFiles([])
  }, [])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // v1.3.0 搜索替换快捷键：Ctrl+F 打开搜索，Ctrl+H 打开替换
    // 必须显式 preventDefault 阻止 Electron/Chromium 默认查找框
    const isMac = navigator.userAgent.includes('Mac')
    // Ctrl+F / Cmd+F 打开搜索面板（仅搜索框）
    if ((e.ctrlKey || e.metaKey) && e.key === 'f' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      searchReplace.openSearch(false)  // false = 不显示替换框
      return
    }
    // Ctrl+H / Cmd+Alt+F 打开替换面板（含替换框）
    // 注意：macOS 上 Cmd+H 是隐藏窗口系统快捷键，改用 Cmd+Alt+F 避免冲突
    if (isMac) {
      if (e.metaKey && e.altKey && e.key === 'f' && !e.shiftKey) {
        e.preventDefault()
        searchReplace.openSearch(true)  // true = 显示替换框
        return
      }
    } else {
      if (e.ctrlKey && e.key === 'h' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        searchReplace.openSearch(true)
        return
      }
    }
    // // v1.3.0 需求 3：历史打开文件面板快捷键改用 window 全局捕获监听器（与 Ctrl+F 一致）
    // 用户可自定义，参见 matchesShortcutString + useEffect(recentFilesShortcut)
    if (matchShortcut(e, newShortcut)) {// v1.1.3 修复 Bug M-4：newShortcut 改走 handleNewWithCheck，统一经过未保存检查
      //   根因：原代码直接调用 handleNew()，绕过 checkUnsavedAndExecute，
      //   文件模式下未保存的修改会被静默丢弃（不弹窗、不保存）。
      handleNewWithCheck()
      return
    }
    if (matchShortcut(e, copyShortcut)) {
      e.preventDefault()
      handleCopy()
      return
    }
    if (e.key === 's' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      // v1.1.3 修复 Bug 3：笔记模式（草稿/收藏）Ctrl+S 保存到笔记数据库，不弹出文件保存框
      // 文件模式 Ctrl+S 保存到原文件
      if (fileInfo) {
        handleSaveToFile()
      } else {
        saveCurrentNote()
        setToastMessage(t('editor.saved'))
        safeTimeout(() => { setToastMessage(null) }, 1500)
      }
      return
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      // MD 快捷标记：仅在代码模式下且焦点在编辑器内时生效（★ M0b：CM6 DOM 包含判断）
      if (editorMode === 'code' && editorRef.current?.getDom()?.contains(e.target as Node)) {
        const lowerKey = e.key.toLowerCase()
        if (lowerKey === 'b') {
          e.preventDefault()
          wrapSelection('**', '**', 'bold')
          return
        }
        if (lowerKey === 'i') {
          e.preventDefault()
          wrapSelection('*', '*', 'italic')
          return
        }
        if (e.key === '`') {
          e.preventDefault()
          wrapSelection('`', '`', 'code')
          return
        }
        if (lowerKey === 'k') {
          e.preventDefault()
          insertLink()
          return
        }
      }
      // 字号快捷键：仅在焦点在编辑器内时生效，避免在设置输入框中误触发
      if (editorRef.current?.getDom()?.contains(e.target as Node)) {
        if (e.key === '=' || e.key === '+') {
          e.preventDefault()
          adjustFontSize(1)
          return
        }
        if (e.key === '-') {
          e.preventDefault()
          adjustFontSize(-1)
          return
        }
        if (e.key === '0') {
          e.preventDefault()
          setFontSize(14)
          window.electronAPI.settings.set('fontSize', 14)
          return
        }
      }
    }
    if (e.key === 'Escape') {
      // Escape 行为优化：按优先级关闭浮层，全部关闭后才隐藏窗口
      // v1.3.0：搜索面板最高优先级（搜索面板打开时 Escape 首先关闭搜索面板）
      if (searchReplace.state.isActive) {
        searchReplace.closeSearch()
      } else if (showColorPicker) {
        setShowColorPicker(false)
      } else if (showOutline) {
        setShowOutline(false)
      } else if (noteContextMenu) {
        setNoteContextMenu(null)
      } else if (workspaceContextMenu) {
        setWorkspaceContextMenu(null)
      } else if (showSettings) {
        setShowSettings(false)
      } else if (showNotes) {
        setShowNotes(false)
      } else {
        window.electronAPI.hideWindow()
      }
    }
  }, [showNotes, showSettings, showColorPicker, showOutline, noteContextMenu, workspaceContextMenu, saveCurrentNote, handleNewWithCheck, handleCopy, newShortcut, copyShortcut, adjustFontSize, editorMode, wrapSelection, insertLink, fileInfo, handleSaveToFile, handleSaveAs, searchReplace])

  // 当前笔记的标签徽章（解析 tagId → 名称）
  const currentNoteTags = useMemo(() => {
    if (!currentNote) return []
    return currentNote.tags
      .map(tagId => tags.find(tg => tg.id === tagId))
      .filter((tg): tg is Tag => !!tg)
  }, [currentNote, tags])

  // === MD 渲染 HTML（仅在预览模式下计算） ===
  // ★ M5 L0：同步基线 —— 无启用包时使用，与 M5 前逐字节一致（同一 renderMarkdown 入口、
  //   同一选项与依赖）。有启用包时本值仍计算（作为异步语法渲染完成前 / 回退时的兜底）。
  const baselineHtml = useMemo(() => {
    if (editorMode !== 'preview') return ''
    // ★ M1 ④：Typora 式空行 ↔ markdown-it breaks 一致（§5.2）：
    //   空行模式（插 \n\n 分段）→ breaks=false（单换行不断行）；默认（插 \n）→ breaks=true。
    // ★ M3-b：图片 src 解析上下文（m3-plan §1.4）——外部文档按 docPath 把相对/绝对
    //   图片路径解析为 oncepad-img://doc/…；内部便签 docPath=null（相对路径原样，
    //   内部图库引用本就是 oncepad-img://note/… 原样透传）。Lightbox 接线属 M3-d。
    // ★ KaTeX Batch 2（方案 v3 §4.5）：预览数学 —— 渲染器就绪时传 math 选项（math-plugin
    //   占位 + renderToHtml 已净化产物后置注入）；未就绪 / 失败 / planned → undefined →
    //   数学规则不注册 → 全部字面（无 loading 占位；§4.8）。数量门禁由 renderMarkdown
    //   内部判定（isMathBudgetAllowed，与 live 同一真源），超阈值 → 全部字面（all-or-nothing）。
    const previewRenderer = katexPreviewRenderer
    return renderMarkdown(text, {
      breaks: !typoraBlankLine,
      // ★ M3-e：复用与编辑内核**同一** imageContext 引用（上方 useMemo 稳定；预览渲染
      //   与 live 模式图片 widget 的解析口径一致）。依赖数组已覆盖其源字段
      //   fileInfo?.filePath / currentNoteId，imageContext 是它们的纯函数 → 重算时机等价。
      imageContext,
      math: previewRenderer
        ? { render: (tex, display) => previewRenderer.renderToHtml(tex, display) }
        : undefined,
    })
    // ★ KaTeX Batch 2 依赖：katexPreviewRenderer（就绪 → 重算渲染出 .katex）、katexLabels
    //   （语言切换重算；照 M4 P2-③ 同型）。
  }, [editorMode, text, typoraBlankLine, fileInfo?.filePath, currentNoteId, katexPreviewRenderer, katexLabels])

  // ★ M5 L0：是否有启用且非 invalid 的语法包（决定走异步语法渲染还是同步基线）。
  //   内联一行（与 preview-coordinator.hasEnabledPacks 同口径）——不静态 import 协调器，
  //   避免 preview-renderer/analyzer/worker 进首屏 bundle（懒加载见下方 effect）。
  const hasSyntaxPacks = syntaxRuntime.loaded
    && syntaxRuntime.packages.some((e) => e.enabled && !e.invalid)

  // 文档标识：切文档时旧文档的语法结果立即失效（renderedHtml 合成处按 docKey 校验，
  //   旧文档帧绝不显示；协调器 seq 另防同文档内快速编辑的旧帧）。
  const syntaxDocKey = `${currentNoteId}\u0000${fileInfo?.filePath ?? ''}`

  // 语法预览异步结果（仅 hasSyntaxPacks 时使用；docKey 关联文档防旧文档帧）
  const [syntaxPreview, setSyntaxPreview] = useState<{
    docKey: string
    html: string
    notices: SyntaxNotice[]
    status: 'syntax' | 'fallback'
  } | null>(null)
  const [syntaxLoading, setSyntaxLoading] = useState(false)
  // 懒加载协调器实例缓存（首次「有包 + preview」时 dynamic import preview-coordinator）
  const syntaxCoordRef = useRef<PreviewCoordinator | null>(null)

  // ★ M5 L0：异步语法渲染（preview 模式 + 有启用包）。
  //   懒加载：首次有包才 dynamic import preview-coordinator（→ preview-renderer →
  //   analyzer → worker，均不进首屏）。竞态：协调器单调 seq + 本地 cancelled 双保险，
  //   旧文档（docKey 不符）/ 旧帧（superseded）/ 卸载（cancelled）一律不显示。
  //   回退：渲染异常 → 协调器内部回落 renderMarkdown 基线（status fallback）→ 提示条持久提示；
  //   懒加载失败 → 本 effect catch 后保持基线（syntaxPreview 置 null），不崩溃不空白。
  //   loading：协调器 >120ms 未完成才置 syntaxLoading（短渲染不闪；loading 不占 live region）。
  useEffect(() => {
    // ★ M6（A-P1-1）：导出对话框打开期间暂停预览——取消在飞的协调器请求
    //   （导出管线需要独占语法分析 single-flight，plan 内部还有 250ms×8 重试兜底），
    //   保留上一帧（不清 syntaxPreview，预览不闪）；关闭后本 effect 重跑即恢复。
    if (exportOpen) {
      syntaxCoordRef.current?.cancel()
      setSyntaxLoading(false)
      return
    }
    if (editorMode !== 'preview' || !hasSyntaxPacks) {
      setSyntaxPreview(null)
      setSyntaxLoading(false)
      return
    }
    let cancelled = false
    const docKey = syntaxDocKey
    const previewRenderer = katexPreviewRenderer
    const renderOpts = {
      breaks: !typoraBlankLine,
      imageContext,
      math: previewRenderer
        ? { render: (tex: string, display: boolean) => previewRenderer.renderToHtml(tex, display) }
        : undefined,
    }
    const run = async (): Promise<void> => {
      try {
        let coord = syntaxCoordRef.current
        if (!coord) {
          const mod = await import('./core/syntax/preview-coordinator')
          if (cancelled) return
          coord = mod.createPreviewCoordinator()
          syntaxCoordRef.current = coord
        }
        const result = await coord.request(text, renderOpts, syntaxRuntime, () => {
          if (!cancelled) setSyntaxLoading(true)
        })
        if (cancelled || result.superseded) return
        // 协调器异常回退 / renderer unavailable 回退（status=fallback 且无 notices）→
        // 合成 render-fallback 提示，保证提示条有持久反馈（方案 §6.4.5 兄弟节点 role=status）
        const notices = result.status === 'fallback' && result.notices.length === 0
          ? [{ kind: 'render-fallback' as const }]
          : result.notices
        setSyntaxPreview({ docKey, html: result.html, notices, status: result.status })
        setSyntaxLoading(false)
        // P1-1：渲染完成后刷新熔断/重检快照（新熔断产生 / 重检后清除均在此捕获）
        void refreshSyntaxFuseState()
      } catch {
        // 懒加载失败 / 未预期异常：保持基线渲染，不崩溃不空白
        if (!cancelled) {
          setSyntaxPreview(null)
          setSyntaxLoading(false)
        }
      }
    }
    void run()
    return () => {
      cancelled = true
      syntaxCoordRef.current?.cancel()
    }
  }, [exportOpen, editorMode, hasSyntaxPacks, text, typoraBlankLine, imageContext, currentNoteId, fileInfo?.filePath, katexPreviewRenderer, katexLabels, syntaxRuntime, syntaxDocKey, syntaxNonce, refreshSyntaxFuseState])

  // ★ M5 L0：renderedHtml 合成 —— 无包 → 同步基线（零变化）；有包 → 语法结果
  //   （仅当 docKey 匹配当前文档，防旧文档帧），否则基线兜底。
  const renderedHtml = useMemo(() => {
    if (editorMode !== 'preview') return ''
    if (!hasSyntaxPacks) return baselineHtml
    return syntaxPreview && syntaxPreview.docKey === syntaxDocKey
      ? syntaxPreview.html
      : baselineHtml
  }, [editorMode, hasSyntaxPacks, baselineHtml, syntaxPreview, syntaxDocKey])

  // ★ M5 L0：当前生效文档的语法提示（仅 docKey 匹配当前文档才用，防旧文档提示串台）
  const currentSyntaxNotices: SyntaxNotice[] =
    hasSyntaxPacks && syntaxPreview && syntaxPreview.docKey === syntaxDocKey
      ? syntaxPreview.notices
      : []

  // ★ P1-11：预览态搜索高亮（CSS Custom Highlight API，不重新引入 mark.js）。
  //   v1.3.2 曾在预览态用 mark.js 做高亮 + scrollIntoView，M0b 移除 mark.js 后
  //   预览态只剩计数。此处用 Highlight API 按搜索词在预览 DOM 的 text node 中
  //   定位高亮（视觉与编辑区 .cm-search-match 一致），并按当前匹配行号 scrollIntoView。
  //   Highlight API 不可用 / 正则非法时静默降级（仅保留计数）。
  useEffect(() => {
    const win = window as unknown as {
      CSS?: { highlights?: Map<string, unknown> }
      Highlight?: new (...ranges: Range[]) => unknown
    }
    const highlights = win.CSS?.highlights
    if (!highlights || typeof win.Highlight !== 'function') return
    const sr = searchReplaceRef.current
    const preview = previewRef.current
    const clear = () => {
      highlights.delete('oncepad-search-preview')
      highlights.delete('oncepad-search-preview-current')
    }
    if (editorMode !== 'preview' || !sr.state.isActive || !sr.state.query || !preview) {
      clear()
      return
    }
    let ranges: Range[]
    let currentRanges: Range[]
    // 当前匹配所在行（预览区 data-source-line 为 1-based）
    const curMatch = sr.state.matches[sr.state.currentIndex]
    const curLine = curMatch ? String(curMatch.line + 1) : null
    try {
      const re = buildSearchRegExp(sr.state.query, {
        caseSensitive: sr.state.options.caseSensitive,
        wholeWord: sr.state.options.wholeWord,
        regex: sr.state.options.regex,
      })
      ranges = []
      currentRanges = []
      const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT)
      let node: Node | null
      let guard = 0
      while ((node = walker.nextNode()) !== null && guard < 20000) {
        guard++
        const nodeText = node.textContent ?? ''
        re.lastIndex = 0
        let m: RegExpExecArray | null
        let innerGuard = 0
        while ((m = re.exec(nodeText)) !== null && innerGuard < 5000) {
          innerGuard++
          if (m[0].length === 0) { re.lastIndex++; continue }
          // ★ lib.dom 的 Range 构造器只声明无参版本；用 createRange + setStart/setEnd
          const r = document.createRange()
          r.setStart(node, m.index)
          r.setEnd(node, m.index + m[0].length)
          // ★ v1.3.2 P3：当前匹配单独用橙色（否则预览态所有命中统一黄，看不出跳到哪）
          let owner: Node | null = null
          if (curLine) {
            let el: Node | null = node
            while (el && el !== preview) {
              const attr = (el as HTMLElement).getAttribute?.('data-source-line')
              if (attr) { owner = el; break }
              el = el.parentNode
            }
          }
          if (owner && (owner as HTMLElement).getAttribute?.('data-source-line') === curLine) currentRanges.push(r)
          else ranges.push(r)
        }
      }
    } catch {
      clear()
      return
    }
    if (ranges.length > 0) {
      highlights.set('oncepad-search-preview', new win.Highlight(...ranges))
    } else {
      highlights.delete('oncepad-search-preview')
    }
    if (currentRanges.length > 0) {
      highlights.set('oncepad-search-preview-current', new win.Highlight(...currentRanges))
    } else {
      highlights.delete('oncepad-search-preview-current')
    }
    // scrollIntoView：把当前匹配对应的源行（data-source-line）滚到视口中部
    const cur = sr.state.matches[sr.state.currentIndex]
    if (cur) {
      const targetLine = cur.line + 1
      // ★ querySelectorAll<HTMLElement> + for...of：forEach 闭包内赋值 TS 无法跟踪
      //   （CFA 会把 best 收窄回 null → never），for...of 同步循环可正确跟踪赋值
      const els = preview.querySelectorAll<HTMLElement>('[data-source-line]')
      let best: HTMLElement | null = null
      let bestLine = 0
      for (const el of els) {
        const l = parseInt(el.getAttribute('data-source-line') || '0', 10)
        if (l <= targetLine && l >= bestLine) { bestLine = l; best = el }
      }
      if (best) best.scrollIntoView({ block: 'center' })
    }
    return clear
    // ★ M5 L0：依赖 renderedHtml（实际生效 html）——有启用包时预览经协调器异步渲染，
    //   DOM 在异步完成后才更新；搜索高亮须基于新 DOM 重跑（原仅依赖 text 会停留旧 DOM）。
    //   renderedHtml 为 useMemo 引用内容变才变；本 effect 只读 DOM/设高亮，不改 text/html，无循环。
  }, [editorMode, text, renderedHtml, searchReplace.state.isActive, searchReplace.state.query, searchReplace.state.options, searchReplace.state.currentIndex, searchReplace.state.matches])

  // === 大纲：★ P0-2 走内核契约 getOutline()（Lezer tree extractOutline） ===
  //   替代初版的逐行正则（漏解析 setext 标题 / ~~~ 围栏 / 缩进代码块，§3.4 承诺修复）。
  //   用 useEffect+state 而非 useMemo：CM6 的 text 同步 effect 在子组件先跑，
  //   父组件 effect 触发时内核 state 已与新 text 一致，getOutline() 拿到最新大纲。
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([])
  useEffect(() => {
    if (!text) {
      setOutlineItems((prev) => (prev.length === 0 ? prev : []))
      return
    }
    const editor = editorRef.current
    if (!editor) return
    const items = editor.getOutline()
    setOutlineItems((prev) => {
      // 浅比较，避免无谓重渲染
      if (prev.length === items.length && prev.every((p, i) => p.line === items[i].line && p.level === items[i].level && p.text === items[i].text)) {
        return prev
      }
      return items
    })
  }, [text])

  // === 跳转到指定行（大纲点击时调用） ===
  const jumpToLine = useCallback((line: number) => {
    if (editorMode === 'code') {
      const editor = editorRef.current
      if (!editor) return
      // ★ P1-9：内核 focusLine 完整语义 —— 目标行置于视口上 1/3（viewportFrac）
      //   + 高亮 3 秒（highlightMs），与 v1 jumpToLine 行为对齐。
      editor.focusLine(line, { viewportFrac: 1 / 3, highlightMs: 3000 })
      editor.focus()
    } else {
      // 预览模式：通过 data-source-line 查找对应元素
      const preview = previewRef.current
      if (!preview) return
      const targetLine = line + 1 // 1-based
      const sourceLineElements = Array.from(preview.querySelectorAll('[data-source-line]'))
      let bestElement: HTMLElement | null = null
      let bestLine = 0
      for (const el of sourceLineElements) {
        const elLine = parseInt(el.getAttribute('data-source-line') || '0', 10)
        if (elLine <= targetLine && elLine >= bestLine) {
          bestLine = elLine
          bestElement = el as HTMLElement
        }
      }
      if (bestElement) {
        const previewRect = preview.getBoundingClientRect()
        const elementRect = bestElement.getBoundingClientRect()
        const offset = elementRect.top - previewRect.top + preview.scrollTop - preview.clientHeight / 3
        preview.scrollTop = Math.max(0, offset)
        bestElement.classList.add('md-highlight-target')
        safeTimeout(() => {
          bestElement?.classList.remove('md-highlight-target')
        }, 3000)
      }
    }
    setShowOutline(false)
  }, [editorMode, text])

  // === 切换编辑器模式（基于 data-source-line 精确行号映射 + 高亮标识） ===
  const toggleEditorMode = useCallback(() => {
    debugLog(`mode-toggle START: editorMode=${editorMode} text.length=${text.length}`)
    if (editorMode === 'code') {
      // 代码 → 预览：记录光标行号，通过 data-source-line 精确定位预览元素
      const editor = editorRef.current
      let targetLine = 0

      if (editor) {
        // ★ M0b：CM6 getCursorLine 直接取光标行（替代 selectionStart + split 计数）
        const linesBefore = editor.getCursorLine()
        cursorLineRef.current = linesBefore
        targetLine = linesBefore + 1 // data-source-line 是 1-based
      }

      setEditorMode('preview')
      setHighlightLine(targetLine)

      safeTimeout(() => {
        const preview = previewRef.current
        if (!preview) {
          debugLog(`mode-toggle code→preview DONE: preview is null!`)
          return
        }

        // 通过 data-source-line 属性精确查找对应的预览元素
        const sourceLineElements = Array.from(preview.querySelectorAll('[data-source-line]'))
        let bestElement: HTMLElement | null = null
        let bestLine = 0

        for (const el of sourceLineElements) {
          const line = parseInt(el.getAttribute('data-source-line') || '0', 10)
          // 找到不超过 targetLine 的最大行号元素
          if (line <= targetLine && line >= bestLine) {
            bestLine = line
            bestElement = el as HTMLElement
          }
        }

        if (bestElement) {
          // 滚动到对应元素，使其在视口上方 1/3 处
          const previewRect = preview.getBoundingClientRect()
          const elementRect = bestElement.getBoundingClientRect()
          const offset = elementRect.top - previewRect.top + preview.scrollTop - preview.clientHeight / 3
          preview.scrollTop = Math.max(0, offset)

          // 高亮该元素
          bestElement.classList.add('md-highlight-target')
          debugLog(`mode-toggle code→preview DONE: found element data-source-line=${bestLine} targetLine=${targetLine}`)
        } else {
          // 没找到对应元素，回退到比例方案
          const totalLines = text.split('\n').length
          const ratio = totalLines > 1 ? (targetLine - 1) / (totalLines - 1) : 0
          if (preview.scrollHeight > preview.clientHeight) {
            preview.scrollTop = ratio * (preview.scrollHeight - preview.clientHeight)
          }
          debugLog(`mode-toggle code→preview DONE: no element found, fallback to ratio=${ratio.toFixed(3)}`)
        }

        // 3秒后清除高亮
        safeTimeout(() => {
          setHighlightLine(-1)
          setHighlightBandY(-1)
          // 清除所有高亮类
          preview.querySelectorAll('.md-highlight-target').forEach(el => {
            el.classList.remove('md-highlight-target')
          })
        }, 3000)
      }, 200)
    } else {
      // 预览 → 代码：通过视口 1/3 处的 data-source-line 元素获取对应行号
      // 使用 1/3 处而非中心，与编辑→预览的滚动目标（视口 1/3 处）对称，保证双向切换定位一致
      const preview = previewRef.current
      let targetLine = cursorLineRef.current

      // v1.3.2 P5 修复：若搜索激活，targetLine 应为当前搜索匹配项的行号，
      //   否则用户在浏览模式下搜索 → 切回编辑模式，caret 会跑到与 mark 不一致的位置
      //   （用户报告：浏览模式下搜索 → 切回编辑模式 → caret 与 mark 偏移，且越往下越大）
      const sr = searchReplaceRef.current
      if (sr && sr.state.isActive && sr.state.matches.length > 0
          && sr.state.currentIndex >= 0
          && sr.state.currentIndex < sr.state.matches.length) {
        const match = sr.state.matches[sr.state.currentIndex]
        targetLine = match.line
        cursorLineRef.current = targetLine
        // v1.3.2 P5 修复：直接用 match.start 作为 caret 字符位置，
        //   而不是用 targetLine 累加计算（targetLine 可能受 markdown 空行干扰导致 pos 偏移）
        matchStartRef.current = match.start
      }

      if (preview) {
        // 遍历所有 data-source-line 元素，找到视口 1/3 处对应的行号
        // 不使用 elementFromPoint（返回的元素起始行号可能偏上），而是精确计算
        const previewRect = preview.getBoundingClientRect()
        const referenceY = previewRect.top + preview.clientHeight / 3
        const sourceLineElements = Array.from(preview.querySelectorAll('[data-source-line]'))

        let targetLineFromPreview = 0
        let minDistance = Infinity

        for (const el of sourceLineElements) {
          const elRect = (el as HTMLElement).getBoundingClientRect()
          const elCenterY = elRect.top + elRect.height / 2
          const distance = Math.abs(elCenterY - referenceY)
          if (distance < minDistance) {
            minDistance = distance
            const line = parseInt(el.getAttribute('data-source-line') || '0', 10)
            if (line > 0) {
              targetLineFromPreview = line - 1 // 转回 0-based
            }
          }
        }

        if (targetLineFromPreview > 0) {
          targetLine = targetLineFromPreview
          cursorLineRef.current = targetLine
          debugLog(`mode-toggle preview→code: found 1/3 element line=${targetLineFromPreview + 1}`)
        } else {
          // 回退到比例方案：使用 1/3 处而非中心
          if (preview.scrollHeight > preview.clientHeight) {
            const refScroll = preview.scrollTop + preview.clientHeight / 3
            const ratio = refScroll / preview.scrollHeight
            const totalLines = text.split('\n').length
            targetLine = Math.round(ratio * (totalLines - 1))
            cursorLineRef.current = targetLine
          }
          debugLog(`mode-toggle preview→code: no element found, fallback to ratio`)
        }
      }

      setEditorMode('code')
      setHighlightBandY(-1)
      setEditorHighlightY(-1)

      safeTimeout(() => {
        const editor = editorRef.current
        if (!editor) {
          debugLog(`mode-toggle preview→code DONE: editor is null!`)
          return
        }

        // 将光标定位到对应行
        // v1.3.2 P5 修复：matchStartRef 设置时优先用其值（搜索 match 字符位置）
        if (matchStartRef.current >= 0) {
          const pos = matchStartRef.current
          matchStartRef.current = -1  // 一次性
          editor.setSelection(pos, pos)
        } else {
          // ★ M0b：CM6 scrollToLine 定位到目标行并滚动入视野（scrollIntoView 保证 match 行可见，
          //   替代 v1 手算 pos/scrollTop + maxScroll 截断）
          editor.scrollToLine(targetLine)
        }
        editor.focus()

        // ★ P1-8：paddingTop 用 getComputedStyle 实测（初版硬编码 24 近似，
        //   用户改 editorPadding 设置后即失准）。M0b 的编辑区 padding 落在
        //   .cm-scroller 上（App.css），故实测 scroller 的 paddingTop。
        const lineHeight = editor.getLineHeight() || 20
        const scrollDom = editor.getScrollDom()
        let paddingTop = 24 // 兜底近似（scrollDom 不可得时）
        if (scrollDom) {
          const measured = parseFloat(getComputedStyle(scrollDom).paddingTop)
          if (!Number.isNaN(measured)) paddingTop = measured
        }
        const lineY = paddingTop + targetLine * lineHeight - editor.getScrollTop()
        setEditorHighlightY(lineY)
        // 保存高亮信息到 ref，供 scroll 时动态更新位置（使高亮条跟随内容滚动）
        editorHighlightInfoRef.current = { line: targetLine, lineHeight, paddingTop }

        debugLog(`mode-toggle preview→code DONE: targetLine=${targetLine} lineHeight=${lineHeight} highlightY=${lineY}`)
        // 3秒后清除高亮（与预览模式高亮时长一致）
        safeTimeout(() => {
          setEditorHighlightY(-1)
          editorHighlightInfoRef.current = null
          setHighlightLine(-1)
        }, 3000)
      }, 200)
    }
  }, [editorMode, text])

  // ★ P1-10：文档标识 —— 文件路径优先，其次笔记 id，最后兜底草稿会话 id（draft:N）。
  //   传给 CodeMirrorEditor，变化时触发 kernel.open 重建 state（history 隔离，
  //   杜绝"打开 A→B 后 Ctrl+Z 把 A 回退进 B"）。
  // ★ M1 对抗审查 P1 修复：兜底值由固定 'new-note' 改为草稿会话 id ——
  //   「草稿首次保存拿到真实 id」属身份升级，组件据此不重建（保留光标与撤销栈）；
  //   「新建」换新草稿 id，仍触发重建。
  const documentId = fileInfo?.filePath ?? currentNoteId ?? draftDocumentId

  // ★ M2 修复（P1-1 保存竞态）：消费 handleSaveAs 记下的「刚保存的文本」。
  //   React 保证同一 commit 内子组件 effect 先于父组件 effect：documentId 变化时
  //   CodeMirrorEditor 的同步 effect 先跑 kernel.open（基线被重置为最新 props.text，
  //   若等待落盘期间用户继续输入，该文本含未落盘部分 → dirty 会被误判 false），
  //   本 effect 后跑，用 markSaved(saved) 把基线对齐到**实际落盘文本** —— 未落盘的
  //   输入保持 dirty，关窗/切换文档时会正常弹「未保存」，不被静默吞掉。
  //   路径未变（覆盖保存）时 handleSaveAs 不记录，本 effect 直接跳过；documentId
  //   因其它原因变化（打开/切换文档）时 ref 为 null，同样跳过 —— 不影响 kernel.open
  //   自身的基线重置语义。
  useEffect(() => {
    const saved = pendingSavedTextRef.current
    if (saved === null) return
    pendingSavedTextRef.current = null
    editorRef.current?.markSaved(saved)
  }, [documentId])

  return (
    <div className={`app${wcoVisible ? ' wco' : ''}`} onKeyDown={handleKeyDown}>
      {/* ★ M7（A-P2-8）：页内确认条（单源 inlineConfirm）——替代全部原生 window.confirm。
          悬浮于内容之上，取消即关闭且零写入；role=alertdialog + 焦点管理由 InlineNotice 提供 */}
      {inlineConfirm && (
        <div
          style={{
            position: 'fixed',
            top: 52,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2000,
            width: 'min(480px, calc(100vw - 32px))',
          }}
        >
          <InlineNotice
            kind="confirm"
            message={inlineConfirm.message}
            confirmLabel={t('common.confirm', '确认')}
            cancelLabel={t('common.cancel', '取消')}
            onConfirm={() => { const run = inlineConfirm.onConfirm; setInlineConfirm(null); run() }}
            onCancel={() => setInlineConfirm(null)}
          />
        </div>
      )}

      {/* ★ M7 终审（B-P1-2）：保存失败常驻错误条 —— 不自动消失，手动关闭后才卸载 */}
      {saveFailure && (
        <div
          style={{
            position: 'fixed',
            top: 52,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2100,
            width: 'min(480px, calc(100vw - 32px))',
          }}
        >
          <InlineNotice
            kind="error"
            message={saveFailure}
            closeLabel={t('titlebar.close')}
            onClose={() => setSaveFailure(null)}
          />
        </div>
      )}

      {/* Titlebar */}
      <div className="titlebar">
        <div className="titlebar-left">
          {/* v1.1.0：文件菜单按钮 */}
          <div className="file-menu-wrap">
            <button
              className={`btn btn-file ${showFileMenu ? 'active' : ''}`}
              onClick={() => setShowFileMenu(!showFileMenu)}
              title={t('titlebar.file', '文件')}
              aria-label={t('titlebar.file', '文件')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
              </svg>
            </button>
            {showFileMenu && (
              <>
                {createPortal(
                  <div className="popover-backdrop" onClick={() => setShowFileMenu(false)} />,
                  document.body
                )}
                <div className="file-menu">
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleNewWithCheck() }}>
                    {t('titlebar.fileNew', '新建')}
                  </button>
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleOpenFileViaDialog() }}>
                    {t('titlebar.fileOpen', '打开...')}
                  </button>
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleSaveToFile() }} disabled={!fileInfo}>
                    {t('titlebar.fileSave', '保存')}
                  </button>
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleSaveAs() }}>
                    {t('titlebar.fileSaveAs', '另存为...')}
                  </button>
                  {/* v1.3.0 需求 3：最近打开文件 - 手动入口（不依赖快捷键） */}
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); setRecentFilesOpen(true) }}>
                    {t('titlebar.fileRecent', '最近打开...')}
                  </button>
                  {fileInfo && (
                    <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleCloseFile() }}>
                      {t('titlebar.fileClose', '关闭文件')}
                    </button>
                  )}
                  {fileInfo && (
                    <button className="context-menu-item" onClick={() => { setShowFileMenu(false); window.electronAPI.showFileInFolder(fileInfo.filePath) }}>
                      {t('titlebar.fileShowInFolder', '跳转文件所在文件夹')}
                    </button>
                  )}
                  {fileInfo && (
                    <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleCopyFilePath() }}>
                      {t('titlebar.fileCopyPath', '复制文件路径')}
                    </button>
                  )}
                  <div className="context-menu-separator" />
                  <button className="context-menu-item" onClick={() => { setShowFileMenu(false); handleAbout() }}>
        {t('titlebar.about', { name: 'OncePad', defaultValue: '关于 {{name}}' })}
                  </button>
                </div>
              </>
            )}
          </div>
          {/* 收藏按钮（可根据设置隐藏） */}
          {navbarButtons.pin && (
          <button
            className={`btn btn-pin ${currentNote?.type === 'pin' ? 'pinned' : ''}`}
            onClick={togglePin}
            title={currentNote?.type === 'pin' ? t('editor.unpin') : t('editor.pin')}
          >
            {currentNote?.type === 'pin' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
            )}
          </button>
          )}
          {/* 颜色标记按钮（可根据设置隐藏） */}
          {navbarButtons.color && (
          <div className="color-picker-wrap">
            <button
              className="btn btn-color"
              onClick={() => setShowColorPicker(!showColorPicker)}
              title={t('editor.color')}
              aria-label={t('editor.color')}
            >
              {currentNote && currentNote.color !== 'default' ? (
                <span className="color-dot" style={{ background: COLOR_HEX[currentNote.color] }} />
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <circle cx="7.5" cy="10.5" r="1.2" fill="currentColor" />
                  <circle cx="12" cy="7.5" r="1.2" fill="currentColor" />
                  <circle cx="16.5" cy="10.5" r="1.2" fill="currentColor" />
                </svg>
              )}
            </button>
            {showColorPicker && (
              <>
                <div className="popover-backdrop" onClick={() => setShowColorPicker(false)} />
                <div className="color-picker">
                  {NOTE_COLORS.map(c => (
                    <button
                      key={c}
                      className={`color-swatch ${c}`}
                      style={c === 'default' ? undefined : { background: COLOR_HEX[c] }}
                      onClick={() => changeColor(c)}
                      title={t(`color.${c}`)}
                    />
                  ))}
                </div>
              </>
            )}
          </div>
          )}
        </div>
        <span ref={titleTextRef} className={`titlebar-text${titleHidden ? ' titlebar-text-hidden' : ''}`}>{fileInfo ? fileInfo.fileName : t('titlebar.title')}</span>
        <div className="titlebar-buttons">
          {navbarButtons.newBtn && (
          <button
            className="btn btn-new"
            onClick={handleNewWithCheck}
            title={newShortcut ? t('titlebar.newWithShortcut', { shortcut: formatShortcut(newShortcut) }) : t('titlebar.new')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="12" y1="18" x2="12" y2="12" />
              <line x1="9" y1="15" x2="15" y2="15" />
            </svg>
          </button>
          )}
          {navbarButtons.copy && (
          <button
            className={`btn btn-copy ${copyFeedback ? 'copied' : ''}`}
            onClick={handleCopy}
            title={copyShortcut ? t('titlebar.copyWithShortcut', { shortcut: formatShortcut(copyShortcut) }) : t('titlebar.copy')}
          >
            {copyFeedback ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
          </button>
          )}
          {navbarButtons.recentFiles && (
          <button
            className="btn btn-recent"
            onClick={() => setRecentFilesOpen(true)}
            title={recentFilesShortcut ? t('titlebar.recentFilesWithShortcut', { shortcut: formatShortcut(recentFilesShortcut) }) : t('titlebar.recentFiles')}
            aria-label={t('titlebar.recentFiles')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </button>
          )}
          {/* ★ M6：导出入口（始终显示，不受工具栏按钮配置控制，A-P1-3；可访问名 = t('export.btn')） */}
          <button
            className="btn btn-export"
            onClick={() => setExportOpen(true)}
            title={t('export.btn')}
            aria-label={t('export.btn')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>
          {navbarButtons.copyPath && (
          <button
            className="btn btn-copy-path"
            onClick={handleCopyFilePath}
            disabled={!fileInfo}
            title={fileInfo ? t('titlebar.copyPath', '复制文件路径') : t('titlebar.copyPathNoFile', '请先打开文件')}
            aria-label={t('titlebar.copyPath', '复制文件路径')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
          </button>
          )}
          {navbarButtons.notes && (
          <button
            className={`btn btn-notes ${showNotes ? 'active' : ''}`}
            onClick={() => { setShowNotes(!showNotes); setShowSettings(false) }}
            title={t('titlebar.notes')}
            aria-label={t('titlebar.notes')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="13" y2="17" />
            </svg>
          </button>
          )}
          {/* 设置按钮禁止隐藏（防止用户隐藏后无法打开设置面板恢复） */}
          <button
            className={`btn btn-settings ${showSettings ? 'active' : ''}`}
            onClick={() => { setShowSettings(!showSettings); setShowNotes(false) }}
            title={t('titlebar.settings')}
            aria-label={t('titlebar.settings')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <button
            className="btn btn-theme"
            onClick={() => setThemeMode(effectiveMode === 'dark' ? 'light' : 'dark')}
            title={t('titlebar.toggleTheme')}
            aria-label={t('titlebar.toggleTheme')}
          >
            {effectiveMode === 'dark' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          {/* 关闭窗口按钮：手动关闭当前窗口（多窗口场景）；WCO 原生按钮可见时隐藏，避免双排 */}
          {!wcoVisible && (
            <button
              className="btn btn-close-window"
              onClick={handleCloseWithCheck}
              title={t('titlebar.close', '关闭')}
              aria-label={t('titlebar.close', '关闭')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Main area */}
      <div className="main-area" style={{ zoom: mainAreaZoom }}>
        {(showSettings || showNotes) && (
          <div className="panel-backdrop" onClick={() => { setShowSettings(false); setShowNotes(false) }} />
        )}

        {/* 编辑器区域 — 拆分为独立组件 EditorArea，所有 state/handlers 通过 props 传入 */}
        <EditorArea
          editorRef={editorRef}
          previewRef={previewRef}
          seqAcceptOnTab={seqAcceptOnTab}
          text={text}
          editorMode={editorMode}
          editorFormat={editorFormat}
          hasMarkdownSyntax={hasMarkdownSyntax}
          renderedHtml={renderedHtml}
          // ★ M5 L0：语法包预览提示条（docKey 校验后的当前文档提示 + loading 阈值指示）
          syntaxNotices={currentSyntaxNotices}
          syntaxLoading={syntaxLoading}
          indentType={indentType}
          indentSize={indentSize}
          highlightBandY={highlightBandY}
          editorHighlightY={editorHighlightY}
          outlineItems={outlineItems}
          showOutline={showOutline}
          documentId={documentId}
          fileMeta={fileMeta}
          onTextChange={setText}
          onToggleOutline={() => setShowOutline(!showOutline)}
          onCloseOutline={() => setShowOutline(false)}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onImagePaste={handleImagePaste}
          onImageDrop={handleImageDrop}
          onEditorScroll={handleEditorScroll}
          onUpdateCursorLine={updateCursorLine}
          onToggleEditorMode={toggleEditorMode}
          onJumpToLine={jumpToLine}
          onZoom={adjustFontSize}
          onToggleLivePreview={handleToggleLivePreview}
          onFeaturesDetected={onFeaturesDetected}
          lazyFeatureStates={projectedLazyStates}
          lazyLabels={lazyLabels}
          imageContext={imageContext}
          imageOpener={imageOpener}
          blockTheme={mermaidTheme}
          mermaidLabels={mermaidLabels}
          katexLabels={katexLabels}
          mathBudgetExceeded={!mathBudgetAllowed}
          toastMessage={toastMessage}
          showLineNumbers={showLineNumbers}
          lineNumberMode={lineNumberMode}
          livePreview={livePreview}
          typoraBlankLine={typoraBlankLine}
          enableSequenceSuggestion={enableSequenceSuggestion}
          seqAcceptOnEnter={seqAcceptOnEnter}
          linkClickBehavior={linkClickBehavior}
          searchMatches={searchReplace.state.matches}
          searchCurrentIndex={searchReplace.state.currentIndex}
          searchIsActive={searchReplace.state.isActive}
        />

        {/* v1.3.0 需求 2：文件外部变更弹窗（模式 A：手动确认重载） */}
        {externalChange && (
          <ExternalChangeDialog
            fileName={externalChange.fileName}
            filePath={externalChange.filePath}
            onReload={handleExternalReload}
            onKeep={handleExternalKeep}
            onClose={() => setExternalChange(null)}
          />
        )}

        {/* v1.3.0 需求 3：历史打开文件命令面板（Ctrl+Shift+O 唤起） */}
        {recentFilesOpen && (
          <RecentFilesPalette
            entries={recentFiles}
            onSelect={handleRecentFileSelect}
            onClose={() => setRecentFilesOpen(false)}
            onClear={handleRecentFilesClear}
          />
        )}

        {/* 搜索替换面板（v1.3.0）— 右上角悬浮，Ctrl+F / Ctrl+H 唤起 */}
        {searchReplace.state.isActive && (
          <SearchReplacePanel
            state={searchReplace.state}
            onQueryChange={searchReplace.setQuery}
            onReplaceChange={searchReplace.setReplace}
            onOptionChange={searchReplace.setOption}
            onNavigate={searchReplace.navigateMatch}
            onReplaceCurrent={searchReplace.replaceCurrent}
            onReplaceAll={() => {
              // P1-2 修复：replaceAll 后显示 toast 反馈替换数量
              const count = searchReplace.replaceAll()
              if (count !== undefined && count > 0) {
                setToastMessage(t('search.replacedCount', { count }))
                safeTimeout(() => { setToastMessage(null) }, 1500)
              }
            }}
            onToggleReplace={searchReplace.toggleReplace}
            onClose={searchReplace.closeSearch}
          />
        )}

        {/* 笔记面板 — 拆分为独立组件 NotesPanel，所有 state/handlers 通过 props 传入 */}
        {showNotes && (
          <NotesPanel
            workspaces={workspaces}
            selectedWorkspaceId={selectedWorkspaceId}
            onSelectWorkspace={setSelectedWorkspaceId}
            showNewWorkspace={showNewWorkspace}
            onToggleNewWorkspace={() => setShowNewWorkspace(!showNewWorkspace)}
            newWorkspaceName={newWorkspaceName}
            newWorkspaceIcon={newWorkspaceIcon}
            onNewWorkspaceNameChange={setNewWorkspaceName}
            onNewWorkspaceIconChange={setNewWorkspaceIcon}
            onCreateWorkspace={handleCreateWorkspace}
            onWorkspaceContextMenu={handleWorkspaceContextMenu}
            workspaceContextMenu={workspaceContextMenu}
            onCloseWorkspaceContextMenu={() => setWorkspaceContextMenu(null)}
            onDeleteWorkspace={handleDeleteWorkspace}
            showTrashView={showTrashView}
            onToggleTrash={handleToggleTrash}
            noteContextMenu={noteContextMenu}
            onCloseNoteContextMenu={() => setNoteContextMenu(null)}
            onTogglePinFromMenu={handleTogglePinFromMenu}
            onDeleteNoteFromMenu={handleDeleteNoteFromMenu}
            notes={notes}
            searchKeyword={searchKeyword}
            onSearchChange={handleSearchChange}
            sortBy={sortBy}
            onSortChange={setSortBy}
            noteFilter={noteFilter}
            onNoteFilterChange={setNoteFilter}
            currentNoteId={currentNoteId}
            onSelectNote={handleSelectNote}
            onNoteContextMenu={handleNoteContextMenu}
            onNoteListKeyDown={handleNoteListKeyDown}
            onDeleteNote={handleDeleteNote}
            onClearAllDrafts={handleClearAllDrafts}
            onMoveNoteToWorkspace={handleMoveNoteToWorkspace}
            tags={tags}
            filterTagId={filterTagId}
            onFilterTagChange={setFilterTagId}
            trashNotes={trashNotes}
            onRestoreNote={handleRestoreNote}
            onPermanentDelete={handlePermanentDelete}
            onEmptyTrash={handleEmptyTrash}
            currentNote={currentNote}
            currentNoteTags={currentNoteTags}
            tagInput={tagInput}
            showTagSuggest={showTagSuggest}
            tagSuggestions={tagSuggestions}
            onTagInputChange={setTagInput}
            onTagInputFocus={() => setShowTagSuggest(true)}
            onTagInputBlur={handleTagInputBlur}
            onTagInputKeyDown={handleTagInputKeyDown}
            onAddTag={addTag}
            onRemoveTag={removeTag}
          />
        )}

        {/* Settings panel — 拆分为独立组件 SettingsPanel，所有 state/handlers 通过 props 传入 */}
        {showSettings && (
          <SettingsPanel
            activeTab={settingsTab}
            onTabChange={setSettingsTab}
            language={language}
            onLanguageChange={handleLanguageChange}
            alwaysOnTop={alwaysOnTop}
            onAlwaysOnTopChange={handleAlwaysOnTopChange}
            closeLastWindowBehavior={closeLastWindowBehavior}
            onCloseLastWindowBehaviorChange={handleCloseLastWindowBehaviorChange}
            draftTtlDays={draftTtlDays}
            onDraftTtlDaysChange={handleDraftTtlDaysChange}
            autoLaunch={autoLaunch}
            autoLaunchHidden={autoLaunchHidden}
            onAutoLaunchChange={handleAutoLaunchChange}
            onAutoLaunchHiddenChange={handleAutoLaunchHiddenChange}
            blurToHide={blurToHide}
            onBlurToHideChange={handleBlurToHideChange}
            copyOnHide={copyOnHide}
            onCopyOnHideChange={handleCopyOnHideChange}
            autoLoadHeavy={autoLoadHeavy}
            onAutoLoadHeavyChange={handleAutoLoadHeavyChange}
            // ★ M2-c：手动加载入口（§7.3）—— 状态投影 + 显式加载/重试回调
            lazyFeatureStates={lazyFeatureStates}
            onLazyLoad={loadLazyFeature}
            showLineNumbers={showLineNumbers}
            onShowLineNumbersChange={handleShowLineNumbersChange}
            lineNumberMode={lineNumberMode}
            onLineNumberModeChange={handleLineNumberModeChange}
            typoraBlankLine={typoraBlankLine}
            onTyporaBlankLineChange={handleTyporaBlankLineChange}
            editorLineHeight={editorLineHeight}
            editorPadding={editorPadding}
            onEditorLineHeightChange={handleEditorLineHeightChange}
            onEditorPaddingChange={handleEditorPaddingChange}
            showMinimap={showMinimap}
            onShowMinimapChange={handleShowMinimapChange}
            themeMode={themeMode}
            onThemeModeChange={setThemeMode}
            dayScheme={dayScheme}
            onDaySchemeChange={setDayScheme}
            nightScheme={nightScheme}
            onNightSchemeChange={setNightScheme}
            showSystemWindow={showSystemWindow}
            onShowSystemWindowChange={handleShowSystemWindowChange}
            indentType={indentType}
            indentSize={indentSize}
            onIndentTypeChange={handleIndentTypeChange}
            onIndentSizeChange={handleIndentSizeChange}
            fontEn={fontEn}
            fontCn={fontCn}
            fontSize={fontSize}
            fontSplit={fontSplit}
            systemFonts={systemFonts}
            uiScale={uiScale}
            uiScalePreview={uiScalePreview}
            onFontEnChange={handleFontEnChange}
            onFontCnChange={handleFontCnChange}
            onFontSizeChange={handleFontSizeChange}
            onFontSplitChange={handleFontSplitChange}
            onUiScaleChange={handleUiScaleChange}
            onApplyUiScale={applyUiScale}
            navbarButtons={navbarButtons}
            onNavbarButtonChange={handleNavbarButtonChange}
            toggleShortcut={toggleShortcut}
            toggleShortcutInput={toggleShortcutInput}
            newShortcut={newShortcut}
            newShortcutInput={newShortcutInput}
            copyShortcut={copyShortcut}
            copyShortcutInput={copyShortcutInput}
            // v1.3.0 需求 3：历史文件面板快捷键设置项
            recentFilesShortcut={recentFilesShortcut}
            recentFilesShortcutInput={recentFilesShortcutInput}
            recordingTarget={recordingTarget}
            onSetRecordingTarget={setRecordingTarget}
            onShortcutKeyDown={handleShortcutKeyDown}
            onSaveToggleShortcut={handleSaveToggleShortcut}
            onSaveNewShortcut={handleSaveNewShortcut}
            onSaveCopyShortcut={handleSaveCopyShortcut}
            onSaveRecentFilesShortcut={handleSaveRecentFilesShortcut}
            onResetToggleShortcut={handleResetToggleShortcut}
            onResetNewShortcut={handleResetNewShortcut}
            onResetCopyShortcut={handleResetCopyShortcut}
            onResetRecentFilesShortcut={handleResetRecentFilesShortcut}
            onClearToggleShortcut={handleClearToggleShortcut}
            onClearNewShortcut={handleClearNewShortcut}
            onClearCopyShortcut={handleClearCopyShortcut}
            onClearRecentFilesShortcut={handleClearRecentFilesShortcut}
            debugMode={debugMode}
            debugLogs={debugLogs}
            onDebugModeChange={handleDebugModeChange}
            onClearDebugLogs={handleClearDebugLogs}
            showDebugTab={showDebugTab}
            onShowDebugTabChange={handleShowDebugTabChange}
            enableSequenceSuggestion={enableSequenceSuggestion}
            onEnableSequenceSuggestionChange={handleEnableSequenceSuggestionChange}
            seqAcceptOnTab={seqAcceptOnTab}
            seqAcceptOnEnter={seqAcceptOnEnter}
            onSeqAcceptModeChange={handleSeqAcceptModeChange}
            linkClickBehavior={linkClickBehavior}
            onLinkClickBehaviorChange={handleLinkClickBehaviorChange}
            fileAssociationGroups={fileAssociationGroups}
            onFileAssociationGroupChange={handleFileAssociationGroupChange}
            // ★ M7：运行态（设置页打开时拉取；失败已按保守默认回填）+ 清除入口 + 冲突页内提示
            runtimeStatus={runtimeStatus}
            onClearFileAssociations={handleClearFileAssociations}
            shortcutConflictNotice={shortcutConflictNotice}
            workspaces={workspaces}
            tags={tags}
            defaultWorkspaceId={defaultWorkspaceId}
            onRenameWorkspace={handleRenameWorkspace}
            onUpdateWorkspaceIcon={handleUpdateWorkspaceIcon}
            onDeleteWorkspace={handleDeleteWorkspace}
            onSetDefaultWorkspace={handleSetDefaultWorkspace}
            onRenameTag={handleRenameTag}
            onUpdateTagColor={handleUpdateTagColor}
            onDeleteTag={handleDeleteTagFromSettings}
            // ★ M5 L0：语法包运行态单源（受控）—— 面板不自调 syntax.state()，
            //   写成功后 onSyntaxRefresh 重拉本单源并驱动预览刷新。
            syntaxRuntime={syntaxRuntime}
            onSyntaxRefresh={refreshSyntaxRuntime}
            syntaxFused={syntaxFused}
            syntaxRecheckInfo={syntaxRecheckInfo}
            onSyntaxRecheck={handleSyntaxRecheck}
            syntaxNow={syntaxClock}
          />
        )}
      </div>

      {/* v1.1.0：关于对话框 */}
      {showAboutDialog && appInfo && createPortal(
        <>
          <div className="popover-backdrop" onClick={() => setShowAboutDialog(false)} />
          <div className="about-dialog">
            <div className="about-dialog-icon">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="8" y1="13" x2="16" y2="13" />
                <line x1="8" y1="17" x2="13" y2="17" />
              </svg>
            </div>
            <h2 className="about-dialog-title">OncePad</h2>
            <p className="about-dialog-version">v{appInfo.version}</p>
            <p className="about-dialog-desc">{t('about.description', '一款轻量级随叫随到的临时笔记本')}</p>
            <div className="about-dialog-info">
              <div className="about-info-row"><span>Electron</span><span>{appInfo.electron}</span></div>
              <div className="about-info-row"><span>Chrome</span><span>{appInfo.chrome}</span></div>
              <div className="about-info-row"><span>Node.js</span><span>{appInfo.node}</span></div>
              <div className="about-info-row"><span>Platform</span><span>{appInfo.platform} {appInfo.arch}</span></div>
            </div>
            <p className="about-dialog-license">
              GPL-3.0 ·{' '}
              <a
                href="https://github.com/MagicalYuYu/OncePad"
                onClick={(e) => {
                  e.preventDefault()
                  window.electronAPI.openExternal('https://github.com/MagicalYuYu/OncePad')
                }}
                style={{ color: 'var(--accent)', textDecoration: 'none', cursor: 'pointer' }}
              >
                GitHub: MagicalYuYu/OncePad
              </a>
            </p>
            <button className="about-dialog-close" onClick={() => setShowAboutDialog(false)}>
              {t('about.close', '关闭')}
            </button>
          </div>
        </>,
        document.body
      )}

      {/* v1.1.0：未保存修改对话框 */}
      {showUnsavedDialog && createPortal(
        <>
          <div className="popover-backdrop" />
          <div className="unsaved-dialog">
            <p className="unsaved-dialog-message">
              {fileInfo
        ? t('unsaved.messageFile', { fileName: fileInfo.fileName, defaultValue: '文件 "{{fileName}}" 已修改但未保存，是否保存？' })
                : t('unsaved.message', '文件内容已修改但未保存，是否保存？')}
            </p>
            <div className="unsaved-dialog-buttons">
              <button className="unsaved-btn-save" onClick={handleUnsavedDialogSave}>
                {t('unsaved.save', '保存')}
              </button>
              <button className="unsaved-btn-discard" onClick={handleUnsavedDialogDiscard}>
                {t('unsaved.discard', '不保存')}
              </button>
              <button className="unsaved-btn-cancel" onClick={handleUnsavedDialogCancel}>
                {t('unsaved.cancel', '取消')}
              </button>
            </div>
          </div>
        </>,
        document.body
      )}

      {/* ★ M3-d：lightbox（懒加载渲染）。loader 已预取 Lightbox chunk，React.lazy
          命中缓存，Suspense fallback=null 不会闪现占位；不进首屏关键 chunk。 */}
      {lightboxImage && (
        <Suspense fallback={null}>
          <Lightbox
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            onClose={closeLightbox}
          />
        </Suspense>
      )}

      {/* ★ M6：导出对话框（懒 chunk + 错误边界，方案 §8.1）。打开期间预览 effect
          主动暂停（A-P1-1）；chunk 加载 / 渲染失败由边界兜底显示 export.errLoad
          + 关闭按钮，不崩主界面。懒 chunk 内的导出管线不进首屏关键 chunk。 */}
      {exportOpen && (
        <SyntaxPacksErrorBoundary
          fallback={(
            <div role="alert" className="settings-item">
              <div className="setting-description">{t('export.errLoad')}</div>
              <div style={{ marginTop: 8 }}>
                <button className="btn-secondary" onClick={() => setExportOpen(false)}>
                  {t('export.btnClose')}
                </button>
              </div>
            </div>
          )}
        >
          <Suspense fallback={null}>
            <LazyExportDialog
              text={text}
              docTitle={fileInfo ? fileInfo.fileName.replace(/\.[^.]+$/, '') : (currentNote?.title ?? '')}
              schemeId={effectiveScheme}
              themeMode={effectiveMode === 'light' ? 'day' : 'night'}
              imageContext={imageContext}
              breaks={!typoraBlankLine}
              katexRenderer={katexPreviewRenderer}
              syntaxRuntime={syntaxRuntime}
              mermaidLabels={mermaidLabels}
              lang={i18n.language}
              systemFonts={systemFonts}
              onClose={() => setExportOpen(false)}
            />
          </Suspense>
        </SyntaxPacksErrorBoundary>
      )}
    </div>
  )
}

export default App
