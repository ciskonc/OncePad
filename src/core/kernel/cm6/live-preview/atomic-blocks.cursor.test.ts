// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/live-preview/atomic-blocks.cursor.test.ts —— U5：原子块在光标处
//   不得整体替换为 widget（光标感知 + 扫描/装饰分离）
//
// ★ M1-close 新增（纪律①）。锁定 U5 的三条契约：
//   (1) 光标（selection.main 的 anchor/head）落在某原子块范围内、或紧邻其边界
//       （块首 from / 块尾 to）时，该块**显示源码**（无 replace 装饰）且**不进
//       atomicRanges**（否则光标无法进入）；光标离开后恢复为 widget。
//   (2) source 模式行为不变。
//   (3) 性能（§4.4）：移动光标**不得触发全文档扫描** —— 「扫描得块列表」只在
//       docChanged / mode 变化时做；「按光标构建装饰与 atomicRanges」在选区变化时
//       轻量重建（复用已扫描的 blocks）。
//
// 夹具：真实 CodeMirrorEditor + React act + 受控同步（参照
// CodeMirrorEditor.identity-upgrade.test.ts）。jsdom 里编程式 dispatch 不会把光标
// 带到插入内容之后，故编辑后显式 setSelection。
//
// 独立 oracle：读 CM6 真实 EditorState 的 atomicBlockField（deco / ranges /
// revealed / blocks 引用），不读组件返回值。红线①：装饰只读文档，断言 doc 源码不变。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState, type RangeSet } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './options'
import {
  atomicBlockField,
  computeRevealedBlocks,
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
// 辅助：统计某范围上的装饰 / atomicRange 数量（atomicBlockField.deco 只含 replace）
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

/** revealed 判定（按 from/to 匹配：field 内的块与外部 findAtomicBlocks 重算的块非同一引用） */
function isRevealed(f: { revealed: readonly AtomicBlock[] }, b: AtomicBlock): boolean {
  return f.revealed.some((x) => x.from === b.from && x.to === b.to)
}

/** 构造一个最小 AtomicBlock（纯函数决策表用） */
function blk(from: number, to: number, kind: AtomicBlock['kind'] = 'table'): AtomicBlock {
  return { from, to, kind, source: 'x' }
}

/** headless live 模式 EditorState（含 atomicBlockField；参照 atomic-blocks.test.ts） */
function liveState(doc: string): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      markdown({ base: markdownLanguage, extensions: [GFM] }),
      livePreviewOptionsFacet.of({ mode: 'live', cursorReveal: true }),
      livePreviewOptionsField,
      atomicBlockField,
    ],
  })
}

// ---------------------------------------------------------------------------
// (1) 纯函数：光标位置 → 哪些块显示源码（决策表）
// ---------------------------------------------------------------------------

