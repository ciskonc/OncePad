// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.regression.test.ts —— ★ 回归审查 P3：
//   原子块三类场景的测试补齐（只加测试，不改实现）
//
// 覆盖 atomic-blocks.cursor.test.ts 未触及的三条路径：
//   (a) 光标在块内、块显示源码时，做一次可撤销的编辑，再用 undo 命令撤销 ——
//       断言撤销后该块「显示源码」的状态仍然正确（docChanged 完整重算 + undo 后
//       光标/装饰回到正确状态）；
//   (b) 选区横跨两个原子块：两块都显示源码、都不在 atomicRanges 内
//       （computeRevealedBlocks 对 anchor/head 分别判定，任一触碰即 reveal）；
//   (c) 多光标：只有主选区所在的块显示源码 —— computeRevealedBlocks 只读
//       selection.main，次选区触碰的块不 reveal。此现状作为**已知限制**用用例
//       固定下来（用例名注明）；实现未改。
//
// 夹具：真实 CodeMirrorEditor + React act + 受控同步（参照 atomic-blocks.cursor.test.ts）。
// 独立 oracle：读 CM6 真实 EditorState 的 atomicBlockField（deco / ranges / revealed），
// 不读组件返回值。红线①：装饰只读文档，断言 doc 源码。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorSelection, type RangeSet } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { undo } from '@codemirror/commands'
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
    documentId: 'note-atomic-regression',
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

function setCursor(pos: number): void {
  act(() => {
    ref.current!.setSelection(pos)
  })
}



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
// (a) 块内可撤销编辑 + undo：撤销后「显示源码」状态仍正确
// ---------------------------------------------------------------------------

describe('回归审查 P3 · (a) 块内可撤销编辑后 undo（显示源码状态）', () => {
  const DOC = 'text\n| A | B |\n| --- | --- |\n| 1 | 2 |'

  it('光标在块内（显示源码）→ 插入可撤销编辑 → undo 命令撤销 → 块仍显示源码', () => {
    text = DOC
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    // 光标入块 → U5：块 revealed（显示源码、不进 atomicRanges）
    setCursor(table.from + 3)
    const f0 = field()
    expect(isRevealed(f0, table)).toBe(true)
    expect(replaceDecoCount(f0.deco, table.from, table.to)).toBe(0)

    // 可撤销编辑：在块内插入一个字符（history 扩展在场，进入 undo 栈）
    act(() => {
      ref.current!.replaceRange(table.from + 3, table.from + 3, 'X')
    })
    // 编辑后文档含 X，块仍被识别（docChanged 完整重算）
    expect(state().doc.toString()).toContain('X')
    const blocksAfterEdit = findAtomicBlocks(state())
    expect(blocksAfterEdit).toHaveLength(1)

    // undo 命令撤销（@codemirror/commands 的 undo StateCommand）
    let undoRan = false
    act(() => {
      undoRan = undo({
        state: state(),
        dispatch: (tr) => {
          ref.current!.dispatch(tr)
        },
      })
    })
    expect(undoRan).toBe(true)

    // 撤销后：文档恢复原样（红线①：装饰不改源码，undo 也不改）
    expect(state().doc.toString()).toBe(DOC)
    // 撤销后块的「显示源码」状态仍正确：光标（undo 恢复的选区）仍在块内 → revealed
    const tableAfter = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    const f1 = field()
    expect(isRevealed(f1, tableAfter)).toBe(true)
    expect(replaceDecoCount(f1.deco, tableAfter.from, tableAfter.to)).toBe(0)
    expect(atomicRangeCount(f1.ranges, tableAfter.from, tableAfter.to)).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// (b) 选区横跨两个原子块：两块都显示源码
// ---------------------------------------------------------------------------

describe('回归审查 P3 · (b) 选区横跨两个原子块', () => {
  const DOC2 = [
    '| A | B |', // 块 1：行 0-2（17 字符 + 换行）
    '| --- | --- |',
    '| 1 | 2 |',
    '', // 分隔文本行
    'mid',
    '',
    '| C | D |', // 块 2
    '| --- | --- |',
    '| 3 | 4 |',
  ].join('\n')

  it('anchor 在块 1、head 在块 2：两块都显示源码、都不在 atomicRanges 内', () => {
    text = DOC2
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'table')
    expect(blocks).toHaveLength(2)
    const [b1, b2] = blocks

    // 选区横跨两块：anchor 在块 1 内，head 在块 2 内
    act(() => {
      ref.current!.setSelection(b1.from + 2, b2.from + 2)
    })
    const f = field()
    // 两块都 revealed（computeRevealedBlocks：anchor/head 任一触碰即 reveal）
    expect(isRevealed(f, b1)).toBe(true)
    expect(isRevealed(f, b2)).toBe(true)
    // 两块都无 replace 装饰、都不进 atomicRanges
    expect(replaceDecoCount(f.deco, b1.from, b1.to)).toBe(0)
    expect(replaceDecoCount(f.deco, b2.from, b2.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, b1.from, b1.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, b2.from, b2.to)).toBe(0)
    // 红线①：装饰只读文档
    expect(state().doc.toString()).toBe(DOC2)
  })
})

// ---------------------------------------------------------------------------
// (c) 多光标：只有主选区块显示源码（已知限制，用例固定现状）
// ---------------------------------------------------------------------------

describe('回归审查 P3 · (c) 多光标（已知限制）', () => {
  const DOC3 = [
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    'mid',
    '',
    '| C | D |',
    '| --- | --- |',
    '| 3 | 4 |',
  ].join('\n')

  it('已知限制：CM6 默认折叠多光标（allowMultipleSelections 未开启），最终只有主选区块显示源码', () => {
    text = DOC3
    render()
    const blocks = findAtomicBlocks(state()).filter((b) => b.kind === 'table')
    expect(blocks).toHaveLength(2)
    const [b1, b2] = blocks

    // 尝试双光标：主选区在块 1，次选区在块 2
    act(() => {
      ref.current!.dispatch({
        selection: EditorSelection.create([
          EditorSelection.cursor(b1.from + 2),
          EditorSelection.cursor(b2.from + 2),
        ]),
      })
    })
    const sel = state().selection
    // ★ 已知限制（实测）：buildBaseExtensions 未注入 EditorState.allowMultipleSelections，
    //   CM6 默认把多光标折叠为主选区单光标（@codemirror/state 事务应用：tr.newSelection.asSingle()）。
    //   多光标在 OncePad 当前配置下无法真正存在；「只有主选区块显示源码」由此达成。
    expect(sel.ranges).toHaveLength(1)
    expect(sel.main.anchor).toBe(b1.from + 2) // 折叠后保留主选区（块 1 内）

    const f = field()
    // 主选区块显示源码
    expect(isRevealed(f, b1)).toBe(true)
    expect(replaceDecoCount(f.deco, b1.from, b1.to)).toBe(0)
    // 次选区块（原块 2）不显示源码（仍 widget + atomicRanges）
    expect(isRevealed(f, b2)).toBe(false)
    expect(replaceDecoCount(f.deco, b2.from, b2.to)).toBe(1)
    expect(atomicRangeCount(f.ranges, b2.from, b2.to)).toBe(1)
  })
})

