// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.focus-line.test.ts —— ★ L2 D2（P1）回归：
//   程序性光标定位（kernel.focusLine）落入原子块不得触发 U5 reveal
//
// 缺陷背景（20261220 L2 复跑 D2，P1）：
//   含 mermaid fence 的文档在 preview 模式（全部块渲染为 widget）下点 `.mode-toggle-btn`
//   切 code 模式，App.toggleEditorMode 经 editor.scrollToLine → kernel.focusLine 恢复阅读
//   位置。当目标行恰落在首个 mermaid 块内时，atomicBlockField 的 U5 cursor reveal 把该块
//   从渲染 widget 换成源码显示 —— 首块 `.cm-live-rendered-mermaid` 容器因此「消失」，
//   5s 不恢复（光标停在块内，reveal 持续）。
//
// 修复契约（kernel.focusLine 避让原子块）：
//   focusLine 是模式切换 / 大纲跳转的**程序性导航**，不代表用户要编辑某个原子块。目标
//   位置落在原子块内时，光标必须避让到块外，使块保持渲染（有 replace 装饰、不进
//   revealed）。用户主动点进块内走 CM6 原生 selection（setSelection/点击），不经 focusLine，
//   U5 的 reveal 编辑语义（atomic-blocks.cursor.test.ts 锁定）不受影响。
//
// 独立 oracle：读 CM6 真实 EditorState 的 atomicBlockField（revealed / deco / ranges），
// 不读组件返回值。红线①：装饰只读文档，断言 doc 源码不变。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DecorationSet } from '@codemirror/view'
import type { RangeSet } from '@codemirror/state'
import {
  atomicBlockField,
  findAtomicBlocks,
  type AtomicBlock,
} from './atomic-blocks'
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
  type EditorHandle,
} from '../../../../components/CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------------------------------------------------------------------------
// 辅助（与 atomic-blocks.cursor.test.ts 同款 oracle）
// ---------------------------------------------------------------------------

function replaceDecoCount(deco: DecorationSet, from: number, to: number): number {
  let n = 0
  deco.between(from, to, () => {
    n++
  })
  return n
}

function atomicRangeCount(ranges: RangeSet<any>, from: number, to: number): number {
  let n = 0
  ranges.between(from, to, () => {
    n++
  })
  return n
}

/** revealed 判定（按 from/to 匹配：field 内的块与外部重算的块非同一引用） */
function isRevealed(f: { revealed: readonly AtomicBlock[] }, b: AtomicBlock): boolean {
  return f.revealed.some((x) => x.from === b.from && x.to === b.to)
}

// ---------------------------------------------------------------------------
// 真实组件夹具（jsdom + React act + 受控同步）
// ---------------------------------------------------------------------------

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string

function render(): void {
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'note-atomic-focusline',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
  }
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

const state = () => ref.current!.getState()
const field = () => state().field(atomicBlockField)

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ref = createRef<EditorHandle>()
  text = ''
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

// ---------------------------------------------------------------------------
// D2 回归：focusLine 程序性定位避让原子块
// ---------------------------------------------------------------------------

describe('★ D2 回归 · focusLine 程序性定位避让原子块（模式切换 mermaid 不丢首块）', () => {
  // 3 个 mermaid fence（flowchart/sequence/gantt，块间空行分隔），对齐 L2 D2 复现文档
  const MERMAID_DOC = [
    '# 兼容矩阵',
    '',
    '```mermaid',
    'flowchart TD',
    '    A[开始] --> B[结束]',
    '```',
    '',
    '```mermaid',
    'sequenceDiagram',
    '    Alice->>Bob: Hi',
    '```',
    '',
    '```mermaid',
    'gantt',
    '    title 甘特',
    '```',
    '',
    '尾段',
  ].join('\n')

  it('前置：文档识别出 3 个 diagram 块，create 基线全部替换（不 reveal）', () => {
    text = MERMAID_DOC
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'diagram')
    expect(blocks).toHaveLength(3)
    const f = field()
    expect(f.revealed).toHaveLength(0)
    for (const b of blocks) {
      expect(replaceDecoCount(f.deco, b.from, b.to)).toBe(1)
    }
  })

  it('★ focusLine 目标落在首个 mermaid 块内：光标避让块外，块保持 widget（不 reveal）', () => {
    text = MERMAID_DOC
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'diagram')
    const first = blocks[0]
    // 目标行 = 首块内部某行（对齐 toggleEditorMode 把光标定位进首块的场景）
    const innerLine = state().doc.lineAt(first.from + 3).number - 1 // 0-based
    act(() => {
      ref.current!.focusLine(innerLine, { viewportFrac: 1 / 3 })
    })
    const f = field()
    // 修复核心：首块不得被 reveal（保持渲染 widget）
    expect(isRevealed(f, first)).toBe(false)
    expect(replaceDecoCount(f.deco, first.from, first.to)).toBe(1)
    expect(atomicRangeCount(f.ranges, first.from, first.to)).toBe(1)
    // 其余两块同样保持 widget
    for (const b of blocks.slice(1)) {
      expect(isRevealed(f, b)).toBe(false)
      expect(replaceDecoCount(f.deco, b.from, b.to)).toBe(1)
    }
    // 红线①：装饰只读文档
    expect(state().doc.toString()).toBe(MERMAID_DOC)
  })

  it('focusLine 目标落在中间 mermaid 块内：该块避让，其余块不受影响', () => {
    text = MERMAID_DOC
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'diagram')
    const middle = blocks[1]
    const innerLine = state().doc.lineAt(middle.from + 2).number - 1
    act(() => {
      ref.current!.focusLine(innerLine, { viewportFrac: 1 / 3 })
    })
    const f = field()
    for (const b of blocks) {
      expect(isRevealed(f, b)).toBe(false)
      expect(replaceDecoCount(f.deco, b.from, b.to)).toBe(1)
    }
  })

  it('focusLine 目标不在任何块内（普通文本行）：正常定位，行为不变', () => {
    text = MERMAID_DOC
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'diagram')
    // 尾段行（所有块之外）
    const tailLine = state().doc.lineAt(state().doc.length - 1).number - 1
    act(() => {
      ref.current!.focusLine(tailLine, { viewportFrac: 1 / 3 })
    })
    const f = field()
    // 光标应落在目标行行首（未避让，行为与修复前一致）
    expect(state().selection.main.anchor).toBe(state().doc.line(tailLine + 1).from)
    // 所有块保持 widget
    for (const b of blocks) {
      expect(isRevealed(f, b)).toBe(false)
      expect(replaceDecoCount(f.deco, b.from, b.to)).toBe(1)
    }
  })

  it('★ U5 编辑语义不受影响：用户主动 setSelection 进块内仍 reveal（对照）', () => {
    text = MERMAID_DOC
    render()
    const first = findAtomicBlocks(state()).find((b) => b.kind === 'diagram')!
    // 用户主动把光标放进首块（点击/键盘路径）→ U5 reveal 显示源码（编辑语义保留）
    act(() => {
      ref.current!.setSelection(first.from + 3)
    })
    const f = field()
    expect(isRevealed(f, first)).toBe(true)
    expect(replaceDecoCount(f.deco, first.from, first.to)).toBe(0)
    // 光标移出块 → 恢复 widget
    act(() => {
      ref.current!.setSelection(0)
    })
    const f2 = field()
    expect(isRevealed(f2, first)).toBe(false)
    expect(replaceDecoCount(f2.deco, first.from, first.to)).toBe(1)
  })
})