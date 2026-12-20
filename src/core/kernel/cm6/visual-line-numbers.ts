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
// ★ 诚实边界：折行高度只对视口内行实测；视口外行用缓存的上次实测高度（无缓存按
//   单显示行估算）。滚动到该区域后该行进入视口被实测修正编号 —— 短暂跳动后准确
//   （便签场景可接受）。★ U8（Batch 5 路 U8）：此前对全文档每逻辑行调
//   view.lineBlockAt 测量（大文档每次 gutter 重建 O(lines)），现视口化 + 高度缓存，
//   把每重建的 lineBlockAt 测量量从 O(全文档行) 降为 O(视口行)。logical 模式保持
//   CM6 原生 lineNumbers()。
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

/**
 * 构建视觉行号 markers（每个逻辑行一个 marker，含折行数 + 起始编号）。
 *
 * ★ U8 性能：折行高度只对视口内行实测（view.lineBlockAt），视口外行用 heightCache
 * 中上次实测的高度（无缓存则按单显示行 lineHeight 估算，折行数 = 1）—— 避免每次
 * gutter 重建对全文档每行调 lineBlockAt（大文档 O(lines) 测量）。编号仍按全文档
 * 累加（computeVisualNumbers 语义不变），视口外估算高度在滚动到该区域、进入视口后
 * 由实测修正（诚实边界，见文件头注释）。
 *
 * @param heightCache lineFrom -> 上次实测折行高度；视口内行实测后刷新，视口外行命中
 *   即复用。条目数上界 = 曾进入视口的行数（便签场景有限）；文档编辑后旧 lineFrom
 *   自然失配（miss → 估算），对应行重新进入视口时刷新。
 */
function buildVisualMarkers(view: EditorView, heightCache: Map<number, number>): RangeSet<GutterMarker> {
  const doc = view.state.doc
  const total = doc.lines
  if (total === 0) return RangeSet.empty
  const lineHeight = getLineHeightPx(view)
  const visible = view.visibleRanges
  const heights: number[] = []
  for (let i = 1; i <= total; i++) {
    const line = doc.line(i)
    let inViewport = false
    for (const r of visible) {
      if (line.from >= r.from && line.from <= r.to) {
        inViewport = true
        break
      }
    }
    if (inViewport) {
      const h = view.lineBlockAt(line.from).height
      heightCache.set(line.from, h)
      heights.push(h)
    } else {
      // 视口外：优先复用缓存的实测高度；无缓存按单显示行估算
      heights.push(heightCache.get(line.from) ?? lineHeight)
    }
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
 *
 * ★ U8：heightCache 闭包持有（每个 gutter 实例一份），跨重建复用视口内实测高度。
 */
export function visualLineNumbersGutter(): Extension {
  const heightCache = new Map<number, number>()
  return gutter({
    class: 'cm-lineNumbers cm-visual-line-numbers',
    markers: (view) => buildVisualMarkers(view, heightCache),
  })
}