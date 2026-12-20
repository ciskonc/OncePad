// ============================================================================
// settings-ipc.test.ts -- 统一设置端点契约（M1 收尾：设置类通道合并）。
//
// 旧实现把 28 个设置项摊成 28 个 IPC 通道（get-config + 27 个 set-*）。
// 本文件锁定「合并后」的统一端口契约：主进程只保留 2 个通道
//   settings:get            -> 全量归一配置
//   settings:set(key, value)-> 单设置项写（内部按 key 分发执行器）
// 并对每个设置项逐项断言（与 737a506 的 28 个旧 handler 行为一致）：
//   1. 合法值写入生效（磁盘独立预言机：直接读 config.json）；
//   2. 非法值处理与现状一致（拒绝返回 false / 越界回落默认）；
//   3. 副作用被调用，且发生在写盘之后（顺序数组 ['write', 'effect']）。
//
// 依赖注入方式与 ipc-settings 既有测试一致：fake registerIpc 捕获 handler +
// 真实文件 ConfigStore（临时目录）+ 副作用回调 spy。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConfigStore, type ConfigStore } from './config-store'
import { registerSettingsIpc, type SettingsHandler } from './ipc-settings'
import { DEFAULT_SHORTCUT } from './config-normalize'

let tmpDir: string
let configPath: string
let store: ConfigStore
let handlers: Map<string, SettingsHandler>
let applyShortcut: ReturnType<typeof vi.fn>
let applyAlwaysOnTop: ReturnType<typeof vi.fn>
let rebuildWindow: ReturnType<typeof vi.fn>
let applyLoginItem: ReturnType<typeof vi.fn>
let recalcDraftExpiry: ReturnType<typeof vi.fn>

/** 旧 28 个通道名（合并后必须全部消失）。 */
const LEGACY_CHANNELS = [
  'get-config', 'set-shortcut', 'set-local-shortcut', 'set-always-on-top',
  'set-close-last-window-behavior', 'set-indent', 'set-font-en', 'set-font-cn',
  'set-font-size', 'set-font-split', 'set-ui-scale', 'set-language',
  'set-draft-ttl-days', 'set-auto-launch', 'set-blur-to-hide', 'set-show-system-window',
  'set-show-line-numbers', 'set-line-number-mode', 'set-typora-blank-line',
  'set-editor-line-height', 'set-editor-padding', 'set-show-minimap',
  'set-enable-sequence-suggestion', 'set-seq-accept-mode', 'set-link-click-behavior',
  'set-navbar-button', 'set-show-debug-tab', 'set-default-workspace',
]

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-settings-ipc-'))
  configPath = path.join(tmpDir, 'config.json')
  store = createConfigStore({ configPath })
  handlers = new Map()
  applyShortcut = vi.fn()
  applyAlwaysOnTop = vi.fn()
  rebuildWindow = vi.fn()
  applyLoginItem = vi.fn()
  recalcDraftExpiry = vi.fn()
  registerSettingsIpc({
    store,
    registerIpc: (channel, handler) => {
      handlers.set(channel, handler)
    },
    applyShortcut,
    applyAlwaysOnTop,
    rebuildWindow,
    applyLoginItem,
    recalcDraftExpiry,
  })
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function readDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
}

async function call(channel: string, ...args: unknown[]): Promise<unknown> {
  const h = handlers.get(channel)
  if (!h) throw new Error(`handler not registered: ${channel}`)
  return await h({}, ...args)
}

/** 统一写入口（测试专用糖）。 */
function set(key: string, value: unknown): Promise<unknown> {
  return call('settings:set', key, value)
}

/**
 * 记录「写盘」与「副作用」的全局顺序：包装 store.writeConfig，并把副作用
 * 回调改为向同一数组 push。用于断言「先写盘、后副作用」的顺序不变。
 */
