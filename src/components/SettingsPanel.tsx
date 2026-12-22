import { useState, useRef, useEffect, lazy, Suspense, Component, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Workspace, Tag } from '../types'
import { FontSelect } from './FontSelect'
import { TAG_COLOR_PRESETS } from '../core/theme/note-colors'
// ★ M2-c：LazyFeature* 类型的唯一来源在 core/kernel/cm6/live-preview（M2 修复 P2-1）；
//   components 层沿用与 EditorArea / CodeMirrorEditor 相同的 import 路径。
import type { LazyFeatureId, LazyFeatureStates, LazyFeatureStatus } from '../core/kernel/cm6/live-preview'
// ★ M5 L0：语法包面板类型 + 懒加载入口（React.lazy，仅选中「语法包」子页签才加载
//   面板 / 校验器 / safe-regex / syntax.css；方案 §7 首屏预算）。type-only import 不进
//   运行时静态图；chunk 加载失败由 SyntaxPacksErrorBoundary 兜底，不崩主设置页。
import type { SyntaxPacksRuntime, SyntaxRecheckInfo } from './SyntaxPacksPanel'
// ★ M7：页内提示组件（替代原生 alert/confirm）+ getRuntimeStatus 运行态规整
import { InlineNotice } from './InlineNotice'
import { FALLBACK_RUNTIME_STATUS, isLoginItemUnsupported, type RuntimeStatus } from './runtime-status'
import { ResultCode } from '../core/model/result-codes'

const LazySyntaxPacksContainer = lazy(() =>
  import('./SyntaxPacksPanel').then((m) => ({ default: m.SyntaxPacksContainer })),
)

/** 懒加载兜底：语法包 chunk 加载 / 渲染失败时显示降级文案，不崩主设置页 */
// export 供 P1-2 错误边界测试直接验证机制（getDerivedStateFromError → fallback）
export class SyntaxPacksErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError (): { failed: boolean } {
    return { failed: true }
  }
  render (): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

// ===== 设置面板相关的本地类型 =====
// 这两个类型原本定义在 App.tsx 中，拆分 SettingsPanel 组件时迁移至此处并导出，
// 供 App.tsx 复用，避免循环依赖。
export type SettingsTab = 'general' | 'appearance' | 'editor' | 'shortcuts' | 'management' | 'debug'
export type ShortcutTarget = 'toggle' | 'new' | 'copy' | 'recentFiles'

// 配色方案（v1.4.2）：Notepad++ 风格编辑器配色预设，对应 App.css 中 scheme-* 类
export const COLOR_SCHEMES: string[] = [
  'default',
  'purewhite',
  'monokai',
  'dracula',
  'obsidian',
  'zenburn',
  'solarizedDark',
  'solarizedLight',
  'vsdark',
]

// ★ M2-c：手动加载入口（§7.3）—— 能力行顺序（与 useFeatureLazyLoad 的 INITIAL_STATES 一致）
const LAZY_FEATURE_ORDER: readonly LazyFeatureId[] = ['mermaid', 'katex', 'image']

// ★ M2-c：能力名 i18n 键（显式映射，不用模板拼接 —— key 为驼峰 lazyFeatureMermaid 等）
const LAZY_FEATURE_LABEL_KEY: Record<LazyFeatureId, string> = {
  mermaid: 'settings.lazyFeatureMermaid',
  katex: 'settings.lazyFeatureKatex',
  image: 'settings.lazyFeatureImage',
}

// ★ M2-c：LazyFeatureStatus → 状态文案 i18n 键（手动加载区块的状态文案）
const LAZY_STATUS_LABEL_KEY: Record<LazyFeatureStatus, string> = {
  idle: 'settings.lazyStatusIdle',
  planned: 'settings.lazyStatusPlanned',
  loading: 'settings.lazyStatusLoading',
  ready: 'settings.lazyStatusReady',
  failed: 'settings.lazyStatusFailed',
  unavailable: 'settings.lazyStatusUnavailable',
}

/**
 * SettingsPanel 组件 Props 接口
 *
 * 设计原则：纯展示组件（Presentational Component）
 * - 所有状态（state）由父组件 App.tsx 持有，通过 props 传入
 * - 所有事件处理函数（handlers）由父组件通过 useCallback 定义，通过 props 传入
 * - 组件本身不持有任何业务状态，只负责 UI 渲染和事件转发
 * - 这样做的好处：保持单向数据流清晰，不破坏现有 useCallback 依赖关系
 *
 * 字段分组：
 *   1. 面板状态（activeTab / onTabChange）
 *   2. 通用设置（language / alwaysOnTop / closeLastWindowBehavior / draftTtlDays / autoLaunch / indent）
 *   3. 外观设置（fontEn / fontCn / fontSize / fontSplit / uiScale / systemFonts）
 *   4. 快捷键设置（toggle/new/copy 三组 + recordingTarget）
 *   5. 调试设置（debugMode / debugLogs）
 */
interface SettingsPanelProps {
  // === 面板状态 ===
  activeTab: SettingsTab
  onTabChange: (tab: SettingsTab) => void

  // === 通用设置 ===
  language: string
  onLanguageChange: (e: React.ChangeEvent<HTMLSelectElement>) => void
  alwaysOnTop: boolean
  onAlwaysOnTopChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  closeLastWindowBehavior: 'hide' | 'confirm' | 'quit'
  onCloseLastWindowBehaviorChange: (e: React.ChangeEvent<HTMLSelectElement>) => void
  draftTtlDays: number
  onDraftTtlDaysChange: (e: React.ChangeEvent<HTMLSelectElement>) => void
  autoLaunch: boolean
  autoLaunchHidden: boolean
  onAutoLaunchChange: (enabled: boolean) => void
  onAutoLaunchHiddenChange: (hidden: boolean) => void
  blurToHide: boolean
  onBlurToHideChange: (enabled: boolean) => void
  // Ported from upstream v1.3.2: copy all editor text to clipboard when hiding
  // the window (default on; only an explicit false disables it).
  copyOnHide: boolean
  onCopyOnHideChange: (enabled: boolean) => void
  // ★ M2-c（设计书 §7.3）：自动加载重内容开关（默认开；关闭后重内容块
  //   不再自动加载，等待手动加载入口 —— M3+）。
  autoLoadHeavy: boolean
  onAutoLoadHeavyChange: (enabled: boolean) => void
  // ★ M2-c（设计书 §7.3）：手动加载入口 —— autoLoadHeavy 关闭时显示各能力的状态与
  //   「加载」按钮。状态来源 = useFeatureLazyLoad 的 states 投影（App 注入；面板
  //   不另起 hook、不另存状态）；onLazyLoad = hook 的 load（显式加载 / 重试入口）。
  lazyFeatureStates: LazyFeatureStates
  onLazyLoad: (feature: LazyFeatureId) => void
  showLineNumbers: boolean
  onShowLineNumbersChange: (enabled: boolean) => void
  // 行号模式
  lineNumberMode: 'logical' | 'visual'
  onLineNumberModeChange: (mode: 'logical' | 'visual') => void
  // ★ M1 ④：Typora 式空行（普通段落 Enter 插空行=真·新段落；默认关，D11 / §5.2）
  typoraBlankLine: boolean
  onTyporaBlankLineChange: (enabled: boolean) => void
  // 编辑器行高/内边距
  editorLineHeight: number
  editorPadding: number
  onEditorLineHeightChange: (value: number) => void
  onEditorPaddingChange: (value: number) => void
  // 缩略图（minimap）
  showMinimap: boolean
  onShowMinimapChange: (enabled: boolean) => void
  // 主题体系（v1.4.0）：模式（日间/夜间/跟随系统）× 日间/夜间配色方案
  themeMode: 'light' | 'dark' | 'system'
  onThemeModeChange: (mode: 'light' | 'dark' | 'system') => void
  dayScheme: string
  onDaySchemeChange: (scheme: string) => void
  nightScheme: string
  onNightSchemeChange: (scheme: string) => void
  // v1.4.0：显示系统原生标题栏（Telegram「显示系统窗口」同款，重启生效）
  showSystemWindow: boolean
  onShowSystemWindowChange: (enabled: boolean) => void
  indentType: 'space' | 'tab'
  indentSize: number
  onIndentTypeChange: (e: React.ChangeEvent<HTMLSelectElement>) => void
  onIndentSizeChange: (e: React.ChangeEvent<HTMLSelectElement>) => void

