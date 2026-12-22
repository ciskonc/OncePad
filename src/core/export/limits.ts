// ============================================================================
// core/export/limits.ts —— 导出规模上限常量与纯判定（方案 v1 D-M6-13 / A-P2-1）
//
// 初值保守，只能收紧，由 L2 / 实测回填（D-M6-13）。全部上限在主进程再次校验
// （§9：不信任渲染层）；渲染层对话框用同一组常量提前给提示（§5.6）。
//
// 与 platform 的关系：MAX_EXPORT_IMAGE_BYTES 对齐 platform/electron/assets/
// asset-store.ts 的 MAX_ASSET_BYTES = 20 MB（单图 20 MB 复用该上限），但 core
// 禁止 import platform（架构门禁①），故在此独立声明并由门禁测试锁定一致语义。
//
// 判定函数全部纯函数：入参为已结构化克隆的意图（或其形状），返回错误码或 null。
// ============================================================================

import { isValidAlias } from './images'
import type { ExportErrorCode, ExportIntent, ExportImage } from './types'

// ---------------------------------------------------------------------------
// D-M6-13 上限常量
// ---------------------------------------------------------------------------

/** Mermaid 图数量上限（超限保留代码块并记 diagrams-capped） */
export const MAX_EXPORT_DIAGRAMS = 100
/** 图片数量上限（超限占位并记 img-capped） */
export const MAX_EXPORT_IMAGES = 200
/** 单图字节上限（复用 MAX_ASSET_BYTES 语义：20 MB） */
export const MAX_EXPORT_IMAGE_BYTES = 20 * 1024 * 1024
/** 意图（结构化克隆负载）序列化字节上限 */
export const MAX_EXPORT_INTENT_BYTES = 200 * 1024 * 1024
/** 单文件产物（HTML 单文件 / PDF）字节上限（A-P2-1：主进程 resolve-images 前预估） */
export const MAX_EXPORT_SINGLE_FILE_BYTES = 100 * 1024 * 1024
/** 字符数「较大」阈值（提示，可继续） */
export const LARGE_EXPORT_CHARS = 200_000
/** 字符数硬上限（拒绝导出，建议拆分） */
export const MAX_EXPORT_CHARS = 2_000_000
/** 图表「较大」阈值（§5.6） */
export const LARGE_EXPORT_DIAGRAMS = 30
/** 图片「较大」阈值（§5.6） */
export const LARGE_EXPORT_IMAGES = 50
/** base64 膨胀系数（A-P2-1：Σbytes × 1.37 + css 预估单文件产物） */
export const BASE64_EXPANSION = 1.37

// ---------------------------------------------------------------------------
// 纯工具：UTF-8 字节长度（不依赖 TextEncoder —— 主进程 lib 仅 ES2020 无 DOM，
// 渲染层虽可用但保持 core 零全局依赖；codePoint 循环覆盖增补平面）
// ---------------------------------------------------------------------------

/** 字符串的 UTF-8 编码字节长度（纯函数） */
export function utf8ByteLength(s: string): number {
  let bytes = 0
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i) as number
    if (cp > 0xffff) i++ // 代理对整体前进
    if (cp < 0x80) bytes += 1
    else if (cp < 0x800) bytes += 2
    else if (cp < 0x10000) bytes += 3
    else bytes += 4
  }
  return bytes
}

// ---------------------------------------------------------------------------
// 单文件产物预估（A-P2-1：在 resolve-images 内嵌之前拒绝，避免内嵌后才拒）
// ---------------------------------------------------------------------------

/**
 * 单文件产物字节预估：
 *   ceil(Σ image.bytes × BASE64_EXPANSION) + utf8(bodyHtml) + utf8(style.css)
 *   + utf8(style.pageCss) + Σ utf8(varName + varValue)
 * cssVars 计入（:root 快照进产物）；骨架常量（DOCTYPE / meta / 标题等）量级
 * 远小于上限，不计入（预估偏松，拒绝只发生在明确超限时）。
 */
export function estimateSingleFileBytes(intent: ExportIntent): number {
  let imageBytes = 0
  for (const img of intent.images) {
    imageBytes += img.bytes.length
  }
  let varsBytes = 0
  for (const [k, v] of Object.entries(intent.style.cssVars)) {
    varsBytes += utf8ByteLength(k) + utf8ByteLength(v)
  }
  return (
    Math.ceil(imageBytes * BASE64_EXPANSION) +
    utf8ByteLength(intent.bodyHtml) +
    utf8ByteLength(intent.style.css) +
    utf8ByteLength(intent.style.pageCss) +
    varsBytes
  )
}

/** 单文件产物超 100 MB → E_EXPORT_TOO_LARGE（提示改用文件夹包）；否则 null */
export function checkSingleFileLimit(intent: ExportIntent): ExportErrorCode | null {
  return estimateSingleFileBytes(intent) > MAX_EXPORT_SINGLE_FILE_BYTES
    ? 'E_EXPORT_TOO_LARGE'
    : null
}