function trackOrder(): string[] {
  const order: string[] = []
  const origWrite = store.writeConfig.bind(store)
  vi.spyOn(store, 'writeConfig').mockImplementation((config) => {
    order.push('write')
    origWrite(config)
  })
  applyShortcut.mockImplementation(() => { order.push('applyShortcut') })
  applyAlwaysOnTop.mockImplementation(() => { order.push('applyAlwaysOnTop') })
  rebuildWindow.mockImplementation(() => { order.push('rebuildWindow') })
  applyLoginItem.mockImplementation(() => { order.push('applyLoginItem') })
  recalcDraftExpiry.mockImplementation(() => { order.push('recalcDraftExpiry') })
  return order
}

// ============================================================================
// 注册契约：只有 2 个统一通道，旧 28 通道全部移除
// ============================================================================

describe('settings-ipc: 统一注册契约', () => {
  it('只注册 settings:get 与 settings:set 两个通道', () => {
    expect(handlers.size).toBe(2)
    expect(handlers.has('settings:get')).toBe(true)
    expect(handlers.has('settings:set')).toBe(true)
  })

  it('旧 28 个设置通道全部移除', () => {
    for (const ch of LEGACY_CHANNELS) {
      expect(handlers.has(ch), `旧通道未移除: ${ch}`).toBe(false)
    }
  })

  it('settings:get 返回全量归一配置（默认值）', async () => {
    const cfg = (await call('settings:get')) as Record<string, unknown>
    expect(cfg.shortcut).toBe(DEFAULT_SHORTCUT)
    expect(cfg.indentSize).toBe(2)
    expect(cfg.language).toBe('zh-CN')
    expect(cfg.editorLineHeight).toBe(1.7)
  })

  it('settings:set 对未知设置项返回 false 且不写盘', async () => {
    const ok = await set('notASetting', 1)
    expect(ok).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
  })
})

// ============================================================================
// 快捷键（旧 set-shortcut / set-local-shortcut）
// ============================================================================

describe('settings-ipc: shortcut / localShortcut', () => {
  it('shortcut 合法值写入生效并触发 applyShortcut', async () => {
    const ok = await set('shortcut', 'Alt+W')
    expect(ok).toBe(true)
    expect(readDisk().shortcut).toBe('Alt+W')
    expect(applyShortcut).toHaveBeenCalledTimes(1)
    expect(applyShortcut).toHaveBeenCalledWith(expect.objectContaining({ shortcut: 'Alt+W' }))
  })

  it('shortcut 接受空串（禁用）', async () => {
    expect(await set('shortcut', '')).toBe(true)
    expect(readDisk().shortcut).toBe('')
  })

  it('shortcut 非法语法拒绝且不写盘、无副作用', async () => {
    expect(await set('shortcut', 'Ctrl+W!!')).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
    expect(applyShortcut).not.toHaveBeenCalled()
  })

  it('localShortcut 按 name 写入 new / copy / recentFiles', async () => {
    expect(await set('localShortcut', { name: 'new', shortcut: 'Alt+N' })).toBe(true)
    expect(readDisk().newShortcut).toBe('Alt+N')
    expect(await set('localShortcut', { name: 'copy', shortcut: 'Alt+C' })).toBe(true)
    expect(readDisk().copyShortcut).toBe('Alt+C')
    expect(await set('localShortcut', { name: 'recentFiles', shortcut: 'Alt+R' })).toBe(true)
    expect(readDisk().recentFilesShortcut).toBe('Alt+R')
  })

  it('localShortcut 拒绝未知 name 与非法快捷键', async () => {
    expect(await set('localShortcut', { name: 'bogus', shortcut: 'Alt+X' })).toBe(false)
    expect(await set('localShortcut', { name: 'new', shortcut: 'bad!!' })).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
  })
})

// ============================================================================
// 窗口行为设置（旧 set-always-on-top / set-close-last-window-behavior / set-show-system-window）
// ============================================================================

