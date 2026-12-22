// @vitest-environment jsdom
// ============================================================================
// components/SyntaxPacksPanel.test.tsx —— M5-3 语法包面板交互契约（方案 §9.1）
//
// jsdom + React act + createRoot（照 SettingsPanel.lazy-load.test.ts）。i18n 用真实
// 实例（import '../i18n'，zh-CN 同步就位），断言用户真正看到的译文与「无裸 key」。
//
// mock 两点：
//   1. lib/syntax-validate 的 validateSyntaxPackText（避免测试环境真实懒加载
//      safe-regex chunk；校验逻辑由 core/syntax/validate.test.ts 覆盖）；
//   2. window.electronAPI.syntax（IPC 端口；断言调用与「取消不写」）。
//
// 受控模式：直接渲染 SyntaxPacksPanel 并传入 runtime（不触发容器 state() 自管）。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// mock 校验器（hoisted；避免真实 safe-regex 懒加载）
vi.mock('../lib/syntax-validate', () => ({
  validateSyntaxPackText: vi.fn(),
}))

import { SyntaxPacksPanel, type SyntaxPacksRuntime } from './SyntaxPacksPanel'
import { validateSyntaxPackText } from '../lib/syntax-validate'
import type { SyntaxEntry, SyntaxPackageSource } from '../core/syntax/types'
import '../i18n'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function makeSource (over: Partial<SyntaxPackageSource> = {}): SyntaxPackageSource {
  return {
    schemaVersion: 1,
    id: 'author.callouts',
    name: 'Callouts',
    version: '1.0.0',
    settings: { issueBase: { type: 'string', default: '', maxLength: 256 } },
    blocks: [{ kind: 'container', name: 'note', title: 'Note', tone: 'info' }],
    inline: [
      {
        id: 'issue',
        pattern: '#(\\d+)',
        flags: 'u',
        action: { type: 'openUrl', url: '{settings.issueBase}$1' },
      },
    ],
    ...over,
  }
}

function makeEntry (over: Partial<SyntaxEntry> = {}): SyntaxEntry {
  return {
    source: makeSource(),
    enabled: false,
    values: {},
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

// ---------------------------------------------------------------------------
// IPC mock
// ---------------------------------------------------------------------------

interface SyntaxCalls {
  upsert: unknown[]
  update: Array<{ id: string; patch: unknown }>
  remove: string[]
  reset: number
  importDialog: number
  exportDialog: string[]
  state: number
}
let calls: SyntaxCalls

function makeSyntaxApi (overrides: Partial<Record<string, () => unknown>> = {}): Record<string, unknown> {
  calls = { upsert: [], update: [], remove: [], reset: 0, importDialog: 0, exportDialog: [], state: 0 }
  const api: Record<string, unknown> = {
    state: () => { calls.state++; return Promise.resolve({ ok: true, state: { schemaVersion: 1, packages: [] } }) },
    upsert: (source: unknown, replace?: boolean) => { calls.upsert.push({ source, replace }); return Promise.resolve({ ok: true, id: (source as SyntaxPackageSource).id }) },
    update: (id: string, patch: unknown) => { calls.update.push({ id, patch }); return Promise.resolve({ ok: true }) },
    remove: (id: string) => { calls.remove.push(id); return Promise.resolve({ ok: true }) },
    reset: () => { calls.reset++; return Promise.resolve({ ok: true, backupCreated: false }) },
    importDialog: () => { calls.importDialog++; return Promise.resolve({ ok: true, canceled: true }) },
    exportDialog: (id: string) => { calls.exportDialog.push(id); return Promise.resolve({ ok: true, canceled: true }) },
    report: () => undefined,
    ...overrides,
  }
  return api
}

// ---------------------------------------------------------------------------
// 渲染 helper
// ---------------------------------------------------------------------------

let host: HTMLDivElement
let root: Root

async function render (runtime: SyntaxPacksRuntime, extra: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    root.render(
      createElement(SyntaxPacksPanel, {
        runtime,
        onRefresh: () => Promise.resolve(),
        ...extra,
      }),
    )
  })
}

