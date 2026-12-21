// ============================================================================
// core/syntax/regex-worker-harness.test.ts —— M5-2b Worker 协议契约（方案 §9.1）
//
// 用真实 regex-worker.js?raw 源码在 Node 假 `self`（{postMessage, onmessage}）
// 上以 new Function 包装执行，做确定性协议测试（不依赖真实线程）。真实线程 /
// 超时 / 重建由 analyzer 测试（假 Worker + fake timers）与 L2 实测覆盖。
// ============================================================================

import { describe, it, expect } from 'vitest'
// Vite ?raw：把 worker 源码作为字符串引入（与生产懒 chunk 同一来源）
import workerSource from './regex-worker.js?raw'

interface Harness {
  send: (data: unknown) => void
  messages: () => Array<Record<string, unknown>>
  clear: () => void
}

function createHarness (): Harness {
  const messages: Array<Record<string, unknown>> = []
  const self = {
    postMessage: (msg: Record<string, unknown>) => { messages.push(msg) },
    onmessage: null as ((ev: { data: unknown }) => void) | null,
  }
  // 以假 self 执行真实 worker 源码（IIFE 内部绑定 self.onmessage / self.postMessage）
  new Function('self', workerSource)(self)
  return {
    send: (data) => { if (self.onmessage) self.onmessage({ data }) },
    messages: () => messages,
    clear: () => { messages.length = 0 },
  }
}

const LIMITS = { maxPerContent: 200, maxMatches: 2000, maxCaptureBytes: 262144, maxCaptureLen: 512, maxGroups: 9 }

function init (h: Harness, contents: string[], gen = 1, sessionId = 1, contentHash = 'h'): void {
  h.send({ t: 'init', gen, sessionId, contents, contentHash })
}
function run (h: Harness, jobId: number, pattern: string, flags = 'u', leadGuard = false, limits = LIMITS, ruleKey = 'p/r/h', gen = 1, sessionId = 1): void {
  h.send({ t: 'run', gen, sessionId, jobId, ruleKey, pattern, flags, leadGuard, limits })
}
function lastDone (h: Harness): Record<string, unknown> | undefined {
  return h.messages().find((m) => m.t === 'done')
}

describe('协议：init / ready / run / done', () => {
  it('init 回 ready（携带 gen/sessionId）', () => {
    const h = createHarness()
    init(h, ['hello #123 world'])
    const ready = h.messages()[0]
    expect(ready.t).toBe('ready')
    expect(ready.gen).toBe(1)
    expect(ready.sessionId).toBe(1)
  })

  it('run 基本匹配：两个 content 各一个命中', () => {
    const h = createHarness()
    init(h, ['hello #123 world', 'see #456 now'])
    h.clear()
    run(h, 1, '#(\\d+)')
    const done = lastDone(h) as { matchCount: number; matches: Array<[number, Array<[number, number, string[]]>]>; stats: Array<[number, number, number]> }
    expect(done).toBeDefined()
    expect(done.matchCount).toBe(2)
    expect(done.matches).toHaveLength(2)
    expect(done.matches[0][1][0][2]).toEqual(['123']) // content 0 捕获 '123'
    expect(done.stats).toEqual([[0, 1, 3], [1, 1, 3]])
  })

  it('run 消息不含 contents（内容由 init 投递）', () => {
    const h = createHarness()
    init(h, ['x'])
    // run 的消息形状由宿主构造；worker 不要求 contents。验证 worker 仅用 init 缓存。
    h.clear()
    run(h, 1, 'x')
    const done = lastDone(h)
    expect(done).toBeDefined()
  })

  it('done 仅含非空 content 的匹配', () => {
    const h = createHarness()
    init(h, ['hello #1', 'no match here', 'bye #2'])
    h.clear()
    run(h, 1, '#(\\d+)')
    const done = lastDone(h) as { matches: Array<[number, unknown[]]> }
    const idxs = done.matches.map((m) => m[0])
    expect(idxs).toEqual([0, 2]) // content 1 无命中，不出现
  })

  it('sessionId 不匹配的 run 被忽略', () => {
    const h = createHarness()
    init(h, ['x'], 1, 1)
    h.clear()
    run(h, 1, 'x', 'u', false, LIMITS, 'p/r/h', 1, 999) // 错误 sessionId
    expect(h.messages()).toHaveLength(0)
  })

  it('jobId 不递增的 run 被忽略', () => {
    const h = createHarness()
    init(h, ['x'], 1, 1)
    run(h, 5, 'x')
    h.clear()
    run(h, 5, 'x') // jobId 未递增
    run(h, 3, 'x') // jobId 回退
    expect(h.messages()).toHaveLength(0)
  })
})

