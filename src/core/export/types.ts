// ============================================================================
// core/export/types.ts —— M6 导出数据契约（方案 v1 §4.3 逐字；跨 IPC 结构化克隆）
//
// 渲染层（lib/export/plan）→ preload → 主进程（platform/electron/export）共用。
// 结构化克隆安全：只用 plain object / string / number / boolean / Uint8Array。
// 纯类型：不 import electron / node:* / platform / ui（架构门禁①）；
// 不引用 DOM 类型（主进程沿 import 链类型检查，lib 仅 ES2020 无 DOM）。
// ============================================================================

/** 导出目标形态（§2.2 D-M6-01 范围内三种） */
export type ExportTargetKind = 'html-single' | 'html-bundle' | 'pdf'

/** PDF 目标选项（§4.3；printToPDF 映射由主进程完成，§6.4） */
export interface PdfTargetOptions {
  paper: 'A4' | 'Letter' | 'Legal'
  landscape: boolean
  headerFooter: boolean
  outline: boolean
}

/** 图片清单项：别名 ↔ 字节一一对应（单射；别名规则见 images.ts） */
export interface ExportImage {
  alias: string
  mime: string
  ext: string
  bytes: Uint8Array
}

/**
 * 导出意图（§4.3）：渲染层完成正文渲染 / Mermaid / 图片分类 / 样式拼合后提交；
 * 主进程只做校验、图片落地与文档组装（D-M6-12 分层）。
 */
export interface ExportIntent {
  schemaVersion: 1
  /** 已去扩展名的文档名；为空时渲染层给 i18n 的「无标题」（不写死中文） */
  title: string
  /** 当前 i18n 语言码（如 zh-CN）→ <html lang>（D-M6-16） */
  lang: string
  /** 已净化正文；img@src ∈ {别名, data:, http(s):}（§5.3） */
  bodyHtml: string
  style: {
    mode: 'theme' | 'print'
    /** :root 变量快照（theme-snapshot.exportVarsFor 产物；值已过形态白名单） */
    cssVars: Record<string, string>
    /** export.css + syntax.css(op-*) + KaTeX CSS(字体已 data:) —— 已拼合 */
    css: string
    /** @page 规则；仅 PDF 非空（buildPrintPageCss 产物） */
    pageCss: string
  }
  /** 与 bodyHtml 中的别名单射对应；可为空数组 */
  images: ExportImage[]
  /** 渲染阶段非致命提示（给 UI；不写入导出物） */
  notices: ExportNotice[]
  stats: {
    chars: number
    images: number
    diagrams: number
    diagramsDegraded: number
    mathTokens: number
    katex: boolean
  }
}

/** 单次导出请求（IPC `export:run` 入参；D-M6-11：同一时刻仅允许一个任务） */
export interface ExportRequest {
  intent: ExportIntent
  target: { kind: ExportTargetKind } & { pdf?: PdfTargetOptions }
  suggestedName: string
}

/**
 * 导出结果（§4.3）：成功含文件名 + warnings（错误码枚举，如降级项）；
 * 用户取消；或失败码。跨 IPC 错误用枚举码，不用中文字面量（§3.3）。
 */
export type ExportResult =
  | { ok: true; canceled: false; fileName: string; warnings: string[] }
  | { ok: true; canceled: true }
  | { ok: false; code: ExportErrorCode }

/** 导出错误码全集（§4.3） */
export type ExportErrorCode =
  | 'E_EXPORT_FORBIDDEN_SENDER'
  | 'E_EXPORT_BAD_REQUEST'
  | 'E_EXPORT_TOO_LARGE'
  | 'E_EXPORT_IMG_ALIAS'
  | 'E_EXPORT_BUSY'
  | 'E_EXPORT_IO'
  | 'E_EXPORT_PRINT_FAILED'
  | 'E_EXPORT_PRINT_TEMPDIR'
  | 'E_EXPORT_PRINT_TIMEOUT'
  | 'E_EXPORT_PRINT_UNSUPPORTED'

/** 单条非致命提示（同 kind + pkgId + ruleId + reason 去重合并计数，§4.3） */
export interface ExportNotice {
  kind: ExportNoticeKind
  count: number
  pkgId?: string
  ruleId?: string
  reason?: string
}

/** 提示 kind 共 11 种（A-P1-4；SyntaxNotice → ExportNotice 映射见方案 §4.3 表） */
export type ExportNoticeKind =
  | 'render-fallback'
  | 'syntax-rule-degraded'
  | 'syntax-budget'
  | 'large-document'
  | 'mermaid-unavailable'
  | 'mermaid-degraded'
  | 'diagrams-capped'
  | 'img-unreadable'
  | 'img-capped'
  | 'remote-img-dropped'
  | 'katex-unavailable'
