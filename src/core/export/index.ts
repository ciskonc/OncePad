// ============================================================================
// core/export/index.ts —— HTML 导出器 + PDF 打印编排（设计书 §11 / M6）
//
// M0a：占位。M6 落地：
//   - HTML 导出（§11.1：两形态，离线可看）；
//   - PDF 打印编排（§11.2：PrintPort.printToPDF + generateDocumentOutline 书签，
//     §20.5 P1 实测 Electron 45 可产出 /Outlines，pdf-lib 后处理兜底）；
//   - 打印样式与主题跟随（core/theme/schemes.ts）。
// 渲染管线复用 core/markdown（renderMarkdown），不重复造轮子。
// ============================================================================

/** 导出选项占位（M6 细化） */
export interface ExportOptions {
  /** 主题（跟随配色方案） */
  theme?: string
  /** 是否含大纲书签（PDF） */
  outline?: boolean
}

/** HTML 导出入口占位（M6 实现） */
export function exportHtml(_markdown: string, _opts?: ExportOptions): string {
  throw new Error('[oncepad] exportHtml is reserved for M6 (see docs/architecture-v2-design.md §11.1)')
}