describe('U5 · computeRevealedBlocks 决策（纯函数）', () => {
  it('光标在块内 → 该块 revealed', () => {
    const blocks = [blk(0, 10)]
    expect(computeRevealedBlocks(blocks, 5, 5)).toEqual([blocks[0]])
  })

  it('紧邻块首（pos === from）→ revealed', () => {
    const blocks = [blk(3, 10)]
    expect(computeRevealedBlocks(blocks, 3, 3)).toEqual([blocks[0]])
  })

  it('紧邻块尾（pos === to）→ revealed', () => {
    const blocks = [blk(3, 10)]
    expect(computeRevealedBlocks(blocks, 10, 10)).toEqual([blocks[0]])
  })

  it('光标在块前（pos < from）或块后（pos > to）→ 不 revealed', () => {
    const blocks = [blk(3, 10)]
    expect(computeRevealedBlocks(blocks, 2, 2)).toHaveLength(0)
    expect(computeRevealedBlocks(blocks, 11, 11)).toHaveLength(0)
  })

  it('多块：仅 reveal 光标触碰的块', () => {
    const a = blk(0, 5)
    const b = blk(8, 12)
    const revealed = computeRevealedBlocks([a, b], 9, 9)
    expect(revealed).toEqual([b])
  })

  it('选区 anchor / head 任一触碰即 reveal（兼容反向选区）', () => {
    const a = blk(0, 5)
    // anchor 在块内、head 在块外 → 仍 reveal
    expect(computeRevealedBlocks([a], 2, 20)).toEqual([a])
    // head 在块内、anchor 在块外 → 仍 reveal
    expect(computeRevealedBlocks([a], 20, 3)).toEqual([a])
  })

  it('空块列表 → 空 revealed', () => {
    expect(computeRevealedBlocks([], 0, 0)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// (2) headless：扫描 / 装饰分离 —— 选区变化不重新扫描
// ---------------------------------------------------------------------------

describe('U5 · 扫描与装饰分离（§4.4 性能）', () => {
  const TABLE = '| A | B |\n| --- | --- |\n| 1 | 2 |'

  it('create 为初始基线：全部块替换（revealed 为空）', () => {
    const s = liveState(TABLE)
    const f = s.field(atomicBlockField)
    expect(f.blocks).toHaveLength(1)
    expect(f.revealed).toHaveLength(0)
    expect(atomicRangeCount(f.ranges, 0, s.doc.length)).toBe(1)
  })

  it('★ 仅选区变化：blocks 引用不变（未重新扫描），revealed 随光标更新', () => {
    const s0 = liveState(TABLE)
    const f0 = s0.field(atomicBlockField)
    // 光标移入块内 → selectionSet → 轻量重建
    const s1 = s0.update({ selection: { anchor: 3 } }).state
    const f1 = s1.field(atomicBlockField)
    // 同一引用 = findAtomicBlocks 未被重新调用（扫描只发生在 docChanged/mode 变化）
    expect(f1.blocks).toBe(f0.blocks)
    expect(f1.revealed).toHaveLength(1)
    expect(atomicRangeCount(f1.ranges, 0, s1.doc.length)).toBe(0)
  })

  it('光标在同一块内移动（revealed 集合不变）→ field 整体复用', () => {
    const s0 = liveState(TABLE).update({ selection: { anchor: 3 } }).state
    const f0 = s0.field(atomicBlockField)
    const s1 = s0.update({ selection: { anchor: 6 } }).state
    const f1 = s1.field(atomicBlockField)
    expect(f1).toBe(f0) // revealed 未变 → 短路复用（零重建）
  })

  it('docChanged：blocks 重新扫描（新引用）', () => {
    const s0 = liveState('text')
    const f0 = s0.field(atomicBlockField)
    const s1 = s0.update({ changes: { from: 4, insert: '\n' + TABLE } }).state
    const f1 = s1.field(atomicBlockField)
    expect(f1.blocks).not.toBe(f0.blocks)
    expect(f1.blocks).toHaveLength(1)
  })

  it('source 模式：选区变化也不产生装饰 / 原子范围', () => {
    const s0 = EditorState.create({
      doc: TABLE,
      extensions: [
        markdown({ base: markdownLanguage, extensions: [GFM] }),
        livePreviewOptionsFacet.of({ mode: 'source', cursorReveal: true }),
        livePreviewOptionsField,
        atomicBlockField,
      ],
    })
    const s1 = s0.update({ selection: { anchor: 3 } }).state
    const f = s1.field(atomicBlockField)
    expect(f.mode).toBe('source')
    expect(f.blocks).toHaveLength(0)
    expect(f.revealed).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// (3) 真实组件（jsdom + React act + 受控同步）：光标位置 → 显示策略端到端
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
    documentId: 'note-u5',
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

describe('U5 · 真实组件：光标处显示源码，离开恢复（jsdom 端到端）', () => {
  // text 行（5 字符）+ 表格；块 from=5，to=doc.length
  const DOC = 'text\n| A | B |\n| --- | --- |\n| 1 | 2 |'

  it('光标在块内：无 replace 装饰、不在 atomicRanges、源码在文档中', () => {
    text = DOC
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    setCursor(table.from + 3)
    const f = field()
    expect(isRevealed(f, table)).toBe(true)
    expect(replaceDecoCount(f.deco, table.from, table.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, table.from, table.to)).toBe(0)
    // 红线①：装饰不改文档，源码完整
    expect(state().doc.toString()).toBe(DOC)
  })

  it('紧邻块首（pos === from）：显示源码', () => {
    text = DOC
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    setCursor(table.from)
    const f = field()
    expect(isRevealed(f, table)).toBe(true)
    expect(replaceDecoCount(f.deco, table.from, table.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, table.from, table.to)).toBe(0)
  })

  it('紧邻块尾（pos === to）：显示源码', () => {
    text = DOC
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    setCursor(table.to)
    const f = field()
    expect(isRevealed(f, table)).toBe(true)
    expect(replaceDecoCount(f.deco, table.from, table.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, table.from, table.to)).toBe(0)
  })

  it('光标离开块：恢复为 widget（有 replace 装饰、进 atomicRanges）', () => {
    text = DOC
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    setCursor(table.from + 3) // 先进块
    expect(replaceDecoCount(field().deco, table.from, table.to)).toBe(0)
    setCursor(0) // 离开块（回到 text 行首）
    const f = field()
    expect(isRevealed(f, table)).toBe(false)
    expect(replaceDecoCount(f.deco, table.from, table.to)).toBe(1)
    expect(atomicRangeCount(f.ranges, table.from, table.to)).toBe(1)
  })

  it('手打表格分隔行形成新块：光标处可见源码（U5 核心痛点）', () => {
    // 初始只有表头行（尚不构成 Table 节点）
    text = '| A | B |'
    render()
    expect(findAtomicBlocks(state())).toHaveLength(0)
    // 在末尾输入分隔行 → 形成完整表格（新原子块），光标停在分隔行末（块内）
    act(() => {
      ref.current!.replaceRange(9, 9, '\n| --- | --- |')
      ref.current!.setSelection(22)
    })
    render()
    const table = findAtomicBlocks(state()).find((b) => b.kind === 'table')!
    expect(table).toBeDefined()
    const f = field()
    // 光标在新块内 → 该块显示源码（无 replace、不进 atomicRanges）
    expect(isRevealed(f, table)).toBe(true)
    expect(replaceDecoCount(f.deco, table.from, table.to)).toBe(0)
    expect(atomicRangeCount(f.ranges, table.from, table.to)).toBe(0)
    // 源码完整可见（红线①）
    expect(state().doc.toString()).toBe('| A | B |\n| --- | --- |')
  })

  it('source 模式：原子块不替换、无装饰（行为不变）', () => {
    text = DOC
    render()
    act(() => {
      ref.current!.setMode('source')
    })
    render()
    const f = field()
    expect(f.mode).toBe('source')
    expect(f.blocks).toHaveLength(0)
    expect(f.revealed).toHaveLength(0)
  })
})