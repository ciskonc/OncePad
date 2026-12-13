#!/usr/bin/env node
// ============================================================================
// scripts/check-architecture.mjs —— 模块化硬约束门禁（设计书 §3.3 / §16 M0a）
//
// ★ M0a 对抗审查加固（review-m0a-gate P1-2 / P2-1）：原版存在可绕过路径，现已逐条补齐
//   —— 动态 import()、require()、模板字符串 import、core 下的 .js/.mjs/.cjs 文件、
//   hsl()/hsla() 色值、Unicode 转义中文（'\u4fdd\u5b58'）、t(k) || '中文' 这类宽松
//   fallback、platform/ 与 ui/ 目录的中文，都会被拦。
//
// 三项检查（§3.3 表格落地为可执行规则）：
//   ① core/** 不得 import electron / node:* / node 内置裸模块 / ../platform/ / ../ui/
//      —— 依赖方向 ui → core ← platform（§3.1），core 是平台无关内核。【严格 exit 1】
//   ② 色值只允许出现在 core/theme/schemes.ts（§3.3 单一数据源）。
//      M0a 最小版本：对 core/** 严格检查；渲染层色值（App.css / constants.ts /
//      SCHEME_WCO_COLORS）的收敛留 M1（App.css 接入 schemes.ts 生成后启用全局门禁）。
//   ③ 禁中文字面量（§3.3 / §14）。带豁免集（t() 的第二参数 fallback、语言自名称、
//      错误码枚举）+ **行数基线**（scripts/baselines/zh-cjk.json 记录各文件存量硬编码
//      中文行数；基线文件里**新增**中文同样会被拦，只有把中文搬进 locales 才能消债）。
//
// 测试文件（*.test.ts）豁免 ①②（vitest 运行于 node 环境，合法使用 node:* / fs）。
// 退出码：任一严格检查违规 exit 1。可直接 `node scripts/check-architecture.mjs`。
// ============================================================================

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
// ★ P2-13：用 Node 官方 builtinModules 列表构造裸模块黑名单（脚本本身在 Node 里跑，
//   直接 import）。初版手写 12 个模块名，`from 'http'` / `'net'` / `'dns'` 等可绕过。
import { builtinModules } from 'node:module'
import { stripComments, countCjk } from './lib/cjk-scan.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = join(__dirname, '..') // oncepad/src（package.json 所在）
const SRC = join(REPO, 'src') // 渲染层 + core + platform 根（oncepad/src/src）
const CORE = join(SRC, 'core')
// ★ P2-16：electron/ 主进程目录也纳入中文扫描（初版 SRC 只指向 src/src，
//   主进程的对话框/日志硬编码中文不在范围内，成为门禁盲区）
const ELECTRON = join(REPO, 'electron')
const BASELINE_FILE = join(__dirname, 'baselines', 'zh-cjk.json')

let failures = 0

/** 递归收集目录下匹配 filter 的文件（相对 dir 的路径） */
function walk(dir, filter, base = dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      out.push(...walk(full, filter, base))
    } else if (filter(full, relative(base, full))) {
      out.push(relative(base, full))
    }
  }
  return out
}

const isSource = (full) => /\.(ts|tsx)$/.test(full) && !/\.test\.tsx?$/.test(full) && !/\.d\.ts$/.test(full)
// core 下的脚本文件同样要受管（红线②的唯一执行机制）
const isCoreSource = (full) =>
  /\.(ts|tsx|js|mjs|cjs)$/.test(full) && !/\.test\.tsx?$/.test(full) && !/\.d\.ts$/.test(full)