describe('settings-ipc: 窗口行为设置', () => {
  it('alwaysOnTop 归一、持久化、应用到窗口、返回归一值', async () => {
    expect(await set('alwaysOnTop', true)).toBe(true)
    expect(readDisk().alwaysOnTop).toBe(true)
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(true)

    expect(await set('alwaysOnTop', false)).toBe(false)
    expect(readDisk().alwaysOnTop).toBe(false)
    expect(applyAlwaysOnTop).toHaveBeenCalledWith(false)
  })

  it('alwaysOnTop 非布尔输入归一为 false', async () => {
    expect(await set('alwaysOnTop', 'yes')).toBe(false)
    expect(readDisk().alwaysOnTop).toBe(false)
  })

  it('closeLastWindowBehavior 仅接受 hide/confirm/quit', async () => {
    expect(await set('closeLastWindowBehavior', 'confirm')).toBe(true)
    expect(readDisk().closeLastWindowBehavior).toBe('confirm')
    expect(await set('closeLastWindowBehavior', 'explode')).toBe(false)
    expect(readDisk().closeLastWindowBehavior).toBe('confirm') // 不变
  })

  it('showSystemWindow 持久化并触发窗口重建', async () => {
    expect(await set('showSystemWindow', true)).toBe(true)
    expect(readDisk().showSystemWindow).toBe(true)
    expect(rebuildWindow).toHaveBeenCalledTimes(1)
    expect(rebuildWindow).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ showSystemWindow: true }))
  })
})

// ============================================================================
// 编辑器基础（旧 set-indent / set-font-* / set-ui-scale / set-language）
// ============================================================================

describe('settings-ipc: 编辑器基础', () => {
  it('indent 归一 indentType 并对非法 indentSize 回落 2', async () => {
    expect(await set('indent', { indentType: 'tab', indentSize: 4 })).toBeUndefined()
    expect(readDisk().indentType).toBe('tab')
    expect(readDisk().indentSize).toBe(4)

    expect(await set('indent', { indentType: 'bogus', indentSize: 3 })).toBeUndefined()
    expect(readDisk().indentType).toBe('space') // 非 'tab' -> space
    expect(readDisk().indentSize).toBe(2) // 非法 size -> 2
  })

  it('fontSize 接受 12..24、拒绝越界', async () => {
    expect(await set('fontSize', 12)).toBe(true)
    expect(await set('fontSize', 24)).toBe(true)
    expect(await set('fontSize', 11)).toBe(false)
    expect(await set('fontSize', 25)).toBe(false)
    expect(readDisk().fontSize).toBe(24) // 最后一次合法写入生效
  })

  it('uiScale 接受 80..200、拒绝越界', async () => {
    expect(await set('uiScale', 80)).toBe(true)
    expect(await set('uiScale', 200)).toBe(true)
    expect(await set('uiScale', 79)).toBe(false)
    expect(await set('uiScale', 201)).toBe(false)
    expect(readDisk().uiScale).toBe(200)
  })

  it('fontEn / fontCn 拒绝空名', async () => {
    expect(await set('fontEn', 'Arial')).toBe(true)
    expect(readDisk().fontEn).toBe('Arial')
    expect(await set('fontEn', '')).toBe(false)
    expect(await set('fontCn', '宋体')).toBe(true)
    expect(readDisk().fontCn).toBe('宋体')
    expect(await set('fontCn', '')).toBe(false)
  })

  it('language 仅接受受支持代码', async () => {
    expect(await set('language', 'en')).toBe(true)
    expect(readDisk().language).toBe('en')
    expect(await set('language', 'kl-kl')).toBe(false)
    expect(readDisk().language).toBe('en')
  })

  it('fontSplit 归一为布尔', async () => {
    expect(await set('fontSplit', true)).toBe(true)
    expect(readDisk().fontSplit).toBe(true)
    expect(await set('fontSplit', false)).toBe(true)
    expect(readDisk().fontSplit).toBe(false)
  })
})

// ============================================================================
// 编辑器外观（旧 set-editor-line-height / set-editor-padding / set-show-* 等）
// ============================================================================

