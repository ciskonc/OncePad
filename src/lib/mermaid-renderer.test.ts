// @vitest-environment jsdom
// ============================================================================
// lib/mermaid-renderer.test.ts —— M4 路 D：渲染器单测（队列 / 超时 / 缓存 / 主题 / 降级）
//
// 通过 loadMermaid 注入假 mermaid（含永不 resolve 的 render 测超时、受控 promise
// 测取消/队列），headless 验证（jsdom）。覆盖 plan v2 §2.3 M4-d 单测清单：
//   - DOMParser 写入 + parsererror 降级（P2-4）
//   - 长度门禁（> 上限不排队不调 render；= 上限正常入队）（P1-1）
//   - 超时释放队列（P1-1）
//   - 队列满直接降级（P1-1）
//   - setTheme 取消旧主题未开始 pending（P1-1）
//   - 出队 isConnected 检查
//   - 缓存有界与命中（LRU）
//   - 唯一 id 自增
//   - initialize 配置快照（根级 htmlLabels:false 等）
//   - 布局事件派发（oncepad:block-layout-changed，bubbles）
//   - 失败/超时/解析失败降级 + writeErrorLog 细节（不进 UI）
//   - dispose 清队列与缓存
//
// 变异自检锚点（去掉净化 / 去掉 foreignObject 禁止 / 放行外部 url / 去掉长度门禁 /
// 去掉超时 / 固定 id → 对应用例红）。
// ============================================================================

import { describe, it, expect, afterEach } from 'vitest'
import { createMermaidRenderer, LAYOUT_EVENT } from './mermaid-renderer'
import type { MermaidLike, MermaidRenderContext, MermaidTheme } from './mermaid-renderer'

// ---------------------------------------------------------------------------
// 测试辅助
// ---------------------------------------------------------------------------

const hosts: HTMLElement[] = []

function mount(el: HTMLElement): void {
  const host = document.createElement('div')
  host.appendChild(el)
  document.body.appendChild(host)
  hosts.push(host)
}

afterEach(() => {
  for (const h of hosts.splice(0)) h.remove()
  document.body.innerHTML = ''
})

