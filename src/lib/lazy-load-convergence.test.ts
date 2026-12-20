// @vitest-environment jsdom
// ============================================================================
// lib/lazy-load-convergence.test.ts —— M4 路 C：loader 失败收敛包装（P2-1）
//
// 验证（方案 §2.3 M4-a #4 / 附录 A P2-1 / M4-d 单测项）：
//   - 成功透传返回值；
//   - 失败抛**固定通用码** Error('lazy-load-failed')，message 不含 file://、盘符、
//     node_modules、安装路径、http(s) URL；
//   - 原始细节经 writeErrorLog 送日志（含能力前缀 `[mermaid] loader failed:`）；
//   - writeErrorLog 未注入 / 自身抛错时容错（收敛语义不受日志成败影响）；
//   - 非 Error reject 值也收敛（String() 取细节）；
//   - writeRendererErrorLog 共享回调：electronAPI 不可用 / writeErrorLog 抛错容错。
// ============================================================================

import { describe, it, expect, vi } from 'vitest'
import {
  convergeLoaderFailure,
  writeRendererErrorLog,
  LAZY_LOAD_GENERIC_ERROR,
} from './lazy-load-convergence'

describe('loader 失败收敛包装（convergeLoaderFailure）', () => {
  it('成功透传返回值（不包装成功路径）', async () => {
    const sentinel = { mod: 'mermaid-renderer' }
    const wrapped = convergeLoaderFailure('mermaid', async () => sentinel)
    await expect(wrapped()).resolves.toBe(sentinel)
  })

  it('失败抛固定通用码，message 不含路径 / URL / 盘符 / node_modules', async () => {
    const writeErrorLog = vi.fn()
    // 模拟真实动态 import 失败：原始 message 含安装路径与盘符
    const wrapped = convergeLoaderFailure(
      'mermaid',
      async () => {
        throw new Error(
          "Failed to fetch dynamically imported module: file:///C:/app/dist/assets/mermaid-abc123.js",
        )
      },
      { writeErrorLog },
    )
    const err = await wrapped().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe(LAZY_LOAD_GENERIC_ERROR)
    expect((err as Error).message).toBe('lazy-load-failed')
    // ★ 核心：UI 可见的 message 不得泄露任何环境信息
    const msg = (err as Error).message
    expect(msg).not.toMatch(/file:\/\//)
    expect(msg).not.toMatch(/node_modules/)
    expect(msg).not.toMatch(/[A-Za-z]:[\\/]/) // 盘符（C:\ 或 C:/）
    expect(msg).not.toMatch(/https?:\/\//)
    expect(msg).not.toMatch(/dist[\\/]/)
  })

  it('原始细节经 writeErrorLog 送日志（能力前缀 + 完整 message）', async () => {
    const writeErrorLog = vi.fn()
    const wrapped = convergeLoaderFailure(
      'mermaid',
      async () => {
        throw new Error('chunk load failed at /opt/app/assets/mermaid-abc.js')
      },
      { writeErrorLog },
    )
    await expect(wrapped()).rejects.toThrow(LAZY_LOAD_GENERIC_ERROR)
    expect(writeErrorLog).toHaveBeenCalledTimes(1)
    const detail = writeErrorLog.mock.calls[0]![0] as string
    expect(detail).toContain('[mermaid] loader failed:')
    expect(detail).toContain('chunk load failed at /opt/app/assets/mermaid-abc.js')
  })

  it('writeErrorLog 未注入时容错（仍抛通用码，不抛日志错误）', async () => {
    const wrapped = convergeLoaderFailure('mermaid', async () => {
      throw new Error('boom')
    })
    await expect(wrapped()).rejects.toThrow(LAZY_LOAD_GENERIC_ERROR)
  })

  it('writeErrorLog 自身抛错不阻断收敛（UI 侧仍收固定通用码）', async () => {
    const wrapped = convergeLoaderFailure(
      'mermaid',
      async () => {
        throw new Error('boom')
      },
      {
        writeErrorLog: () => {
          throw new Error('log channel down')
        },
      },
    )
    await expect(wrapped()).rejects.toThrow(LAZY_LOAD_GENERIC_ERROR)
  })

  it('非 Error reject 值也收敛（String() 取细节进日志）', async () => {
    const writeErrorLog = vi.fn()
    const wrapped = convergeLoaderFailure(
      'mermaid',
      async () => {
        // 故意抛非 Error（字符串）
        throw 'plain string failure'
      },
      { writeErrorLog },
    )
    await expect(wrapped()).rejects.toThrow(LAZY_LOAD_GENERIC_ERROR)
    expect(writeErrorLog.mock.calls[0]![0]).toContain('plain string failure')
  })
})

describe('共享日志回调（writeRendererErrorLog）', () => {
  it('electronAPI 不可用（测试环境）时静默容错', () => {
    // jsdom 默认无 window.electronAPI
    expect(() => writeRendererErrorLog('detail')).not.toThrow()
  })

  it('electronAPI.writeErrorLog 存在时调用并传细节', () => {
    const spy = vi.fn()
    ;(window as unknown as { electronAPI: { writeErrorLog: typeof spy } }).electronAPI = {
      writeErrorLog: spy,
    }
    writeRendererErrorLog('[mermaid] loader failed: x')
    expect(spy).toHaveBeenCalledWith('[mermaid] loader failed: x')
  })

  it('electronAPI.writeErrorLog 自身抛错时容错（不阻断调用方）', () => {
    ;(window as unknown as { electronAPI: { writeErrorLog: () => void } }).electronAPI = {
      writeErrorLog: () => {
        throw new Error('ipc down')
      },
    }
    expect(() => writeRendererErrorLog('detail')).not.toThrow()
  })
})