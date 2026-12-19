// @vitest-environment jsdom
// ============================================================================
// components/SettingsPanel.lazy-load.test.ts —— M2-c 手动加载入口
// （设计书 §7.3 用户可见部分：「设置里可关自动加载、手动加载某个能力」）
//
// 契约（任务书 §3）：
//   (1) autoLoadHeavy 关闭时，常规 Tab 渲染「手动加载」区块：mermaid / katex /
//       image 三行，各带能力名 + 当前状态文案 + 「加载」按钮；
//   (2) 六种状态（idle / planned / loading / ready / failed / unavailable）各
//       显示对应 i18n 文案；failed 附 reason（英文诊断串如实显示、不本地化）；
//   (3) 点「加载」恰好调用一次 onLazyLoad(对应能力)（三个能力各自验证）；
//   (4) loading 状态时该行按钮禁用（其余行可用）；
//   (5) autoLoadHeavy 打开时不渲染该区块（自动加载已覆盖，不留误导提示）；
//   (6) 文案全部走真实 i18n —— 渲染结果不出现 settings.lazy* 裸 key；
//   (7) 状态文案容器 aria-live="polite"；按钮有非空可访问名称。
//
// 驱动方式：jsdom + React act + createRoot（参照 FontSelect.test.ts /
// useFeatureLazyLoad.test.ts）。i18n 用**真实实例**（import '../i18n'，zh-CN
// 同步就位），不 mock 文案 —— 断言的是用户真正看到的译文与「无裸 key」。
//
// Anti-self-proof：本文件先在未改实现（d7000b0）上运行 —— 手动加载区块尚不
// 存在，预期 (1)(2)(3)(4)(6)(7) 失败、(5) 通过；红/绿数字记录在任务报告。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SettingsPanel } from './SettingsPanel'
import type { LazyFeatureStates } from '../core/kernel/cm6/live-preview'
// 真实 i18n 实例（模块顶层同步初始化 zh-CN；SettingsPanel 的 useTranslation
// 取同一实例，断言即「真实 i18n 文案」）
import '../i18n'

type PanelProps = ComponentProps<typeof SettingsPanel>

const IDLE_STATES: LazyFeatureStates = {
  mermaid: { status: 'idle' },
  katex: { status: 'idle' },
  image: { status: 'idle' },
}

/** 完整 props 夹具：SettingsPanel 是纯展示组件，所有字段给中性默认值 */
function makeProps(over: Partial<PanelProps> = {}): PanelProps {
  const noop = () => {}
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
    autoLoadHeavy: false,
    onAutoLoadHeavyChange: noop,
    // ★ M2-c 手动加载入口（本测试的核心 props）
    lazyFeatureStates: IDLE_STATES,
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
    navbarButtons: {
      pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true,
      recentFiles: true, copyPath: false,
    },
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
    onFileAssociationGroupChange: noop,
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
  }
}

let host: HTMLDivElement
let root: Root

// async：flush 微任务，让挂载 effect 里 getLogsPath().then(setLogsPath) 的
// 更新落在 act 内（否则 React 报 "update not wrapped in act" 警告）
async function render(over: Partial<PanelProps> = {}): Promise<void> {
  await act(async () => {
    root.render(createElement(SettingsPanel, makeProps(over)))
  })
}

function manualBlock(): HTMLElement | null {
  return host.querySelector('.settings-lazy-manual')
}

function rows(): HTMLElement[] {
  return Array.from(host.querySelectorAll('.lazy-manual-row')) as HTMLElement[]
}

function statusTexts(): string[] {
  return rows().map((r) => r.querySelector('.lazy-feature-status')?.textContent ?? '')
}

function loadButtons(): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll('.lazy-load-btn')) as HTMLButtonElement[]
}

