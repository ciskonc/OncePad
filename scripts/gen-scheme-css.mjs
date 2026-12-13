#!/usr/bin/env node
// ============================================================================
// scripts/gen-scheme-css.mjs —— 从 core/theme/schemes.ts 生成 App.css 配色区
// （设计书 §3.3 色值单一数据源 / §24.4 前置 7）
//
// 用法：
//   node scripts/gen-scheme-css.mjs          # 生成并写回 src/App.css（标记区）
//   node scripts/gen-scheme-css.mjs --check  # 只校验：标记区 === 生成结果，
//                                            # 不一致 exit 1（check:arch 内部亦校验）
//
// 修改配色的正确流程：改 src/core/theme/schemes.ts → 跑本脚本 → 提交两者。
// ============================================================================

import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateSchemeCssRegion, replaceRegion, extractRegion } from './lib/scheme-css.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const APP_CSS = join(__dirname, '..', 'src', 'App.css')

const checkOnly = process.argv.includes('--check')
const css = readFileSync(APP_CSS, 'utf-8')
const region = generateSchemeCssRegion()

if (checkOnly) {
  const current = extractRegion(css)
  if (current === null) {
    console.error('✗ App.css 中未找到 scheme-css 生成区标记')
    process.exit(1)
  }
  if (current !== region.replace(/\n$/, '')) {
    console.error('✗ App.css 配色区与 schemes.ts 生成结果不一致 —— 请运行 `node scripts/gen-scheme-css.mjs` 重新生成')
    process.exit(1)
  }
  console.log('✓ App.css 配色区与 schemes.ts 一致')
  process.exit(0)
}

const next = replaceRegion(css, region)
if (next === css) {
  console.log('✓ App.css 配色区已是最新（无需写入）')
} else {
  writeFileSync(APP_CSS, next, 'utf-8')
  console.log('✓ 已按 schemes.ts 重新生成 App.css 配色区')
}