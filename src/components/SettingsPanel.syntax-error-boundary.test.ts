// @vitest-environment jsdom
// ============================================================================
// components/SettingsPanel.syntax-error-boundary.test.ts —— 席 B P1-2 终审必修
//
// 契约：SyntaxPacksErrorBoundary「重置存储」出口可达，且点击后：
//   (1) 调用 window.electronAPI.syntax.reset()（清空损坏存储）；
//   (2) 调用 props.onSyntaxRefresh（重拉运行态单源）；
//   (3) 重建 ErrorBoundary（syntaxResetKey 递增 → 重新挂载 → 容器重渲染）。
//
// 分两组：
//   A 组（机制）：直接渲染 export 的 SyntaxPacksErrorBoundary —— children 抛错
//     → 渲染 fallback（getDerivedStateFromError）；children 正常 → 渲染 children。
//     不依赖 lazy/Suspense，确定性强。
//   B 组（SettingsPanel 集成）：mock 懒容器**持续抛错**（React 重试后仍稳定 fallback），
//     导航到「语法包」子页 → fallback 显示 errIo + 重置按钮；点击重置 → reset +
//     onSyntaxRefresh 各调用一次，且边界重建（容器 renderCount 递增，证明 key
//     递增强制重新挂载；mock 持续抛错故 fallback 保持）。
//
// 驱动：jsdom + React act + createRoot（同 SettingsPanel.lazy-load.test.ts）。
// i18n 用真实实例（zh-CN），断言用户真正看到的译文、无裸 key。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// 跨 mock factory 与测试共享的可变状态（vi.hoisted 保证先于 vi.mock 执行）
const h = vi.hoisted(() => ({ renderCount: 0 }))

// mock 懒加载面板模块：容器**持续抛错**（每次渲染都抛）→ ErrorBoundary 稳定 fallback。
// renderCount 递增用于 B 组验证「边界重建后容器被重新挂载渲染」。
vi.mock('./SyntaxPacksPanel', async () => {
  return {
    SyntaxPacksContainer: () => {
      h.renderCount++
      throw new Error('syntax-chunk-render-boom')
    },
  }
})

import { SettingsPanel, SyntaxPacksErrorBoundary } from './SettingsPanel'
import type { LazyFeatureStates } from '../core/kernel/cm6/live-preview'
import '../i18n'

type PanelProps = ComponentProps<typeof SettingsPanel>

const IDLE_STATES: LazyFeatureStates = {
  mermaid: { status: 'idle' },
  katex: { status: 'idle' },
  image: { status: 'idle' },
}

/** 完整 props 夹具（与 SettingsPanel.lazy-load.test.ts 同形；中性默认值） */
function makeProps (over: Partial<PanelProps> = {}): PanelProps {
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
let resetCalls: number
let refreshed: number

async function render (over: Partial<PanelProps> = {}): Promise<void> {
  await act(async () => {
    root.render(createElement(SettingsPanel, makeProps(over)))
  })
}

/** 多次 flush：reset promise then + setState + ErrorBoundary 重建 + 容器重渲染 */
async function flushAll (): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  }
}

function click (el: Element | null | undefined): void {
  if (!el) throw new Error('click target not found')
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function btnByText (sel: string, text: string): HTMLElement | undefined {
  return Array.from(host.querySelectorAll(sel)).find((b) => b.textContent?.includes(text)) as HTMLElement | undefined
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  h.renderCount = 0
  resetCalls = 0
  refreshed = 0
  // SettingsPanel 挂载时读日志路径（jsdom 无 electronAPI）；syntax.reset 为本测试核心 mock
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    getLogsPath: () => Promise.resolve('C:\\logs'),
    openLogsFolder: () => {},
    syntax: {
      reset: () => { resetCalls++; return Promise.resolve({ ok: true, backupCreated: false }) },
    },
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
  act(() => { root.unmount() })
  host.remove()
})

// A 组用的抛错 children（函数组件，渲染即抛）
function Throwing (): never {
  throw new Error('boundary-test-boom')
}