function click (el: Element | null | undefined): void {
  if (!el) throw new Error('click target not found')
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function q (sel: string): HTMLElement | null {
  return host.querySelector(sel) as HTMLElement | null
}
function qa (sel: string): HTMLElement[] {
  return Array.from(host.querySelectorAll(sel)) as HTMLElement[]
}
function textOf (sel: string): string {
  return q(sel)?.textContent ?? ''
}

// 等待所有挂起的微任务（IPC promise + state 更新）落在 act 内
async function flush (): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { syntax: makeSyntaxApi() }
  vi.mocked(validateSyntaxPackText).mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

describe('SyntaxPacksPanel · 空态', () => {
  it('无包：显示空态标题 + 填入示例 + 导入按钮（可访问名称非空）', async () => {
    await render({ packages: [] })
    expect(host.textContent).toContain('还没有语法包')
    const btns = qa('button')
    const fill = btns.find((b) => b.textContent?.includes('填入示例'))
    const imp = btns.find((b) => b.textContent?.includes('导入 JSON'))
    expect(fill).toBeTruthy()
    expect(imp).toBeTruthy()
    // 仅预览提示存在
    expect(host.textContent).toContain('只读预览')
  })

  it('填入示例：仅打开编辑器填入 JSON，不调用 upsert（不保存不启用）', async () => {
    await render({ packages: [] })
    const fill = qa('button').find((b) => b.textContent?.includes('填入示例'))
    click(fill)
    await flush()
    // 编辑器打开，textarea 含示例 JSON
    const ta = q('#syntax-editor-textarea') as HTMLTextAreaElement | null
    expect(ta).toBeTruthy()
    expect(ta!.value).toContain('example.callouts')
    expect(ta!.value).toContain('note')
    // 未调用 upsert（仅填入，不保存）
    expect(calls.upsert).toHaveLength(0)
    expect(calls.update).toHaveLength(0)
  })
})

describe('SyntaxPacksPanel · 包列表与状态', () => {
  it('有包：显示名称 + id@version + 规则摘要 + 状态徽标', async () => {
    await render({ packages: [makeEntry()] })
    expect(host.textContent).toContain('Callouts')
    expect(host.textContent).toContain('author.callouts@1.0.0')
    expect(host.textContent).toContain('已停用')
    expect(host.textContent).toContain('1 个块容器')
  })

  it('启用包显示「已启用」徽标', async () => {
    await render({ packages: [makeEntry({ enabled: true })] })
    expect(host.textContent).toContain('已启用')
  })

  it('invalid 条目显示「已损坏」且开关禁用', async () => {
    await render({ packages: [makeEntry({ invalid: 'E_SYNTAX_TYPE', enabled: false })] })
    expect(host.textContent).toContain('已损坏')
    const sw = q('.switch input') as HTMLInputElement | null
    expect(sw).toBeTruthy()
    expect(sw!.disabled).toBe(true)
  })

  it('缺 source 占位条目（store 生成 __invalid_N）安全渲染：徽标 + 开关禁用 + 可删除，不崩溃', async () => {
    // P1-2：store.read() 对缺/非法 source 条目生成占位 source（__invalid_N）+ invalid 码；
    // 面板渲染不访问缺失字段、不抛错（ruleCounts 用 ??，name/id/version 占位齐备）
    const placeholder = makeEntry({
      source: { schemaVersion: 1, id: '__invalid_0', name: '(invalid)', version: '0.0.0' },
      invalid: 'E_SYNTAX_TYPE',
      enabled: false,
    })
    await render({ packages: [placeholder] })
    expect(host.textContent).toContain('已损坏')
    expect(host.textContent).toContain('(invalid)')
    expect(host.textContent).toContain('__invalid_0@0.0.0')
    const sw = q('.switch input') as HTMLInputElement
    expect(sw.disabled).toBe(true) // 强制停用（开关禁用）
    const del = qa('button').find((b) => b.textContent?.includes('删除'))
    expect(del).toBeTruthy() // 可删除
    click(del)
    await flush()
    expect(q('[role="alertdialog"]')).toBeTruthy() // 删除确认可达
  })

  it('invalid 条目：编辑 / 导出禁用 + 行内说明出现；删除可用（P2-2，不崩溃）', async () => {
    const placeholder = makeEntry({
      source: { schemaVersion: 1, id: '__invalid_0', name: '(invalid)', version: '0.0.0' },
      invalid: 'E_SYNTAX_TYPE',
      enabled: false,
    })
    await render({ packages: [placeholder] })
    const edit = qa('button').find((b) => b.textContent?.includes('编辑'))
    const exp = qa('button').find((b) => b.textContent?.includes('导出'))
    const del = qa('button').find((b) => b.textContent?.includes('删除'))
    expect(edit).toBeTruthy()
    expect(exp).toBeTruthy()
    expect((edit as HTMLButtonElement).disabled).toBe(true)
    expect((exp as HTMLButtonElement).disabled).toBe(true)
    expect((del as HTMLButtonElement).disabled).toBe(false)
    // 行内说明（真实 i18n，无裸 key）
    expect(host.textContent).toContain('无法编辑或导出')
    expect(host.textContent).not.toContain('settings.syntax.invalidEntryHint')
    // 禁用按钮点击无效果：编辑器不打开、exportDialog 不调用、面板不崩
    click(edit)
    await flush()
    expect(q('#syntax-editor-textarea')).toBeNull()
    expect(calls.exportDialog).toHaveLength(0)
    expect(host.textContent).toContain('(invalid)')
  })

  it('正常条目：编辑 / 导出仍可用（P2-2 不误伤）', async () => {
    await render({ packages: [makeEntry()] })
    const edit = qa('button').find((b) => b.textContent?.includes('编辑'))
    const exp = qa('button').find((b) => b.textContent?.includes('导出'))
    expect((edit as HTMLButtonElement).disabled).toBe(false)
    expect((exp as HTMLButtonElement).disabled).toBe(false)
    expect(host.textContent).not.toContain('无法编辑或导出')
  })
})

describe('SyntaxPacksPanel · 启用确认（取消不写）', () => {
  it('停→启：弹出 alertdialog 显示外链域名摘要；取消不调用 update', async () => {
    await render({ packages: [makeEntry()] })
    const sw = q('.switch input') as HTMLInputElement
    // 模拟勾选（停→启）
    act(() => {
      sw.checked = true
      sw.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()
    // alertdialog 出现，含域名摘要（from-setting 未填 → enableTargetUnset）
    const dlg = q('[role="alertdialog"]')
    expect(dlg).toBeTruthy()
    expect(dlg!.textContent).toContain('启用语法包')
    expect(dlg!.textContent).toContain('issueBase')
    // 取消
    const cancel = Array.from(dlg!.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'))
    click(cancel)
    await flush()
    // 取消后不写
    expect(calls.update).toHaveLength(0)
    expect(q('[role="alertdialog"]')).toBeNull()
  })

  it('停→启确认后调用 update(enabled:true)', async () => {
    await render({ packages: [makeEntry()] })
    const sw = q('.switch input') as HTMLInputElement
    act(() => {
      sw.checked = true
      sw.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()
    const dlg = q('[role="alertdialog"]')!
    const enable = Array.from(dlg.querySelectorAll('button')).find((b) => b.textContent?.includes('启用'))
    click(enable)
    await flush()
    expect(calls.update).toHaveLength(1)
    expect(calls.update[0]).toMatchObject({ id: 'author.callouts', patch: { enabled: true } })
  })

  it('启→停：直接停用，无确认框', async () => {
    await render({ packages: [makeEntry({ enabled: true })] })
    const sw = q('.switch input') as HTMLInputElement
    act(() => {
      sw.checked = false
      sw.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(q('[role="alertdialog"]')).toBeNull()
    expect(calls.update).toHaveLength(1)
    expect(calls.update[0]).toMatchObject({ patch: { enabled: false } })
  })
})

describe('SyntaxPacksPanel · 删除确认', () => {
  it('删除：弹确认框；确认调用 remove', async () => {
    await render({ packages: [makeEntry()] })
    const del = qa('button').find((b) => b.textContent?.includes('删除'))
    click(del)
    await flush()
    const dlg = q('[role="alertdialog"]')
    expect(dlg).toBeTruthy()
    expect(dlg!.textContent).toContain('删除语法包？')
    expect(dlg!.textContent).toContain('不可撤销')
    const confirm = Array.from(dlg!.querySelectorAll('button')).find((b) => b.textContent?.includes('确认删除'))
    click(confirm)
    await flush()
    expect(calls.remove).toEqual(['author.callouts'])
  })
})

describe('SyntaxPacksPanel · 重置确认（含数量）', () => {
  it('重置：弹确认框显示包数量；确认调用 reset', async () => {
    await render({ packages: [makeEntry(), makeEntry({ source: makeSource({ id: 'b.c' }) })] })
    const reset = qa('button').find((b) => b.textContent?.includes('重置全部'))
    click(reset)
    await flush()
    const dlg = q('[role="alertdialog"]')
    expect(dlg).toBeTruthy()
    expect(dlg!.textContent).toContain('2 个语法包')
    expect(dlg!.textContent).toContain('不可撤销')
    expect(dlg!.textContent).toContain('明文参数')
    const confirm = Array.from(dlg!.querySelectorAll('button')).find((b) => b.textContent?.includes('确认重置'))
    click(confirm)
    await flush()
    expect(calls.reset).toBe(1)
  })
})

describe('SyntaxPacksPanel · 校验错误展示', () => {
  it('校验失败：显示 role=alert 错误列表（本地化文案 + path + line/col）', async () => {
    vi.mocked(validateSyntaxPackText).mockResolvedValue({
      ok: false,
      issues: [{ code: 'E_SYNTAX_REGEX_UNSAFE', path: 'inline[0].pattern', line: 3, col: 5 }],
    })
    await render({ packages: [] })
    // 打开编辑器
    const pasteNew = qa('button').find((b) => b.textContent?.includes('粘贴'))
    click(pasteNew)
    await flush()
    // 填文本 + 校验
    const ta = q('#syntax-editor-textarea') as HTMLTextAreaElement
    act(() => {
      // 通过 React 受控 textarea 更新需要原生 setter + input 事件
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(ta, '{"schemaVersion":1}')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const validateBtn = qa('button').find((b) => b.textContent?.trim() === '校验')
    click(validateBtn)
    await flush()
    const errRegion = q('[role="alert"]')
    expect(errRegion).toBeTruthy()
    expect(errRegion!.textContent).toContain('灾难性回溯')
    expect(errRegion!.textContent).toContain('inline[0].pattern')
    expect(errRegion!.textContent).toContain('第 3 行第 5 列')
  })

  it('校验通过但含终止符警告：role=status 警告区（本地化文案 + path，无裸 key，非阻断）', async () => {
    vi.mocked(validateSyntaxPackText).mockResolvedValue({
      ok: true,
      issues: [],
      warnings: [{ code: 'E_SYNTAX_INLINE_TERMINATOR', path: 'inline[0].pattern' }],
      source: { schemaVersion: 1, id: 'a.b', name: 'n', version: '1.0.0', inline: [{ id: 'r', pattern: 'TODO', flags: 'u' }] },
    })
    await render({ packages: [] })
    const pasteNew = qa('button').find((b) => b.textContent?.includes('粘贴'))
    click(pasteNew)
    await flush()
    const ta = q('#syntax-editor-textarea') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(ta, '{"schemaVersion":1}')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const validateBtn = qa('button').find((b) => b.textContent?.trim() === '校验')
    click(validateBtn)
    await flush()
    const warnRegion = q('.syntax-panel-warnings')
    expect(warnRegion).toBeTruthy()
    expect(warnRegion!.getAttribute('role')).toBe('status')
    expect(warnRegion!.textContent).toContain('终止符')
    expect(warnRegion!.textContent).toContain('inline[0].pattern')
    expect(warnRegion!.textContent).not.toContain('E_SYNTAX_INLINE_TERMINATOR') // 无裸 key
    expect(q('[role="alert"]')).toBeNull() // 非阻断：无错误区
  })
})

describe('SyntaxPacksPanel · 熔断与重新检测', () => {
  it('熔断包显示「重新检测」；冷却中禁用', async () => {
    const entry = makeEntry({ enabled: true })
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 0, lastAttemptAt: Date.now() } },
      now: () => Date.now() + 1000,
      cooldownMs: 30000,
      onRecheck: () => {},
    })
    expect(host.textContent).toContain('本次会话已熔断')
    const recheck = qa('button').find((b) => b.textContent?.includes('冷却中') || b.textContent?.includes('重新检测'))
    expect(recheck).toBeTruthy()
    // 冷却中（lastAttemptAt 距今 1s < 30s）→ 禁用
    expect((recheck as HTMLButtonElement).disabled).toBe(true)
    expect(recheck!.textContent).toContain('冷却中')
  })

  it('超过上限 → 重新检测禁用 + 上限文案', async () => {
    const entry = makeEntry({ enabled: true })
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 3, lastAttemptAt: Date.now() - 60000 } },
      now: () => Date.now(),
      cooldownMs: 30000,
      maxRecheck: 3,
      onRecheck: () => {},
    })
    const recheck = qa('button').find((b) => b.textContent?.includes('上限') || b.textContent?.includes('重新检测'))
    expect(recheck).toBeTruthy()
    expect((recheck as HTMLButtonElement).disabled).toBe(true)
    expect(recheck!.textContent).toContain('上限')
  })

  it('冷却已过 → 重新检测可用，点击调用 onRecheck(对应 ruleKey)', async () => {
    const entry = makeEntry({ enabled: true })
    const rechecked: string[] = []
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 0, lastAttemptAt: Date.now() - 60000 } },
      now: () => Date.now(),
      cooldownMs: 30000,
      onRecheck: (key: string) => { rechecked.push(key) },
    })
    const recheck = qa('button').find((b) => b.textContent?.includes('重新检测'))
    expect(recheck).toBeTruthy()
    expect((recheck as HTMLButtonElement).disabled).toBe(false) // 冷却已过 + 未达上限
    click(recheck)
    await flush()
    expect(rechecked).toEqual(['author.callouts/issue/abc123'])
  })
})

