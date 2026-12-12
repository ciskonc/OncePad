// ============================================================================
// i18n.ts —— 国际化初始化（设计书 §14 / §15 / §16 M0a；M0a 审查 P1-1/P1-2 修订）
//
// v2 改造：语言包按当前语言动态加载，省启动体积（§14：其余 10 份懒加载省 ~50 KB）。
//
// 加载策略（权衡说明，详见 docs/M0A-IMPLEMENTATION.md）：
//   - 默认语言 zh-CN **同步**加载：App 启动首帧即有译文。若全异步动态加载，
//     首帧会闪现 i18n key（如 "editor.saved"），属视觉回归 —— 违反 M0a 硬约束
//     「不得破坏现有功能」，故默认语言保留同步 import。
//   - 其余 10 份**动态懒加载**：启动关键路径只含 zh-CN（~5 KB），符合 §14 体积意图。
//
// ★ P1-1 修订（审查发现）：**不能先切语言再等资源**。
//   旧流程 changeLanguage() 会立刻把 i18n.language 切到目标语言并触发重渲染，
//   而目标语言 chunk 尚未加载、fallbackLng('en') 也未加载 → 界面短暂显示**原始 key**。
//   非中文用户每次启动都会闪一次原始 key，旧版（全静态导入）没有这个窗口。
//   现在改为：**先确保资源就位 → 再 changeLanguage**（applyLanguage），
//   并在首帧渲染前预载保存的语言（primeLanguage，见 main.tsx）。
//
// ★ P1-2 修订（审查发现）：语言包加载失败不再只打日志 —— 失败时回退到始终可用的
//   zh-CN，避免界面永久停在满屏原始 key 上。
// ============================================================================

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
// 默认语言（简中）同步加载 —— 首帧无闪烁的必要权衡（见文件头说明）
import zhCN from './locales/zh-CN.json'

/** 其余 10 种语言的动态加载器（懒加载，不进启动关键路径；§14） */
const LANGUAGE_LOADERS: Record<string, () => Promise<{ default: Record<string, unknown> }>> = {
  'zh-TW': () => import('./locales/zh-TW.json'),
  'en': () => import('./locales/en.json'),
  'ja': () => import('./locales/ja.json'),
  'ko': () => import('./locales/ko.json'),
  'de': () => import('./locales/de.json'),
  'fr': () => import('./locales/fr.json'),
  'es': () => import('./locales/es.json'),
  'pt-BR': () => import('./locales/pt-BR.json'),
  'ru': () => import('./locales/ru.json'),
  'it': () => import('./locales/it.json'),
}

/** 已加载语言集合（zh-CN 同步加载，初始即在集合内） */
const loadedLanguages = new Set<string>(['zh-CN'])

/** 加载失败的语言（不再重复重试，避免每次切换都失败一次；P1-2） */
const failedLanguages = new Set<string>()

/**
 * 动态加载指定语言包（幂等）。未知语言静默跳过（走 fallbackLng）。
 * 导出供单测验证懒加载逻辑。
 */
export async function ensureLanguageLoaded(lng: string): Promise<void> {
  if (loadedLanguages.has(lng)) return
  if (failedLanguages.has(lng)) return
  const loader = LANGUAGE_LOADERS[lng]
  if (!loader) return
  try {
    const mod = await loader()
    i18n.addResourceBundle(lng, 'translation', mod.default, true, true)
    loadedLanguages.add(lng)
  } catch (e) {
    failedLanguages.add(lng)
    // 开发者日志用英文（非用户可见文案，不进 i18n；§3.3 渲染层禁中文字面量）
    console.error('[i18n] language bundle load failed:', lng, e)
  }
}

/**
 * 应用语言：**先确保资源就位，再切语言**（P1-1）。
 *
 * 顺序不可颠倒：先 changeLanguage 会让界面在资源到位前显示原始 key。
 * 加载失败时回退到始终可用的 zh-CN（P1-2），返回实际生效的语言。
 */
export async function applyLanguage(lng: string): Promise<string> {
  let target = lng
  if (target !== 'zh-CN') {
    await ensureLanguageLoaded(target)
    if (!loadedLanguages.has(target)) {
      console.error('[i18n] fallback to zh-CN, failed to load:', lng)
      target = 'zh-CN'
    } else {
      // 兜底语言一并预载，保证 fallbackLng('en') 可用 —— 否则缺 key 时会显示原始 key
      void ensureLanguageLoaded('en')
    }
  }
  await i18n.changeLanguage(target)
  return target
}

/**
 * 首帧渲染前预载保存的语言（配合 main.tsx 使用）。
 * 非中文用户因此不会先看到中文界面再切换，也不会闪原始 key。
 * 超时兜底：最多等 timeoutMs，到点照常渲染（宁可首帧语言不对，也不要卡住启动）。
 */
export async function primeLanguage(lng: string, timeoutMs = 1500): Promise<void> {
  if (!lng || lng === 'zh-CN') return
  await Promise.race([
    (async () => {
      await ensureLanguageLoaded(lng)
      await ensureLanguageLoaded('en')
    })(),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ])
}

// 默认中文（项目核心诉求：对中文用户友好）
i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
  },
  lng: 'zh-CN',
  fallbackLng: 'en',
  interpolation: {
    escapeValue: false,
  },
})

// 语言切换钩子：若有人绕过 applyLanguage 直接 changeLanguage，这里兜底懒加载目标语言，
// 就位后显式 emit 一次触发 react-i18next 重渲染（addResourceBundle 本身不触发）。
i18n.on('languageChanged', (lng: string) => {
  if (LANGUAGE_LOADERS[lng] && !loadedLanguages.has(lng)) {
    void ensureLanguageLoaded(lng).then(() => {
      const emitter = i18n as unknown as { emit?: (event: string, ...args: unknown[]) => void }
      emitter.emit?.('languageChanged', lng)
    })
  }
})

export default i18n
