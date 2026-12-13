// @vitest-environment jsdom
// ============================================================================
// core/kernel/cm6/enter-shift-exit.test.ts —— D25 规则变更（2026-12-14 用户裁决）
//   空列表项键位语义：Enter 续下一项 / Shift+Enter 退出列表。
//
// ★ 规则来源（设计书 §5.1 语义表 + D25，主 agent 已更新）：
//   - 空列表项 + Enter      → 仍续下一项（与有内容的列表项一致）；
//   - 空列表项 + Shift+Enter → 退出列表（剥掉空项标记、保留缩进、不新建行，光标留缩进后）；
//   - 非空列表项 + Shift+Enter → 仍是项内换行（软 break，不分段；设计书原语义，不得破坏）。
//   取代 a92f8d4/0d08229 的「空项 Enter 一次退出」（旧规则作废）。
//
// ★ 为什么必须走真实按键派发（反自证的核心，延续 keydispatch.test.ts 的教训）：
//   手工拼命令链的单测不包含 markdown() 以 Prec.high(keymap.of(markdownKeymap)) 注册的
//   官方键位，也测不到 defaultKeymap 的 Shift+Enter 处理器（insertNewlineAndIndent），
//   更测不到自定义链的 Prec.highest 是否在真实分发下先生效。本文件用真实
//   CodeMirrorEditor（扩展集单一来源 = 内核 buildBaseExtensions，markdown()/live-preview/
//   defaultKeymap 全部在场）创建 EditorView，对 .cm-content 派发真实 KeyboardEvent
//   （Shift+Enter 用 shiftKey:true），让 CM6 自己跑 keymap 分发，断言最终 doc 与光标。
//
// ★ 实测依据（官方命令行为，headless 探查）：
//   - 官方 insertNewlineContinueMarkup 对空列表项只会「剥标记退出」或「下移变非紧凑」，
//     从不续行 → 「空项 Enter 续下一项」必须由自定义命令补齐（非空项才走官方续行）。
//   - 非空项 Shift+Enter 由 defaultKeymap 的 insertNewlineAndIndent 处理：插入软换行
//     并继承当前行缩进（- a\n  - b → 新行带两空格缩进）。改绑后自定义链只对空项截停，
//     非空项放行给它，行为不变。
//
// 夹具与受控同步方式参照 components/CodeMirrorEditor.keydispatch.test.ts 与
// CodeMirrorEditor.identity-upgrade.test.ts。本文件是黑盒：只派发按键断言 doc/光标，
// 不 import 任何内核命令（保证在「未改实现」的基线上也能编译运行、用红用例暴露差距）。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { act, createElement, createRef, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  CodeMirrorEditor,
  type CodeMirrorEditorProps,
  type EditorHandle,
} from '../../../components/CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let ref: RefObject<EditorHandle>
let text: string

interface RenderOpts {
  /** 序号补全总开关 */
  enableSequenceSuggestion?: boolean
  /** Enter 接受序号续行 */
  seqAcceptOnEnter?: boolean
  /** Tab 接受序号续行 */
  seqAcceptOnTab?: boolean
  /** false=源码模式；缺省=live（组件默认） */
  livePreview?: boolean
  /** Typora 式空行（普通段落 Enter 插 \n\n） */
  typoraBlankLine?: boolean
}

function render(initialText: string, opts: RenderOpts = {}): void {
  text = initialText
  const props: CodeMirrorEditorProps = {
    text,
    onChange: (next: string) => {
      text = next
    },
    visible: true,
    documentId: 'note-d25-shift-exit',
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    fileMeta: null,
    enableSequenceSuggestion: opts.enableSequenceSuggestion,
    seqAcceptOnEnter: opts.seqAcceptOnEnter,
    seqAcceptOnTab: opts.seqAcceptOnTab,
    livePreview: opts.livePreview,
    typoraBlankLine: opts.typoraBlankLine,
  }
  act(() => {
    root.render(createElement(CodeMirrorEditor, { ...props, ref }))
  })
}

/** 摆光标（编程式 selection，不触发 docChanged） */
function setCaret(pos: number): void {
  act(() => {
    ref.current!.setSelection(pos)
  })
}

