import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './App.css'
import { primeLanguage } from './i18n'

// ★ M0a 审查 P1-1 修订：首帧渲染前预载保存的语言。
//   非中文用户此前会先看到中文界面再切换、并在切换窗口内闪一次原始 i18n key
//   （旧版 11 份语言包全静态导入，无此窗口）。
//   这里先取配置里的语言并预载对应语言包，再渲染 —— 有超时兜底，宁可首帧语言不对，
//   也不能卡住启动。zh-CN 是同步加载的，默认用户零等待。
async function bootstrap(): Promise<void> {
  try {
    const config = await window.electronAPI?.settings?.get?.()
    const lang = typeof config?.language === 'string' ? config.language : 'zh-CN'
    await primeLanguage(lang)
  } catch (e) {
    // 取配置失败：按默认 zh-CN 渲染（同步就位，无影响）
    console.error('[boot] language priming failed:', e)
  }
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

void bootstrap()
