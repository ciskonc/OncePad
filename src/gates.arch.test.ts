// ============================================================================
// gates.arch.test.ts —— check-architecture.mjs 门禁双向验证（§24.1 做法）
//
// 在临时 fixture 树（复制门禁脚本 + lib + schemes.ts + 基线，注入样本文件）里
// 真实 spawn `node scripts/check-architecture.mjs`，断言 exit code 与输出：
//   - 违规注入 → 必须 FAIL（exit 1）；
//   - 不违规样本 → 必须放行（exit 0）。
// 覆盖：② 命名色词表误伤修复（英文句/类名放行、真色值拦截）、②b 生成区一致性、
// ②c 渲染层色值债务（新增拦截 / 基线放行 / 计数增量拦截）、真实仓库回归。
//
// 门禁脚本本身只读（不 import 其内部）—— CLI 子进程是最真实的双向验证面。
// ============================================================================

import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(__dirname, '..') // worktree 根

const fixtureRoots: string[] = []

interface FixtureOpts {
  /** 生成区内容；null = 不放标记区（测 ②b 缺标记） */
  region?: string | null
  /** 生成区写入后对其做的字符串替换（模拟手改漂移） */
  regionMutate?: (s: string) => string
  coreFiles?: Record<string, string>
  libFiles?: Record<string, string>
  colorDebt?: Record<string, Record<string, number>>
}