describe('settings-ipc: 编辑器外观', () => {
  it('editorLineHeight 越界回落 1.7（而非拒绝）', async () => {
    expect(await set('editorLineHeight', 1.5)).toBe(true)
    expect(readDisk().editorLineHeight).toBe(1.5)
    expect(await set('editorLineHeight', 99)).toBe(true) // 回落，非拒绝
    expect(readDisk().editorLineHeight).toBe(1.7)
  })

  it('editorPadding 越界回落 24（而非拒绝）', async () => {
    expect(await set('editorPadding', 30)).toBe(true)
    expect(readDisk().editorPadding).toBe(30)
    expect(await set('editorPadding', 99)).toBe(true)
    expect(readDisk().editorPadding).toBe(24)
  })

  const toggles: Array<[string, string]> = [
    ['blurToHide', 'blurToHide'],
    ['showLineNumbers', 'showLineNumbers'],
    ['typoraBlankLine', 'typoraBlankLine'],
    ['showMinimap', 'showMinimap'],
    ['enableSequenceSuggestion', 'enableSequenceSuggestion'],
    ['showDebugTab', 'showDebugTab'],
  ]
  for (const [key, field] of toggles) {
    it(`${key} 布尔 true->true / false->false 落盘`, async () => {
      expect(await set(key, true)).toBe(true)
      expect(readDisk()[field]).toBe(true)
      expect(await set(key, false)).toBe(true)
      expect(readDisk()[field]).toBe(false)
    })
  }

  it('lineNumberMode 仅 "visual" 映射为 visual，其余回落 logical', async () => {
    expect(await set('lineNumberMode', 'visual')).toBe(true)
    expect(readDisk().lineNumberMode).toBe('visual')
    expect(await set('lineNumberMode', 'bogus')).toBe(true)
    expect(readDisk().lineNumberMode).toBe('logical')
  })
})

// ============================================================================
// ★ Batch 4 路 F1（M2 遗留 §四.6 口径差锁定，不改行为）：copyOnHide /
//   autoLoadHeavy 写盘端严格 `=== true` 口径 —— 任何非 true 入参归一 false
//   落盘。与读盘端容错 `!== false`（config-normalize.test.ts 锁定）互补构成
//   有意口径差：渲染层只显式传布尔，「缺键 = 默认开」由读盘端兜底。
// ============================================================================

describe('settings-ipc: ★ 路 F1 copyOnHide / autoLoadHeavy 写盘严格口径（=== true）', () => {
  it('copyOnHide 显式 true → 落盘 true', async () => {
    expect(await set('copyOnHide', true)).toBe(true)
    expect(readDisk().copyOnHide).toBe(true)
  })

  it('copyOnHide 显式 false → 落盘 false', async () => {
    expect(await set('copyOnHide', false)).toBe(true)
    expect(readDisk().copyOnHide).toBe(false)
  })

  it('copyOnHide 非布尔入参（undefined / "true" / 1 / null / {}）→ 严格归一 false 落盘', async () => {
    for (const bad of [undefined, 'true', 1, null, {}]) {
      fs.rmSync(configPath, { force: true }) // 每轮独立：磁盘只反映本轮写入
      expect(await set('copyOnHide', bad)).toBe(true)
      expect(readDisk().copyOnHide, `入参 ${String(bad)}`).toBe(false)
    }
  })

  it('autoLoadHeavy 同型：非布尔入参严格归一 false 落盘', async () => {
    expect(await set('autoLoadHeavy', undefined)).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(false)
    expect(await set('autoLoadHeavy', true)).toBe(true)
    expect(readDisk().autoLoadHeavy).toBe(true)
  })
})

// ============================================================================
// 序号补全 / 链接 / 导航栏 / 工作区（旧 set-seq-accept-mode 等）
// ============================================================================