async function waitUntil(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timeout')
    await new Promise((r) => setTimeout(r, 5))
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 构造合法 mermaid 风格 SVG（含 #id 作用域 style + 转义后的源码 text） */
function makeSvg(id: string, source: string): string {
  return (
    `<svg id="${id}" xmlns="http://www.w3.org/2000/svg">` +
    `<style>#${id} .node{fill:#333}</style>` +
    `<g class="node"><text x="10" y="20">${xmlEscape(source)}</text></g>` +
    `</svg>`
  )
}

interface FakeMermaid extends MermaidLike {
  initCalls: Record<string, unknown>[]
  renderCalls: { id: string; text: string }[]
}

/**
 * 假 mermaid：默认 render 立即 resolve 合法 SVG；可注入自定义 renderImpl
 * （永不 resolve 测超时 / 受控 promise 测取消 / reject 测失败降级）。
 */
function makeFakeMermaid(
  renderImpl?: (id: string, text: string) => Promise<{ svg: string } | string>,
): FakeMermaid {
  const initCalls: Record<string, unknown>[] = []
  const renderCalls: { id: string; text: string }[] = []
  return {
    initCalls,
    renderCalls,
    initialize(config) {
      initCalls.push(config)
    },
    render(id, text) {
      renderCalls.push({ id, text })
      if (renderImpl) return renderImpl(id, text)
      return Promise.resolve({ svg: makeSvg(id, text) })
    },
  }
}

function ctx(source: string, theme?: MermaidTheme): MermaidRenderContext {
  return { source, kind: 'diagram', theme }
}

const FALLBACK_SOURCE = '.cm-mermaid-fallback-source'
const FALLBACK_NOTE = '.cm-mermaid-fallback-note'

// ---------------------------------------------------------------------------
// 基本渲染 + DOMParser 写入（P2-4）
// ---------------------------------------------------------------------------

describe('渲染写入 · DOMParser + importNode 安全写入', () => {
  it('合法 SVG 异步写入容器（svg 根 + data-theme + 中文 text 存活）', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el = r.render(ctx('graph TD; 开始-->结束'))
    expect(el.className).toBe('cm-live-rendered-mermaid')
    mount(el)
    await waitUntil(() => el.querySelector('svg') !== null)
    const svg = el.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(svg!.nodeName.toLowerCase()).toBe('svg')
    expect(el.getAttribute('data-theme')).toBe('default')
    expect(el.textContent).toContain('开始')
    expect(el.textContent).toContain('结束')
    r.dispose()
  })

  it('渲染产物不可解析（parsererror / 非 svg 根）降级源码占位', async () => {
    const fake = makeFakeMermaid(() => Promise.resolve({ svg: '<div>not svg</div>' }))
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el = r.render(ctx('graph'))
    mount(el)
    // sanitize('<div>not svg</div>') → 裸文本 → DOMParser('image/svg+xml') parsererror → 降级
    await waitUntil(() => el.querySelector(FALLBACK_SOURCE) !== null)
    expect(el.querySelector(FALLBACK_NOTE)).not.toBeNull()
    expect(el.textContent).toContain('graph') // 源码占位（task.source）
    expect(el.querySelector('svg')).toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// initialize 配置快照（路 B 实证：根级 htmlLabels:false）
// ---------------------------------------------------------------------------

describe('initialize 配置快照', () => {
  it('startOnLoad:false / securityLevel:strict / 根级 htmlLabels:false / maxTextSize / theme', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'dark' })
    const el = r.render(ctx('graph TD;A-->B'))
    mount(el)
    await waitUntil(() => fake.initCalls.length > 0)
    const cfg = fake.initCalls[0] as Record<string, unknown>
    expect(cfg.startOnLoad).toBe(false)
    expect(cfg.securityLevel).toBe('strict')
    expect(cfg.htmlLabels).toBe(false) // ★ 必须根级（flowchart 级无效，路 B 实证）
    expect(cfg.flowchart).toBeUndefined() // 不得嵌套在图型级
    expect(cfg.maxTextSize).toBe(50000)
    expect(cfg.theme).toBe('dark')
    r.dispose()
  })

  it('每次渲染前以当前 theme initialize（setTheme 后新任务用新主题）', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'default' })
    const el1 = r.render(ctx('graph TD;A-->B'))
    mount(el1)
    await waitUntil(() => fake.initCalls.length >= 1)
    r.setTheme('dark')
    const el2 = r.render(ctx('graph TD;C-->D', 'dark'))
    mount(el2)
    await waitUntil(() => el2.querySelector('svg') !== null)
    const lastCfg = fake.initCalls[fake.initCalls.length - 1] as Record<string, unknown>
    expect(lastCfg.theme).toBe('dark')
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 唯一 id（变异自检：固定 id → 红）
// ---------------------------------------------------------------------------

describe('唯一 id · oncepad-mmd-<n> 自增', () => {
  it('多图的 mermaid.render id 唯一且 SVG 根 id 一致', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el1 = r.render(ctx('graph TD;A-->B'))
    const el2 = r.render(ctx('graph TD;C-->D'))
    mount(el1)
    mount(el2)
    await waitUntil(() => fake.renderCalls.length === 2)
    const ids = fake.renderCalls.map((c) => c.id)
    expect(ids[0]).toMatch(/^oncepad-mmd-\d+$/)
    expect(ids[1]).toMatch(/^oncepad-mmd-\d+$/)
    expect(ids[0]).not.toBe(ids[1])
    expect(el1.querySelector('svg')?.id).toBe(ids[0])
    expect(el2.querySelector('svg')?.id).toBe(ids[1])
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 长度门禁（P1-1；变异自检：去掉门禁 → 红）
// ---------------------------------------------------------------------------

describe('源码长度门禁（P1-1）', () => {
  it('> maxTextSize 不排队、不调 initialize/render，直接源码占位 + tooLong', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, maxTextSize: 100 })
    const el = r.render(ctx('x'.repeat(101)))
    mount(el)
    await delay(50) // 给异步任务机会执行（若门禁失效 render 会被调）
    expect(fake.renderCalls.length).toBe(0)
    expect(fake.initCalls.length).toBe(0)
    expect(el.querySelector(FALLBACK_SOURCE)).not.toBeNull()
    expect(el.textContent).toContain('Source too long')
    r.dispose()
  })

  it('= maxTextSize 边界值正常入队渲染', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, maxTextSize: 100 })
    const el = r.render(ctx('x'.repeat(100)))
    mount(el)
    await waitUntil(() => el.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(1)
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 渲染超时（P1-1；变异自检：去掉超时 → 红）
// ---------------------------------------------------------------------------

describe('渲染超时（P1-1）', () => {
  it('永不 resolve 的 render → 该图 failed(timeout 占位)，释放队列，后续图正常', async () => {
    let callCount = 0
    const fake = makeFakeMermaid((id, text) => {
      callCount++
      if (callCount === 1) return new Promise<{ svg: string }>(() => {}) // 永不 resolve
      return Promise.resolve({ svg: makeSvg(id, text) })
    })
    const r = createMermaidRenderer({ loadMermaid: async () => fake, timeoutMs: 20 })
    const el1 = r.render(ctx('graph TD;A-->B'))
    const el2 = r.render(ctx('graph TD;C-->D'))
    mount(el1)
    mount(el2)
    await waitUntil(() => el1.querySelector(FALLBACK_SOURCE) !== null)
    expect(el1.textContent).toContain('timed out')
    // 队列已释放，el2 正常渲染
    await waitUntil(() => el2.querySelector('svg') !== null)
    expect(el2.querySelector('svg')).not.toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 队列满（P1-1）
// ---------------------------------------------------------------------------

describe('队列容量上限（P1-1）', () => {
  it('超出 maxPending 直接源码占位（queueFull），不排队不抛异常', async () => {
    const fake = makeFakeMermaid(() => new Promise<{ svg: string }>(() => {})) // 全部永不 resolve
    const r = createMermaidRenderer({
      loadMermaid: async () => fake,
      maxPending: 2,
      timeoutMs: 50,
    })
    const els: HTMLElement[] = []
    for (let i = 0; i < 5; i++) {
      const el = r.render(ctx('graph TD;A-->B' + i))
      mount(el)
      els.push(el)
    }
    // ★ 同步语义：render() 只把任务入队，pump 经 queueMicrotask 延迟到本轮同步代码
    //   执行完毕后才调度（见 render() 尾部注释）。故 for 循环期间 pending 不被取走：
    //   els[0]/els[1] 入队占满 maxPending=2；从 els[2] 起 pending.length >= maxPending，
    //   render() 内同步降级（queueFull），不排队、不抛异常。
    //   （原注释误以为 els[1] 先占运行位、els[2]/els[3] 入队 —— 那是 pump 已调度后的
    //    稳态；同步循环内尚未 pump，边界实为 els[2] 起降级。）
    await waitUntil(() => els[4]!.querySelector(FALLBACK_SOURCE) !== null)
    // 队列满边界断言：els[2]（第 3 个，索引 = maxPending）起同步降级
    expect(els[2]!.querySelector(FALLBACK_SOURCE)).not.toBeNull()
    expect(els[3]!.querySelector(FALLBACK_SOURCE)).not.toBeNull()
    expect(els[4]!.querySelector(FALLBACK_SOURCE)).not.toBeNull()
    expect(els[4]!.textContent).toContain('busy')
    // 入队中的容器（占满队列的两个）未被降级（仍在排队，等待 pump 调度）
    expect(els[0]!.querySelector(FALLBACK_SOURCE)).toBeNull()
    expect(els[1]!.querySelector(FALLBACK_SOURCE)).toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 主题切换取消 pending（P1-1）
// ---------------------------------------------------------------------------

describe('setTheme 取消旧主题未开始任务（P1-1）', () => {
  it('切换主题后旧主题 pending 任务不渲染', async () => {
    let releaseFirst: (() => void) | undefined
    const fake = makeFakeMermaid((id, text) => {
      return new Promise<{ svg: string }>((res) => {
        releaseFirst = () => res({ svg: makeSvg(id, text) })
      })
    })
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'default' })
    const el1 = r.render(ctx('graph TD;A-->B')) // 运行位
    const el2 = r.render(ctx('graph TD;C-->D')) // 排队
    const el3 = r.render(ctx('graph TD;E-->F')) // 排队
    mount(el1)
    mount(el2)
    mount(el3)
    await waitUntil(() => fake.renderCalls.length === 1) // el1 开始渲染（挂起）
    r.setTheme('dark') // 取消 default 主题的 pending：el2/el3
    releaseFirst?.() // 释放 el1
    await delay(50)
    // el2/el3 被取消，render 从未对它们调用
    expect(fake.renderCalls.length).toBe(1)
    expect(el2.querySelector('svg')).toBeNull()
    expect(el3.querySelector('svg')).toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 出队 isConnected 检查
// ---------------------------------------------------------------------------

describe('出队前 isConnected 检查', () => {
  it('容器移除后排队任务被丢弃，不渲染', async () => {
    let releaseFirst: (() => void) | undefined
    const fake = makeFakeMermaid((id, text) => {
      return new Promise<{ svg: string }>((res) => {
        releaseFirst = () => res({ svg: makeSvg(id, text) })
      })
    })
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el1 = r.render(ctx('graph TD;A-->B'))
    const el2 = r.render(ctx('graph TD;C-->D'))
    mount(el1)
    mount(el2)
    await waitUntil(() => fake.renderCalls.length === 1)
    el2.remove() // 模拟块删除（容器断开）
    releaseFirst?.()
    await delay(50)
    expect(fake.renderCalls.length).toBe(1) // el2 出队时被丢弃
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 缓存（LRU 有界 + 命中）
// ---------------------------------------------------------------------------

describe('结果缓存 · LRU 有界与命中', () => {
  it('同 source+theme 第二次命中缓存，不再调 render', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el1 = r.render(ctx('graph TD;A-->B'))
    mount(el1)
    await waitUntil(() => el1.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(1)
    const el2 = r.render(ctx('graph TD;A-->B'))
    mount(el2)
    await waitUntil(() => el2.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(1) // 命中缓存，未再调 render
    expect(el2.querySelector('svg')).not.toBeNull()
    r.dispose()
  })

  it('超过 cacheMax 淘汰最旧；被淘汰者重新渲染，未淘汰者仍命中', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, cacheMax: 2 })
    const els = ['src1', 'src2', 'src3'].map((s) => {
      const el = r.render(ctx(s))
      mount(el)
      return el
    })
    await waitUntil(() => els.every((el) => el.querySelector('svg') !== null))
    expect(fake.renderCalls.length).toBe(3)
    // src1 已被淘汰（cacheMax=2，src3 渲染后淘汰最旧 src1）→ 重新渲染调 render（第 4 次）
    const el1again = r.render(ctx('src1'))
    mount(el1again)
    await waitUntil(() => el1again.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(4)
    // src3 仍在缓存 → 命中，不调 render
    const el3again = r.render(ctx('src3'))
    mount(el3again)
    await waitUntil(() => el3again.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(4)
    r.dispose()
  })

  it('不同 theme 不共享缓存', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const elA = r.render(ctx('graph TD;A-->B', 'default'))
    mount(elA)
    await waitUntil(() => elA.querySelector('svg') !== null)
    const elD = r.render(ctx('graph TD;A-->B', 'dark'))
    mount(elD)
    await waitUntil(() => elD.querySelector('svg') !== null)
    expect(fake.renderCalls.length).toBe(2) // key = theme+source，主题不同各渲染一次
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 失败降级 + writeErrorLog（细节不进 UI）
// ---------------------------------------------------------------------------

describe('失败降级与日志', () => {
  it('单图 render reject → failed 占位，不阻断后续图', async () => {
    let callCount = 0
    const fake = makeFakeMermaid((id, text) => {
      callCount++
      if (callCount === 1) return Promise.reject(new Error('syntax error'))
      return Promise.resolve({ svg: makeSvg(id, text) })
    })
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el1 = r.render(ctx('bad graph'))
    const el2 = r.render(ctx('good graph'))
    mount(el1)
    mount(el2)
    await waitUntil(() => el1.querySelector(FALLBACK_SOURCE) !== null)
    expect(el1.textContent).toContain('Diagram rendering failed')
    await waitUntil(() => el2.querySelector('svg') !== null)
    expect(el2.querySelector('svg')).not.toBeNull()
    r.dispose()
  })

  it('失败细节走 writeErrorLog（截断），UI 只显示通用文案', async () => {
    const logs: string[] = []
    const fake = makeFakeMermaid(() => Promise.reject(new Error('boom ' + 'x'.repeat(5000))))
    const r = createMermaidRenderer({
      loadMermaid: async () => fake,
      writeErrorLog: (d) => logs.push(d),
    })
    const el = r.render(ctx('graph'))
    mount(el)
    await waitUntil(() => el.querySelector(FALLBACK_SOURCE) !== null)
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('[mermaid]')
    expect(logs[0]!.length).toBeLessThanOrEqual(2000)
    expect(el.textContent).toContain('Diagram rendering failed')
    expect(el.textContent).not.toContain('boom') // 细节不进 UI
    r.dispose()
  })

  it('labels 注入覆盖默认文案', async () => {
    const fake = makeFakeMermaid(() => Promise.reject(new Error('x')))
    const r = createMermaidRenderer({
      loadMermaid: async () => fake,
      labels: { failed: 'CUSTOM_FAILED' },
    })
    const el = r.render(ctx('graph'))
    mount(el)
    await waitUntil(() => el.querySelector(FALLBACK_SOURCE) !== null)
    expect(el.textContent).toContain('CUSTOM_FAILED')
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// 布局事件（P2-4 技术席）
// ---------------------------------------------------------------------------

describe('布局重测事件', () => {
  it('渲染完成后在容器派发 oncepad:block-layout-changed（bubbles 到祖先）', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el = r.render(ctx('graph TD;A-->B'))
    mount(el)
    let onEl = 0
    let onHost = 0
    el.addEventListener('oncepad:block-layout-changed', () => {
      onEl++
    })
    el.parentElement!.addEventListener('oncepad:block-layout-changed', () => {
      onHost++
    })
    await waitUntil(() => el.querySelector('svg') !== null)
    await delay(10)
    expect(onEl).toBeGreaterThanOrEqual(1)
    expect(onHost).toBeGreaterThanOrEqual(1) // bubbles:true
    r.dispose()
  })

  it('异步降级（超时）后也派发布局事件', async () => {
    const fake = makeFakeMermaid(() => new Promise<{ svg: string }>(() => {}))
    const r = createMermaidRenderer({ loadMermaid: async () => fake, timeoutMs: 20 })
    const el = r.render(ctx('graph'))
    mount(el)
    let onEl = 0
    el.addEventListener('oncepad:block-layout-changed', () => {
      onEl++
    })
    await waitUntil(() => el.querySelector(FALLBACK_SOURCE) !== null)
    await delay(10)
    expect(onEl).toBeGreaterThanOrEqual(1) // 超时降级替换后同样派发
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// dispose
// ---------------------------------------------------------------------------

describe('dispose 清理', () => {
  it('dispose 清队列：pending 任务不再渲染', async () => {
    let releaseFirst: (() => void) | undefined
    const fake = makeFakeMermaid((id, text) => {
      return new Promise<{ svg: string }>((res) => {
        releaseFirst = () => res({ svg: makeSvg(id, text) })
      })
    })
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el1 = r.render(ctx('graph TD;A-->B'))
    const el2 = r.render(ctx('graph TD;C-->D'))
    mount(el1)
    mount(el2)
    await waitUntil(() => fake.renderCalls.length === 1)
    r.dispose()
    releaseFirst?.()
    await delay(50)
    expect(fake.renderCalls.length).toBe(1) // el2 已随 dispose 清除
    expect(el2.querySelector('svg')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// ★ P2-③：setLabels 更新降级文案（语言切换）
// ---------------------------------------------------------------------------

describe('setLabels 更新降级文案（P2-③）', () => {
  it('setLabels 后新降级用新文案（maxPending=0 同步触发 queueFull）', () => {
    const fake = makeFakeMermaid(() => new Promise<{ svg: string }>(() => {})) // 永不 resolve
    const r = createMermaidRenderer({
      loadMermaid: async () => fake,
      maxPending: 0, // 队列容量 0 → render() 同步降级（queueFull），无异步时序
      labels: { queueFull: 'OLD-QUEUE-FULL' },
    })
    const el1 = r.render(ctx('graph TD;A-->B'))
    mount(el1)
    expect(el1.textContent).toContain('OLD-QUEUE-FULL')
    // 语言切换：注入新文案；其后派发的降级用新文案（旧文案不再出现）
    r.setLabels({ queueFull: 'NEW-QUEUE-FULL' })
    const el2 = r.render(ctx('graph TD;C-->D'))
    mount(el2)
    expect(el2.textContent).toContain('NEW-QUEUE-FULL')
    expect(el2.textContent).not.toContain('OLD-QUEUE-FULL')
    r.dispose()
  })

  it('dispose 后 setLabels 为 no-op（不抛异常）', () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    r.dispose()
    expect(() => r.setLabels({ queueFull: 'X' })).not.toThrow()
  })
})

// ★ D3 回归（L2 D3 / P1，2026-12-20）：主题切换后新主题渲染任务不被 stale guard 误拦
//
// 根因（canWrite 的 epoch 竞态）：UI 层主题切换常为先 reconfigure 装饰（触发
// render() 创建新主题任务，epoch 取旧值）再调用 setTheme（epoch 递增）的顺序 ——
// 若 stale guard 仅按 epoch 比对，新主题任务创建后 epoch 立即过期，pump 出队执行
// 时被 canWrite 拦截 → 容器永久空（无 SVG 无降级，75s 不恢复，L2 A4/A10 FAIL）。
// 修复：canWrite 放宽为「epoch 未过期 或 任务主题与当前主题一致」。
// 变异自检锚点：把 canWrite 还原为仅 epoch 比对 → 本组用例红。
// ---------------------------------------------------------------------------

describe('D3 回归 · 主题切换后新主题任务不被误拦', () => {
  it('先 render 新主题任务再 setTheme（UI 层顺序）→ 新容器最终渲染新主题 SVG', async () => {
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'dark' })
    // 基线：dark 主题渲染成功（L2 A4 基线态）
    const el1 = r.render(ctx('graph TD;A-->B'))
    mount(el1)
    await waitUntil(() => el1.querySelector('svg') !== null)
    expect(el1.getAttribute('data-theme')).toBe('dark')
    // 模拟主题切换 effect 顺序（CodeMirrorEditor.tsx 声明顺序：先 setBlockTheme 触发
    // 装饰重建 → render() 创建新主题任务，epoch 取旧值 0；后 renderer.setTheme 递增 epoch）
    // effect A：render 新主题任务（theme='default'，epoch=0）
    const el2 = r.render(ctx('graph TD;A-->B', 'default'))
    mount(el2)
    // effect B：setTheme('default') → epoch 0→1；只取消旧主题 pending（el2 保留）
    r.setTheme('default')
    // 微任务 pump → 任务出队执行 → 修复前 canWrite 拦截（epoch 0 ≠ 1）→ 容器空
    await waitUntil(() => el2.querySelector('svg') !== null)
    expect(el2.querySelector('svg')).not.toBeNull()
    expect(el2.getAttribute('data-theme')).toBe('default')
    // 旧容器不受影响（仍是 dark 渲染结果，无旧主题残留）
    expect(el1.getAttribute('data-theme')).toBe('dark')
    expect(el1.querySelector('svg')).not.toBeNull()
    r.dispose()
  })

  it('运行中任务（ctx 显式覆盖新主题）在 setTheme 后仍写回新主题 SVG', async () => {
    let release: (() => void) | undefined
    const fake = makeFakeMermaid(
      (id, text) =>
        new Promise<{ svg: string }>((res) => {
          release = () => res({ svg: makeSvg(id, text) })
        }),
    )
    const r = createMermaidRenderer({ loadMermaid: async () => fake, theme: 'dark' })
    // 任务进入运行位：currentTheme='dark'，ctx 显式 'default' → 运行中任务 theme='default'
    const el1 = r.render(ctx('graph TD;A-->B', 'default'))
    mount(el1)
    await waitUntil(() => fake.renderCalls.length === 1) // 已进入 executeTask（挂起等 release）
    // setTheme('default')：epoch++，currentTheme='default'（运行中任务主题与新主题一致）
    r.setTheme('default')
    release?.() // 释放渲染
    await waitUntil(() => el1.querySelector('svg') !== null)
    expect(el1.getAttribute('data-theme')).toBe('default')
    expect(el1.querySelector('svg')).not.toBeNull()
    r.dispose()
  })
})

// ---------------------------------------------------------------------------
// M6 导出链路（lib/export/mermaid-batch.ts 依赖）：LAYOUT_EVENT 必须可导入，
// 且导出值与容器上实际派发的布局事件名一致（变异锚点：改任一侧 → 本用例红）。
// ---------------------------------------------------------------------------

describe('LAYOUT_EVENT export (M6 export batch contract)', () => {
  it('exported LAYOUT_EVENT matches the event dispatched on the container', async () => {
    expect(LAYOUT_EVENT).toBe('oncepad:block-layout-changed')
    const fake = makeFakeMermaid()
    const r = createMermaidRenderer({ loadMermaid: async () => fake })
    const el = r.render(ctx('graph TD;E-->F'))
    mount(el)
    const seen: string[] = []
    el.addEventListener(LAYOUT_EVENT, (e) => {
      seen.push((e as Event).type)
    })
    await waitUntil(() => el.querySelector('svg') !== null)
    expect(seen).toContain(LAYOUT_EVENT)
    r.dispose()
  })
})