// ===========================================================================
// ① core 不得 import electron / node:* / platform / ui
//    ★ 加固：动态 import()、require()、模板字符串、副作用 import 全部覆盖
//    ★ P2-13：裸模块黑名单改用 Node builtinModules 全量列表（覆盖 http/net/dns/
//      worker_threads/perf_hooks 等初版遗漏的全部内置模块）
// ===========================================================================
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const BARE_BUILTINS = builtinModules.filter((m) => !m.startsWith('node:')).map(escapeRe)
const NODE_BUILTIN = `(?:${BARE_BUILTINS.join('|')})`
const FORBIDDEN_IMPORTS = [
  // 静态 import / export ... from
  { re: /\bfrom\s*['"`]electron['"`]/, label: 'electron' },
  { re: /\bfrom\s*['"`]node:[^'"`]+['"`]/, label: 'node:* 内置模块' },
  { re: new RegExp(`\\bfrom\\s*['"\`]${NODE_BUILTIN}['"\`]`), label: 'node 内置裸模块' },
  // 副作用 import
  { re: /\bimport\s*['"`]electron['"`]/, label: 'electron（副作用 import）' },
  { re: /\bimport\s*['"`]node:[^'"`]+['"`]/, label: 'node:* 内置模块（副作用 import）' },
  { re: new RegExp(`\\bimport\\s*['"\`]${NODE_BUILTIN}['"\`]`), label: 'node 内置裸模块（副作用 import）' },
  // 动态 import（★ 原版漏检）
  { re: /\bimport\s*\(\s*['"`]electron['"`]/, label: 'electron（动态 import）' },
  { re: /\bimport\s*\(\s*['"`]node:[^'"`]+['"`]/, label: 'node:* 内置模块（动态 import）' },
  { re: new RegExp(`\\bimport\\s*\\(\\s*['"\`]${NODE_BUILTIN}['"\`]`), label: 'node 内置裸模块（动态 import）' },
  // require（★ 原版只覆盖 electron）
  { re: /\brequire\s*\(\s*['"`]electron['"`]\s*\)/, label: 'electron（require）' },
  { re: /\brequire\s*\(\s*['"`]node:[^'"`]+['"`]\s*\)/, label: 'node:* 内置模块（require）' },
  { re: new RegExp(`\\brequire\\s*\\(\\s*['"\`]${NODE_BUILTIN}['"\`]\\s*\\)`), label: 'node 内置裸模块（require）' },
  // 反向依赖
  { re: /\bfrom\s*['"`](?:\.\.\/)+platform\//, label: 'platform（反向依赖，违 §3.1）' },
  { re: /\bfrom\s*['"`](?:\.\.\/)+ui\//, label: 'ui（反向依赖，违 §3.1）' },
  { re: /\bimport\s*\(\s*['"`](?:\.\.\/)+platform\//, label: 'platform（动态 import 反向依赖）' },
  { re: /\bimport\s*\(\s*['"`](?:\.\.\/)+ui\//, label: 'ui（动态 import 反向依赖）' },
]

const coreFiles = walk(CORE, (full) => isCoreSource(full))
const coreImportViolations = []
for (const rel of coreFiles) {
  const text = readFileSync(join(CORE, rel), 'utf-8')
  const codeLines = stripComments(text.split('\n'))
  codeLines.forEach((code, i) => {
    if (!code.trim()) return
    for (const { re, label } of FORBIDDEN_IMPORTS) {
      if (re.test(code)) {
        coreImportViolations.push(`${rel}:${i + 1}  import 了 ${label}`)
      }
    }
  })
}
if (coreImportViolations.length) {
  failures++
  console.error('✗ [①] core 违禁 import（§3.1 依赖方向 / §3.3）：')
  for (const v of coreImportViolations) console.error(`    ${v}`)
} else {
  console.log(`✓ [①] core/** 无 electron / node:* / platform / ui 反向依赖（扫描 ${coreFiles.length} 个源文件，含 .js/.mjs/.cjs）`)
}

// ===========================================================================
// ② 色值只允许出现在 core/theme/schemes.ts（M0a：core 范围严格）
//    ★ 加固：补 hsl()/hsla()（原版只认 #hex 与 rgb()/rgba()）
//    ★ P2-14：补 CSS 命名色词表（初版 COLOR_RE 不认 'red'/'blue' 等命名色，可绕过）
//    ★ P2-14 误报修复：命名色分支加 negative lookbehind `(?<!['"`])`，排除被引号
//      包裹的**字符串字面量** —— core 里的笔记颜色枚举（NoteColor = 'red' | ...、
//      颜色标记数组）是领域语义值，不是 CSS 色值；CSS 颜色值本身不带引号，故
//      「颜色词前紧贴引号 → 非 CSS 色值」的启发式安全。纯词匹配会误伤这些枚举。
// ===========================================================================
// 引号字符类（单引号 / 双引号 / 反引号），用于排除字符串字面量
const QUOTE_CLASS = "['\"`]"
// 常用 CSS 命名色（\b 词边界避免误匹配 redColor 这类标识符；注释已被 stripComments 剥离）
const NAMED_COLORS =
  'black|white|red|green|blue|yellow|cyan|magenta|gray|grey|orange|purple|pink|brown|silver|gold|aqua|fuchsia|maroon|navy|olive|teal|lime|indigo|violet|coral|salmon|khaki|plum|orchid|turquoise|tan|beige|ivory|linen|crimson|transparent|currentcolor'
const COLOR_RE = new RegExp(
  `#[0-9a-fA-F]{3,8}\\b|\\brgba?\\(|\\bhsla?\\(|(?<!${QUOTE_CLASS})\\b(?:${NAMED_COLORS})\\b`,
  'i',
)
const SCHEME_FILE = join('theme', 'schemes.ts').split(sep).join('/')
const colorViolations = []
for (const rel of coreFiles) {
  const normalized = rel.split(sep).join('/')
  if (normalized === SCHEME_FILE) continue // 唯一合法落点
  const text = readFileSync(join(CORE, rel), 'utf-8')
  const codeLines = stripComments(text.split('\n'))
  codeLines.forEach((code, i) => {
    if (COLOR_RE.test(code)) {
      colorViolations.push(`${rel}:${i + 1}  出现色值字面量（色值只允许在 core/theme/schemes.ts）`)
    }
  })
}
if (colorViolations.length) {
  failures++
  console.error('✗ [②] core 色值越界（§3.3 单一数据源）：')
  for (const v of colorViolations) console.error(`    ${v}`)
} else {
  console.log(`✓ [②] core/** 色值仅存在于 theme/schemes.ts（扫描 ${coreFiles.length} 个源文件）`)
}
console.log('  ℹ [②] 渲染层色值（App.css / lib/constants.ts / App.tsx SCHEME_WCO_COLORS）收敛留 M1 启用全局门禁')

// ===========================================================================
// ③ 中文字面量（豁免集 + 行数基线；★ 加固：Unicode 转义中文、收紧 fallback、
//    扫描范围扩到 platform/ 与 ui/、多行块注释正确剥离）
// ===========================================================================
let baselines = {}
if (existsSync(BASELINE_FILE)) {
  try {
    baselines = JSON.parse(readFileSync(BASELINE_FILE, 'utf-8'))
  } catch {
    console.error('  ⚠ 基线文件解析失败，将按 0 基线处理（更严格）')
  }
}

// 扫描范围：SRC 下全部源文件（core / platform / ui）+ electron/ 主进程目录
// ★ P2-16：electron/ 纳入扫描 —— 主进程对话框/日志有硬编码中文，初版是门禁盲区。
//   存量中文先计入基线债务（不算违规），把中文搬进 i18n 后基线下降。
const scannedFiles = [
  ...walk(SRC, isSource).map((relRaw) => ({ relRaw, base: SRC, prefix: '' })),
  ...walk(ELECTRON, isSource).map((relRaw) => ({ relRaw, base: ELECTRON, prefix: 'electron/' })),
]

const debt = []
const newViolations = []
for (const { relRaw, base, prefix } of scannedFiles) {
  const rel = prefix + relRaw.split(sep).join('/')
  const text = readFileSync(join(base, relRaw), 'utf-8')
  const codeLines = stripComments(text.split('\n'))
  const { hard, all } = countCjk(codeLines)
  const allowed = baselines[rel] ?? 0
  if (hard > allowed) {
    newViolations.push(`${rel}  新增硬编码中文 ${hard - allowed} 行（基线 ${allowed} → 现 ${hard}）`)
  }
  if (all > 0) debt.push({ rel, count: all, allowed })
}
if (newViolations.length) {
  failures++
  console.error('✗ [③] 新增硬编码中文字面量（§3.3 / §14，非豁免集）：')
  for (const v of newViolations.slice(0, 20)) console.error(`    ${v}`)
  if (newViolations.length > 20) console.error(`    … 共 ${newViolations.length} 处`)
} else {
  console.log(`✓ [③] 无新增硬编码中文（扫描 ${scannedFiles.length} 个源文件，含 platform/ 与 ui/；豁免集 + 行数基线生效）`)
}
const debtTotal = debt.reduce((s, d) => s + d.count, 0)
if (debt.length) {
  console.log(`  ℹ [③] 已知中文债务基线（§14 清零目标，留后续里程碑）：${debt.length} 个文件 / ${debtTotal} 行`)
  for (const d of debt) console.log(`      ${d.rel}: ${d.count} 行（硬编码基线 ${d.allowed}）`)
}

// ===========================================================================
if (failures) {
  console.error(`\n架构门禁失败：${failures} 项违规`)
  process.exit(1)
}
console.log('\n✓ 架构门禁通过')