  // === 外观设置 ===
  fontEn: string
  fontCn: string
  fontSize: number
  fontSplit: boolean
  systemFonts: string[]
  uiScale: number
  uiScalePreview: number
  // v2 (port of upstream v1.3.2): the font pickers are FontSelect components;
  // the callbacks receive the font name directly instead of a select event
  onFontEnChange: (font: string) => void
  onFontCnChange: (font: string) => void
  onFontSizeChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onFontSplitChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onUiScaleChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  onApplyUiScale: (scale: number) => void
  // 导航栏按钮显示/隐藏配置（6 个开关：pin/color/newBtn/copy/notes/settings）
  navbarButtons: {
    pin: boolean
    color: boolean
    newBtn: boolean
    copy: boolean
    notes: boolean
    settings: boolean
    // v1.3.0 需求 3：最近打开文件按钮
    recentFiles: boolean
    // v1.3.0 后续 3：复制文件路径按钮
    copyPath: boolean
  }
  onNavbarButtonChange: (key: string, enabled: boolean) => void

  // === 快捷键设置 ===
  toggleShortcut: string
  toggleShortcutInput: string
  newShortcut: string
  newShortcutInput: string
  copyShortcut: string
  copyShortcutInput: string
  // v1.3.0 需求 3：历史文件面板快捷键
  recentFilesShortcut: string
  recentFilesShortcutInput: string
  // v1.3.0 需求 3：历史文件面板快捷键 handlers
  onSaveRecentFilesShortcut: () => void
  onResetRecentFilesShortcut: () => void
  onClearRecentFilesShortcut: () => void
  recordingTarget: ShortcutTarget | null
  // setRecordingTarget 的类型签名，兼容直接传值和函数式更新两种用法
  onSetRecordingTarget: (target: ShortcutTarget | null | ((prev: ShortcutTarget | null) => ShortcutTarget | null)) => void
  onShortcutKeyDown: (e: React.KeyboardEvent) => void
  onSaveToggleShortcut: () => void
  onSaveNewShortcut: () => void
  onSaveCopyShortcut: () => void
  onResetToggleShortcut: () => void
  onResetNewShortcut: () => void
  onResetCopyShortcut: () => void
  onClearToggleShortcut: () => void
  onClearNewShortcut: () => void
  onClearCopyShortcut: () => void

  // === 调试设置 ===
  debugMode: boolean
  debugLogs: string[]
  onDebugModeChange: (enabled: boolean) => void
  onClearDebugLogs: () => void
  // v1.1.0：调试面板显示开关（管理标签页内）
  showDebugTab: boolean
  onShowDebugTabChange: (enabled: boolean) => void
  // v1.1.0：序号补全开关（管理标签页→高级中启用）
  enableSequenceSuggestion: boolean
  onEnableSequenceSuggestionChange: (enabled: boolean) => void
  // v1.1.0：序号补全接受方式（方案 B：仅 Tab/Enter，移除"继续输入即接受"）
  seqAcceptOnTab: boolean
  seqAcceptOnEnter: boolean
  onSeqAcceptModeChange: (mode: 'tab' | 'enter', enabled: boolean) => void
  // v1.2.0 P0-A：链接点击行为（direct=直接打开，ask=弹窗询问）
  linkClickBehavior: 'direct' | 'ask'
  onLinkClickBehaviorChange: (behavior: 'direct' | 'ask') => void
  // v1.2.0 P0-B：可选文件关联分组列表及状态切换回调
  // ★ M7：主进程 name/description 为英文兜底（IPC 契约冻结 §10.1）；渲染层按 id 用
  //   t('settings.fileAssoc.groups.<id>.name'/'.desc')，缺键回落英文兜底。
  //   linuxUnsupportedExts 仅 Linux 出现：无 freedesktop MIME 类型的后缀。
  fileAssociationGroups: Array<{ id: string; name: string; description: string; exts: string[]; enabled: boolean; linuxUnsupportedExts?: string[] }>
  // ★ M7：返回 IPC 结果（失败时面板按 ResultCode 显示页内错误；void 为兼容旧用法）
  onFileAssociationGroupChange: (groupId: string, enabled: boolean) => Promise<{ success: boolean; error?: string } | void> | void
  // ★ M7：清除全部文件关联（面板仅在 runtimeStatus.fileAssociationSupported 时提供入口）
  onClearFileAssociations?: () => Promise<{ success: boolean; error?: string }>
  // ★ M7：getRuntimeStatus 运行态（App 打开设置页时拉取；null / 缺省按保守默认渲染）
  runtimeStatus?: RuntimeStatus | null
  // ★ M7：快捷键冲突页内提示（App 侧冲突检测产出；替代原生 alert）
  shortcutConflictNotice?: string | null

  // === 工作区与标签管理 ===
  workspaces: Workspace[]
  tags: Tag[]
  defaultWorkspaceId: string
  // 工作区操作回调
  onRenameWorkspace: (id: string, name: string) => void
  onUpdateWorkspaceIcon: (id: string, icon: string) => void
  onDeleteWorkspace: (id: string, name: string) => void
  onSetDefaultWorkspace: (workspaceId: string) => void
  // 标签操作回调
  onRenameTag: (id: string, name: string) => void
  onUpdateTagColor: (id: string, color: string) => void
  onDeleteTag: (id: string, name: string) => void

  // === M5 L0 语法包管理（全部可选；不传 runtime 时 SyntaxPacksContainer 默认自管）===
  // 下轮 App 接线：App 持 syntaxRuntime 单源 + onSyntaxRefresh，传入即切换为受控单源。
  syntaxRuntime?: SyntaxPacksRuntime
  syntaxFused?: Record<string, string>
  syntaxRecheckInfo?: Record<string, SyntaxRecheckInfo>
  onSyntaxRefresh?: () => void | Promise<void>
  onSyntaxRecheck?: (ruleKey: string) => void
  /** P1-1：与模块 analyzer 同时钟（performance.now 基准）；透传面板冷却倒计时用 */
  syntaxNow?: () => number
}

/**
 * 设置面板组件
 *
 * 包含 6 个设置标签页：
 *   - general（常规）：语言、置顶、关闭行为、草稿清理、开机自启、失焦隐藏、缩进
 *   - appearance（外观）：主题、英文字体、中文字体、字体分离、字号、UI 缩放
 *   - editor（编辑器）：行号、缩略图、行高、内边距
 *   - shortcuts（快捷键）：显隐窗口 / 新建 / 复制 三个快捷键的录制和保存
 *   - management（管理）：工作区管理 + 标签管理（子标签切换）
 *   - debug（调试）：调试模式开关、调试日志查看
 */
