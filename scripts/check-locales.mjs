#!/usr/bin/env node
// ============================================================================
// scripts/check-locales.mjs —— locale 结构校验（设计书 §14 / §16 M0a 交付物）
//
// 校验 11 份语言包（src/src/locales/*.json）：
//   1. key 集合一致（递归扁平化后，以首份为基准，其余不得缺失/多余）；
//   2. 占位符一致（i18next 插值 {{name}}，共有 key 的占位符集合必须相同）；
//   3. 值非空（★ M5 §7.2：所有叶子值必须为非空字符串且非纯空白，否则报出并 exit 1）。
// 退出码：发现问题 exit 1，全部通过 exit 0。可直接 `node scripts/check-locales.mjs`。
//
// 值非空检查可独立导入（checkLocaleValues）供单测构造空值夹具验证 FAIL（先红后绿）。
// ============================================================================

import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
// 值非空检查的夹具测试可经 CHECK_LOCALES_DIR 指向临时目录（★ M5 §7.2）；
// 缺省仍为仓库 src/locales。
const LOCALES_DIR = process.env.CHECK_LOCALES_DIR || join(__dirname, '..', 'src', 'locales')

/** 递归扁平化：嵌套对象 key 用 '.' 连接；数组视为叶子 */
function flatten(obj, prefix = '') {
  const out = new Map()
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [kk, vv] of flatten(v, key)) out.set(kk, vv)
    } else {
      out.set(key, v)
    }
  }
  return out
}

/**
 * 提取 i18next 插值占位符 {{name}} 及其出现次数。
 * ★ M0a 审查 P2-3：原先用 Set 比较，丢失了"同一占位符出现次数不同"的情况
 *   （'{{name}} and {{name}}' vs '{{name}}' 会被判为一致）—— 现按出现次数比较。
 */
function placeholders(value) {
  const counts = new Map()
  if (typeof value !== 'string') return counts
  const re = /\{\{\s*([^}\s]+)\s*\}\}/g
  let m
  while ((m = re.exec(value)) !== null) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  return counts
}

const files = readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json')).sort()
if (files.length === 0) {
  console.error(`✗ no locale JSON found in ${LOCALES_DIR}`)
  process.exit(1)
}

const parsed = new Map()
for (const f of files) {
  const lang = f.replace(/\.json$/, '')
  try {
    parsed.set(lang, flatten(JSON.parse(readFileSync(join(LOCALES_DIR, f), 'utf-8'))))
  } catch (e) {
    console.error(`✗ ${f}: invalid JSON — ${e.message}`)
    process.exit(1)
  }
}

const langs = [...parsed.keys()]
const base = langs[0]
const baseMap = parsed.get(base)
let issues = 0

// ---- 1. key 集合一致 ----
for (const lang of langs.slice(1)) {
  const map = parsed.get(lang)
  const missing = [...baseMap.keys()].filter((k) => !map.has(k))
  const extra = [...map.keys()].filter((k) => !baseMap.has(k))
  if (missing.length) {
    console.error(`✗ [${lang}] 缺少 ${missing.length} 个 key（对比基准 [${base}]）: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ' …' : ''}`)
    issues++
  }
  if (extra.length) {
    console.error(`✗ [${lang}] 多出 ${extra.length} 个 key（对比基准 [${base}]）: ${extra.slice(0, 10).join(', ')}${extra.length > 10 ? ' …' : ''}`)
    issues++
  }
}

// ---- 2. 占位符一致（共有 key） ----
for (const lang of langs.slice(1)) {
  const map = parsed.get(lang)
  const phErrors = []
  for (const [key, baseVal] of baseMap) {
    if (!map.has(key)) continue
    const basePh = placeholders(baseVal)
    const langPh = placeholders(map.get(key))
    // 按「占位符 → 出现次数」逐项比较（顺序无关：i18next 按名插值）
    let same = basePh.size === langPh.size
    if (same) {
      for (const [name, count] of basePh) {
        if (langPh.get(name) !== count) {
          same = false
          break
        }
      }
    }
    if (!same) {
      const fmt = (m) => [...m].map(([n, c]) => `${n}×${c}`).join(', ')
      phErrors.push(`${key}: [${base}]{${fmt(basePh)}} ≠ [${lang}]{${fmt(langPh)}}`)
    }
  }
  if (phErrors.length) {
    console.error(`✗ [${lang}] 占位符不一致（${phErrors.length} 处）:\n    ${phErrors.slice(0, 10).join('\n    ')}${phErrors.length > 10 ? '\n    …' : ''}`)
    issues++
  }
}

// ---- 3. 值非空（★ M5 §7.2）：所有叶子值必须为非空字符串且非纯空白 ----
for (const lang of langs) {
  const map = parsed.get(lang)
  const emptyKeys = []
  for (const [key, val] of map) {
    if (typeof val !== 'string' || val.trim().length === 0) emptyKeys.push(key)
  }
  if (emptyKeys.length) {
    console.error(`✗ [${lang}] ${emptyKeys.length} 个空值/纯空白 key: ${emptyKeys.slice(0, 10).join(', ')}${emptyKeys.length > 10 ? ' …' : ''}`)
    issues++
  }
}

if (issues) {
  console.error(`\nlocale 校验失败：${issues} 组问题（${langs.length} 份语言包，基准 [${base}]）`)
  process.exit(1)
}
console.log(`✓ locale 校验通过：${langs.length} 份语言包 key 集合与占位符一致（各 ${baseMap.size} 个 key，基准 [${base}]）`)