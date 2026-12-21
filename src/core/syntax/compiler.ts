// ============================================================================
// core/syntax/compiler.ts —— M5 L0 语法实例构造与缓存（方案 v2.1 §6.2/§6.7）
//
// 按运行指纹缓存语法实例（指纹变即弃旧）。无启用包时不创建任何语法实例
// （index.ts 的四常量逐字节不变）。
//
//   终渲实例：createBaseMarkdownIt(breaks, mathRegistered) + 块容器插件
//             （M5-2b 追加 op_syntax_inline 行内插件）。
//   干跑实例：M5-2b 引入（base + 同一 blocks-plugin + 同 mathRegistered 的数学
//             规则，**不含** op_syntax_inline；保证与终渲的 inline token content
//             序列逐一相同，A-P0-1）。
//
// 纯渲染层模块；不 import electron / node:* / platform / ui。
// ============================================================================

import type MarkdownIt from 'markdown-it'
import { createBaseMarkdownIt } from '../markdown/engine'
import { createSyntaxBlocksPlugin } from './blocks-plugin'
import { createSyntaxInlinePlugin } from './inline-plugin'
import type { RuntimeBlockRule, RuntimeInlineRule } from './types'

const instanceCache = new Map<string, MarkdownIt>()

/** fnv1a 32 位（稳定字符串键；非安全哈希） */
function fnv1a (s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * 运行指纹：启用块容器规则与行内规则的摘要（id/name/tone/maxNesting/title +
 * 行内 ruleKey/flags/leadGuard）。指纹变化 → 实例缓存键变化 → 弃旧重建。
 * values 不进入指纹（values 只影响 href 重算，不改变实例结构；M5-2b 由渲染层
 * 在渲染时注入 values）。
 */
export function syntaxFingerprint (
  blocks: RuntimeBlockRule[],
  inlineRules: RuntimeInlineRule[],
): string {
  let h = 0x811c9dc5
  const feed = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
    h ^= 0x00
    h = Math.imul(h, 0x01000193)
  }
  for (const b of blocks) feed(b.pkgId + '\u0000' + b.name + '\u0000' + b.tone + '\u0000' + b.maxNesting + '\u0000' + b.title + '\u0001')
  for (const r of inlineRules) feed(r.ruleKey + '\u0000' + r.flags + '\u0000' + (r.leadGuard ? 'g' : '-') + '\u0001')
  return h.toString(16)
}

/**
 * 终渲实例（按 breaks × mathRegistered × 运行指纹缓存）。
 * M5-2a：仅块容器插件；M5-2b 在有行内规则时追加 op_syntax_inline 插件。
 */
export function getFinalInstance (
  breaks: boolean,
  mathRegistered: boolean,
  blocks: RuntimeBlockRule[],
  inlineRules: RuntimeInlineRule[],
): MarkdownIt {
  const key = syntaxFingerprint(blocks, inlineRules) + '|' + (breaks ? 'b' : 'nb') + '|' + (mathRegistered ? 'm' : 'nm')
  const cached = instanceCache.get(key)
  if (cached) return cached
  const md = createBaseMarkdownIt(breaks, mathRegistered)
  if (blocks.length > 0) {
    md.use(createSyntaxBlocksPlugin({ blocks }))
  }
  // M5-2b-2：行内装饰插件（查表，不执行用户正则）；env.__opSyntax 由
  // preview-renderer 在 render 时注入（tables/values/rules/metrics）。
  if (inlineRules.length > 0) {
    md.use(createSyntaxInlinePlugin({ rules: inlineRules }))
  }
  instanceCache.set(key, md)
  return md
}

/**
 * 干跑实例（A-P0-1 / D-M5-17）：`createBaseMarkdownIt(breaks=true, mathRegistered)`
 * + 同一 blocks-plugin 配置（+ mathRegistered 时同一数学规则），**不注册**
 * op_syntax_inline。用于干跑收集 inline token content（与终渲的块级规则集合
 * 完全相同，仅差行内插件 → inline `.content` 序列逐一相同）。
 *
 * breaks 固定 true：breaks 只影响行内 <br> 渲染、不影响块分组（段落由空行划分），
 * 故与终渲 breaks=true/false 的 inline content 序列一致（dry-final-alignment 锁定）。
 */
export function getDryInstance (mathRegistered: boolean, blocks: RuntimeBlockRule[]): MarkdownIt {
  const key = syntaxFingerprint(blocks, []) + '|dry|' + (mathRegistered ? 'm' : 'nm')
  const cached = instanceCache.get(key)
  if (cached) return cached
  const md = createBaseMarkdownIt(true, mathRegistered)
  if (blocks.length > 0) {
    md.use(createSyntaxBlocksPlugin({ blocks }))
  }
  instanceCache.set(key, md)
  return md
}

/** 测试隔离用：清空实例缓存（生产从不调用；指纹变化自然弃旧） */
export function clearInstanceCache (): void {
  instanceCache.clear()
}