describe('settings-ipc: 序号补全 / 链接 / 导航栏 / 工作区', () => {
  it('seqAcceptMode 路由 tab/enter，其他 mode 不改动但仍返回 true', async () => {
    expect(await set('seqAcceptMode', { mode: 'tab', enabled: true })).toBe(true)
    expect(readDisk().seqAcceptOnTab).toBe(true)
    expect(await set('seqAcceptMode', { mode: 'enter', enabled: false })).toBe(true)
    expect(readDisk().seqAcceptOnEnter).toBe(false)
    // 未知 mode 两个字段都不变，但仍返回 true（沿用旧 handler 原样行为）
    await set('seqAcceptMode', { mode: 'type', enabled: true })
    expect(readDisk().seqAcceptOnTab).toBe(true)
    expect(readDisk().seqAcceptOnEnter).toBe(false)
  })

  it('linkClickBehavior 仅 "ask" 映射为 ask，其余回落 direct', async () => {
    expect(await set('linkClickBehavior', 'ask')).toBe(true)
    expect(readDisk().linkClickBehavior).toBe('ask')
    expect(await set('linkClickBehavior', 'anything')).toBe(true)
    expect(readDisk().linkClickBehavior).toBe('direct')
  })

  it('navbarButton 守护 settings 键、接受已知键、拒绝未知键', async () => {
    expect(await set('navbarButton', { key: 'settings', enabled: false })).toBe(false) // 守护
    expect(await set('navbarButton', { key: 'pin', enabled: false })).toBe(true)
    expect((readDisk().navbarButtons as Record<string, unknown>).pin).toBe(false)
    expect(await set('navbarButton', { key: 'notAButton', enabled: true })).toBe(false)
  })

  it('defaultWorkspaceId 非字符串强制为空串', async () => {
    expect(await set('defaultWorkspaceId', 'ws-1')).toBe(true)
    expect(readDisk().defaultWorkspaceId).toBe('ws-1')
    expect(await set('defaultWorkspaceId', 42)).toBe(true)
    expect(readDisk().defaultWorkspaceId).toBe('')
  })
})

// ============================================================================
// 草稿 TTL / 开机自启（带副作用）
// ============================================================================

describe('settings-ipc: draftTtlDays / autoLaunch', () => {
  it('draftTtlDays 持久化合法 TTL 并重算草稿过期', async () => {
    expect(await set('draftTtlDays', 7)).toBe(true)
    expect(readDisk().draftTtlDays).toBe(7)
    expect(recalcDraftExpiry).toHaveBeenCalledWith(7)
  })

  it('draftTtlDays 拒绝 {1,2,3,7,30,365} 之外的值', async () => {
    expect(await set('draftTtlDays', 5)).toBe(false)
    expect(fs.existsSync(configPath)).toBe(false)
    expect(recalcDraftExpiry).not.toHaveBeenCalled()
  })

  it('autoLaunch 持久化归一标志并注册登录项', async () => {
    expect(await set('autoLaunch', { enabled: true, hidden: true })).toBe(true)
    expect(readDisk().autoLaunch).toBe(true)
    expect(readDisk().autoLaunchHidden).toBe(true)
    expect(applyLoginItem).toHaveBeenCalledWith(true, true)

    expect(await set('autoLaunch', { enabled: false, hidden: false })).toBe(true)
    expect(readDisk().autoLaunch).toBe(false)
    expect(applyLoginItem).toHaveBeenCalledWith(false, false)
  })
})

// ============================================================================
// 副作用顺序：先写盘、后副作用（与 737a506 各 handler 的顺序一致）
// ============================================================================

describe('settings-ipc: 副作用发生在写盘之后', () => {
  it('shortcut: write -> applyShortcut', async () => {
    const order = trackOrder()
    await set('shortcut', 'Alt+W')
    expect(order).toEqual(['write', 'applyShortcut'])
  })

  it('alwaysOnTop: write -> applyAlwaysOnTop', async () => {
    const order = trackOrder()
    await set('alwaysOnTop', true)
    expect(order).toEqual(['write', 'applyAlwaysOnTop'])
  })

  it('draftTtlDays: write -> recalcDraftExpiry', async () => {
    const order = trackOrder()
    await set('draftTtlDays', 7)
    expect(order).toEqual(['write', 'recalcDraftExpiry'])
  })

  it('autoLaunch: write -> applyLoginItem', async () => {
    const order = trackOrder()
    await set('autoLaunch', { enabled: true, hidden: false })
    expect(order).toEqual(['write', 'applyLoginItem'])
  })

  it('showSystemWindow: write -> rebuildWindow', async () => {
    const order = trackOrder()
    await set('showSystemWindow', true)
    expect(order).toEqual(['write', 'rebuildWindow'])
  })

  it('被拒绝的写入不触发任何副作用', async () => {
    const order = trackOrder()
    await set('shortcut', 'bad!!')
    await set('draftTtlDays', 5)
    expect(order).toEqual([])
  })
})