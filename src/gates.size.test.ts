// ============================================================================
// gates.size.test.ts —— size-gate.mjs 双向验证（§24.5 观察项 4：modulepreload）
//
// 在临时 fixture dist 树里真实 spawn `node scripts/size-gate.mjs`：
//   - modulepreload 引用的资源（不在入口 JS 静态链里）→ 必须计入首屏关键 chunk，
//     超阈值必须 FAIL（修复前会漏计 → 假 PASS）；
//   - 无 modulepreload / 懒加载动态 import → 不计入，小资源必须放行；
//   - modulepreload 与静态链重复引用同一资源 → 只计一次。
// ============================================================================

import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(__dirname, '..')

const fixtureRoots: string[] = []

function makeDist(html: string, assets: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'oncepad-size-'))
  fixtureRoots.push(root)
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'dist-renderer', 'assets'), { recursive: true })
  cpSync(join(REPO, 'scripts', 'size-gate.mjs'), join(root, 'scripts', 'size-gate.mjs'))
  writeFileSync(join(root, 'dist-renderer', 'index.html'), html)
  for (const [name, content] of Object.entries(assets)) {
    writeFileSync(join(root, 'dist-renderer', 'assets', name), content)
  }
  return root
}

function runGate(cwd: string): { status: number; out: string } {
  try {
    const out = execFileSync(
      process.execPath,
      [join(cwd, 'scripts', 'size-gate.mjs')],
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

// 高熵载荷：gzip 后仍接近原始大小，确保能稳定超过 450 KB 阈值
const BIG = randomBytes(460 * 1024)

describe('modulepreload 计入首屏关键 chunk（§24.5 观察项 4）', () => {
  it('modulepreload 资源不在静态链 → 必须计入；超阈值 FAIL', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="./assets/entry.js"></script>
<link rel="modulepreload" crossorigin href="./assets/preload-dep.js">
</head><body><div id="root"></div></body></html>`,
      { 'entry.js': 'console.log(1)\n', 'preload-dep.js': BIG },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain('preload-dep.js')
    expect(r.out).toContain('体积门禁失败')
  })

  it('无 modulepreload 的小资源 → 放行（不误伤）', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="./assets/entry.js"></script>
<link rel="stylesheet" crossorigin href="./assets/app.css">
</head><body><div id="root"></div></body></html>`,
      { 'entry.js': 'console.log(1)\n', 'app.css': 'body{margin:0}\n' },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('体积门禁通过')
  })

  it('modulepreload 与静态 import 链重复引用同一资源 → 只计一次', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="./assets/entry.js"></script>
<link rel="modulepreload" crossorigin href="./assets/dep.js">
</head><body></body></html>`,
      {
        'entry.js': 'import "./dep.js";\nexport const x = 1\n',
        'dep.js': 'export const y = 2\n',
      },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    const depLines = r.out.match(/^\s*assets\/dep\.js\s/mg) ?? []
    expect(depLines.length).toBe(1)
  })

  it('懒加载动态 import 的大 chunk（无 modulepreload）→ 不计入，放行', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="./assets/entry.js"></script>
</head><body></body></html>`,
      {
        'entry.js': 'export const load = () => import("./lazy.js")\n',
        'lazy.js': BIG,
      },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).not.toContain('lazy.js')
  })
})

// ★ M1 收尾修复（审查发现 fail-open）：引号/前缀兼容 + 空解析 fail-closed 的双向验证
describe('M1 收尾：引号/前缀兼容与 fail-closed', () => {
  it('单引号 script src → 计入（放行且资源被列出）', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src='./assets/entry.js'></script>
</head><body><div id="root"></div></body></html>`,
      { 'entry.js': 'console.log(1)\n' },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('assets/entry.js')
  })

  it('绝对路径 /assets/x.js script src → 计入（放行且资源被列出）', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="/assets/entry.js"></script>
</head><body><div id="root"></div></body></html>`,
      { 'entry.js': 'console.log(1)\n' },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('assets/entry.js')
  })

  it('单引号 modulepreload + BIG 依赖 → 计入并超阈值 FAIL（旧版漏计会假 PASS）', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head>
<script type="module" crossorigin src="./assets/entry.js"></script>
<link rel='modulepreload' crossorigin href='./assets/preload-dep.js'>
</head><body></body></html>`,
      { 'entry.js': 'console.log(1)\n', 'preload-dep.js': BIG },
    )
    const r = runGate(root)
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain('preload-dep.js')
    expect(r.out).toContain('体积门禁失败')
  })

  it('index.html 无任何资源引用 → fail-closed FAIL（空解析不得放行）', () => {
    const root = makeDist(
      `<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>`,
      {},
    )
    const r = runGate(root)
    expect(r.status).toBe(1)
    expect(r.out).toContain('未解析到任何入口资源')
  })
})