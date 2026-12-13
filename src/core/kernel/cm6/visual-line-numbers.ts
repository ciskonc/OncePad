// ============================================================================
// core/kernel/cm6/visual-line-numbers.ts —— 视觉行号 gutter（设计书 §24.4 前置 3 / §16 M1）
//
// v1 的"视觉行号" = 软换行展开后**每个显示行**一个递增编号。CM6 原生 lineNumbers()
// 按**逻辑行**计数（一行软换行折成 3 个显示行只标 1 个号）→ 需自定义 gutter。
//
// 实现（任务③提示的 CM6 能力）：
//   - 每个逻辑行测 view.lineBlockAt(line.from).height（含软换行折行的总高）；
//   - 折行数 visualCount = max(1, round(height / lineHeight))；
//   - 视觉编号 = 之前所有逻辑行 visualCount 累加（文档第 1 显示行 = 1）；
//   - 自定义 GutterMarker.toDOM 在一个 gutter 元素内渲染 visualCount 个编号 div
//     （每个高度 = lineHeight，与 .cm-line 的显示行对齐）。
//
// ★ 诚实边界：CM6 对视口外未渲染行的 lineBlockAt().height 是估算值（高度映射缓存），
//   滚动到该区域后 CM6 实测真实行高会触发重绘修正编号 —— 短暂跳动后准确（便签场景可接受；
//   大文档的 markers 全量测量成本留 M2+ 优化）。logical 模式保持 CM6 原生 lineNumbers()。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import { RangeSetBuilder, RangeSet, type Extension } from '@codemirror/state'
import { gutter, GutterMarker, type EditorView } from '@codemirror/view'

// ---------------------------------------------------------------------------
// 纯计算（node 可单测）
// ---------------------------------------------------------------------------

/** 每逻辑行的折行数：max(1, round(height / lineHeight)) */
export function computeVisualCounts(heights: readonly number[], lineHeight: number): number[] {
  return heights.map((h) => Math.max(1, Math.round(h / lineHeight)))
}

/**
 * 视觉起始编号：文档第 1 显示行 = 1，逐逻辑行累加 visualCount。
 * 返回数组下标 = 逻辑行（0-based），值 = 该行第一个显示行的编号（1-based）。
 */
export function computeVisualNumbers(counts: readonly number[]): number[] {
  const nums: number[] = []
  let acc = 1
  for (const c of counts) {
    nums.push(acc)
    acc += c
  }
  return nums
}

// ---------------------------------------------------------------------------
// 行高测量（浏览器）
// ---------------------------------------------------------------------------

/**
 * 单显示行行高（像素）。优先取 .cm-line 的 computed line-height（App.css 的
 * --editor-line-height 经 CSS 解析为像素）；兜底用元素实测高 / 常量。
 */
function getLineHeightPx(view: EditorView): number {
  const line = view.contentDOM.querySelector<HTMLElement>('.cm-line')
  if (line) {
    const lh = parseFloat(getComputedStyle(line).lineHeight)
    if (Number.isFinite(lh) && lh > 0) return lh
    const rect = line.getBoundingClientRect().height
    if (rect > 0) return rect
  }
  return 20
}

// ---------------------------------------------------------------------------
// GutterMarker：一个逻辑行 → 多个显示行编号
// ---------------------------------------------------------------------------

class VisualLineMarker extends GutterMarker {
  constructor(
    private readonly visualCount: number,
    private readonly startNumber: number,
    private readonly lineHeightPx: number,
  ) {
    super()
  }

  eq(other: VisualLineMarker): boolean {
    return (
      other.visualCount === this.visualCount &&
      other.startNumber === this.startNumber &&
      other.lineHeightPx === this.lineHeightPx
    )
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-visual-linenumbers'
    for (let i = 0; i < this.visualCount; i++) {
      const num = document.createElement('div')
      num.className = 'cm-visual-linenum'
      num.textContent = String(this.startNumber + i)
      // 与 .cm-line 显示行对齐：每个编号占一个行高
      num.style.height = `${this.lineHeightPx}px`
      num.style.lineHeight = `${this.lineHeightPx}px`
      wrap.appendChild(num)
    }
    return wrap
  }
}

/** 构建视觉行号 markers（每个逻辑行一个 marker，含折行数 + 起始编号） */
function buildVisualMarkers(view: EditorView): RangeSet<GutterMarker> {
  const doc = view.state.doc
  const total = doc.lines
  if (total === 0) return RangeSet.empty
  const lineHeight = getLineHeightPx(view)
  const heights: number[] = []
  for (let i = 1; i <= total; i++) {
    const line = doc.line(i)
    heights.push(view.lineBlockAt(line.from).height)
  }
  const counts = computeVisualCounts(heights, lineHeight)
  const starts = computeVisualNumbers(counts)
  const builder = new RangeSetBuilder<GutterMarker>()
  for (let i = 1; i <= total; i++) {
    const line = doc.line(i)
    builder.add(line.from, line.from, new VisualLineMarker(counts[i - 1], starts[i - 1], lineHeight))
  }
  return builder.finish()
}

/**
 * 视觉行号 gutter 扩展。替代 CM6 原生 lineNumbers()（后者按逻辑行计数）。
 * class 复用 cm-lineNumbers 以继承 App.css 的行号栏基础样式，另加 cm-visual-line-numbers
 * 调整多行编号布局（App.css）。
 */
export function visualLineNumbersGutter(): Extension {
  return gutter({
    class: 'cm-lineNumbers cm-visual-line-numbers',
    markers: (view) => buildVisualMarkers(view),
  })
}