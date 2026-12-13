#!/usr/bin/env node
// ============================================================================
// scripts/gen-cjk-baseline.mjs —— 生成/刷新中文债务基线（设计书 §3.3 / §14）
//
// 用途：check-architecture.mjs 用它做"行级基线"比较 —— 基线文件里**新增**硬编码中文
//       同样会被拦（不再是"整个文件豁免"），而把中文搬进 locales 后基线会下降。
//
// 用法：
//   node scripts/gen-cjk-baseline.mjs            # 生成基线（当前状态即基线）
//   node scripts/gen-cjk-baseline.mjs --check    # 只检查是否漂移，不写文件
//
// ★ 维护纪律：基线**只能因为把中文搬进 locales 而下降**。新增硬编码中文后
//   应先把它搬进 locales，再刷新基线；直接刷新基线等于把债藏起来。
// ============================================================================

import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripComments, countCjk } from './lib/cjk-scan.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SRC = join(__dirname, '..', 'src')
// ★ P2-16：electron/ 主进程目录也纳入基线（与 check-architecture.mjs 扫描范围一致，
//   否则 --check 会因键名/范围不匹配而漂移）
const ELECTRON = join(__dirname, '..', 'electron')
const OUT = join(__dirname, 'baselines', 'zh-cjk.json')
const CHECK_ONLY = process.argv.includes('--check')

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
    if (e.isDirectory()) out.push(...walk(full, filter, base))
    else if (filter(full, relative(base, full))) out.push(relative(base, full))
  }
  return out
}

const isSource = (full) => /\.(ts|tsx)$/.test(full) && !/\.test\.tsx?$/.test(full) && !/\.d\.ts$/.test(full)

// ★ P2-16：扫描 SRC（键名 = 相对 src/ 路径）+ ELECTRON（键名 = 'electron/' 前缀），
//   与 check-architecture.mjs 的键名规则完全一致。
const baseline = {}
const scanDir = (dir, prefix) => {
  for (const relRaw of walk(dir, isSource)) {
    const rel = prefix + relRaw.split(sep).join('/')
    const text = readFileSync(join(dir, relRaw), 'utf-8')
    const { hard } = countCjk(stripComments(text.split('\n')))
    if (hard > 0) baseline[rel] = hard
  }
}
scanDir(SRC, '')
scanDir(ELECTRON, 'electron/')

const sorted = Object.fromEntries(Object.entries(baseline).sort(([a], [b]) => a.localeCompare(b)))
const json = JSON.stringify(sorted, null, 2) + '\n'

if (CHECK_ONLY) {
  const prev = existsSync(OUT) ? readFileSync(OUT, 'utf-8') : ''
  if (prev !== json) {
    console.error('✗ 中文基线与当前代码不一致（先搬中文进 locales，再刷新基线）')
    process.exit(1)
  }
  console.log('✓ 中文基线与当前代码一致')
} else {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, json, 'utf-8')
  const files = Object.keys(sorted).length
  const lines = Object.values(sorted).reduce((a, b) => a + b, 0)
  console.log(`✓ 已刷新中文基线：${files} 个文件 / ${lines} 行硬编码中文 → ${OUT}`)
}