/**
 * 真实按键派发：向 EditorView 的 contentDOM（.cm-content）派发 keydown，
 * 由 CM6 的 keymap facet 自行分发（Prec 排序 → 同键命令队列 → 首个返回 true 截停）。
 * shift=true 派发 Shift+Enter（key 仍为 'Enter'，shiftKey:true）。
 * async act 以 flush CM6 在 updateState 非 Idle 时的异步 runHandlers。
 */
async function pressKey(key: string, shift = false): Promise<void> {
  const content = host.querySelector('.cm-content') as HTMLElement | null
  if (!content) throw new Error('EditorView 未挂载 .cm-content')
  await act(async () => {
    content.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }),
    )
  })
}

const pressEnter = (): Promise<void> => pressKey('Enter')
const pressShiftEnter = (): Promise<void> => pressKey('Enter', true)

const doc = (): string => ref.current!.getState().doc.toString()
const head = (): number => ref.current!.getState().selection.main.head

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
// (A) 空列表项 + Shift+Enter → 退出列表（D25 新规则；真实按键派发）
// ---------------------------------------------------------------------------

describe('D25 · 空列表项 Shift+Enter 退出列表（真实按键派发）', () => {
  it('多项列表中的空无序项：剥掉当前行 "- "，前一行保留，不新建行', async () => {
    render('- a\n- ')
    setCaret(6) // 第二行 "- " 行尾
    await pressShiftEnter()
    expect(doc()).toBe('- a\n')
    expect(head()).toBe(4)
  })

  it('多项列表中的空有序项：剥掉 "2. "，前一行保留', async () => {
    render('1. a\n2. ')
    setCaret(8)
    await pressShiftEnter()
    expect(doc()).toBe('1. a\n')
    expect(head()).toBe(5)
  })

  it('嵌套列表里的空项：剥掉内层标记但保留行首缩进', async () => {
    render('- a\n  - ')
    setCaret(8)
    await pressShiftEnter()
    expect(doc()).toBe('- a\n  ')
    expect(head()).toBe(6)
  })

  it('空格缩进后的空项：保留缩进，光标停在缩进之后', async () => {
    render('    - ')
    setCaret(6)
    await pressShiftEnter()
    expect(doc()).toBe('    ')
    expect(head()).toBe(4)
  })

  it('仅有一个空无序项：剥掉 "- "，行变空，光标留行首', async () => {
    render('- ')
    setCaret(2)
    await pressShiftEnter()
    expect(doc()).toBe('')
    expect(head()).toBe(0)
  })

  it('源码模式（livePreview=false）下空项 Shift+Enter 同样退出（模式无关）', async () => {
    render('- a\n- ', { livePreview: false })
    setCaret(6)
    await pressShiftEnter()
    expect(doc()).toBe('- a\n')
    expect(head()).toBe(4)
  })
})

// ---------------------------------------------------------------------------
// (B) 空列表项 + Enter → 仍续下一项（D25 新规则，与有内容项一致；真实按键派发）
// ---------------------------------------------------------------------------

describe('D25 · 空列表项 Enter 续下一项（真实按键派发）', () => {
  it('单个空无序项：续出一个新的空项 "- "（继承符号）', async () => {
    render('- ')
    setCaret(2)
    await pressEnter()
    expect(doc()).toBe('- \n- ')
    expect(head()).toBe(5)
  })

  it('多项列表中的空项：在当前空项后续出新项，前一行保留', async () => {
    render('- a\n- ')
    setCaret(6)
    await pressEnter()
    expect(doc()).toBe('- a\n- \n- ')
    expect(head()).toBe(9)
  })

  it('空有序项：续出编号 +1 的新项（2. → 3.）', async () => {
    render('1. a\n2. ')
    setCaret(8)
    await pressEnter()
    expect(doc()).toBe('1. a\n2. \n3. ')
    expect(head()).toBe(12)
  })

  it('嵌套空项：续出新项继承行首缩进', async () => {
    render('- a\n  - ')
    setCaret(8)
    await pressEnter()
    expect(doc()).toBe('- a\n  - \n  - ')
    expect(head()).toBe(13)
  })

  it('源码模式下空项 Enter 同样续行（模式无关）', async () => {
    render('- a\n- ', { livePreview: false })
    setCaret(6)
    await pressEnter()
    expect(doc()).toBe('- a\n- \n- ')
    expect(head()).toBe(9)
  })

  it('序号建议开启 + 空项 Enter：仍续行（空项分支不受序号建议开关影响）', async () => {
    render('1. a\n2. ', { enableSequenceSuggestion: true, seqAcceptOnEnter: true })
    setCaret(8)
    await pressEnter()
    expect(doc()).toBe('1. a\n2. \n3. ')
    expect(head()).toBe(12)
  })
})