export function SettingsPanel(props: SettingsPanelProps) {
  const { t } = useTranslation()
  const tabsRef = useRef<HTMLDivElement>(null)
  const tabsIndicatorRef = useRef<HTMLDivElement>(null)
  const [managementSubTab, setManagementSubTab] = useState<'workspace' | 'tag' | 'advanced' | 'fileAssociation' | 'syntaxPacks'>('workspace')
  // P1-2：语法包 ErrorBoundary 重置键——存储重置成功后递增，强制重建 ErrorBoundary（清 failed 态恢复面板）
  const [syntaxResetKey, setSyntaxResetKey] = useState(0)
  // P2-1：重置存储两步确认——首击仅进入页内确认态，「确认重置」才真正调用 reset（不用原生 confirm）
  const [syntaxResetConfirm, setSyntaxResetConfirm] = useState(false)
  // v1.1.1：异常日志路径（设置→管理→高级中显示，用户可快速跳转到日志目录）
  const [logsPath, setLogsPath] = useState('')
  // ★ M7（D-M7-12c）：启用动态分组前的页内确认态（取消零写入——未确认不调 IPC）
  const [pendingFileAssocGroup, setPendingFileAssocGroup] = useState<{ id: string } | null>(null)
  // ★ M7：文件关联操作失败态（按 ResultCode 显示 settings.errors.<code> 页内提示）
  const [fileAssocError, setFileAssocError] = useState<string | null>(null)
  // ★ M7：清除文件关联的两步确认态（仅 fileAssociationSupported 时可进入）
  const [fileAssocClearConfirm, setFileAssocClearConfirm] = useState(false)
  // ★ M7（D-M7-10）：快捷键失败置顶提示的「去修改」引导——切到 shortcuts tab 后聚焦首个快捷键输入
  const [shortcutFocusPending, setShortcutFocusPending] = useState(false)
  const toggleShortcutInputRef = useRef<HTMLInputElement | null>(null)
  // 运行态（IPC 失败 / 未取到 → 保守默认：全 false / 不支持，不崩）
  const runtimeStatus = props.runtimeStatus ?? FALLBACK_RUNTIME_STATUS
  const loginItemUnsupported = isLoginItemUnsupported(runtimeStatus)
  // ★ M7 终审（B-P2-3）：拉取+重试都失败 → 未知态；置顶提示且不隐藏手动入口
  const runtimeUnavailable = props.runtimeStatus?.unavailable === true
  // ★ M7：失败码 → 页内文案（未知码回落 settings.errors.UNKNOWN）
  const fileAssocErrorText = fileAssocError
    ? t(`settings.errors.${fileAssocError}`, { defaultValue: t('settings.errors.UNKNOWN') })
    : null

  // ★ M7：分组开关入口——启用先进页内确认（零写入），停用直通
  const handleFileAssocToggle = (groupId: string, enabled: boolean) => {
    setFileAssocError(null)
    if (enabled) {
      setPendingFileAssocGroup({ id: groupId })
      return
    }
    void runFileAssocToggle(groupId, false)
  }

  // ★ M7：真正调 IPC；失败按返回的 ResultCode 显示页内错误（USER_CANCELLED 静默）
  const runFileAssocToggle = async (groupId: string, enabled: boolean) => {
    const result = await props.onFileAssociationGroupChange(groupId, enabled)
    setPendingFileAssocGroup(null)
    if (result && result.success === false && result.error && result.error !== ResultCode.USER_CANCELLED) {
      setFileAssocError(result.error)
    }
  }

  // ★ M7：清除全部文件关联（两步确认后调用；失败同样按 ResultCode 提示）
  const handleFileAssocClear = async () => {
    if (!props.onClearFileAssociations) return
    setFileAssocError(null)
    const result = await props.onClearFileAssociations()
    setFileAssocClearConfirm(false)
    if (result && result.success === false && result.error && result.error !== ResultCode.USER_CANCELLED) {
      setFileAssocError(result.error)
    }
  }

  // ★ M7：置顶提示的「去快捷键设置修改」——切 tab 后聚焦首个快捷键输入框
  const goToShortcutSetting = () => {
    props.onTabChange('shortcuts')
    setShortcutFocusPending(true)
  }

  useEffect(() => {
    if (props.activeTab === 'shortcuts' && shortcutFocusPending) {
      const input = toggleShortcutInputRef.current
      if (input) {
        input.scrollIntoView({ block: 'center' })
        input.focus()
      }
      setShortcutFocusPending(false)
    }
  }, [props.activeTab, shortcutFocusPending])

  // 加载日志路径（组件挂载时异步获取）
  useEffect(() => {
    window.electronAPI.getLogsPath().then(setLogsPath)
  }, [])

  // 打开日志文件夹
  const handleOpenLogsFolder = () => {
    window.electronAPI.openLogsFolder()
  }

  // 标签栏滚轮水平滚动：鼠标滚轮垂直滚动转换为水平滚动
  const handleTabsWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY !== 0) {
      e.currentTarget.scrollLeft += e.deltaY
    }
  }

  // 滑动指示器：相对于 tabs 内容定位（加 scrollLeft），指示器随 tabs 一起滚动
  // 指示器在 tabs 容器内部，滚动时自动跟随，无需 scroll 事件监听
  const updateIndicator = () => {
    const tabs = tabsRef.current
    const indicator = tabsIndicatorRef.current
    if (!tabs || !indicator) return
    const activeBtn = tabs.querySelector<HTMLButtonElement>('.settings-tab.active')
    if (!activeBtn) return
    // 指示器在 tabs 容器内部，使用 offsetLeft 直接获取按钮在内容中的位置
    const left = activeBtn.offsetLeft
    indicator.style.transform = `translateX(${left}px)`
    indicator.style.width = `${activeBtn.offsetWidth}px`
  }

  useEffect(() => {
    updateIndicator()
    // 切换 tab 时滚动到可见区域
    const tabs = tabsRef.current
    if (!tabs) return
    const activeBtn = tabs.querySelector<HTMLButtonElement>('.settings-tab.active')
    if (!activeBtn) return
    const tabsRect = tabs.getBoundingClientRect()
    const btnRect = activeBtn.getBoundingClientRect()
    if (btnRect.left < tabsRect.left) {
      tabs.scrollLeft -= (tabsRect.left - btnRect.left + 8)
    } else if (btnRect.right > tabsRect.right) {
      tabs.scrollLeft += (btnRect.right - tabsRect.right + 8)
    }
  }, [props.activeTab])

  // 窗口尺寸变化时重新定位指示器
  useEffect(() => {
    const ro = new ResizeObserver(() => updateIndicator())
    if (tabsRef.current) ro.observe(tabsRef.current)
    return () => ro.disconnect()
  }, [])

  return (
    <div className="panel settings-panel">
      <div className="panel-header">
        <h3>{t('settings.title')}</h3>
        <div className="settings-tabs-wrapper">
          <div className="settings-tabs" onWheel={handleTabsWheel} ref={tabsRef}>
            <button
              className={`settings-tab ${props.activeTab === 'general' ? 'active' : ''}`}
              onClick={() => props.onTabChange('general')}
              data-tab="general"
            >
              <span className="tab-text">{t('settings.tabGeneral', '常规')}</span>
            </button>
            <button
              className={`settings-tab ${props.activeTab === 'appearance' ? 'active' : ''}`}
              onClick={() => props.onTabChange('appearance')}
              data-tab="appearance"
            >
              <span className="tab-text">{t('settings.tabAppearance', '外观')}</span>
            </button>
            <button
              className={`settings-tab ${props.activeTab === 'editor' ? 'active' : ''}`}
              onClick={() => props.onTabChange('editor')}
              data-tab="editor"
            >
              <span className="tab-text">{t('settings.tabEditor', '编辑器')}</span>
            </button>
            <button
              className={`settings-tab ${props.activeTab === 'shortcuts' ? 'active' : ''}`}
              onClick={() => props.onTabChange('shortcuts')}
              data-tab="shortcuts"
            >
              <span className="tab-text">{t('settings.tabShortcuts', '快捷键')}</span>
            </button>
            <button
              className={`settings-tab ${props.activeTab === 'management' ? 'active' : ''}`}
              onClick={() => props.onTabChange('management')}
              data-tab="management"
            >
              <span className="tab-text">{t('settings.tabManagement', '管理')}</span>
            </button>
            {props.showDebugTab && (
              <button
                className={`settings-tab ${props.activeTab === 'debug' ? 'active' : ''}`}
                onClick={() => props.onTabChange('debug')}
                data-tab="debug"
              >
                <span className="tab-text">{t('settings.tabDebug', 'Debug')}</span>
              </button>
            )}
            <div className="settings-tabs-indicator" ref={tabsIndicatorRef} />
          </div>
          <div className="settings-tabs-scroll-fade-left" />
          <div className="settings-tabs-scroll-fade-right" />
        </div>
      </div>

      {/* ★ M7（D-M7-10）：快捷键注册失败 → 打开设置页即置顶提示（含按键组合 + 引导；
          role=status / aria-live=polite，不阻断面板其余内容） */}
      {runtimeUnavailable && (
        <div className="m7-runtime-unavailable-notice-wrap" style={{ padding: '0 12px 8px' }}>
          <InlineNotice kind="error" message={t('settings.runtimeStatus.unavailable')} />
        </div>
      )}
      {runtimeStatus.shortcutRegistrationFailed && (
        <div className="m7-shortcut-failed-notice-wrap" style={{ padding: '0 12px 8px' }}>
          <InlineNotice
            kind="status"
            message={t('settings.shortcut.registrationFailed', { accel: runtimeStatus.shortcutAccelerator })}
          />
          <button
            type="button"
            className="btn-secondary m7-shortcut-goto-btn"
            style={{ marginTop: 6 }}
            onClick={goToShortcutSetting}
          >
            {t('settings.shortcut.goToShortcuts')}
          </button>
        </div>
      )}

      <div className="panel-content">

        {/* === 通用 Tab === */}
        {props.activeTab === 'general' && (
          <>
            <div className="settings-item">
              <div className="settings-label">{t('settings.language')}</div>
              <select
                className="settings-select settings-select-full"
                value={props.language}
                onChange={props.onLanguageChange}
              >
                <option value="zh-CN">简体中文</option>
                <option value="zh-TW">繁體中文</option>
                <option value="en">English</option>
                <option value="ja">日本語</option>
                <option value="ko">한국어</option>
                <option value="de">Deutsch</option>
                <option value="fr">Français</option>
                <option value="es">Español</option>
                <option value="pt-BR">Português (Brasil)</option>
                <option value="ru">Русский</option>
                <option value="it">Italiano</option>
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.alwaysOnTop')}</div>
                  <div className="setting-description">
                    {t('settings.alwaysOnTopDesc')}
                  </div>
                </div>
                <label className="switch" htmlFor="always-on-top-toggle">
                  <input
                    id="always-on-top-toggle"
                    type="checkbox"
                    checked={props.alwaysOnTop}
                    onChange={props.onAlwaysOnTopChange}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.showSystemWindow', '显示系统窗口')}</div>
                  <div className="setting-description">
                    {t('settings.showSystemWindowDesc', '由 Windows 绘制原生最小化/最大化/关闭按钮并叠加在应用顶栏右上角（重启应用后生效）；关闭时使用应用内置 WinUI 3 风格按钮')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.showSystemWindow}
                    onChange={(e) => props.onShowSystemWindowChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.closeLastWindowBehavior', '关闭最后一个窗口时')}</div>
              <div className="setting-description" style={{ marginBottom: 8 }}>
                {t('settings.closeLastWindowBehaviorDesc', '当关闭最后一个窗口时，选择应用的行为')}
              </div>
              <select
                className="settings-select settings-select-full"
                value={props.closeLastWindowBehavior}
                onChange={props.onCloseLastWindowBehaviorChange}
              >
                <option value="hide">{t('settings.closeBehaviorHide', '隐藏到托盘（推荐）')}</option>
                <option value="confirm">{t('settings.closeBehaviorConfirm', '弹窗确认退出')}</option>
                <option value="quit">{t('settings.closeBehaviorQuit', '直接退出应用')}</option>
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.draftTtlDays', '草稿自动清理时长')}</div>
              <div className="setting-description" style={{ marginBottom: 8 }}>
                {t('settings.draftTtlDaysDesc', '草稿创建后超过此时长将自动永久删除')}
              </div>
              <select
                className="settings-select settings-select-full"
                value={props.draftTtlDays}
                onChange={props.onDraftTtlDaysChange}
              >
                <option value={1}>{t('settings.draftTtl1Day', '1 天')}</option>
                <option value={2}>{t('settings.draftTtl2Days', '2 天')}</option>
                <option value={3}>{t('settings.draftTtl3Days', '3 天（推荐）')}</option>
                <option value={7}>{t('settings.draftTtl1Week', '1 周')}</option>
                <option value={30}>{t('settings.draftTtl1Month', '1 个月')}</option>
                <option value={365}>{t('settings.draftTtl1Year', '1 年')}</option>
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.autoLaunch', '开机自启')}</div>
                  <div className="setting-description">
                    {/* ★ M7（D-M7-11）：Linux 不支持 → 说明「Linux 版暂不支持」，行保留不隐藏 */}
                    {loginItemUnsupported ? t('settings.loginItem.linuxUnsupported') : t('settings.autoLaunchDesc', '系统开机时自动启动 OncePad')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.autoLaunch}
                    disabled={loginItemUnsupported}
                    onChange={(e) => props.onAutoLaunchChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
              {props.autoLaunch && (
                <div className="settings-row" style={{ marginTop: 8 }}>
                  <span className="setting-description">{t('settings.autoLaunchHidden', '启动后隐藏到后台')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.autoLaunchHidden}
                      disabled={loginItemUnsupported}
                      onChange={(e) => props.onAutoLaunchHiddenChange(e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
              )}
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.blurToHide', '失焦自动隐藏')}</div>
                  <div className="setting-description">
                    {t('settings.blurToHideDesc', '窗口失去焦点时自动隐藏到托盘')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.blurToHide}
                    onChange={(e) => props.onBlurToHideChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.copyOnHide')}</div>
                  <div className="setting-description">
                    {t('settings.copyOnHideDesc')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.copyOnHide}
                    onChange={(e) => props.onCopyOnHideChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.autoLoadHeavy')}</div>
                  <div className="setting-description">
                    {t('settings.autoLoadHeavyDesc')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.autoLoadHeavy}
                    onChange={(e) => props.onAutoLoadHeavyChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>

            {/* ★ M2-c：手动加载入口（§7.3）—— 仅在「自动加载重内容」关闭时显示；
                打开时不渲染（自动加载已覆盖，不留误导性提示）。M2 不注册 loader，
                点「加载」后能力经状态机转 unavailable（本构建未提供）；M3/M4/M7
                注入真实 loader 后，同一入口即有真实渲染效果，无需改动此处。 */}
            {!props.autoLoadHeavy && (
              <div className="settings-item settings-lazy-manual">
                <div className="settings-label">{t('settings.lazyLoadManual')}</div>
                {LAZY_FEATURE_ORDER.map((id) => {
                  const state = props.lazyFeatureStates[id]
                  return (
                    <div className="settings-row lazy-manual-row" key={id}>
                      <div className="lazy-manual-info">
                        <div className="settings-label">{t(LAZY_FEATURE_LABEL_KEY[id])}</div>
                        <div className="setting-description lazy-feature-status" aria-live="polite">
                          {state.status === 'failed' && state.reason
                            ? t('settings.lazyStatusFailedReason', { reason: state.reason })
                            : t(LAZY_STATUS_LABEL_KEY[state.status])}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-secondary lazy-load-btn"
                        disabled={state.status === 'loading'}
                        onClick={() => props.onLazyLoad(id)}
                        aria-label={`${t(LAZY_FEATURE_LABEL_KEY[id])} · ${t('settings.lazyLoadNow')}`}
                      >
                        {t('settings.lazyLoadNow')}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}

        {/* === 外观 Tab === */}
        {props.activeTab === 'appearance' && (
          <>
            <div className="settings-item">
              <div className="settings-label">{t('settings.theme', '主题模式')}</div>
              <select
                className="settings-select settings-select-full"
                value={props.themeMode}
                onChange={(e) => props.onThemeModeChange(e.target.value as 'light' | 'dark' | 'system')}
              >
                <option value="light">{t('settings.themeLight', '日间模式')}</option>
                <option value="dark">{t('settings.themeDark', '夜间模式')}</option>
                <option value="system">{t('settings.themeModeSystem', '跟随系统')}</option>
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.dayScheme', '日间配色')}</div>
              <select
                className="settings-select settings-select-full"
                value={props.dayScheme}
                onChange={(e) => props.onDaySchemeChange(e.target.value)}
              >
                <option value="default">{t('settings.daySchemeDefault', '默认日间（原版偏蓝）')}</option>
                {COLOR_SCHEMES.filter((id) => id !== 'default').map((id) => (
                  <option key={id} value={id}>{t(`settings.scheme_${id}`, id)}</option>
                ))}
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.nightScheme', '夜间配色')}</div>
              <select
                className="settings-select settings-select-full"
                value={props.nightScheme}
                onChange={(e) => props.onNightSchemeChange(e.target.value)}
              >
                <option value="default">{t('settings.nightSchemeDefault', '默认夜间（原版深蓝）')}</option>
                {COLOR_SCHEMES.filter((id) => id !== 'default').map((id) => (
                  <option key={id} value={id}>{t(`settings.scheme_${id}`, id)}</option>
                ))}
              </select>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.fontEn')}</div>
              {/* v2 (port of upstream v1.3.2): searchable font picker replaces the native select */}
              <FontSelect
                value={props.fontEn}
                fonts={props.systemFonts}
                onChange={props.onFontEnChange}
                previewFallback="monospace"
                noMatchText={t('settings.fontNoMatch')}
              />
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.fontCn')}</div>
              <FontSelect
                value={props.fontCn}
                fonts={props.systemFonts}
                onChange={props.onFontCnChange}
                previewFallback="sans-serif"
                noMatchText={t('settings.fontNoMatch')}
              />
              <div className="shortcut-hint">
                {t('settings.fontCnHint')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.fontSplit')}</div>
                  <div className="setting-description">
                    {t('settings.fontSplitHint')}
                  </div>
                </div>
                <label className="switch" htmlFor="font-split-toggle">
                  <input
                    id="font-split-toggle"
                    type="checkbox"
                    checked={props.fontSplit}
                    onChange={props.onFontSplitChange}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.fontSize')}</div>
              <div className="settings-row">
                <input
                  type="range"
                  min="12"
                  max="24"
                  step="1"
                  value={props.fontSize}
                  onChange={props.onFontSizeChange}
                  className="font-size-slider"
                />
                <span className="font-size-value">{props.fontSize}px</span>
              </div>
              <div className="shortcut-hint">
                {t('settings.fontSizeHint')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.uiScale')}</div>
              <div className="settings-row">
                <input
                  type="range"
                  min="80"
                  max="200"
                  step="10"
                  value={props.uiScalePreview}
                  onChange={props.onUiScaleChange}
                  onMouseUp={() => props.onApplyUiScale(props.uiScalePreview)}
                  onTouchEnd={() => props.onApplyUiScale(props.uiScalePreview)}
                  className="font-size-slider"
                />
                <span className="font-size-value">{props.uiScalePreview}%</span>
              </div>
              <div className="shortcut-hint">
                {t('settings.uiScaleHint')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.navbarButtons', '导航栏按钮')}</div>
              <div className="setting-description">
                {t('settings.navbarButtonsDesc', '自定义标题栏上显示的按钮，关闭后对应按钮将隐藏')}
              </div>
              <div className="navbar-buttons-grid">
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarPin', '收藏')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.pin}
                      onChange={(e) => props.onNavbarButtonChange('pin', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarColor', '颜色标记')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.color}
                      onChange={(e) => props.onNavbarButtonChange('color', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarNew', '新建')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.newBtn}
                      onChange={(e) => props.onNavbarButtonChange('newBtn', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarCopy', '复制')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.copy}
                      onChange={(e) => props.onNavbarButtonChange('copy', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarNotes', '笔记列表')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.notes}
                      onChange={(e) => props.onNavbarButtonChange('notes', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarRecentFiles', '最近打开文件')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.recentFiles}
                      onChange={(e) => props.onNavbarButtonChange('recentFiles', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle">
                  <span>{t('settings.navbarCopyPath', '复制文件路径')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={props.navbarButtons.copyPath}
                      onChange={(e) => props.onNavbarButtonChange('copyPath', e.target.checked)}
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
                <label className="navbar-button-toggle navbar-button-locked">
                  <span>{t('settings.navbarSettings', '设置')}</span>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={true}
                      disabled
                    />
                    <span className="switch-slider" />
                  </label>
                </label>
              </div>
              <div className="shortcut-hint" style={{ marginTop: 8 }}>
                {t('settings.navbarSettingsLocked', '设置按钮为入口保护，不可隐藏（防止隐藏后无法恢复）')}
              </div>
            </div>
          </>
        )}

        {/* === 编辑器 Tab === */}
        {props.activeTab === 'editor' && (
          <>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.showLineNumbers', '显示行号')}</div>
                  <div className="setting-description">
                    {t('settings.showLineNumbersDesc', '在编辑区最左侧显示行号，方便代码类文件阅读')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.showLineNumbers}
                    onChange={(e) => props.onShowLineNumbersChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
              {props.showLineNumbers && (
                <div className="settings-row" style={{ marginTop: 12 }}>
                  <div>
                    <div className="settings-label">{t('settings.lineNumberMode', '行号模式')}</div>
                    <div className="setting-description">
                      {t('settings.lineNumberModeDesc', '选择行号的计算方式')}
                    </div>
                  </div>
                  <select
                    className="settings-select"
                    value={props.lineNumberMode}
                    onChange={(e) => props.onLineNumberModeChange(e.target.value as 'logical' | 'visual')}
                  >
                    <option value="logical">{t('settings.lineNumberLogical', '逻辑行号')}</option>
                    <option value="visual">{t('settings.lineNumberVisual', '视觉行号')}</option>
                  </select>
                </div>
              )}
              {props.showLineNumbers && (
                <div className="shortcut-hint" style={{ marginTop: 8 }}>
                  {props.lineNumberMode === 'logical'
                    ? t('settings.lineNumberLogicalHint', '按换行符分割行号，不回车算同一行。适合代码编辑。')
                    : t('settings.lineNumberVisualHint', '按显示行数编号，软换行后每行都有行号。适合阅读长文本。')}
                </div>
              )}
            </div>
            {/* ★ M1 ④：Typora 式空行（默认关，D11 / §5.2；同时影响 Enter 插入与预览 breaks） */}
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.typoraBlankLine', 'Typora 式空行')}</div>
                  <div className="setting-description">
                    {t('settings.typoraBlankLineDesc', '开启后，在普通段落按回车将插入一个空行（真正的新段落）；关闭时只插入单个换行符（OncePad 默认习惯）')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.typoraBlankLine}
                    onChange={(e) => props.onTyporaBlankLineChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">
                    {t('settings.showMinimap', '缩略图')}
                    <span className="experimental-badge">{t('settings.experimental', '试验性')}</span>
                  </div>
                  <div className="setting-description">
                    {t('settings.showMinimapDesc', '在编辑区右侧显示文档缩略图，点击或拖动可快速跳转')}
                    <br />
                    <span className="setting-warning">
                      {t('settings.showMinimapWarning', '此功能仍在开发中，缩略图定位可能存在偏差，后续版本将持续优化')}
                    </span>
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.showMinimap}
                    onChange={(e) => props.onShowMinimapChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.editorLineHeight', '编辑器行高')}</div>
              <div className="settings-row">
                <input
                  type="range"
                  min="1.2"
                  max="2.4"
                  step="0.1"
                  value={props.editorLineHeight}
                  onChange={(e) => props.onEditorLineHeightChange(Number(e.target.value))}
                  className="font-size-slider"
                />
                <span className="font-size-value">{props.editorLineHeight.toFixed(1)}</span>
              </div>
              <div className="shortcut-hint">
                {t('settings.editorLineHeightHint', '调整编辑器文本行间距，值越大行距越宽')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.editorPadding', '编辑器内边距')}</div>
              <div className="settings-row">
                <input
                  type="range"
                  min="8"
                  max="48"
                  step="4"
                  value={props.editorPadding}
                  onChange={(e) => props.onEditorPaddingChange(Number(e.target.value))}
                  className="font-size-slider"
                />
                <span className="font-size-value">{props.editorPadding}px</span>
              </div>
              <div className="shortcut-hint">
                {t('settings.editorPaddingHint', '调整编辑器内容与边缘的距离')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.indent')}</div>
              <div className="settings-row" style={{ marginBottom: 8 }}>
                <span className="setting-description">{t('settings.indentType')}</span>
                <select
                  className="settings-select"
                  value={props.indentType}
                  onChange={props.onIndentTypeChange}
                >
                  <option value="space">{t('settings.spaces')}</option>
                  <option value="tab">{t('settings.tab')}</option>
                </select>
              </div>
              <div className="settings-row">
                <span className="setting-description">{t('settings.indentSize')}</span>
                <select
                  className="settings-select"
                  value={props.indentSize}
                  onChange={props.onIndentSizeChange}
                >
                  <option value={2}>2</option>
                  <option value={4}>4</option>
                  <option value={6}>6</option>
                  <option value={8}>8</option>
                </select>
              </div>
            </div>
            {/* v1.2.0 P0-A：链接点击行为设置 */}
            <div className="settings-item">
              <div className="settings-label">{t('settings.linkClickBehavior', '链接点击行为')}</div>
              <div className="setting-description" style={{ marginBottom: 8 }}>
                {t('settings.linkClickBehaviorDesc', '点击 Markdown 预览区中的链接时，选择打开方式')}
              </div>
              <select
                className="settings-select settings-select-full"
                value={props.linkClickBehavior}
                onChange={(e) => props.onLinkClickBehaviorChange(e.target.value as 'direct' | 'ask')}
              >
                <option value="direct">{t('settings.linkClickDirect', '直接使用系统浏览器打开（推荐）')}</option>
                <option value="ask">{t('settings.linkClickAsk', '弹窗询问后再打开')}</option>
              </select>
            </div>
            {/* v1.1.0：序号补全（VS Code 风格 inline suggestion）*/}
            <div className="settings-item">
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t('settings.enableSequenceSuggestion', '序号补全')}</div>
                  <div className="setting-description">
                    {t('settings.enableSequenceSuggestionHint', '在行首输入序号（如 1. / a. / ① / -）后按回车，下一行将显示半透明序号预览。按 Tab 或 Enter 接受，Backspace/Esc 取消。')}
                  </div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={props.enableSequenceSuggestion}
                    onChange={(e) => props.onEnableSequenceSuggestionChange(e.target.checked)}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
              {/* v1.1.0：接受方式子开关（仅在总开关开启时显示）*/}
              {props.enableSequenceSuggestion && (
                <div className="seq-accept-modes">
                  <div className="settings-label seq-accept-label">
                    {t('settings.seqAcceptMode', '接受方式')}
                  </div>
                  <div className="setting-description seq-accept-hint">
                    {t('settings.seqAcceptModeHint', '选择接受序号补全建议的按键方式（可多选）：')}
                  </div>
                  <div className="seq-accept-option">
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={props.seqAcceptOnTab}
                        onChange={(e) => props.onSeqAcceptModeChange('tab', e.target.checked)}
                      />
                      <span className="switch-slider" />
                    </label>
                    <span className="seq-accept-option-text">
                      {t('settings.seqAcceptOnTab', 'Tab 接受')}
                      <span className="seq-accept-option-desc">
                        {t('settings.seqAcceptOnTabDesc', '按 Tab 键接受建议')}
                      </span>
                    </span>
                  </div>
                  <div className="seq-accept-option">
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={props.seqAcceptOnEnter}
                        onChange={(e) => props.onSeqAcceptModeChange('enter', e.target.checked)}
                      />
                      <span className="switch-slider" />
                    </label>
                    <span className="seq-accept-option-text">
                      {t('settings.seqAcceptOnEnter', 'Enter 接受')}
                      <span className="seq-accept-option-desc">
                        {t('settings.seqAcceptOnEnterDesc', '按 Enter 键接受建议（默认关闭，避免与列表结束行为冲突）')}
                      </span>
                    </span>
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* === 快捷键 Tab === */}
        {props.activeTab === 'shortcuts' && (
          <>
            {/* ★ M7：快捷键冲突页内提示（替代 App 侧原生 alert；role=alert 即时播报） */}
            {props.shortcutConflictNotice && (
              <InlineNotice kind="error" message={props.shortcutConflictNotice} />
            )}
            <div className="settings-item">
              <div className="settings-label">{t('settings.toggleWindow')}</div>
              <div className="shortcut-current">
                {t('settings.current')} <code>{props.toggleShortcut}</code>
              </div>
              <input
                type="text"
                className={`shortcut-input ${props.recordingTarget === 'toggle' ? 'recording' : ''}`}
                value={props.recordingTarget === 'toggle' ? t('settings.pressKeys') : props.toggleShortcutInput}
                onKeyDown={props.onShortcutKeyDown}
                onFocus={() => props.onSetRecordingTarget('toggle')}
                onBlur={() => props.onSetRecordingTarget((t) => (t === 'toggle' ? null : t))}
                readOnly
                placeholder={t('settings.clickToRecord')}
                ref={toggleShortcutInputRef}
              />
              <div className="shortcut-actions">
                <button
                  className="btn-save"
                  onClick={props.onSaveToggleShortcut}
                  disabled={props.toggleShortcutInput === props.toggleShortcut || !props.toggleShortcutInput.trim()}
                >
                  {t('settings.save')}
                </button>
                <button className="btn-secondary" onClick={props.onResetToggleShortcut}>
                  {t('settings.resetDefault')}
                </button>
                <button className="btn-secondary" onClick={props.onClearToggleShortcut}>
                  {t('settings.clear')}
                </button>
              </div>
              <div className="shortcut-hint">
                {t('settings.toggleWindowHint')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.new')}</div>
              <div className="shortcut-current">
                {t('settings.current')} <code>{props.newShortcut || t('settings.notSet', '未设置')}</code>
              </div>
              <input
                type="text"
                className={`shortcut-input ${props.recordingTarget === 'new' ? 'recording' : ''}`}
                value={props.recordingTarget === 'new' ? t('settings.pressKeys') : props.newShortcutInput}
                onKeyDown={props.onShortcutKeyDown}
                onFocus={() => props.onSetRecordingTarget('new')}
                onBlur={() => props.onSetRecordingTarget((t) => (t === 'new' ? null : t))}
                readOnly
                placeholder={t('settings.clickToRecord')}
              />
              <div className="shortcut-actions">
                <button
                  className="btn-save"
                  onClick={props.onSaveNewShortcut}
                  disabled={props.newShortcutInput === props.newShortcut}
                >
                  {t('settings.save')}
                </button>
                <button className="btn-secondary" onClick={props.onResetNewShortcut}>
                  {t('settings.resetDefault')}
                </button>
                <button className="btn-secondary" onClick={props.onClearNewShortcut}>
                  {t('settings.clear')}
                </button>
              </div>
              <div className="shortcut-hint">
                {t('settings.localHint')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.recentFilesShortcut', '历史打开文件面板快捷键')}</div>
              <div className="shortcut-current">
                {t('settings.current')} <code>{props.recentFilesShortcut || t('settings.notSet', '未设置')}</code>
              </div>
              <input
                type="text"
                className={`shortcut-input ${props.recordingTarget === 'recentFiles' ? 'recording' : ''}`}
                value={props.recordingTarget === 'recentFiles' ? t('settings.pressKeys') : props.recentFilesShortcutInput}
                onKeyDown={props.onShortcutKeyDown}
                onFocus={() => props.onSetRecordingTarget('recentFiles')}
                onBlur={() => props.onSetRecordingTarget((t) => (t === 'recentFiles' ? null : t))}
                readOnly
                placeholder={t('settings.clickToRecord')}
              />
              <div className="shortcut-actions">
                <button
                  className="btn-save"
                  onClick={props.onSaveRecentFilesShortcut}
                  disabled={props.recentFilesShortcutInput === props.recentFilesShortcut}
                >
                  {t('settings.save')}
                </button>
                <button className="btn-secondary" onClick={props.onResetRecentFilesShortcut}>
                  {t('settings.resetDefault')}
                </button>
                <button className="btn-secondary" onClick={props.onClearRecentFilesShortcut}>
                  {t('settings.clear')}
                </button>
              </div>
              <div className="shortcut-hint">
                {t('settings.recentFilesShortcutHint', '唤起历史打开文件命令面板（默认 Ctrl+Shift+O）')}
              </div>
            </div>
            <div className="settings-item">
              <div className="settings-label">{t('settings.copy')}</div>
              <div className="shortcut-current">
                {t('settings.current')} <code>{props.copyShortcut || t('settings.notSet', '未设置')}</code>
              </div>
              <input
                type="text"
                className={`shortcut-input ${props.recordingTarget === 'copy' ? 'recording' : ''}`}
                value={props.recordingTarget === 'copy' ? t('settings.pressKeys') : props.copyShortcutInput}
                onKeyDown={props.onShortcutKeyDown}
                onFocus={() => props.onSetRecordingTarget('copy')}
                onBlur={() => props.onSetRecordingTarget((t) => (t === 'copy' ? null : t))}
                readOnly
                placeholder={t('settings.clickToRecord')}
              />
              <div className="shortcut-actions">
                <button
                  className="btn-save"
                  onClick={props.onSaveCopyShortcut}
                  disabled={props.copyShortcutInput === props.copyShortcut}
                >
                  {t('settings.save')}
                </button>
                <button className="btn-secondary" onClick={props.onResetCopyShortcut}>
                  {t('settings.resetDefault')}
                </button>
                <button className="btn-secondary" onClick={props.onClearCopyShortcut}>
                  {t('settings.clear')}
                </button>
              </div>
              <div className="shortcut-hint">
                {t('settings.localHint')}
              </div>
            </div>
          </>
        )}

        {/* === 管理 Tab（工作区+标签，子标签切换）=== */}
        {props.activeTab === 'management' && (
          <>
            <div className="management-subtabs">
              <button
                className={`management-subtab ${managementSubTab === 'workspace' ? 'active' : ''}`}
                onClick={() => setManagementSubTab('workspace')}
              >
                {t('settings.tabWorkspace', '工作区')}
              </button>
              <button
                className={`management-subtab ${managementSubTab === 'tag' ? 'active' : ''}`}
                onClick={() => setManagementSubTab('tag')}
              >
                {t('settings.tabTag', '标签')}
              </button>
              <button
                className={`management-subtab ${managementSubTab === 'advanced' ? 'active' : ''}`}
                onClick={() => setManagementSubTab('advanced')}
              >
                {t('settings.tabAdvanced', '高级')}
              </button>
              <button
                className={`management-subtab ${managementSubTab === 'fileAssociation' ? 'active' : ''}`}
                onClick={() => setManagementSubTab('fileAssociation')}
              >
                {t('settings.tabFileAssociation', '文件关联')}
              </button>
              <button
                className={`management-subtab ${managementSubTab === 'syntaxPacks' ? 'active' : ''}`}
                onClick={() => setManagementSubTab('syntaxPacks')}
              >
                {t('settings.syntax.tabSyntaxPacks')}
              </button>
            </div>
            {managementSubTab === 'workspace' && (
              <WorkspaceManager
                workspaces={props.workspaces}
                defaultWorkspaceId={props.defaultWorkspaceId}
                onRenameWorkspace={props.onRenameWorkspace}
                onUpdateWorkspaceIcon={props.onUpdateWorkspaceIcon}
                onDeleteWorkspace={props.onDeleteWorkspace}
                onSetDefaultWorkspace={props.onSetDefaultWorkspace}
              />
            )}
            {managementSubTab === 'tag' && (
              <TagManager
                tags={props.tags}
                onRenameTag={props.onRenameTag}
                onUpdateTagColor={props.onUpdateTagColor}
                onDeleteTag={props.onDeleteTag}
              />
            )}
            {managementSubTab === 'advanced' && (
              <>
                <div className="settings-item">
                  <div className="settings-row">
                    <div>
                      <div className="settings-label">{t('settings.showDebugTab', '显示调试面板')}</div>
                      <div className="setting-description">
                        {t('settings.showDebugTabHint', '启用后将在设置面板显示 Debug 标签页，用于查看调试日志')}
                      </div>
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={props.showDebugTab}
                        onChange={(e) => props.onShowDebugTabChange(e.target.checked)}
                      />
                      <span className="switch-slider" />
                    </label>
                  </div>
                </div>
                {/* v1.1.1：异常日志入口 */}
                <div className="settings-item">
                  <div className="settings-row">
                    <div>
                      <div className="settings-label">{t('settings.logs', '异常日志')}</div>
                      <div className="setting-description" style={{ wordBreak: 'break-all' }}>
                        {t('settings.logsHint', '程序异常（卡死、闪退等）的日志存储在：')}<code>{logsPath}</code>
                      </div>
                    </div>
                    <button
                      className="btn-secondary"
                      onClick={handleOpenLogsFolder}
                      style={{
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {t('settings.openLogsFolder', '打开日志文件夹')}
                    </button>
                  </div>
                </div>
                {/* v1.1.0：序号补全已移至"编辑器"标签页（更符合功能归属）*/}
              </>
            )}
            {managementSubTab === 'fileAssociation' && (
              <>
                {/* ★ M7：操作失败页内提示（role=alert；按 ResultCode 显示） */}
                {fileAssocErrorText && (
                  <div className="m7-fileassoc-error-wrap" style={{ marginBottom: 8 }}>
                    <InlineNotice kind="error" message={fileAssocErrorText} />
                  </div>
                )}
                <div className="settings-item">
                  <div className="wtm-section-title">{t('settings.fileAssociationTitle', '文件关联管理')}</div>
                  <div className="wtm-section-desc">
                    {t('settings.fileAssociationDesc', '管理 OncePad 关联的文件类型。默认关联 Markdown 和纯文本文件，其他类型可手动开启。')}
                  </div>
                  {/* ★ M7（D-M7-12c）：Linux 平台说明 */}
                  {runtimeStatus.platform === 'linux' && (
                    <div className="setting-description" style={{ marginTop: 4 }}>
                      {t('settings.fileAssoc.platformLinuxDesc')}
                    </div>
                  )}
                </div>
                {/* 默认关联信息（只读展示）*/}
                <div className="settings-item">
                  <div className="settings-row">
                    <div>
                      <div className="settings-label">{t('settings.fileAssociationDefault', '默认关联（已启用）')}</div>
                      <div className="setting-description">
                        .md / .markdown / .txt / .text / .log / .json / .yml / .yaml
                      </div>
                    </div>
                    <label className="switch">
                      <input type="checkbox" checked={true} disabled />
                      <span className="switch-slider" />
                    </label>
                  </div>
                </div>
                {/* 可选关联分组（动态注册）*/}
                {props.fileAssociationGroups.map((group) => (
                  <div key={group.id} className="settings-item">
                    <div className="settings-row">
                      <div>
                        {/* ★ M7（D-M7-12b）：按 id 本地化，缺键回落主进程英文兜底 */}
                        <div className="settings-label">{t(`settings.fileAssoc.groups.${group.id}.name`, group.name)}</div>
                        <div className="setting-description">
                          {t(`settings.fileAssoc.groups.${group.id}.desc`, group.description)}
                          <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                            {group.exts.map(e => `.${e}`).join(' / ')}
                          </div>
                          {/* ★ M7（D-M7-12c）：无 freedesktop MIME 的后缀在 Linux 不参与关联 */}
                          {group.linuxUnsupportedExts && group.linuxUnsupportedExts.length > 0 && (
                            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                              {t('settings.fileAssoc.linuxUnsupportedNote', { exts: group.linuxUnsupportedExts.map(e => `.${e}`).join(' / ') })}
                            </div>
                          )}
                        </div>
                      </div>
                      <label className="switch wtm-group-toggle" data-group-id={group.id}>
                        <input
                          type="checkbox"
                          checked={group.enabled}
                          onChange={(e) => handleFileAssocToggle(group.id, e.target.checked)}
                        />
                        <span className="switch-slider" />
                      </label>
                    </div>
                  </div>
                ))}
                {/* ★ M7（D-M7-12c）：启用动态分组前页内确认（取消零写入；不用原生 confirm） */}
                {pendingFileAssocGroup && (
                  <div className="settings-item m7-fileassoc-confirm">
                    <InlineNotice
                      kind="confirm"
                      message={t('settings.fileAssoc.enableConfirmBody', {
                        name: t(`settings.fileAssoc.groups.${pendingFileAssocGroup.id}.name`),
                      })}
                      confirmLabel={t('settings.fileAssoc.confirmBtn')}
                      cancelLabel={t('settings.fileAssoc.cancelBtn')}
                      onConfirm={() => void runFileAssocToggle(pendingFileAssocGroup.id, true)}
                      onCancel={() => setPendingFileAssocGroup(null)}
                    />
                  </div>
                )}
                {/* ★ M7：清除文件关联（fileAssociationSupported 或未知态显示——B-P2-3
                    未知态不隐藏手动入口；页内两步确认） */}
                {(runtimeStatus.fileAssociationSupported || runtimeUnavailable) && (
                  <div className="settings-item">
                    {fileAssocClearConfirm ? (
                      <InlineNotice
                        kind="confirm"
                        message={t('settings.fileAssoc.clearConfirmBody')}
                        confirmLabel={t('settings.fileAssoc.confirmBtn')}
                        cancelLabel={t('settings.fileAssoc.cancelBtn')}
                        onConfirm={() => void handleFileAssocClear()}
                        onCancel={() => setFileAssocClearConfirm(false)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary m7-fileassoc-clear-btn"
                        onClick={() => setFileAssocClearConfirm(true)}
                      >
                        {t('settings.fileAssoc.clearBtn')}
                      </button>
                    )}
                  </div>
                )}
                {/* .bat/.cmd 永不接管的说明 */}
                <div className="settings-item">
                  <div className="settings-row">
                    <div>
                      <div className="settings-label">{t('settings.fileAssociationBatNote', '关于 .bat / .cmd 文件')}</div>
                      <div className="setting-description">
                        {t('settings.fileAssociationBatNoteDesc', 'OncePad 永远不会接管 .bat / .cmd 文件关联，以保证开发者正常使用批处理脚本。如需用 OncePad 编辑 .bat 文件，请右键选择「打开方式」。')}
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
            {managementSubTab === 'syntaxPacks' && (
              <SyntaxPacksErrorBoundary
                key={syntaxResetKey}
                fallback={
                  <div className="settings-item">
                    <div className="setting-description">{t('settings.syntax.errIo')}</div>
                    {/* P1-2：ErrorBoundary 兜底提供「重置存储」出口；P2-1：两步确认——
                        首击进入页内确认态（明示备份含明文参数），「确认重置」才调 reset 清空
                        损坏存储、重拉运行态并重建 ErrorBoundary（key 递增清 failed 态）恢复面板 */}
                    <div style={{ marginTop: 8 }}>
                      {syntaxResetConfirm ? (
                        <>
                          <div className="setting-description" role="note">
                            {t('settings.syntax.resetConfirmHint')}
                          </div>
                          <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                            <button
                              className="btn-secondary"
                              onClick={() => {
                                setSyntaxResetConfirm(false)
                                void window.electronAPI?.syntax?.reset().then(() => {
                                  void props.onSyntaxRefresh?.()
                                  setSyntaxResetKey((k) => k + 1)
                                })
                              }}
                            >
                              {t('settings.syntax.resetConfirmBtn')}
                            </button>
                            <button
                              className="btn-secondary"
                              onClick={() => setSyntaxResetConfirm(false)}
                            >
                              {t('settings.syntax.cancel')}
                            </button>
                          </div>
                        </>
                      ) : (
                        <button
                          className="btn-secondary"
                          onClick={() => setSyntaxResetConfirm(true)}
                        >
                          {t('settings.syntax.resetAllBtn')}
                        </button>
                      )}
                    </div>
                  </div>
                }
              >
                <Suspense
                  fallback={
                    <div className="settings-item">
                      <div className="setting-description">{t('settings.syntax.description')}</div>
                    </div>
                  }
                >
                  <LazySyntaxPacksContainer
                    runtime={props.syntaxRuntime}
                    fused={props.syntaxFused}
                    recheckInfo={props.syntaxRecheckInfo}
                    onRefresh={props.onSyntaxRefresh}
                    onRecheck={props.onSyntaxRecheck}
                    now={props.syntaxNow}
                  />
                </Suspense>
              </SyntaxPacksErrorBoundary>
            )}
          </>
        )}

        {/* === 调试 Tab === */}
        {props.activeTab === 'debug' && (
          <>
            <div className="settings-item">
              <div className="settings-label">{t('settings.debugModeTitle')}</div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={props.debugMode}
                  onChange={(e) => props.onDebugModeChange(e.target.checked)}
                />
                <span className="switch-slider" />
              </label>
              <div className="shortcut-hint" style={{ marginTop: 4 }}>
                {t('settings.debugModeDesc')}
              </div>
            </div>
            {props.debugMode && (
              <div className="settings-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <div className="settings-label">{t('settings.debugLogsTitle')}</div>
                  <button className="btn-secondary" style={{ height: 28, fontSize: 12 }} onClick={props.onClearDebugLogs}>
                    {t('settings.clear')}
                  </button>
                </div>
                <div className="debug-log-panel">
                  {props.debugLogs.length === 0 ? (
                    <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>{t('settings.debugLogsEmpty')}</div>
                  ) : (
                    props.debugLogs.map((log, i) => (
                      <div key={i} className="debug-log-entry">{log}</div>
                    ))
                  )}
                </div>
              </div>
            )}
          </>
        )}

      </div>
    </div>
  )
}

// ===== 工作区管理子组件 =====
// 独立标签页：管理工作区（重命名、换图标、删除、默认工作区）
// 内部持有编辑状态（editingId/editingName/editingIcon），不持有业务数据

interface WorkspaceManagerProps {
  workspaces: Workspace[]
  defaultWorkspaceId: string
  onRenameWorkspace: (id: string, name: string) => void
  onUpdateWorkspaceIcon: (id: string, icon: string) => void
  onDeleteWorkspace: (id: string, name: string) => void
  onSetDefaultWorkspace: (workspaceId: string) => void
}

// ===== 标签管理子组件 =====
// 独立标签页：管理全局标签（重命名、换颜色、删除）
// 标签是全局的，不属于任何工作区

interface TagManagerProps {
  tags: Tag[]
  onRenameTag: (id: string, name: string) => void
  onUpdateTagColor: (id: string, color: string) => void
  onDeleteTag: (id: string, name: string) => void
}

// 预设颜色选项 TAG_COLOR_PRESETS 已迁至 core/theme/note-colors.ts（§3.3 色值单一
// 数据源：颜色字面量只允许在 core/theme/），顶部 import 引入，值逐项一致。

function WorkspaceManager(props: WorkspaceManagerProps) {
  const { t } = useTranslation()
  // 工作区编辑状态
  const [wsEditingId, setWsEditingId] = useState<string | null>(null)
  const [wsEditName, setWsEditName] = useState('')
  const [wsEditIcon, setWsEditIcon] = useState('')

  // 进入工作区编辑模式
  const startEditWorkspace = (ws: Workspace) => {
    setWsEditingId(ws.id)
    setWsEditName(ws.name)
    setWsEditIcon(ws.icon)
  }
  // 保存工作区编辑
  const saveWorkspaceEdit = () => {
    if (wsEditingId && wsEditName.trim()) {
      props.onRenameWorkspace(wsEditingId, wsEditName.trim())
      props.onUpdateWorkspaceIcon(wsEditingId, wsEditIcon || '📝')
    }
    setWsEditingId(null)
    setWsEditName('')
    setWsEditIcon('')
  }
  // 取消工作区编辑
  const cancelWorkspaceEdit = () => {
    setWsEditingId(null)
    setWsEditName('')
    setWsEditIcon('')
  }

  return (
    <div className="workspacetag-manager">
      <div className="wtm-section">
        <div className="wtm-section-header">
          <div className="wtm-section-title">{t('management.workspaceSection')}</div>
          <div className="wtm-section-desc">{t('management.workspaceDesc')}</div>
        </div>

        {/* 默认新建笔记工作区选择 */}
        <div className="settings-item">
          <div className="settings-label">{t('workspace.defaultWorkspace')}</div>
          <div className="setting-description">{t('workspace.defaultWorkspaceDesc')}</div>
          <select
            className="settings-select settings-select-full"
            value={props.defaultWorkspaceId}
            onChange={(e) => props.onSetDefaultWorkspace(e.target.value)}
          >
            <option value="">{t('workspace.defaultWorkspaceAll')}</option>
            {/* ★ M7（D-M7-12b）：默认工作区按 id 本地化显示（存量数据里的兜底名不直接示人） */}
            {props.workspaces.map(ws => (
              <option key={ws.id} value={ws.id}>{ws.icon} {ws.id === 'default' ? t('workspace.defaultWorkspace') : ws.name}</option>
            ))}
          </select>
        </div>

        {/* 工作区列表 */}
        <div className="wtm-list">
          {props.workspaces.length === 0 ? (
            <div className="wtm-empty">{t('workspace.defaultWorkspaceAll')}</div>
          ) : (
            props.workspaces.map(ws => (
              <div key={ws.id} className="wtm-item">
                {wsEditingId === ws.id ? (
                  // 编辑模式
                  <div className="wtm-item-edit">
                    <input
                      className="wtm-icon-input"
                      value={wsEditIcon}
                      onChange={(e) => setWsEditIcon(e.target.value)}
                      maxLength={2}
                      placeholder={t('workspace.iconPlaceholder')}
                    />
                    <input
                      className="wtm-name-input"
                      value={wsEditName}
                      onChange={(e) => setWsEditName(e.target.value)}
                      placeholder={t('workspace.namePlaceholder')}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') saveWorkspaceEdit()
                        if (e.key === 'Escape') cancelWorkspaceEdit()
                      }}
                    />
                    <button className="btn-secondary wtm-btn-save" onClick={saveWorkspaceEdit}>
                      {t('management.save')}
                    </button>
                    <button className="btn-secondary wtm-btn-cancel" onClick={cancelWorkspaceEdit}>
                      {t('management.cancel')}
                    </button>
                  </div>
                ) : (
                  // 显示模式
                  <div className="wtm-item-display">
                    <span className="wtm-item-icon">{ws.icon}</span>
                    <span className="wtm-item-name">{ws.id === 'default' ? t('workspace.defaultWorkspace') : ws.name}</span>
                    {props.defaultWorkspaceId === ws.id && (
                      <span className="wtm-default-badge">{t('workspace.defaultWorkspace')}</span>
                    )}
                    <div className="wtm-item-actions">
                      <button
                        className="btn-secondary wtm-btn-edit"
                        onClick={() => startEditWorkspace(ws)}
                        title={t('management.edit')}
                      >
                        {t('management.edit')}
                      </button>
                      <button
                        className="btn-secondary wtm-btn-delete"
                        onClick={() => {
                          if (confirm(t('workspace.deleteConfirm', { name: ws.name }))) {
                            props.onDeleteWorkspace(ws.id, ws.name)
                          }
                        }}
                        title={t('workspace.delete')}
                      >
                        {t('workspace.delete')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function TagManager(props: TagManagerProps) {
  const { t } = useTranslation()
  // 标签编辑状态
  const [tagEditingId, setTagEditingId] = useState<string | null>(null)
  const [tagEditName, setTagEditName] = useState('')
  const [tagEditColor, setTagEditColor] = useState(TAG_COLOR_PRESETS[0])

  // 进入标签编辑模式
  const startEditTag = (tag: Tag) => {
    setTagEditingId(tag.id)
    setTagEditName(tag.name)
    setTagEditColor(tag.color)
  }
  // 保存标签编辑
  const saveTagEdit = () => {
    if (tagEditingId && tagEditName.trim()) {
      props.onRenameTag(tagEditingId, tagEditName.trim())
      props.onUpdateTagColor(tagEditingId, tagEditColor)
    }
    setTagEditingId(null)
    setTagEditName('')
    setTagEditColor(TAG_COLOR_PRESETS[0])
  }
  // 取消标签编辑
  const cancelTagEdit = () => {
    setTagEditingId(null)
    setTagEditName('')
    setTagEditColor(TAG_COLOR_PRESETS[0])
  }

  return (
    <div className="workspacetag-manager">
      <div className="wtm-section">
        <div className="wtm-section-header">
          <div className="wtm-section-title">{t('management.tagSection')}</div>
          <div className="wtm-section-desc">{t('management.tagDesc')}</div>
        </div>

        {/* 标签列表 */}
        <div className="wtm-list">
          {props.tags.length === 0 ? (
            <div className="wtm-empty">{t('tag.empty')}</div>
          ) : (
            props.tags.map(tag => (
              <div key={tag.id} className="wtm-item">
                {tagEditingId === tag.id ? (
                  // 编辑模式
                  <div className="wtm-item-edit wtm-tag-edit">
                    <div className="wtm-tag-edit-row">
                      <input
                        className="wtm-name-input"
                        value={tagEditName}
                        onChange={(e) => setTagEditName(e.target.value)}
                        placeholder={t('tag.name')}
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveTagEdit()
                          if (e.key === 'Escape') cancelTagEdit()
                        }}
                      />
                      <div className="wtm-color-presets">
                        {TAG_COLOR_PRESETS.map(color => (
                          <button
                            key={color}
                            className={`wtm-color-preset ${tagEditColor === color ? 'selected' : ''}`}
                            style={{ background: color }}
                            onClick={() => setTagEditColor(color)}
                            title={color}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="wtm-tag-edit-row">
                      <button className="btn-secondary wtm-btn-save" onClick={saveTagEdit}>
                        {t('management.save')}
                      </button>
                      <button className="btn-secondary wtm-btn-cancel" onClick={cancelTagEdit}>
                        {t('management.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  // 显示模式
                  <div className="wtm-item-display">
                    <span className="wtm-tag-color-dot" style={{ background: tag.color }} />
                    <span className="wtm-item-name">{tag.name}</span>
                    <span className="wtm-tag-usage">{t('tag.usageCount', { count: tag.usageCount })}</span>
                    <div className="wtm-item-actions">
                      <button
                        className="btn-secondary wtm-btn-edit"
                        onClick={() => startEditTag(tag)}
                        title={t('management.edit')}
                      >
                        {t('management.edit')}
                      </button>
                      <button
                        className="btn-secondary wtm-btn-delete"
                        onClick={() => {
                          if (confirm(t('tag.deleteConfirm', { name: tag.name }))) {
                            props.onDeleteTag(tag.id, tag.name)
                          }
                        }}
                        title={t('tag.delete')}
                      >
                        {t('tag.delete')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
