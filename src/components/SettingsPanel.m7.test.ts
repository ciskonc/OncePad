// @vitest-environment jsdom
// ============================================================================
// components/SettingsPanel.m7.test.tsx —— M7 渲染层设置页改造（lead 任务书 2/3/4）
//
// 覆盖（真实 i18n，断言用户真正看到的译文；先红后绿）：
//   (1) 文件关联分组按 id 本地化：settings.fileAssoc.groups.<id>.name/desc
//   (2) 缺键回落主进程英文兜底（group.name 原样显示）
//   (3) Linux linuxUnsupportedExts → 该分组标注「部分类型不支持」+ 列出后缀
//   (4) 启用动态分组前页内确认；取消零写入（回调不调用）
//   (5) 确认启用 → 回调以 (id, true) 调用一次
//   (6) 停用（true→false）直通，无确认
//   (7) 清除按钮按 runtimeStatus.fileAssociationSupported 显隐
//   (8) 清除两步确认；失败按 ResultCode 显示 settings.errors.<code>；取消静默
//   (9) Linux supportsLoginItem=false → 开机自启禁用态 + 「Linux 版暂不支持」
//       （Windows / platform 未知不误禁用）
//   (10) shortcutRegistrationFailed → 置顶提示含 accelerator（role=status,
//       aria-live=polite）+ 引导按钮切到 shortcuts tab
//   (11) 调试 Tab 六行硬编码 → t() 真实译文（无裸 key）
//
// 驱动方式与 SettingsPanel.lazy-load.test.ts 相同（jsdom + act + 真实 i18n）。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SettingsPanel } from './SettingsPanel'
// 真实 i18n 实例（zh-CN 同步就位；断言的是用户真正看到的译文与「无裸 key」）
import '../i18n'

type PanelProps = ComponentProps<typeof SettingsPanel>

const GROUP_WEB = { id: 'webCode', name: 'Web code files', description: 'Web files (EN fallback)', exts: ['html', 'css'], enabled: false }
const GROUP_SRC = { id: 'sourceCode', name: 'General code', description: 'Code files (EN fallback)', exts: ['js', 'clj', 'ex'], enabled: false, linuxUnsupportedExts: ['clj', 'ex'] }

function makeProps(over: Partial<PanelProps> = {}): PanelProps {
  const noop = () => {}
  const okAsync = () => Promise.resolve({ success: true })
  return {
    activeTab: 'general',
    onTabChange: noop,
    language: 'zh-CN',
    onLanguageChange: noop,
    alwaysOnTop: false,
    onAlwaysOnTopChange: noop,
    closeLastWindowBehavior: 'hide',
    onCloseLastWindowBehaviorChange: noop,
    draftTtlDays: 3,
    onDraftTtlDaysChange: noop,
    autoLaunch: false,
    autoLaunchHidden: false,
    onAutoLaunchChange: noop,
    onAutoLaunchHiddenChange: noop,
    blurToHide: false,
    onBlurToHideChange: noop,
    copyOnHide: true,
    onCopyOnHideChange: noop,
    autoLoadHeavy: true,
    onAutoLoadHeavyChange: noop,
    lazyFeatureStates: { mermaid: { status: 'idle' }, katex: { status: 'idle' }, image: { status: 'idle' } },
    onLazyLoad: noop,
    showLineNumbers: false,
    onShowLineNumbersChange: noop,
    lineNumberMode: 'logical',
    onLineNumberModeChange: noop,
    typoraBlankLine: false,
    onTyporaBlankLineChange: noop,
    editorLineHeight: 1.7,
    editorPadding: 24,
    onEditorLineHeightChange: noop,
    onEditorPaddingChange: noop,
    showMinimap: false,
    onShowMinimapChange: noop,
    themeMode: 'dark',
    onThemeModeChange: noop,
    dayScheme: 'default',
    onDaySchemeChange: noop,
    nightScheme: 'default',
    onNightSchemeChange: noop,
    showSystemWindow: false,
    onShowSystemWindowChange: noop,
    indentType: 'space',
    indentSize: 2,
    onIndentTypeChange: noop,
    onIndentSizeChange: noop,
    fontEn: 'SF Mono',
    fontCn: 'Microsoft YaHei',
    fontSize: 14,
    fontSplit: false,
    systemFonts: [],
    uiScale: 100,
    uiScalePreview: 100,
    onFontEnChange: noop,
    onFontCnChange: noop,
    onFontSizeChange: noop,
    onFontSplitChange: noop,
    onUiScaleChange: noop,
    onApplyUiScale: noop,
    navbarButtons: { pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true, recentFiles: true, copyPath: false },
    onNavbarButtonChange: noop,
    toggleShortcut: '',
    toggleShortcutInput: '',
    newShortcut: '',
    newShortcutInput: '',
    copyShortcut: '',
    copyShortcutInput: '',
    recentFilesShortcut: '',
    recentFilesShortcutInput: '',
    onSaveRecentFilesShortcut: noop,
    onResetRecentFilesShortcut: noop,
    onClearRecentFilesShortcut: noop,
    recordingTarget: null,
    onSetRecordingTarget: noop,
    onShortcutKeyDown: noop,
    onSaveToggleShortcut: noop,
    onSaveNewShortcut: noop,
    onSaveCopyShortcut: noop,
    onResetToggleShortcut: noop,
    onResetNewShortcut: noop,
    onResetCopyShortcut: noop,
    onClearToggleShortcut: noop,
    onClearNewShortcut: noop,
    onClearCopyShortcut: noop,
    debugMode: false,
    debugLogs: [],
    onDebugModeChange: noop,
    onClearDebugLogs: noop,
    showDebugTab: false,
    onShowDebugTabChange: noop,
    enableSequenceSuggestion: false,
    onEnableSequenceSuggestionChange: noop,
    seqAcceptOnTab: true,
    seqAcceptOnEnter: true,
    onSeqAcceptModeChange: noop,
    linkClickBehavior: 'direct',
    onLinkClickBehaviorChange: noop,
    fileAssociationGroups: [],
    onFileAssociationGroupChange: okAsync,
    // ★ M7 新 props：运行态（null = 未取到 / IPC 失败，组件按保守默认渲染）
    runtimeStatus: null,
    onClearFileAssociations: okAsync,
    workspaces: [],
    tags: [],
    defaultWorkspaceId: '',
    onRenameWorkspace: noop,
    onUpdateWorkspaceIcon: noop,
    onDeleteWorkspace: noop,
    onSetDefaultWorkspace: noop,
    onRenameTag: noop,
    onUpdateTagColor: noop,
    onDeleteTag: noop,
    ...over,
  } as PanelProps
}

