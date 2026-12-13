// ============================================================================
// core/kernel/cm6/live-preview/widgets.ts —— 原子块的 widget 渲染（设计书 §4.3 ④ / R1）
//
// 原子块（表格 / 数学 / Mermaid）在 live 模式下整体替换为 widget（源码仍真相，
// decoration never transformation）。M1 不引入 mermaid / katex 依赖（M4 / M7 才落地
// 真实渲染），故：
//   - 表格：解析管道表 → 只读 HTML 表格（无第三方依赖，视觉核验有意义）；
//   - 数学 / Mermaid：源码占位框（弱化样式 + 类型标签）—— 诚实降级，M4/M7 替换。
//
// 表格解析 parsePipeTable 是纯函数（node 可单测）；toDOM 仅在浏览器调用。
// widget 不显示硬编码用户文案（避免 i18n/中文字面量门禁）：类型标签用文档自身的
// fence info（如 "mermaid"）或符号。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import { WidgetType } from '@codemirror/view'

// ---------------------------------------------------------------------------
// 管道表格解析（纯函数）
// ---------------------------------------------------------------------------

export interface ParsedTable {
  headers: string[]
  rows: string[][]
}

/**
 * 解析管道表格文本为结构化数据。
 * 规则：首行=表头，次行须为分隔行（--- / :---: 等，否则返回 null），其余=数据行。
 * 单元格按未转义的 | 切分并 trim；M1 不处理单元格内转义管道 \|（风险清单登记）。
 */
export function parsePipeTable(text: string): ParsedTable | null {
  const lines = text.split('\n').filter((l) => l.trim() !== '')
  if (lines.length < 2) return null
  const splitCells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim())
  const headers = splitCells(lines[0])
  const delim = splitCells(lines[1])
  // 分隔行校验：每格须匹配 ^:?-+:?$
  const isDelim = delim.length > 0 && delim.every((c) => /^:?-{1,}:?$/.test(c))
  if (!isDelim) return null
  const rows = lines.slice(2).map(splitCells)
  return { headers, rows }
}

// ---------------------------------------------------------------------------
// 表格 widget（只读 HTML 表格）
// ---------------------------------------------------------------------------

export class TablePreviewWidget extends WidgetType {
  constructor(private readonly table: ParsedTable) {
    super()
  }

  eq(other: TablePreviewWidget): boolean {
    return (
      other.table.headers.join('\u0001') === this.table.headers.join('\u0001') &&
      JSON.stringify(other.table.rows) === JSON.stringify(this.table.rows)
    )
  }

  toDOM(): HTMLElement {
    const table = document.createElement('table')
    table.className = 'cm-live-table'
    const thead = document.createElement('thead')
    const htr = document.createElement('tr')
    for (const h of this.table.headers) {
      const th = document.createElement('th')
      th.textContent = h
      htr.appendChild(th)
    }
    thead.appendChild(htr)
    table.appendChild(thead)
    const tbody = document.createElement('tbody')
    for (const row of this.table.rows) {
      const tr = document.createElement('tr')
      for (const cell of row) {
        const td = document.createElement('td')
        td.textContent = cell
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.appendChild(tbody)
    return table
  }

  /** widget 不夺焦点（编辑经 source 模式 / 光标 reveal） */
  ignoreEvent(): boolean {
    return true
  }
}

// ---------------------------------------------------------------------------
// 源码占位 widget（数学 / Mermaid，M1 诚实降级）
// ---------------------------------------------------------------------------

/**
 * 源码占位框：等宽显示被替换块的源码 + 左上类型标签。
 * M4（mermaid）/ M7（katex）落地后，真实渲染 widget 将替换此占位。
 */
export class SourcePlaceholderWidget extends WidgetType {
  constructor(
    private readonly source: string,
    private readonly kindLabel: string,
    private readonly kindClass: string,
  ) {
    super()
  }

  eq(other: SourcePlaceholderWidget): boolean {
    return other.source === this.source && other.kindLabel === this.kindLabel && other.kindClass === this.kindClass
  }

  toDOM(): HTMLElement {
    const box = document.createElement('div')
    box.className = `cm-live-placeholder ${this.kindClass}`
    const tag = document.createElement('span')
    tag.className = 'cm-live-placeholder-tag'
    tag.textContent = this.kindLabel
    box.appendChild(tag)
    const pre = document.createElement('pre')
    pre.className = 'cm-live-placeholder-source'
    pre.textContent = this.source
    box.appendChild(pre)
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}