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