async function makeFixture(opts: FixtureOpts = {}): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'oncepad-arch-'))
  fixtureRoots.push(root)
  mkdirSync(join(root, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(root, 'scripts', 'baselines'), { recursive: true })
  mkdirSync(join(root, 'src', 'core', 'theme'), { recursive: true })
  mkdirSync(join(root, 'src', 'lib'), { recursive: true })
  mkdirSync(join(root, 'electron'), { recursive: true })
  cpSync(join(REPO, 'scripts', 'check-architecture.mjs'), join(root, 'scripts', 'check-architecture.mjs'))
  cpSync(join(REPO, 'scripts', 'lib', 'cjk-scan.mjs'), join(root, 'scripts', 'lib', 'cjk-scan.mjs'))
  cpSync(join(REPO, 'scripts', 'lib', 'scheme-css.mjs'), join(root, 'scripts', 'lib', 'scheme-css.mjs'))
  cpSync(join(REPO, 'src', 'core', 'theme', 'schemes.ts'), join(root, 'src', 'core', 'theme', 'schemes.ts'))
  cpSync(join(REPO, 'scripts', 'baselines', 'zh-cjk.json'), join(root, 'scripts', 'baselines', 'zh-cjk.json'))
  writeFileSync(
    join(root, 'scripts', 'baselines', 'color-debt.json'),
    JSON.stringify(opts.colorDebt ?? {}, null, 2),
  )

  // 生成区：用 fixture 内 schemes.ts 的生成结果（与 ②b 期望同源）
  const lib = await import(new URL('../scripts/lib/scheme-css.mjs', import.meta.url).href)
  let region = lib.generateSchemeCssRegion()
  if (opts.regionMutate) region = opts.regionMutate(region)
  // 与 replaceRegion 同口径：region 去尾换行后拼接（否则标记区多出空行，extractRegion 会带出尾 \n）
  const regionBlock =
    opts.region === null
      ? ''
      : `${lib.REGION_BEGIN}\n${region.replace(/\n$/, '')}\n${lib.REGION_END}\n`
  // fixture App.css：标记区之外零色值（②c 干净），无中文
  writeFileSync(
    join(root, 'src', 'App.css'),
    `/* fixture */\n:root {\n  --gap: 4px;\n}\n${regionBlock}\n.light {\n  --gap: 8px;\n}\n`,
  )

  for (const [rel, content] of Object.entries(opts.coreFiles ?? {})) {
    const p = join(root, 'src', 'core', rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  for (const [rel, content] of Object.entries(opts.libFiles ?? {})) {
    const p = join(root, 'src', 'lib', rel)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content)
  }
  return root
}

function runGate(cwd: string): { status: number; out: string } {
  try {
    const out = execFileSync(
      process.execPath,
      [join(cwd, 'scripts', 'check-architecture.mjs')],
      { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    return { status: 0, out }
  } catch (e: any) {
    return { status: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

afterAll(() => {
  for (const r of fixtureRoots) {
    try { rmSync(r, { recursive: true, force: true }) } catch { /* best-effort */ }
  }
})

describe('② 命名色词表误伤修复（§24.5 观察项 6）—— 英文句/类名放行', () => {
  it('英文句中独立颜色词、Tailwind 风格类名、NoteColor 枚举 → 全部放行', async () => {
    const root = await makeFixture({
      coreFiles: {
        'prose.ts': [
          "// English prose with standalone color words (must NOT be flagged)",
          "export const hint = 'The flag is red.'",
          "export const sky = 'is blue today, not green'",
          "export const msg = 'paint it orange today'",
          "export const cls = 'bg-red-500 text-blue-400 border-gray-300'",
          "export type NoteColor = 'red' | 'blue' | 'green'",
          "export const NOTE_COLORS: NoteColor[] = ['red', 'green']",
          '',
        ].join('\n'),
      },
    })
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).not.toContain('色值越界')
    expect(r.out).toContain('架构门禁通过')
  })

  it('真色值（声明结束符收尾的命名色 / hex）→ 拦截', async () => {
    const rootNamed = await makeFixture({
      coreFiles: {
        'bad-named.ts': "export const a = 'background: blue !important'\n",
      },
    })
    const rNamed = runGate(rootNamed)
    expect(rNamed.status).toBe(1)
    expect(rNamed.out).toContain('色值越界')

    const rootHex = await makeFixture({
      coreFiles: {
        'bad-hex.ts': "export const b = '#ff0000'\n",
      },
    })
    const rHex = runGate(rootHex)
    expect(rHex.status).toBe(1)
    expect(rHex.out).toContain('色值越界')
  })
})

describe('②b App.css 生成区一致性', () => {
  it('生成区与 schemes.ts 一致 → 放行', async () => {
    const root = await makeFixture()
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('[②b]')
  })

  it('生成区被手改（漂移一个 hex）→ FAIL', async () => {
    const root = await makeFixture({
      regionMutate: (s) => s.replace('#1e1e2e', '#1e1e2f'),
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('失同步')
  })

  it('缺少标记区 → FAIL', async () => {
    const root = await makeFixture({ region: null })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('生成区标记')
  })
})

describe('②c 渲染层色值债务门禁', () => {
  it('渲染层新增色值（基线无）→ FAIL', async () => {
    const root = await makeFixture({
      libFiles: { 'newcolor.ts': "export const x = '#123456'\n" },
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('新增色值')
    expect(r.out).toContain('#123456')
  })

  it('色值在债务基线内 → 放行', async () => {
    const root = await makeFixture({
      libFiles: { 'oldcolor.ts': "export const x = '#123456'\n" },
      colorDebt: { 'src/lib/oldcolor.ts': { '#123456': 1 } },
    })
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
  })

  it('同一字面量计数超过基线（增量）→ FAIL；完整 rgba() 字面量区分不同参数', async () => {
    const root = await makeFixture({
      libFiles: {
        'rgba.ts': 'export const a = \'rgba(0, 0, 0, 0.5)\'\nexport const b = \'rgba(0, 0, 0, 0.5)\'\n',
      },
      colorDebt: { 'src/lib/rgba.ts': { 'rgba(0, 0, 0, 0.5)': 1 } },
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('rgba(0, 0, 0, 0.5)')
  })
})

describe('真实仓库回归', () => {
  it('当前 worktree 的 check:arch 通过（门禁与仓库状态同步）', () => {
    const r = runGate(REPO)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('架构门禁通过')
  })
})