// ============================================================================
// i18n.test.ts —— 语言包动态加载验证（设计书 §14 / §16 M0a）
//
// 验证：① 默认语言 zh-CN 同步就位；② 其余语言经 ensureLanguageLoaded 动态加载后
// t() 返回正确译文（即"11 种语言都要能用"的加载层保证）；③ 未知语言静默跳过。
//
// 边界（诚实标注）：本测试在 node 环境验证**资源加载与 t() 取值**，不验证 React
// 组件重渲染（那需要 jsdom + react-i18next 挂载，且切换重渲染依赖 emit 事件，
// 真实 GUI 验证留待可运行 Electron 的环境）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import i18n, { ensureLanguageLoaded, applyLanguage, primeLanguage } from './i18n'
import zhCN from './locales/zh-CN.json'
import en from './locales/en.json'

const SAMPLE_KEY = 'editor.saved' // zh-CN: 已保存 / en: Saved

describe('i18n 默认语言（zh-CN 同步加载）', () => {
  it('zh-CN 资源在 init 后即就位，t() 返回中文译文', () => {
    expect(i18n.t(SAMPLE_KEY)).toBe(zhCN.editor.saved)
    expect(i18n.t(SAMPLE_KEY)).toBe('已保存')
  })
})

describe('i18n 动态懒加载（其余 10 份）', () => {
  it('ensureLanguageLoaded("en") 后 t(lng:en) 返回英文', async () => {
    // 加载前：en 资源未就位，t 回退到 key 或 fallback（非英文译文）
    await ensureLanguageLoaded('en')
    expect(i18n.t(SAMPLE_KEY, { lng: 'en' })).toBe(en.editor.saved)
    expect(i18n.t(SAMPLE_KEY, { lng: 'en' })).toBe('Saved')
  })

  it('多语言动态加载后各自取值正确（ja / de / zh-TW）', async () => {
    await Promise.all([ensureLanguageLoaded('ja'), ensureLanguageLoaded('de'), ensureLanguageLoaded('zh-TW')])
    // 只验证"加载成功且与对应语言包一致"，不硬编码各语言译文
    const jp = await import('./locales/ja.json')
    const de = await import('./locales/de.json')
    const tw = await import('./locales/zh-TW.json')
    expect(i18n.t(SAMPLE_KEY, { lng: 'ja' })).toBe(jp.default.editor.saved)
    expect(i18n.t(SAMPLE_KEY, { lng: 'de' })).toBe(de.default.editor.saved)
    expect(i18n.t(SAMPLE_KEY, { lng: 'zh-TW' })).toBe(tw.default.editor.saved)
  })

  it('ensureLanguageLoaded 幂等（重复调用不报错）', async () => {
    await ensureLanguageLoaded('en')
    await ensureLanguageLoaded('en')
    expect(i18n.t(SAMPLE_KEY, { lng: 'en' })).toBe('Saved')
  })

  it('未知语言静默跳过（不抛错）', async () => {
    await expect(ensureLanguageLoaded('xx-FAKE')).resolves.toBeUndefined()
  })
})

// ============================================================================
// ★ M0a 审查 P1-1 / P1-2 回归：语言切换必须"先加载资源再切换"
// ============================================================================

describe('i18n 语言应用顺序（P1-1）', () => {
  it('applyLanguage("en") 先确保资源就位，再切换 —— 切换后立即是英文译文，无原始 key 窗口', async () => {
    const applied = await applyLanguage('en')
    expect(applied).toBe('en')
    // 关键断言：applyLanguage 返回时，目标语言资源已经在内存里
    // （若先切后加载，此刻 t() 会返回原始 key "editor.saved"）
    expect(i18n.t(SAMPLE_KEY)).toBe('Saved')
    // 复原，避免影响其它用例
    await i18n.changeLanguage('zh-CN')
  })

  it('applyLanguage 对未知语言回退到 zh-CN（P1-2：不让界面停在满屏 key 上）', async () => {
    const applied = await applyLanguage('xx-FAKE')
    expect(applied).toBe('zh-CN')
    expect(i18n.t(SAMPLE_KEY)).toBe(zhCN.editor.saved)
  })

  it('primeLanguage 对默认语言是零等待（同步已就位）', async () => {
    const t0 = Date.now()
    await primeLanguage('zh-CN')
    expect(Date.now() - t0).toBeLessThan(200)
  })

  it('primeLanguage 对未知语言不抛错（超时兜底）', async () => {
    await expect(primeLanguage('xx-FAKE', 100)).resolves.toBeUndefined()
  })
})