/** 意图序列化字节超 200 MB → E_EXPORT_TOO_LARGE；否则 null */
export function checkIntentBytes(serializedLength: number): ExportErrorCode | null {
  return serializedLength > MAX_EXPORT_INTENT_BYTES ? 'E_EXPORT_TOO_LARGE' : null
}

// ---------------------------------------------------------------------------
// 意图形状校验（主进程 IPC 入参校验的契约层真源；platform 侧复用）
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isString(v: unknown): v is string {
  return typeof v === 'string'
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isUint8Array(v: unknown): v is Uint8Array {
  return v instanceof Uint8Array
}

/** 单张图片校验：alias 格式 / mime / ext / bytes 上限（D-M6-13） */
export function checkExportImage(value: unknown): ExportErrorCode | null {
  if (!isPlainObject(value)) return 'E_EXPORT_BAD_REQUEST'
  if (!isValidAlias(value.alias)) return 'E_EXPORT_IMG_ALIAS'
  if (!isString(value.mime) || !isString(value.ext)) return 'E_EXPORT_BAD_REQUEST'
  if (!isUint8Array(value.bytes)) return 'E_EXPORT_BAD_REQUEST'
  if (value.bytes.length > MAX_EXPORT_IMAGE_BYTES) return 'E_EXPORT_TOO_LARGE'
  return null
}

/**
 * ExportIntent 形状校验（§4.3 逐字段）。返回 null 表示合法；
 * 错误码优先级：形状（BAD_REQUEST）→ 别名（IMG_ALIAS）→ 规模（TOO_LARGE）。
 * 不校验 bodyHtml 内容安全（DOM 级剥离属渲染层，§5.5）与 title/lang 语义。
 */
export function checkIntentShape(value: unknown): ExportErrorCode | null {
  if (!isPlainObject(value)) return 'E_EXPORT_BAD_REQUEST'
  if (value.schemaVersion !== 1) return 'E_EXPORT_BAD_REQUEST'
  if (!isString(value.title) || !isString(value.lang) || !isString(value.bodyHtml)) {
    return 'E_EXPORT_BAD_REQUEST'
  }
  const style = value.style
  if (!isPlainObject(style)) return 'E_EXPORT_BAD_REQUEST'
  if (style.mode !== 'theme' && style.mode !== 'print') return 'E_EXPORT_BAD_REQUEST'
  if (!isString(style.css) || !isString(style.pageCss)) return 'E_EXPORT_BAD_REQUEST'
  if (!isPlainObject(style.cssVars)) return 'E_EXPORT_BAD_REQUEST'
  for (const [k, v] of Object.entries(style.cssVars)) {
    if (!isString(k) || !isString(v)) return 'E_EXPORT_BAD_REQUEST'
  }
  if (!Array.isArray(value.images)) return 'E_EXPORT_BAD_REQUEST'
  if (value.images.length > MAX_EXPORT_IMAGES) return 'E_EXPORT_TOO_LARGE'
  for (const img of value.images) {
    const code = checkExportImage(img)
    if (code !== null) return code
  }
  const stats = value.stats
  if (!isPlainObject(stats)) return 'E_EXPORT_BAD_REQUEST'
  const numericStats = ['chars', 'images', 'diagrams', 'diagramsDegraded', 'mathTokens'] as const
  for (const key of numericStats) {
    if (!isFiniteNumber(stats[key])) return 'E_EXPORT_BAD_REQUEST'
  }
  if (typeof stats.katex !== 'boolean') return 'E_EXPORT_BAD_REQUEST'
  if (!Array.isArray(value.notices)) return 'E_EXPORT_BAD_REQUEST'
  for (const n of value.notices) {
    if (!isPlainObject(n)) return 'E_EXPORT_BAD_REQUEST'
    if (!isString(n.kind) || !isFiniteNumber(n.count)) return 'E_EXPORT_BAD_REQUEST'
    if (n.pkgId !== undefined && !isString(n.pkgId)) return 'E_EXPORT_BAD_REQUEST'
    if (n.ruleId !== undefined && !isString(n.ruleId)) return 'E_EXPORT_BAD_REQUEST'
    if (n.reason !== undefined && !isString(n.reason)) return 'E_EXPORT_BAD_REQUEST'
  }
  return null
}

/** ExportRequest 形状校验：intent + target.kind ∈ 三形态 + suggestedName */
export function checkRequestShape(value: unknown): ExportErrorCode | null {
  if (!isPlainObject(value)) return 'E_EXPORT_BAD_REQUEST'
  const target = value.target
  if (!isPlainObject(target)) return 'E_EXPORT_BAD_REQUEST'
  if (
    target.kind !== 'html-single' &&
    target.kind !== 'html-bundle' &&
    target.kind !== 'pdf'
  ) {
    return 'E_EXPORT_BAD_REQUEST'
  }
  if (!isString(value.suggestedName)) return 'E_EXPORT_BAD_REQUEST'
  return checkIntentShape(value.intent)
}

/** 图片清单类型收窄守卫（主进程校验通过后使用，避免重复类型断言） */
export function asExportImages(value: unknown): ExportImage[] {
  return value as ExportImage[]
}