describe('限额截断', () => {
  it('每 content 200 截断（perContent）', () => {
    const h = createHarness()
    // 一个 content 含 250 个 '#1' 匹配
    const content = Array.from({ length: 250 }, () => '#1').join(' ')
    init(h, [content])
    h.clear()
    run(h, 1, '#(\\d+)')
    const done = lastDone(h) as { matchCount: number; truncated: { perContent: boolean } }
    expect(done.matchCount).toBe(200)
    expect(done.truncated.perContent).toBe(true)
  })

  it('maxMatches 截断（perRule）', () => {
    const h = createHarness()
    const content = Array.from({ length: 100 }, () => '#1').join(' ')
    init(h, [content])
    h.clear()
    run(h, 1, '#(\\d+)', 'u', false, { ...LIMITS, maxMatches: 50 })
    const done = lastDone(h) as { matchCount: number; truncated: { perRule: boolean } }
    expect(done.matchCount).toBe(50)
    expect(done.truncated.perRule).toBe(true)
  })

  it('maxCaptureBytes 截断（captureBytes，不收录越界匹配并停）', () => {
    const h = createHarness()
    const content = Array.from({ length: 100 }, () => '#1').join(' ')
    init(h, [content])
    h.clear()
    // 每捕获 '1' = 1 字节；限额 50 字节 → 最多 50 个匹配
    run(h, 1, '#(\\d+)', 'u', false, { ...LIMITS, maxCaptureBytes: 50 })
    const done = lastDone(h) as { matchCount: number; captureBytes: number; truncated: { captureBytes: boolean } }
    expect(done.matchCount).toBe(50)
    expect(done.captureBytes).toBe(50)
    expect(done.truncated.captureBytes).toBe(true)
  })

  it('捕获组 >9 只取前 9；单捕获 >maxCaptureLen 截断', () => {
    const h = createHarness()
    // 12 个捕获组，输入须完整匹配 a..l（连续）
    init(h, ['abcdefghijkl'])
    h.clear()
    run(h, 1, '(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)(k)(l)')
    const done = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    const caps = done.matches[0][1][0][2]
    expect(caps).toHaveLength(9) // 仅前 9 组
    // 截断长度
    init(h, ['x'.repeat(600)])
    h.clear()
    run(h, 2, '(x+)')
    const done2 = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    expect(done2.matches[0][1][0][2][0]).toHaveLength(512)
  })
})

describe('多行分段与零长匹配', () => {
  it('多行 content：start 含行基址，\\n 不跨行', () => {
    const h = createHarness()
    init(h, ['aa #1\nbb #2\ncc #3'])
    h.clear()
    run(h, 1, '#(\\d+)')
    const done = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    // 行 0: 'aa #1' → # 在偏移 3；行 1 基址 = 3（'aa #1'.length=5 +1=6？'aa #1'=5 字符，\n=1 → 基址 6）
    const starts = done.matches[0][1].map((m) => m[0])
    expect(starts).toEqual([3, 9, 15]) // 3, 6+3=9, 12+3=15
  })

  it('零长匹配不收录', () => {
    const h = createHarness()
    init(h, ['abc'])
    h.clear()
    run(h, 1, '(?=a)') // 零前瞻，零长匹配
    const done = lastDone(h) as { matchCount: number; matches: unknown[] }
    expect(done.matchCount).toBe(0)
    expect(done.matches).toHaveLength(0)
  })

  it('零长匹配 + emoji：按码点前进不死循环（代理对前进 2）', () => {
    const h = createHarness()
    init(h, ['a\u{1F600}b']) // a + emoji(代理对) + b
    h.clear()
    run(h, 1, '(?=.)') // 零长前瞻
    const done = lastDone(h) as { matchCount: number }
    expect(done.matchCount).toBe(0) // 零长不收录，且不死循环（能返回即证明前进正确）
  })
})