let host: HTMLDivElement
let root: Root

async function render(over: Partial<PanelProps> = {}): Promise<void> {
  await act(async () => {
    root.render(createElement(SettingsPanel, makeProps(over)))
  })
}

function clickEl(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

/** 打开 管理 → 文件关联 子标签 */
async function openFileAssocTab(): Promise<void> {
  clickEl(host.querySelector('.settings-tab[data-tab="management"]')!)
  await act(async () => {})
  const subtabs = Array.from(host.querySelectorAll('.management-subtab'))
  const target = subtabs.find((b) => b.textContent === '文件关联')!
  clickEl(target)
  await act(async () => {})
}

/** 某分组行内的 switch input */
function groupToggle(groupId: string): HTMLInputElement {
  const item = Array.from(host.querySelectorAll('.settings-item'))
    .find((el) => el.querySelector('.wtm-group-toggle[data-group-id="' + groupId + '"]'))
  return item!.querySelector('input[type="checkbox"]') as HTMLInputElement
}

function dialogButtons(): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll('[role="alertdialog"] button')) as HTMLButtonElement[]
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    getLogsPath: () => Promise.resolve('C:\\logs'),
    openLogsFolder: () => {},
  }
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('M7 文件关联区块（按 id 本地化 / 平台标注 / 确认 / 清除）', () => {
  it('(1) 分组名与描述按 id 用 zh-CN 译文（settings.fileAssoc.groups.<id>）', async () => {
    await render({ activeTab: 'management', fileAssociationGroups: [GROUP_WEB] })
    await openFileAssocTab()
    const panel = host.querySelector('.panel-content')!
    expect(panel.textContent).toContain('Web 代码')
    expect(panel.textContent).not.toContain('Web code files')
    expect(panel.textContent).not.toContain('settings.fileAssoc.groups.')
  })

  it('(2) 缺键分组回落主进程英文兜底（group.name 原样显示，无裸 key）', async () => {
    const unknown = { id: 'unknownGrp', name: 'EN fallback name', description: 'EN fallback desc', exts: ['xyz'], enabled: false }
    await render({ activeTab: 'management', fileAssociationGroups: [unknown] })
    await openFileAssocTab()
    const panel = host.querySelector('.panel-content')!
    expect(panel.textContent).toContain('EN fallback name')
    expect(panel.textContent).toContain('EN fallback desc')
    expect(panel.textContent).not.toContain('settings.fileAssoc.groups.unknownGrp')
  })

  it('(3) linuxUnsupportedExts 非空 → 分组标注「不支持」并列出后缀；普通分组无标注', async () => {
    await render({ activeTab: 'management', fileAssociationGroups: [GROUP_WEB, GROUP_SRC] })
    await openFileAssocTab()
    const panel = host.querySelector('.panel-content')!
    expect(panel.textContent).toContain('.clj')
    expect(panel.textContent).toContain('.ex')
    expect(panel.textContent).toContain('Linux')
    // 普通分组（无 linuxUnsupportedExts）不出现标注：webCode 行不含 .clj
    const webRow = Array.from(host.querySelectorAll('.settings-item'))
      .find((el) => el.querySelector('[data-group-id="webCode"]'))!
    expect(webRow.textContent).not.toContain('.clj')
  })

  it('(4) 启用动态分组 → 页内确认出现，取消后零写入（回调不调用）', async () => {
    const onChange = vi.fn().mockResolvedValue({ success: true })
    await render({ activeTab: 'management', fileAssociationGroups: [GROUP_WEB], onFileAssociationGroupChange: onChange })
    await openFileAssocTab()
    const toggle = groupToggle('webCode')
    clickEl(toggle)
    await act(async () => {})
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('默认打开方式')
    // 取消 → 零写入
    const buttons = dialogButtons()
    clickEl(buttons[1])
    await act(async () => {})
    expect(onChange).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(groupToggle('webCode').checked).toBe(false)
  })

  it('(4b) B-P2-4：启用确认条点名分组名（enableConfirmBody 的 {{name}} 注入）', async () => {
    await render({ activeTab: 'management', fileAssociationGroups: [GROUP_WEB] })
    await openFileAssocTab()
    clickEl(groupToggle('webCode'))
    await act(async () => {})
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Web 代码')
    expect(dialog.textContent).not.toContain('{{name}}')
  })

  it('(5) 确认启用 → 回调以 (id, true) 恰好调用一次', async () => {
    const onChange = vi.fn().mockResolvedValue({ success: true })
    await render({ activeTab: 'management', fileAssociationGroups: [GROUP_WEB], onFileAssociationGroupChange: onChange })
    await openFileAssocTab()
    clickEl(groupToggle('webCode'))
    await act(async () => {})
    const buttons = dialogButtons()
    clickEl(buttons[0])
    await act(async () => {})
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('webCode', true)
  })

  it('(6) 停用（true→false）直通，无确认块', async () => {
    const onChange = vi.fn().mockResolvedValue({ success: true })
    const enabledGroup = { ...GROUP_WEB, enabled: true }
    await render({ activeTab: 'management', fileAssociationGroups: [enabledGroup], onFileAssociationGroupChange: onChange })
    await openFileAssocTab()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    clickEl(groupToggle('webCode'))
    await act(async () => {})
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('webCode', false)
  })

  it('(7) 清除按钮按 fileAssociationSupported 显隐', async () => {
    await render({
      activeTab: 'management',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
    })
    await openFileAssocTab()
    expect(host.querySelector('.m7-fileassoc-clear-btn')).not.toBeNull()
    await render({
      activeTab: 'management',
      runtimeStatus: { platform: 'linux', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: false, fileAssociationSupported: false },
    })
    await openFileAssocTab()
    expect(host.querySelector('.m7-fileassoc-clear-btn')).toBeNull()
  })

  it('(8) 清除两步确认；失败按 ResultCode 显示文案；USER_CANCELLED 静默', async () => {
    const onClear = vi.fn().mockResolvedValue({ success: false, error: 'E_WRITE_FAILED' })
    await render({
      activeTab: 'management',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
      onClearFileAssociations: onClear,
    })
    await openFileAssocTab()
    clickEl(host.querySelector('.m7-fileassoc-clear-btn')!)
    await act(async () => {})
    expect(host.querySelector('[role="alertdialog"]')!.textContent).toContain('文件关联')
    const buttons = dialogButtons()
    clickEl(buttons[0])
    await act(async () => {})
    expect(onClear).toHaveBeenCalledTimes(1)
    const err = host.querySelector('.m7-fileassoc-error-wrap [role="alert"]')
    expect(err).not.toBeNull()
    expect(err!.textContent).toContain('写入失败')

    // USER_CANCELLED → 静默（不显示错误）
    const onClearCancelled = vi.fn().mockResolvedValue({ success: false, error: 'E_USER_CANCELLED' })
    await render({
      activeTab: 'management',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
      onClearFileAssociations: onClearCancelled,
    })
    await openFileAssocTab()
    clickEl(host.querySelector('.m7-fileassoc-clear-btn')!)
    await act(async () => {})
    const buttons2 = dialogButtons()
    clickEl(buttons2[0])
    await act(async () => {})
    expect(host.querySelector('.m7-fileassoc-error-wrap')).toBeNull()
  })
})

