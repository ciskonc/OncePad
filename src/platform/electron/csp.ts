// ============================================================================
// platform/electron/csp.ts —— CSP 注入（设计书 §10.5 / §20.5 修订 / §20.7 实测）
//
// M0b 落地（M0a 审查 / R12）：现状无 CSP + dangerouslySetInnerHTML + 全量 IPC
// = 提权面。用 session.defaultSession.webRequest.onHeadersReceived 注入 CSP
// （比 meta 灵活、可区分 dev/prod；§20.7 已实测 onHeadersReceived 对 file:// 触发）。
//
// 策略来源：设计书 §10.5 + §20.5「针对 file:// 真实约束的修订」：
//   - script-src 'self'：file:// 下同目录外部脚本可加载（null-origin 担忧已被
//     真实 Electron 实测推翻，§20.7 / §22.2）；绝不 'unsafe-inline'（生产）。
//   - style-src 'self' 'unsafe-inline'：必需 —— 9 套配色靠运行时注入 CSS 变量、
//     React inline style、运行时注入 <style>；去掉会全被拦（§20.5 P5 实测）。
//   - connect-src 补 oncepad-img:（§20.5 修订：原设计书缺）。
//   - dev 放宽：script-src 'unsafe-inline' + connect-src ws:（vite HMR）。
// ============================================================================

import { session } from 'electron'

/** 生产 CSP（file:// 加载打包产物） */
export const CSP_PROD = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: oncepad-img: http: https:",
  "worker-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' https: http: oncepad-img:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ')

/** dev CSP（vite dev server：放宽内联脚本 + ws HMR 连接） */
export const CSP_DEV = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: oncepad-img: http: https:",
  "worker-src 'self' blob:",
  "font-src 'self' data:",
  // ★ Batch 4 路 F1（M3 遗留）：dev 的 connect-src 补 oncepad-img:（与 CSP_PROD 对齐，
  //   §20.5 修订口径）—— dev 下图片协议若走 fetch/XHR 预取不再被 CSP 拦截。
  "connect-src 'self' ws: wss: http://localhost:5173 http://127.0.0.1:5173 oncepad-img:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ')

/** 按环境选 CSP 字符串（导出供单测断言） */
export function buildCsp(isDev: boolean): string {
  return isDev ? CSP_DEV : CSP_PROD
}

/**
 * 注入 CSP（app.whenReady 后调用一次）。
 * 对主文档（mainFrame）注入 Content-Security-Policy 响应头；其余响应原样放行。
 * 重复调用会覆盖之前的 onHeadersReceived 注册（Electron 语义：后注册者生效）。
 */
export function installCsp(isDev: boolean): void {
  const csp = buildCsp(isDev)
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType === 'mainFrame') {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
        },
      })
    } else {
      callback({ responseHeaders: details.responseHeaders })
    }
  })
}