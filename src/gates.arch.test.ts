// ============================================================================
// gates.arch.test.ts —— check-architecture.mjs 门禁双向验证（§24.1 做法）
//
// 在临时 fixture 树（复制门禁脚本 + lib + schemes.ts + 基线，注入样本文件）里
// 真实 spawn `node scripts/check-architecture.mjs`，断言 exit code 与输出：
//   - 违规注入 → 必须 FAIL（exit 1）；
//   - 不违规样本 → 必须放行（exit 0）。
// 覆盖：② 命名色词表误伤修复（英文句/类名放行、真色值拦截）与 core/theme 豁免、
// ②b 生成区一致性、②c 渲染层色值零容忍（src 拦截 / transparent 放行 / electron 已知债务）、
// 真实仓库回归。（M1 收尾：债务基线已清零删除，colorDebt fixture 参数移除。）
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
  /** electron/ 主进程文件（测 ②c 已知债务豁免与新增拦截） */
  electronFiles?: Record<string, string>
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
  // ★ M1 收尾：check-architecture 新依赖 color-scan.mjs；scheme-css.mjs 新依赖 semantic.ts
  cpSync(join(REPO, 'scripts', 'lib', 'color-scan.mjs'), join(root, 'scripts', 'lib', 'color-scan.mjs'))
  cpSync(join(REPO, 'src', 'core', 'theme', 'schemes.ts'), join(root, 'src', 'core', 'theme', 'schemes.ts'))
  cpSync(join(REPO, 'src', 'core', 'theme', 'semantic.ts'), join(root, 'src', 'core', 'theme', 'semantic.ts'))
  cpSync(join(REPO, 'scripts', 'baselines', 'zh-cjk.json'), join(root, 'scripts', 'baselines', 'zh-cjk.json'))
  // ★ M1 收尾：债务基线已清零删除（color-debt.json 与 --update-color-baseline 开关一并移除），
  //   门禁不再读基线，fixture 亦不写。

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
  for (const [rel, content] of Object.entries(opts.electronFiles ?? {})) {
    const p = join(root, 'electron', rel)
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

describe('②/②c 色值落点门禁（M1 收尾：core/theme 豁免 + src 零容忍 + electron 已知债务）', () => {
  it('src 渲染层任何色值字面量 → FAIL（零容忍，无基线可吞）', async () => {
    const root = await makeFixture({
      libFiles: { 'newcolor.ts': "export const x = '#123456'\n" },
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('渲染层硬编码色值')
    expect(r.out).toContain('#123456')
  })

  it('完整 rgba() 字面量按参数收集 → 零容忍下 FAIL', async () => {
    const root = await makeFixture({
      libFiles: {
        'rgba.ts': 'export const a = \'rgba(0, 0, 0, 0.5)\'\n',
      },
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('rgba(0, 0, 0, 0.5)')
  })

  it('transparent / currentcolor（非色值关键字）→ 放行', async () => {
    const root = await makeFixture({
      libFiles: { 'nonecolor.ts': "export const z = 'transparent'\n" },
    })
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
  })

  it('core/theme/ 目录色值 → ② 豁免放行（合法落点放宽为整目录）', async () => {
    const root = await makeFixture({
      coreFiles: { 'theme/extra-colors.ts': "export const brand = '#ff0000'\n" },
    })
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).not.toContain('色值越界')
  })

  it('core 非 theme 目录色值 → ② 拦截', async () => {
    const root = await makeFixture({
      coreFiles: { 'util/color.ts': "export const bad = '#ff0000'\n" },
    })
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('色值越界')
  })

  it('electron 已知债务（main.ts 3 项）→ 放行；electron 新增色值 → FAIL', async () => {
    const ok = await makeFixture({
      electronFiles: { 'main.ts': "const a = '#181825'\nconst b = '#cdd6f4'\nconst c = '#888888'\n" },
    })
    const rOk = runGate(ok)
    expect(rOk.status, rOk.out).toBe(0)
    expect(rOk.out).toContain('electron 已知债务')

    const bad = await makeFixture({
      electronFiles: { 'main.ts': "const a = '#181825'\nconst d = '#00ff00'\n" },
    })
    const rBad = runGate(bad)
    expect(rBad.status).toBe(1)
    expect(rBad.out).toContain('#00ff00')
  })
})

describe('真实仓库回归', () => {
  it('当前 worktree 的 check:arch 通过（门禁与仓库状态同步）', () => {
    const r = runGate(REPO)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('架构门禁通过')
  })
})