describe('M7 开机自启（Linux 禁用态）与快捷键失败置顶提示', () => {
  it('(9a) Linux supportsLoginItem=false → 开关禁用 + 「Linux 版暂不支持」', async () => {
    await render({
      activeTab: 'general',
      runtimeStatus: { platform: 'linux', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: false, fileAssociationSupported: true },
    })
    const item = Array.from(host.querySelectorAll('.settings-item'))
      .find((el) => el.textContent!.includes('开机自启'))!
    const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(checkbox.disabled).toBe(true)
    expect(item.textContent).toContain('Linux 版暂不支持')
  })

  it('(9b) Windows supportsLoginItem=true → 不禁用；platform 未知（IPC 失败）→ 也不误禁用', async () => {
    await render({
      activeTab: 'general',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
    })
    const item = Array.from(host.querySelectorAll('.settings-item'))
      .find((el) => el.textContent!.includes('开机自启'))!
    expect((item.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(false)
    await render({ activeTab: 'general', runtimeStatus: null })
    const item2 = Array.from(host.querySelectorAll('.settings-item'))
      .find((el) => el.textContent!.includes('开机自启'))!
    expect((item2.querySelector('input[type="checkbox"]') as HTMLInputElement).disabled).toBe(false)
  })

  it('(10) shortcutRegistrationFailed → 置顶提示含 accelerator（role=status / aria-live=polite）+ 引导切到 shortcuts', async () => {
    const onTabChange = vi.fn()
    await render({
      activeTab: 'general',
      onTabChange,
      runtimeStatus: { platform: 'linux', shortcutRegistrationFailed: true, shortcutAccelerator: 'Alt+Q', supportsLoginItem: false, fileAssociationSupported: true },
    })
    const notice = host.querySelector('.m7-shortcut-failed-notice-wrap [role="status"]')
    expect(notice).not.toBeNull()
    expect(notice!.getAttribute('aria-live')).toBe('polite')
    expect(notice!.textContent).toContain('Alt+Q')
    const gotoBtn = host.querySelector('.m7-shortcut-goto-btn') as HTMLButtonElement
    expect(gotoBtn).not.toBeNull()
    clickEl(gotoBtn)
    expect(onTabChange).toHaveBeenCalledWith('shortcuts')
  })

  it('(10b) 无失败态不渲染置顶提示', async () => {
    await render({
      activeTab: 'general',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
    })
    expect(host.querySelector('.m7-shortcut-failed-notice-wrap')).toBeNull()
  })

  it('(10c) B-P2-3：未知态（unavailable）置顶提示「运行态获取失败」+ 不隐藏清除按钮', async () => {
    await render({
      activeTab: 'general',
      runtimeStatus: { platform: '', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: false, fileAssociationSupported: false, unavailable: true },
    })
    const notice = host.querySelector('.m7-runtime-unavailable-notice-wrap [role="alert"]')
    expect(notice).not.toBeNull()
    expect(notice!.textContent).toContain('运行态获取失败')
    // 清除按钮不被未知态隐藏（fileAssociationSupported=false + unavailable=true）
    await render({
      activeTab: 'management',
      runtimeStatus: { platform: '', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: false, fileAssociationSupported: false, unavailable: true },
    })
    await openFileAssocTab()
    expect(host.querySelector('.m7-fileassoc-clear-btn')).not.toBeNull()
  })

  it('(10d) 正常态（无 unavailable 标记）不渲染未知态提示', async () => {
    await render({
      activeTab: 'general',
      runtimeStatus: { platform: 'win32', shortcutRegistrationFailed: false, shortcutAccelerator: '', supportsLoginItem: true, fileAssociationSupported: true },
    })
    expect(host.querySelector('.m7-runtime-unavailable-notice-wrap')).toBeNull()
    await render({ activeTab: 'general', runtimeStatus: null })
    expect(host.querySelector('.m7-runtime-unavailable-notice-wrap')).toBeNull()
  })
})

describe('M7 调试 Tab 文案 t() 化（硬编码清零）', () => {
  it('(11) 调试 Tab 渲染真实译文（无裸 key、非硬编码缺键）', async () => {
    await render({ activeTab: 'debug', showDebugTab: true, debugMode: true })
    const panel = host.querySelector('.panel-content')!
    expect(panel.textContent).toContain('调试模式')
    expect(panel.textContent).toContain('调试日志')
    expect(panel.textContent).not.toContain('settings.debugModeTitle')
    expect(panel.textContent).not.toContain('settings.debugLogsTitle')
    expect(panel.textContent).toContain('暂无日志')
  })
})