// ---------------------------------------------------------------------------
// (C) 非空列表项 + Shift+Enter → 项内换行（设计书原语义，不得破坏；真实按键派发）
//     改绑后由 defaultKeymap 的 insertNewlineAndIndent 处理（软 break + 继承缩进）。
// ---------------------------------------------------------------------------

describe('D25 · 非空列表项 Shift+Enter 仍是项内换行（真实按键派发）', () => {
  it('非空无序项：插入软换行，不续新项、不退出', async () => {
    render('- a')
    setCaret(3)
    await pressShiftEnter()
    expect(doc()).toBe('- a\n')
    expect(head()).toBe(4)
  })

  it('非空有序项：插入软换行，编号不 +1', async () => {
    render('1. a')
    setCaret(4)
    await pressShiftEnter()
    expect(doc()).toBe('1. a\n')
    expect(head()).toBe(5)
  })

  it('嵌套非空项：软换行继承行首缩进', async () => {
    render('- a\n  - b')
    setCaret(9)
    await pressShiftEnter()
    expect(doc()).toBe('- a\n  - b\n  ')
    expect(head()).toBe(12)
  })

  it('普通段落：软换行（块内换行，不分段）', async () => {
    render('hello')
    setCaret(5)
    await pressShiftEnter()
    expect(doc()).toBe('hello\n')
    expect(head()).toBe(6)
  })
})

// ---------------------------------------------------------------------------
// (D) 改绑后既有 Enter 主链不回归（真实按键派发；与 keydispatch.test.ts 互补）
// ---------------------------------------------------------------------------

describe('D25 · 既有 Enter 语义不回归（真实按键派发）', () => {
  it('非空无序项 Enter：仍由官方续行（产生 "- " 新项）', async () => {
    render('- a')
    setCaret(3)
    await pressEnter()
    expect(doc()).toBe('- a\n- ')
    expect(head()).toBe(6)
  })

  it('非空有序项 Enter：官方续行且编号 +1', async () => {
    render('1. a')
    setCaret(4)
    await pressEnter()
    expect(doc()).toBe('1. a\n2. ')
    expect(head()).toBe(8)
  })

  it('标题行 Enter → 转正文（新行不带 #，oncepadEnter 截停）', async () => {
    render('# t')
    setCaret(3)
    await pressEnter()
    expect(doc()).toBe('# t\n')
    expect(head()).toBe(4)
  })

  // ★ 回归审查补充（lead 2026-12-14）：「普通段落 Enter、Typora 空行关闭（默认）→ 最终
  //   文档只多一个换行」此前无最终文档断言（既有测试只断言命令返回 false 放行）。
  //   这里用真实按键派发断言端到端结果：命令链全部放行后，由 defaultKeymap 的
  //   insertNewlineAndIndent（Prec.default）插入软换行 —— 它是 CM6 命令（dispatch 插 \n），
  //   不依赖浏览器 contenteditable 默认行为，故 jsdom 下成立。
  it('普通段落 Enter（Typora 空行默认关）→ 最终文档只多一个换行（真实按键端到端）', async () => {
    render('hello')
    setCaret(5)
    await pressEnter()
    expect(doc()).toBe('hello\n')
    expect(head()).toBe(6)
  })

  it('Typora 空行开启 + 普通段落 Enter → 插空行', async () => {
    render('hello', { typoraBlankLine: true })
    setCaret(5)
    await pressEnter()
    expect(doc()).toBe('hello\n\n')
    expect(head()).toBe(7)
  })
})