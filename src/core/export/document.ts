// ============================================================================
// core/export/document.ts —— 导出文档组装（方案 v1 §6.1 / §6.4；纯函数）
//
// buildExportDocument(intent, resolveAlias) → { html, bytes }：
//   - 别名替换复用 images.replaceAliases（不重复逻辑）；
//   - 文档骨架：DOCTYPE / lang / charset / viewport / CSP(script-src 'none') /
//     generator / <title>(HTML 转义) / :root 变量 / 样式 / @page(仅非空) /
//     <main class="op-export">；
//   - 零 <script> 再断言（DOMPurify 已净化，主进程侧对最终产物再断言一次，
//     §5.5 / §9：命中即拒绝，不静默剥离）；
//   - bytes 为最终 HTML 的 UTF-8 字节长度。
//
// 主进程类型门禁（A-P2-2）：本模块沿 import 链被 tsconfig.electron 检查，
// 禁 DOM 类型 / node:* / electron；?raw 引入点不在此目录。
// ============================================================================

import { PRINT_VARS } from '../theme/print'
import { ExportError, replaceAliases, type AliasResolver } from './images'
import { utf8ByteLength } from './limits'
import { VALUE_WHITELIST_RE } from './theme-snapshot'
import type { ExportIntent, PdfTargetOptions } from './types'

/** 导出文档 CSP（§6.1；file: 覆盖文件夹包相对资源；script-src 'none' 硬断言） */
const EXPORT_CSP =
  "default-src 'none'; img-src data: file: https: http:; style-src 'unsafe-inline'; font-src data: file:; base-uri 'none'; form-action 'none'; script-src 'none'"

/** 零脚本断言用的宽松匹配（大小写无关；转义后的 &lt;script 不会命中） */
const SCRIPT_TAG_RE = /<\s*script/i

/** HTML 转义：& < > " '（<title> / lang 等文本插值点统一使用） */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * PDF @page 规则（§6.2 / §6.4：size 随纸张与方向变化；HTML 形态不调用）。
 * 产物形如 `@page { size: A4 portrait; margin: 18mm 16mm; }`。
 */
export function buildPrintPageCss(pdf: PdfTargetOptions): string {
  const orientation = pdf.landscape ? 'landscape' : 'portrait'
  return `@page { size: ${pdf.paper} ${orientation}; margin: 18mm 16mm; }`
}

/**
 * PDF 页眉页脚模板（§6.4 固定模板：标题 / 页码 / 总页数；class 占位由 Chromium
 * 打印运行时填充）。色值取自 PRINT_VARS（--print-hf-color）—— 主进程代码
 * 零色值（§6.4），本模块是导出链路上模板色值的唯一来源。
 * 模板无脚本、无事件属性（print.test 侧断言）。
 */
export function buildHeaderFooterTemplates(pdf: PdfTargetOptions): {
  headerTemplate: string
  footerTemplate: string
} {
  // 无字面量 fallback（core 非 theme 目录零色值，门禁②）：键存在性由
  // core/theme/print.ts 的 PRINT_EXPORT_VARS 单点保证（theme-snapshot.test 锁定）。
  const color = PRINT_VARS['--print-hf-color'] as string
  const headerTemplate =
    `<div style="font-size:9px; color:${color}; width:100%; margin:0 16mm;">` +
    `<span class="title"></span>` +
    `</div>`
  const footerTemplate =
    `<div style="font-size:9px; color:${color}; width:100%; text-align:center;">` +
    `<span class="pageNumber"></span> / <span class="totalPages"></span>` +
    `</div>`
  return { headerTemplate, footerTemplate }
}

/** 导出文档产物：完整 HTML 与 UTF-8 字节长度 */
export interface ExportDocument {
  html: string
  bytes: number
}

/**
 * :root 变量块拼装。防御（B-P2-1，终审 R2）：
 *   - 键必须以 `--` 开头；值必须匹配 theme-snapshot.VALUE_WHITELIST_RE
 *     （§6.2 值形态白名单，单点复用不复制）—— #hex / rgb() / hsl() / 命名色，
 *     白名单外的值（含可逃逸 <style> 上下文的 `</style><script>`、花括号、
 *     url() 形态）一律丢弃该变量；原「仅挡花括号」检查被白名单覆盖；
 *   - 不重排序（保持调用方语义）。
 */
function buildRootVarsCss(cssVars: Record<string, string>): string {
  const parts: string[] = []
  for (const [name, value] of Object.entries(cssVars)) {
    if (!name.startsWith('--')) continue
    if (!VALUE_WHITELIST_RE.test(value)) continue
    parts.push(`${name}:${value};`)
  }
  return `:root{${parts.join('')}}`
}

function assertNoScript(fragment: string, where: string): void {
  if (SCRIPT_TAG_RE.test(fragment)) {
    throw new ExportError('E_EXPORT_BAD_REQUEST', `script tag in ${where}`)
  }
}

/**
 * 组装完整导出文档（§6.1 骨架）。失败（别名缺失 / 残留 / 脚本命中）抛
 * ExportError，主进程映射为对应错误码；本函数不产生任何副作用。
 * @page 样式块仅当 intent.style.pageCss 非空时嵌入（PDF 意图，§4.3）。
 */
export function buildExportDocument(
  intent: ExportIntent,
  resolveAlias: AliasResolver,
): ExportDocument {
  assertNoScript(intent.bodyHtml, 'bodyHtml')
  assertNoScript(intent.style.css, 'style.css')
  assertNoScript(intent.style.pageCss, 'style.pageCss')

  const replaced = replaceAliases(intent.bodyHtml, intent.images, resolveAlias)
  if (!replaced.ok) throw new ExportError(replaced.code)

  const rootCss = buildRootVarsCss(intent.style.cssVars)
  const head = [
    '<!DOCTYPE html>',
    `<html lang="${escapeHtml(intent.lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">`,
    '<meta name="generator" content="OncePad">',
    `<title>${escapeHtml(intent.title)}</title>`,
    `<style>${rootCss}</style>`,
    `<style>${intent.style.css}</style>`,
  ]
  if (intent.style.pageCss !== '') {
    head.push(`<style>${intent.style.pageCss}</style>`)
  }
  head.push('</head>')
  const html = `${head.join('\n')}\n<body><main class="op-export">${replaced.html}</main></body>\n</html>\n`

  // 最终产物再断言（防 resolveAlias 产物 / 变量值混入脚本，§9）
  assertNoScript(html, 'document')

  return { html, bytes: utf8ByteLength(html) }
}