describe('SyntaxPacksErrorBoundary 机制（P1-2，A 组）', () => {
  it('children 抛错 → 渲染 fallback（getDerivedStateFromError 捕获）', async () => {
    await act(async () => {
      root.render(
        createElement(SyntaxPacksErrorBoundary, {
          fallback: createElement('div', { className: 'eb-fallback' }, 'FALLBACK-TEXT'),
          children: createElement(Throwing),
        }),
      )
    })
    expect(host.querySelector('.eb-fallback')).toBeTruthy()
    expect(host.textContent).toContain('FALLBACK-TEXT')
  })

  it('children 正常 → 渲染 children（不误触 fallback）', async () => {
    await act(async () => {
      root.render(
        createElement(SyntaxPacksErrorBoundary, {
          fallback: createElement('div', null, 'FB'),
          children: createElement('div', { className: 'eb-child' }, 'CHILD-TEXT'),
        }),
      )
    })
    expect(host.querySelector('.eb-child')).toBeTruthy()
    expect(host.textContent).toContain('CHILD-TEXT')
    expect(host.textContent).not.toContain('FB')
  })
})

describe('SettingsPanel · SyntaxPacksErrorBoundary 重置存储出口（P2-1 两步确认，B 组）', () => {
  it('懒容器抛错 → fallback 显示 errIo + 重置按钮；首次点击仅进入确认态（不调 reset），确认后才调用 reset + onSyntaxRefresh 并重建边界', async () => {
    await render({ activeTab: 'management', onSyntaxRefresh: () => { refreshed++ } })
    // 切到「语法包」子页签（management-subtab）
    const subtab = Array.from(host.querySelectorAll('.management-subtab'))
      .find((b) => b.textContent?.includes('语法包'))
    click(subtab)
    await flushAll()
    // 容器抛错 → ErrorBoundary fallback：errIo 文案 + 重置按钮（真实 i18n，无裸 key）
    expect(host.textContent).toContain('读写语法包文件时发生输入 / 输出错误')
    const resetBtn = btnByText('button', '重置全部语法包')
    expect(resetBtn).toBeTruthy()
    expect(host.textContent).not.toContain('settings.syntax.errIo') // 无裸 key

    // P2-1：首次点击只进入页内确认态——不调用 reset、不刷新
    click(resetBtn)
    await flushAll()
    // (0) 首次点击：reset 与 onSyntaxRefresh 均未被调用
    expect(resetCalls).toBe(0)
    expect(refreshed).toBe(0)
    // 确认态出现：提示文案含明文参数警示 + 备份说明（真实 i18n，无裸 key），
    // 且提供「确认重置」/「取消」两个页内按钮（不用原生 window.confirm）
    expect(host.textContent).toContain('明文参数')
    expect(host.textContent).toContain('备份')
    expect(host.textContent).not.toContain('settings.syntax.resetConfirmHint')
    const confirmBtn = btnByText('button', '确认重置')
    expect(confirmBtn).toBeTruthy()
    expect(btnByText('button', '取消')).toBeTruthy()

    // 确认前记录容器渲染次数（用于验证重建后容器被重新挂载）
    const before = h.renderCount
    click(confirmBtn)
    await flushAll()
    // (1) reset 被调用恰一次
    expect(resetCalls).toBe(1)
    // (2) onSyntaxRefresh 被调用一次
    expect(refreshed).toBe(1)
    // (3) 边界重建：syntaxResetKey 递增 → ErrorBoundary 重新挂载 → 容器被重新渲染
    //     （mock 持续抛错，故 renderCount 递增且 fallback 保持）
    expect(h.renderCount).toBeGreaterThan(before)
    expect(host.textContent).toContain('读写语法包文件时发生输入 / 输出错误')
  })

  it('确认态点「取消」：不调用 reset，回到初始态（重置按钮再次出现）', async () => {
    await render({ activeTab: 'management', onSyntaxRefresh: () => { refreshed++ } })
    const subtab = Array.from(host.querySelectorAll('.management-subtab'))
      .find((b) => b.textContent?.includes('语法包'))
    click(subtab)
    await flushAll()
    click(btnByText('button', '重置全部语法包'))
    await flushAll()
    expect(host.textContent).toContain('明文参数') // 已进入确认态
    click(btnByText('button', '取消'))
    await flushAll()
    // 取消：reset 不被调用，确认态消失，回到初始重置按钮
    expect(resetCalls).toBe(0)
    expect(refreshed).toBe(0)
    expect(host.textContent).not.toContain('明文参数')
    expect(btnByText('button', '重置全部语法包')).toBeTruthy()
    expect(btnByText('button', '确认重置')).toBeUndefined()
  })
})
