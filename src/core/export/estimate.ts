// ============================================================================
// core/export/estimate.ts —— 导出规模预估（方案 v1 §5.6）
//
// 对话框打开时由源码快速统计（chars / images / diagrams），给出三档判定：
//   ok        — 可直接导出；
//   large     — 较大（提示，可继续）：chars > 200 000 ∨ diagrams > 30 ∨ images > 50；
//   too-large — 拒绝导出（建议拆分）：chars > 2 000 000。
// reasons 为稳定 token（'chars' | 'diagrams' | 'images'），UI 层映射 i18n 文案。
// 纯函数；阈值真源在 limits.ts（D-M6-13）。
// ============================================================================

import {
  LARGE_EXPORT_CHARS,
  LARGE_EXPORT_DIAGRAMS,
  LARGE_EXPORT_IMAGES,
  MAX_EXPORT_CHARS,
} from './limits'

export interface ExportSizeInput {
  /** 源码字符数 */
  chars: number
  /** markdown 图片语法计数 */
  images: number
  /** ^```mermaid 围栏计数 */
  diagrams: number
}

export type ExportSizeLevel = 'ok' | 'large' | 'too-large'

export interface ExportSizeEstimate {
  level: ExportSizeLevel
  /** 超阈维度 token（'chars' | 'diagrams' | 'images'；ok 档为空数组） */
  reasons: string[]
}

/** 三档规模判定（§5.6；边界为严格大于） */
export function estimateExport(input: ExportSizeInput): ExportSizeEstimate {
  const reasons: string[] = []
  if (input.chars > MAX_EXPORT_CHARS) {
    // too-large：chars 超 2M 必然同时超「较大」阈值，理由一并给出
    reasons.push('chars')
    if (input.diagrams > LARGE_EXPORT_DIAGRAMS) reasons.push('diagrams')
    if (input.images > LARGE_EXPORT_IMAGES) reasons.push('images')
    return { level: 'too-large', reasons }
  }
  if (input.chars > LARGE_EXPORT_CHARS) reasons.push('chars')
  if (input.diagrams > LARGE_EXPORT_DIAGRAMS) reasons.push('diagrams')
  if (input.images > LARGE_EXPORT_IMAGES) reasons.push('images')
  return reasons.length > 0 ? { level: 'large', reasons } : { level: 'ok', reasons: [] }
}