describe('N-1 done.stats 契约', () => {
  it('Σcount === matchCount 且 Σbytes === captureBytes', () => {
    const h = createHarness()
    init(h, ['a #1 b #22 c', 'no', 'd #333'])
    h.clear()
    run(h, 1, '#(\\d+)')
    const done = lastDone(h) as { stats: Array<[number, number, number]>; matchCount: number; captureBytes: number }
    const sumCount = done.stats.reduce((s, [, c]) => s + c, 0)
    const sumBytes = done.stats.reduce((s, [, , b]) => s + b, 0)
    expect(sumCount).toBe(done.matchCount)
    expect(sumBytes).toBe(done.captureBytes)
  })

  it('occurrences 不出现在任何消息（worker 不感知出现次数）', () => {
    const h = createHarness()
    init(h, ['x #1'])
    h.clear()
    run(h, 1, '#(\\d+)')
    const all = JSON.stringify(h.messages())
    expect(all).not.toContain('occurrences')
    expect(all).not.toContain('occurrence')
  })
})

describe('N-3 leadGuard 核心区间', () => {
  it('回退写法：核心为第 1 捕获组，守卫字符不计入 start/len/链接文本', () => {
    const h = createHarness()
    init(h, ['\u89c1 #123 \u548ca#456\u53ca #789']) // 见 #123 和a#456及 #789
    h.clear()
    run(h, 1, '(?:^|[^\\w/&#])(#(\\d+))\\b', 'u', true)
    const done = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    // 命中 #123（前导空格为守卫，不计）与 #789；a#456 因 # 前为 a 被排除
    const matches = done.matches[0][1]
    expect(matches).toHaveLength(2)
    // '见' 为 BMP 字符占 1 码元：'见'(0) ' '(1) '#'(2) → 核心 '#' 在偏移 2，len=4
    expect(matches[0][0]).toBe(2)
    expect(matches[0][1]).toBe(4)
    expect(matches[0][2][0]).toBe('#123') // $1 = 核心完整文本
    expect(matches[0][2][1]).toBe('123')  // $2 = 数字
    // #789：核心区间 len=4
    expect(matches[1][1]).toBe(4)
  })

  it('行首命中与中间命中一致（核心区间）', () => {
    const h = createHarness()
    init(h, ['#123 mid'])
    h.clear()
    run(h, 1, '(?:^|[^\\w/&#])(#(\\d+))\\b', 'u', true)
    const done = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    const m = done.matches[0][1][0]
    expect(m[0]).toBe(0) // 行首
    expect(m[1]).toBe(4)
    expect(m[2][0]).toBe('#123')
  })

  it('普通 leadGuard:false 规则区间为整段 m[0]', () => {
    const h = createHarness()
    init(h, ['see #123 here'])
    h.clear()
    run(h, 1, '#(\\d+)', 'u', false)
    const done = lastDone(h) as { matches: Array<[number, Array<[number, number, string[]]>]> }
    const m = done.matches[0][1][0]
    expect(m[0]).toBe(4) // '#' 偏移
    expect(m_len(m)).toBe(4)
  })
})

function m_len (m: [number, number, string[]]): number { return m[1] }

describe('rule-error', () => {
  it('非法正则回 rule-error（不崩）', () => {
    const h = createHarness()
    init(h, ['x'])
    h.clear()
    run(h, 1, '(unclosed')
    const err = h.messages().find((m) => m.t === 'rule-error')
    expect(err).toBeDefined()
    expect(err!.ruleKey).toBe('p/r/h')
  })
})

describe('worker 源码静态检查（方案 §9.1 实施备注）', () => {
  // 剥除注释后检查（注释中提及的禁用词不算代码）；worker 源码无字符串内嵌 // 或 /*
  function stripComments (src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
  }
  const code = stripComments(workerSource)

  it('零 import / export / require / importScripts', () => {
    expect(code).not.toMatch(/\bfrom\s*['"]/)
    expect(code).not.toMatch(/\bimport\s*\(/)
    expect(code).not.toMatch(/\bimport\s+[^;'\"]*from/)
    expect(code).not.toMatch(/\bexport\b/)
    expect(code).not.toMatch(/\brequire\s*\(/)
    expect(code).not.toMatch(/importScripts/)
  })
  it('零 eval / new Function / fetch', () => {
    expect(code).not.toMatch(/\beval\s*\(/)
    expect(code).not.toMatch(/\bnew\s+Function\b/)
    expect(code).not.toMatch(/\bfetch\s*\(/)
  })
  it('无 CJK 字符（注释与字符串全英文）', () => {
    expect(code).not.toMatch(/[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/)
  })
})