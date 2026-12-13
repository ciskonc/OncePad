// ============================================================================
// settings-bridge.test.ts -- preload 桥 + 渲染层调用点的合并契约（M1 收尾）。
//
// 三层断言：
//   ① preload 桥（electron/preload.ts）：mock electron 后真实 import，捕获
//      contextBridge.exposeInMainWorld 暴露的对象，断言统一端口 settings.get /
//      settings.set 存在且打到 settings:get / settings:set 通道；旧 27 个
//      setXxx 方法与 getConfig 确已移除；源码里不残留旧通道名字符串。
//   ② 类型声明（src/types.d.ts）：ElectronAPI 含 settings 端口，旧 set 方法
//      声明移除。
//   ③ 渲染层调用点（src/**/*.tsx，非测试）：不再引用 electronAPI.<旧方法>；
//      App.tsx 改用 electronAPI.settings.get / settings.set。
// ============================================================================

import { describe, it, expect, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..', '..') // 仓库根（wt/）

/** 旧 27 个 setXxx 方法 + getConfig（合并后 preload / 类型 / 渲染层都不得再出现）。 */
const LEGACY_API_METHODS = [
  'getConfig', 'setShortcut', 'setLocalShortcut', 'setAlwaysOnTop', 'setIndent',
  'setFontEn', 'setFontCn', 'setFontSize', 'setFontSplit', 'setUiScale',
  'setLanguage', 'setCloseLastWindowBehavior', 'setDraftTtlDays', 'setAutoLaunch',
  'setBlurToHide', 'setShowSystemWindow', 'setShowLineNumbers', 'setLineNumberMode',
  'setTyporaBlankLine', 'setEditorLineHeight', 'setEditorPadding', 'setShowMinimap',
  'setNavbarButton', 'setShowDebugTab', 'setEnableSequenceSuggestion', 'setSeqAcceptMode',
  'setLinkClickBehavior', 'setDefaultWorkspace',
]

/** 旧 27 个 set-* 通道 + get-config（合并后不得再作为 invoke 通道出现）。 */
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

const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.ts'), 'utf-8')
const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'types.d.ts'), 'utf-8')
const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'App.tsx'), 'utf-8')

// ============================================================================
// ① preload 桥：真实 import + 捕获 exposeInMainWorld 对象
// ============================================================================

describe('settings-bridge: preload 桥', () => {
  let exposed: Record<string, unknown>
  let invoke: ReturnType<typeof vi.fn>

  beforeAll(async () => {
    const invokeSpy = vi.fn(() => Promise.resolve(undefined))
    vi.doMock('electron', () => ({
      contextBridge: { exposeInMainWorld: vi.fn((_name: string, obj: unknown) => { exposed = obj as Record<string, unknown> }) },
      ipcRenderer: {
        invoke: invokeSpy,
        sendSync: vi.fn(),
        on: vi.fn(),
        removeListener: vi.fn(),
      },
    }))
    invoke = invokeSpy
    await import(path.join(ROOT, 'electron', 'preload.ts'))
  })

  it('暴露统一端口 settings.get / settings.set', () => {
    expect(exposed).toBeTruthy()
    const settings = exposed.settings as { get?: unknown; set?: unknown } | undefined
    expect(settings, 'settings 端口不存在').toBeTruthy()
    expect(typeof settings?.get).toBe('function')
    expect(typeof settings?.set).toBe('function')
  })

  it('settings.get 打到 settings:get 通道', async () => {
    invoke.mockClear()
    const settings = exposed.settings as { get: () => unknown }
    await settings.get()
    expect(invoke).toHaveBeenCalledWith('settings:get')
  })

  it('settings.set 打到 settings:set 通道并透传 key/value', async () => {
    invoke.mockClear()
    const settings = exposed.settings as { set: (k: string, v: unknown) => unknown }
    await settings.set('shortcut', 'Alt+W')
    expect(invoke).toHaveBeenCalledWith('settings:set', 'shortcut', 'Alt+W')
  })

  it('旧 27 个 setXxx 方法与 getConfig 已从桥移除', () => {
    for (const m of LEGACY_API_METHODS) {
      expect(exposed[m], `旧桥方法未移除: ${m}`).toBeUndefined()
    }
  })

  it('preload 源码不残留旧通道名字符串', () => {
    for (const ch of LEGACY_CHANNELS) {
      expect(preloadSrc.includes(`'${ch}'`), `preload 残留旧通道: ${ch}`).toBe(false)
    }
  })
})

// ============================================================================
// ② 类型声明：src/types.d.ts
// ============================================================================

describe('settings-bridge: 类型声明（types.d.ts）', () => {
  it('ElectronAPI 声明 settings 端口', () => {
    expect(typesSrc).toMatch(/settings\s*:\s*SettingsPort/)
  })

  it('旧 set 方法声明已从 ElectronAPI 移除', () => {
    for (const m of LEGACY_API_METHODS) {
      // 方法声明形如 `setShortcut: (...) => ...`
      expect(typesSrc, `types.d.ts 残留旧方法声明: ${m}`).not.toMatch(new RegExp(`\\b${m}\\s*:`))
    }
  })
})

// ============================================================================
// ③ 渲染层调用点：src/**/*.tsx（非测试）
// ============================================================================

describe('settings-bridge: 渲染层调用点', () => {
  /** 收集 src 下全部非测试 .tsx 文件。 */
  function collectTsx(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) collectTsx(full, out)
      else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) out.push(full)
    }
    return out
  }

  it('渲染层任何 .tsx 都不再引用 electronAPI.<旧设置方法>', () => {
    const files = collectTsx(path.join(ROOT, 'src'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf-8')
      for (const m of LEGACY_API_METHODS) {
        const re = new RegExp(`electronAPI\\.${m}\\b`)
        expect(re.test(src), `${path.relative(ROOT, file)} 仍调用 electronAPI.${m}`).toBe(false)
      }
    }
  })

  it('App.tsx 改用 electronAPI.settings.get / settings.set', () => {
    expect(appSrc).toMatch(/electronAPI\.settings\.get\(/)
    expect(appSrc).toMatch(/electronAPI\.settings\.set\(/)
  })
})