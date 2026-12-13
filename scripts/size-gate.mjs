#!/usr/bin/env node
// ============================================================================
// scripts/size-gate.mjs —— 首屏关键 chunk 体积门禁（设计书 §4.2 / §16 M2 / §20.4 硬规则 4）
//
// 口径（§4.2 修订）：构建后统计**首屏关键 chunk** 的 gzip 总和，阈值 ≤ 450 KB，
// 超限 exit 1。
//
// 首屏关键 chunk 判定：
//   - 入口资源 = dist-renderer/index.html 直接引用的 module <script>、<link rel=stylesheet>
//     与 <link rel=modulepreload>（★ §24.5 观察项 4 修复：modulepreload 是 vite 为入口
//     静态依赖 chunk 注入的预加载提示，浏览器启动即拉取，属首屏关键路径，必须计入）；
//   - 静态依赖 = 沿入口 JS 的**静态** import 链（`from"./x.js"` / `import"./x.js"`）BFS 收集；
//   - **不含**懒加载 chunk（动态 `import("./x.js")` 带括号，正则排除）—— 它们不进启动关键路径。
// gzip 用 level 9（与 §4.2 实测口径一致）。当前构建为单 chunk（无 manualChunks 拆分），
// 故首屏 = 入口 JS + CSS；M0b 引入 manualChunks / 懒加载后本脚本自动沿静态链收集。
// ============================================================================

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DIST = join(__dirname, '..', 'dist-renderer')
const THRESHOLD_KB = 450
const THRESHOLD_BYTES = THRESHOLD_KB * 1024

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('✗ 未找到 dist-renderer/index.html —— 请先运行 `npm run build`')
  process.exit(1)
}

const html = readFileSync(join(DIST, 'index.html'), 'utf-8')

// ---- 入口资源（index.html 引用的 JS / CSS / modulepreload） ----
// ★ M1 收尾修复（审查发现 fail-open）：原解析只认双引号 + `./` 前缀，绝对路径
//   `/assets/x.js` 与单引号写法会漏计。现兼容单/双引号（反向引用 \1 保证开闭一致）
//   与 `./`、`/`、无前缀三种路径写法；捕获组为相对 dist 的资源路径（已去前缀）。
const entry = new Set()
for (const m of html.matchAll(/<script[^>]*\bsrc=(["'])(?:\.\/|\/)?([^"']+\.js)\1[^>]*>/g)) entry.add(m[2])
for (const m of html.matchAll(/<link[^>]*\bhref=(["'])(?:\.\/|\/)?([^"']+\.css)\1[^>]*>/g)) entry.add(m[2])
// ★ §24.5 观察项 4：modulepreload 引用资源计入首屏关键 chunk。rel/href 属性顺序不定，
//   故逐 <link> 标签解析，标签内判定 rel 与 href（vite 实际输出形如
//   <link rel="modulepreload" crossorigin href="./assets/dep-xxx.js">）。
for (const m of html.matchAll(/<link\b[^>]*>/g)) {
  const tag = m[0]
  if (!/\brel=(["'])modulepreload\1/.test(tag)) continue
  const href = /\bhref=(["'])(?:\.\/|\/)?([^"']+)\1/.exec(tag)
  if (href) entry.add(href[2])
}
// ★ M1 收尾修复（审查发现 fail-open）：解析结果为空（正则零命中）时必须失败，不得放行。
//   构建产物的 index.html 必然引用入口 JS/CSS；零命中意味着构建异常或引用格式超出预期
//   （应人工介入），而非「无资源可计 → gzip=0 → 假通过」。
if (entry.size === 0) {
  console.error('✗ index.html 中未解析到任何入口资源（首屏关键 chunk 为空不可信）—— 请检查构建产物与资源引用格式（单/双引号、./ 或 / 前缀）')
  process.exit(1)
}

// ---- 静态依赖 BFS（排除动态 import()） ----
// 静态：from"./NAME.js" 或 import"./NAME.js"（无括号）；动态：import("./NAME.js")（有括号，不匹配）
const STATIC_RE = /(?:\bfrom\s*|\bimport\s*)"\.\/([^"]+\.js)"/g
const collected = new Set()
const queue = [...entry]
while (queue.length) {
  const asset = queue.shift()
  if (collected.has(asset)) continue
  collected.add(asset)
  if (!asset.endsWith('.js')) continue
  const jsPath = join(DIST, asset)
  if (!existsSync(jsPath)) continue
  const code = readFileSync(jsPath, 'utf-8')
  for (const m of code.matchAll(STATIC_RE)) {
    // vite 同目录 chunk：依赖与当前 chunk 同在 assets/ 下
    const dep = asset.startsWith('assets/') ? `assets/${m[1]}` : m[1]
    queue.push(dep)
  }
}

// ---- gzip 统计 ----
const rows = []
let totalRaw = 0
let totalGzip = 0
for (const asset of [...collected].sort()) {
  const p = join(DIST, asset)
  if (!existsSync(p)) {
    console.error(`✗ 声明的资源缺失：${asset}`)
    process.exit(1)
  }
  const raw = readFileSync(p)
  const gz = gzipSync(raw, { level: 9 })
  rows.push({ asset, raw: raw.length, gzip: gz.length })
  totalRaw += raw.length
  totalGzip += gz.length
}

const kb = (n) => (n / 1024).toFixed(2)
console.log('首屏关键 chunk 体积（gzip level 9）：')
for (const r of rows) {
  console.log(`  ${r.asset.padEnd(40)} raw ${kb(r.raw).padStart(9)} KB   gzip ${kb(r.gzip).padStart(8)} KB`)
}
console.log(`  ${'合计'.padEnd(38)} raw ${kb(totalRaw).padStart(9)} KB   gzip ${kb(totalGzip).padStart(8)} KB`)
console.log(`  阈值 ${THRESHOLD_KB} KB（§4.2 修订口径）`)

if (totalGzip > THRESHOLD_BYTES) {
  console.error(`\n✗ 体积门禁失败：首屏 gzip ${kb(totalGzip)} KB > 阈值 ${THRESHOLD_KB} KB`)
  process.exit(1)
}
console.log(`\n✓ 体积门禁通过：首屏 gzip ${kb(totalGzip)} KB ≤ ${THRESHOLD_KB} KB（余量 ${kb(THRESHOLD_BYTES - totalGzip)} KB）`)