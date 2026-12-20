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
// ★ M2-b（设计书 §7.1）：数学 / Mermaid 块的显示随懒加载能力状态三态化 ——
//   - LoadingPlaceholderWidget：loading → 一行灰字 + 加载态（不显示源码）；
//   - SourcePlaceholderWidget（扩展 failureNote）：failed → 源码 + 简短原因行；
//   - RenderedBlockWidget：ready 且已注册渲染器 → 渲染器产出的真实内容；
//   - 中性源码占位（unavailable / idle / planned / ready 无渲染器）仍用本文件的
//     SourcePlaceholderWidget（M1 视觉一致）。文案经选项注入，core 不含文案字符串。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import { WidgetType } from '@codemirror/view'
import type { BlockRenderer, BlockRenderContext } from './options'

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
    /**
     * ★ M2-b：failed 降级的原因行文本（labels.failed 前缀 + 状态机 reason 的
     * 组合串，由 atomic-blocks 组装传入）。widget 只以字面文本写入（textContent）。
     * 未提供（中性占位 / 表格兜底）则不显示原因行。
     */
    private readonly failureNote?: string,
  ) {
    super()
  }

  eq(other: SourcePlaceholderWidget): boolean {
    return (
      other.source === this.source &&
      other.kindLabel === this.kindLabel &&
      other.kindClass === this.kindClass &&
      other.failureNote === this.failureNote
    )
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
    // ★ M2-b：failed 降级原因行（§7.1「源码 + 简短原因」；reason 只以字面文本写入）
    if (this.failureNote) {
      const note = document.createElement('div')
      note.className = 'cm-live-placeholder-failure'
      // ★ Batch 4 路 F2（M2 遗留 §四.3）：failed 降级原因行是需要播报的状态 ——
      //   role="status"（隐含 aria-live="polite" + aria-atomic="true"）。中性占位
      //   （无 failureNote）不是状态通知，不带 role。均为非渲染属性，不改视觉。
      note.setAttribute('role', 'status')
      note.textContent = this.failureNote
      box.appendChild(note)
    }
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}

// ---------------------------------------------------------------------------
// ★ M2-b：loading 占位 widget（§7.1「一行灰字 + 加载态」）
// ---------------------------------------------------------------------------

/**
 * 加载态占位：一行灰字（文案由 UI 层 i18n 经选项注入）+ CSS 加载动画（spinner
 * 类名；动画与配色在 App.css 手写区，色值只用既有 CSS 变量）。**不显示整块源码**。
 */
export class LoadingPlaceholderWidget extends WidgetType {
  constructor(private readonly label: string) {
    super()
  }

  eq(other: LoadingPlaceholderWidget): boolean {
    return other.label === this.label
  }

  toDOM(): HTMLElement {
    const box = document.createElement('div')
    box.className = 'cm-live-loading'
    // ★ Batch 4 路 F2（M2 遗留 §四.3）：loading 是进行中的临时状态 —— 作为礼貌
    //   播报的状态区（role="status"；显式 aria-live="polite" 与方案口径一致）。
    //   均为非渲染属性，不改视觉。
    box.setAttribute('role', 'status')
    box.setAttribute('aria-live', 'polite')
    const spinner = document.createElement('span')
    spinner.className = 'cm-live-loading-spinner'
    box.appendChild(spinner)
    const text = document.createElement('span')
    text.className = 'cm-live-loading-text'
    text.textContent = this.label
    box.appendChild(text)
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}

// ---------------------------------------------------------------------------
// ★ M2-b：真实渲染块 widget（渲染器注册位；M4/M7 注入真实渲染器后启用）
// ---------------------------------------------------------------------------

/**
 * 渲染器产出包装：能力 ready 且对应 kind 已注册渲染器时，块显示渲染器的真实内容。
 * 渲染器由 UI/内核注册（受信任代码，非用户文档），其产物安全边界由渲染器实现负责
 * （M4 mermaid SVG 需过 DOMPurify，设计书 §8.1）；本 widget 只负责包装与复用判定。
 * 外层 box（.cm-live-rendered）统一承载块级样式，渲染器元素作为其后代。
 */
export class RenderedBlockWidget extends WidgetType {
  constructor(
    private readonly render: BlockRenderer,
    private readonly ctx: BlockRenderContext,
  ) {
    super()
  }

  eq(other: RenderedBlockWidget): boolean {
    return (
      other.render === this.render &&
      other.ctx.source === this.ctx.source &&
      other.ctx.kind === this.ctx.kind &&
      other.ctx.info === this.ctx.info &&
      // ★ M4-c：主题参与复用判定 —— 主题切换后 widget 必须重建（渲染器收到新
      //   ctx.theme 才能按新主题渲染 / 取消旧主题任务）。缺 undefined 与显式值
      //   视为不同（与其余字段的全等口径一致）。
      other.ctx.theme === this.ctx.theme
    )
  }

  toDOM(): HTMLElement {
    const box = document.createElement('div')
    box.className = 'cm-live-rendered'
    // ★ Batch 4 路 F2（M2 遗留 §四.3）：ready 态是稳定内容而非瞬时状态，且渲染器
    //   产物（如 Mermaid SVG）自身负责语义 —— 包装层不加 role="status"（避免
    //   widget 重建时整块重复播报）。口径由 widgets.a11y.test.ts 锁定。
    box.appendChild(this.render(this.ctx))
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}