describe('SyntaxPacksPanel · storeError 横幅', () => {
  it('storeError 显示 role=alert 横幅 + 重置入口', async () => {
    await render({ packages: [], storeError: 'E_SYNTAX_STORE_CORRUPT' })
    const banner = q('[role="alert"]')
    expect(banner).toBeTruthy()
    expect(banner!.textContent).toContain('损坏')
    const reset = qa('button').find((b) => b.textContent?.includes('重置'))
    expect(reset).toBeTruthy()
  })
})

describe('SyntaxPacksPanel · 冷却倒计时每秒走动（P2-3a）', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('冷却秒数随时间递减；到期后按钮恢复可用；定时器被清除（fake timers）', async () => {
    vi.useFakeTimers()
    const entry = makeEntry({ enabled: true })
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 0, lastAttemptAt: Date.now() } },
      now: () => Date.now(),
      cooldownMs: 30000,
      onRecheck: () => {},
    })
    // 冷却中：禁用 + 冷却文案；存在冷却规则 → 恰挂 1 个定时器（每秒 tick）
    let recheck = qa('button').find((b) => b.textContent?.includes('冷却中'))
    expect(recheck).toBeTruthy()
    expect((recheck as HTMLButtonElement).disabled).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    // 1 秒后重渲：倒计时秒数递减（30 → 29）
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    recheck = qa('button').find((b) => b.textContent?.includes('冷却中'))
    expect(recheck!.textContent).toContain('29')
    // 走完全部冷却：按钮恢复「重新检测」可用，interval 被清除
    await act(async () => { await vi.advanceTimersByTimeAsync(31000) })
    recheck = qa('button').find((b) => b.textContent?.includes('重新检测'))
    expect(recheck).toBeTruthy()
    expect((recheck as HTMLButtonElement).disabled).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('无冷却中的规则时不挂定时器；组件卸载后定时器被清除（fake timers）', async () => {
    vi.useFakeTimers()
    const entry = makeEntry({ enabled: true })
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 3, lastAttemptAt: Date.now() } },
      now: () => Date.now(),
      cooldownMs: 30000,
      maxRecheck: 3,
      onRecheck: () => {},
    })
    // 已达上限（非冷却）→ 不挂 interval
    expect(vi.getTimerCount()).toBe(0)
    // 同 root 换成冷却中 → interval 挂上
    await render({ packages: [entry] }, {
      fused: { 'author.callouts/issue/abc123': 'timeout' },
      recheckInfo: { 'author.callouts/issue/abc123': { attempts: 0, lastAttemptAt: Date.now() } },
      now: () => Date.now(),
      cooldownMs: 30000,
      onRecheck: () => {},
    })
    expect(vi.getTimerCount()).toBe(1)
    // 卸载后定时器被清除
    act(() => { root.unmount() })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('SyntaxPacksPanel · replace 被拒追加提示（P2-4）', () => {
  /** 编辑已有条目并保存（saveEditor → doUpsert(replace:true)），mock upsert 返回指定错误码 */
  async function saveWithUpsertCode (code: string): Promise<void> {
    vi.mocked(validateSyntaxPackText).mockResolvedValue({
      ok: true,
      issues: [],
      warnings: [],
      source: makeSource(),
    })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = {
      syntax: makeSyntaxApi({ upsert: () => Promise.resolve({ ok: false, code }) }),
    }
    await render({ packages: [makeEntry()] })
    const edit = qa('button').find((b) => b.textContent?.includes('编辑'))
    click(edit)
    await flush()
    const saveBtn = qa('button').find((b) => b.textContent?.trim() === '保存')
    click(saveBtn)
    await flush()
  }

  it('replace:true 且 E_SYNTAX_CONFLICT_NAME → 通用码文案之外追加「替换被拒」提示', async () => {
    await saveWithUpsertCode('E_SYNTAX_CONFLICT_NAME')
    const status = q('[role="status"]')
    expect(status).toBeTruthy()
    // 通用码文案仍在（不替换）
    expect(status!.textContent).toContain('容器名')
    // P2-4 追加提示
    expect(status!.textContent).toContain('替换被拒')
    expect(status!.textContent).toContain('先停用本包或冲突包')
    expect(status!.textContent).not.toContain('settings.syntax.replaceBlockedHint') // 无裸 key
  })

  it('replace:true 且 E_SYNTAX_ENABLE_LIMIT → 同样追加「替换被拒」提示', async () => {
    await saveWithUpsertCode('E_SYNTAX_ENABLE_LIMIT')
    const status = q('[role="status"]')
    expect(status).toBeTruthy()
    expect(status!.textContent).toContain('上限')
    expect(status!.textContent).toContain('替换被拒')
  })

  it('其它码（E_SYNTAX_IO）→ 只显示通用码文案，不误提示「替换被拒」', async () => {
    await saveWithUpsertCode('E_SYNTAX_IO')
    const status = q('[role="status"]')
    expect(status).toBeTruthy()
    expect(status!.textContent).toContain('输入 / 输出错误')
    expect(status!.textContent).not.toContain('替换被拒')
  })
})
