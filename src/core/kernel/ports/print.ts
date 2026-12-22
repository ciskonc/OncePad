// ============================================================================
// core/kernel/ports/print.ts —— PrintPort：打印 / PDF 导出端口
//
// 现状对照：现有 82 个 IPC handler 中没有打印类 handler —— 本端口为设计书
// §11.2（PDF 导出）与 M6 里程碑预留，接口先行，platform/electron 在 M6 落实现
// （webContents.printToPDF；generateDocumentOutline 书签选项见 §20.5 P1 实测）。
// ============================================================================

/** PDF 导出选项（§11.2 / §20.5 P1 实测确认的选项面） */
export interface PrintToPdfOptions {
  /** 生成书签大纲（Experimental；§20.5 P1：Electron 45 实测可产出 /Outlines） */
  generateDocumentOutline?: boolean
  printBackground?: boolean
  preferCSSPageSize?: boolean
  /** 单位 inches（§20.5 P1：1cm≈0.4in） */
  margin?: { top?: number; bottom?: number; left?: number; right?: number }
  headerTemplate?: string
  footerTemplate?: string
  // --- M6 扩展（方案 v1 §4.1 / §6.4；PdfTargetOptions → printToPDF 映射）---
  /** 横向打印（PdfTargetOptions.landscape → @page size 的 <orientation>） */
  landscape?: boolean
  /** 纸张规格（PdfTargetOptions.paper；经 @page + preferCSSPageSize 生效） */
  pageSize?: 'A4' | 'Letter' | 'Legal'
  /** 是否启用页眉页脚（false 时主进程不传 headerTemplate / footerTemplate） */
  headerFooter?: boolean
  /** 书签大纲开关（PdfTargetOptions.outline → generateDocumentOutline） */
  outline?: boolean
}

export interface PrintResult {
  success: boolean
  /** 产出的 PDF 字节（由调用方决定落盘或送对话框） */
  data?: Uint8Array
  /** 失败枚举码（§3.3：跨进程错误用枚举码，不用中文字面量） */
  code?: 'PRINT_FAILED' | 'CANCELLED' | 'UNSUPPORTED' | string
}

export interface PrintPort {
  /** 离屏渲染并导出 PDF（导出编排见 core/export/，M6） */
  printToPDF(options?: PrintToPdfOptions): Promise<PrintResult>
  /** 系统打印对话框（HTML 导出的打印形态） */
  print(): Promise<PrintResult>
}