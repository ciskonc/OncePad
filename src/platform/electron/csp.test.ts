// ============================================================================
// csp.test.ts —— CSP 注入契约锁定（Batch 4 路 F1，M3 遗留 §五：
//   「CSP_DEV connect-src 缺 oncepad-img:」修复的回归锁定）。
//
// 改造前检索确认：既有任何测试都未锁定 CSP_DEV / CSP_PROD 字符串（仅
// img-handler.test.ts 锁协议响应头，与本文件无关）。本文件补齐锁定：
//   1. CSP_PROD / CSP_DEV 的 connect-src 都含 oncepad-img:（§20.5 修订口径，
//      dev/prod 对齐；路 F1 修复的是 dev 侧缺口）；
//   2. dev 放宽项（ws:/wss:/vite 5173、script-src 'unsafe-inline'）未被误删；
//   3. img-src 既有契约锁定（dev/prod 均含 oncepad-img:；路 F1 明确不改
//      img-src，此处仅防回归）；
//   4. buildCsp 按 isDev 选串。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'

// csp.ts 顶层 `import { session } from 'electron'`；纯 node 单测下 electron
// 模块不可用，mock 之（本测试只断言 CSP 字符串常量，不触碰 installCsp 的
// 真实 onHeadersReceived 注册）。
vi.mock('electron', () => ({
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
}))

import { CSP_PROD, CSP_DEV, buildCsp } from './csp'

/** 从 CSP 字符串提取某指令的源列表（'; ' 分隔，指令名后为空白分隔的源） */
function directiveTokens(csp: string, directive: string): string[] {
  const part = csp
    .split(';')
    .map((s) => s.trim())
    .find((d) => d === directive || d.startsWith(directive + ' '))
  return part ? part.split(/\s+/).slice(1) : []
}

describe('CSP 契约（csp.ts）', () => {
  it('CSP_PROD connect-src 含 oncepad-img:（既有口径）', () => {
    expect(directiveTokens(CSP_PROD, 'connect-src')).toContain('oncepad-img:')
  })

  it('★ 路 F1：CSP_DEV connect-src 亦含 oncepad-img:（与 PROD 对齐）', () => {
    expect(directiveTokens(CSP_DEV, 'connect-src')).toContain('oncepad-img:')
  })

  it('CSP_DEV 保留 dev 放宽项（ws/wss/vite 5173、script-src unsafe-inline）', () => {
    expect(directiveTokens(CSP_DEV, 'connect-src')).toEqual(
      expect.arrayContaining(['ws:', 'wss:', 'http://localhost:5173', 'http://127.0.0.1:5173']),
    )
    expect(directiveTokens(CSP_DEV, 'script-src')).toContain("'unsafe-inline'")
  })

  it('img-src 契约锁定（dev/prod 均含 oncepad-img:；路 F1 不改 img-src，仅防回归）', () => {
    expect(directiveTokens(CSP_DEV, 'img-src')).toContain('oncepad-img:')
    expect(directiveTokens(CSP_PROD, 'img-src')).toContain('oncepad-img:')
  })

  it('buildCsp 按 isDev 选串', () => {
    expect(buildCsp(true)).toBe(CSP_DEV)
    expect(buildCsp(false)).toBe(CSP_PROD)
  })
})