function clickButton(btn: HTMLButtonElement): void {
  act(() => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // SettingsPanel 挂载时读日志路径 / 打开日志目录（jsdom 无 electronAPI）
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    getLogsPath: () => Promise.resolve('C:\\logs'),
    openLogsFolder: () => {},
  }
  // jsdom 未实现 ResizeObserver；SettingsPanel 用其跟踪标签栏尺寸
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

describe('M2-c 手动加载入口（§7.3 用户可见部分）', () => {
  it('(1) autoLoadHeavy 关闭：渲染手动加载区块与三行能力（真实 i18n 文案）', async () => {
    await render({ autoLoadHeavy: false })
    const block = manualBlock()
    expect(block).not.toBeNull()
    // 区块标题走真实 i18n（zh-CN 译文，非裸 key）
    expect(block?.textContent).toContain('手动加载')
    expect(rows()).toHaveLength(3)
    // 三行能力名（顺序 mermaid / katex / image）
    const labels = rows().map((r) => r.querySelector('.settings-label')?.textContent ?? '')
    expect(labels).toEqual(['图表', '公式', '图片'])
  })

  it('(2) 六种状态各显示对应文案（假 states 逐个覆盖）', async () => {
    // 前半：idle / planned / loading
    await render({
      autoLoadHeavy: false,
      lazyFeatureStates: {
        mermaid: { status: 'idle' },
        katex: { status: 'planned' },
        image: { status: 'loading' },
      },
    })
    expect(statusTexts()).toEqual(['未检测到', '待加载', '加载中…'])

    // 后半：ready / failed（附 reason）/ unavailable
    await render({
      autoLoadHeavy: false,
      lazyFeatureStates: {
        mermaid: { status: 'ready' },
        katex: { status: 'failed', reason: 'module load timeout' },
        image: { status: 'unavailable' },
      },
    })
    const texts = statusTexts()
    expect(texts[0]).toBe('已加载')
    // failed：状态文案 + reason 如实显示（英文诊断串不本地化）
    expect(texts[1]).toContain('加载失败')
    expect(texts[1]).toContain('module load timeout')
    expect(texts[2]).toBe('本构建未提供')
  })

  it('(3) 点「加载」恰好调用一次 onLazyLoad(对应能力)，三能力各自验证', async () => {
    const onLazyLoad = vi.fn()
    await render({ autoLoadHeavy: false, onLazyLoad })
    const btns = loadButtons()
    expect(btns).toHaveLength(3)

    clickButton(btns[0])
    expect(onLazyLoad).toHaveBeenCalledTimes(1)
    expect(onLazyLoad).toHaveBeenCalledWith('mermaid')

    clickButton(btns[1])
    expect(onLazyLoad).toHaveBeenCalledTimes(2)
    expect(onLazyLoad).toHaveBeenNthCalledWith(2, 'katex')

    clickButton(btns[2])
    expect(onLazyLoad).toHaveBeenCalledTimes(3)
    expect(onLazyLoad).toHaveBeenNthCalledWith(3, 'image')
  })

  it('(4) loading 状态时该行按钮禁用，其余行可用', async () => {
    await render({
      autoLoadHeavy: false,
      lazyFeatureStates: {
        mermaid: { status: 'loading' },
        katex: { status: 'planned' },
        image: { status: 'idle' },
      },
    })
    const btns = loadButtons()
    expect(btns[0].disabled).toBe(true)
    expect(btns[1].disabled).toBe(false)
    expect(btns[2].disabled).toBe(false)
  })

  it('(5) autoLoadHeavy 打开：不渲染手动加载区块（无误导提示）', async () => {
    await render({ autoLoadHeavy: true })
    expect(manualBlock()).toBeNull()
    expect(host.querySelector('.lazy-load-btn')).toBeNull()
    expect(host.textContent).not.toContain('手动加载')
  })

  it('(6) 文案走真实 i18n：渲染结果无 settings.lazy* 裸 key', async () => {
    await render({
      autoLoadHeavy: false,
      lazyFeatureStates: {
        mermaid: { status: 'failed', reason: 'boom' },
        katex: { status: 'ready' },
        image: { status: 'unavailable' },
      },
    })
    const text = manualBlock()?.textContent ?? ''
    expect(text).not.toMatch(/settings\.lazy/)
    // 且确实渲染了译文（而非空区块或 key 回退）
    expect(text).toContain('加载失败')
    expect(text).toContain('已加载')
    expect(text).toContain('本构建未提供')
  })

  it('(7) 状态文案容器 aria-live="polite"；按钮有非空可访问名称', async () => {
    await render({ autoLoadHeavy: false })
    const statuses = Array.from(host.querySelectorAll('.lazy-feature-status'))
    expect(statuses).toHaveLength(3)
    for (const el of statuses) {
      expect(el.getAttribute('aria-live')).toBe('polite')
    }
    const btns = loadButtons()
    expect(btns).toHaveLength(3)
    for (const btn of btns) {
      // 可访问名称 = aria-label 或按钮文本；三行按钮文本相同，aria-label 须含能力名以区分
      const name = btn.getAttribute('aria-label') ?? btn.textContent ?? ''
      expect(name.length).toBeGreaterThan(0)
    }
    // 三行按钮的可访问名称互不相同（屏幕阅读器可区分）
    const names = btns.map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '')
    expect(new Set(names).size).toBe(3)
  })
})
