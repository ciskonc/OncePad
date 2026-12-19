// @vitest-environment jsdom
// ============================================================================
// components/CodeMirrorEditor.saveAs.test.ts —— P1-1 handleSaveAs 基线修正机制
//   的 App 层 stub 回归（★ App 依赖 47 个 electronAPI 无法直接单测，本文件用
//   stub 复刻 App.tsx 的父子结构，锁定修复依赖的两个机制）
//
// 机制一（React effect 顺序假设）：同一 commit 内，**子组件 effect 先于父组件
//   effect 执行**（React 保证 effect 自底向上）。handleSaveAs 的修正依赖这一点：
//   documentId 变化时，子组件 CodeMirrorEditor 的同步 effect 先跑 kernel.open
//   （把基线重置为**最新** props.text），父组件的消费 effect 后跑 markSaved(saved)
//   把基线拉回**实际落盘文本**。第一部分用最小父子组件直接锁定该框架行为。
//
// 机制二（修正端到端）：保存等待期间用户继续输入时，最终 dirty() 仍为 true
//   （基线=落盘文本，未落盘部分不被吞掉）；无并发输入时 dirty()=false。
//
// 残余风险（报告中说明）：stub 复刻的是 App.tsx 的结构而非真实代码，若 App 的
// 消费 effect / pendingSavedTextRef 逻辑与 stub 不一致，本测试无法发现；真实
// App 的 electronAPI 交互、setFileInfo 触发的 documentId 计算链路未被覆盖。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  act,
  createElement,
  createRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CodeMirrorEditor, type EditorHandle } from './CodeMirrorEditor'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------------------------------------------------------------------------
// 第一部分：直接验证 React effect 顺序假设（子先于父，同一 commit）
// ---------------------------------------------------------------------------

const effectOrder: string[] = []

function OrderChild({ tick }: { tick: number }) {
  useEffect(() => {
    effectOrder.push(`child:${tick}`)
  }, [tick])
  return null
}

function OrderParent({ tick }: { tick: number }) {
  useEffect(() => {
    effectOrder.push(`parent:${tick}`)
  }, [tick])
  return createElement(OrderChild, { tick })
}

describe('React effect 顺序假设 · 同一 commit 内子组件 effect 先于父组件', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    effectOrder.length = 0
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('挂载时：子组件 effect 先于父组件 effect', () => {
    act(() => {
      root.render(createElement(OrderParent, { tick: 0 }))
    })
    expect(effectOrder).toEqual(['child:0', 'parent:0'])
  })

  it('更新时（tick 变化）：子组件 effect 仍先于父组件 effect', () => {
    act(() => {
      root.render(createElement(OrderParent, { tick: 0 }))
    })
    effectOrder.length = 0
    act(() => {
      root.render(createElement(OrderParent, { tick: 1 }))
    })
    expect(effectOrder).toEqual(['child:1', 'parent:1'])
  })
})

// ---------------------------------------------------------------------------
// 第二部分：handleSaveAs 基线修正机制（App 层 stub）
// ---------------------------------------------------------------------------

interface SaveAsApi {
  /** 模拟 handleSaveAs 成功分支：savedText=发起保存时捕获的落盘文本，newPath=新路径 */
  doSaveAs: (savedText: string, newPath: string) => void
  editorRef: RefObject<EditorHandle | null>
  isDirty: () => boolean
}

function AppStub(props: { onReady: (api: SaveAsApi) => void }) {
  const [text, setText] = useState('T1')
  const [docId, setDocId] = useState('path-a')
  const editorRef = useRef<EditorHandle | null>(null)
  const pendingSavedTextRef = useRef<string | null>(null)
  const docIdRef = useRef('path-a')

  const doSaveAs = useCallback((savedText: string, newPath: string) => {
    // 仅当路径确实变化才记（路径不变 → documentId 不变 → 无 kernel.open，
    // 上面的 markSaved(savedText) 已足够把基线设为落盘文本）
    if (newPath !== docIdRef.current) {
      pendingSavedTextRef.current = savedText
    }
    editorRef.current?.markSaved(savedText)
    docIdRef.current = newPath
    setDocId(newPath)
  }, [])

  // 消费 effect（与 App.tsx 一致）：documentId 变化触发重渲染后，子组件的
  // 同步 effect（kernel.open）已先跑完，此处把基线对齐到实际落盘文本
  useEffect(() => {
    const saved = pendingSavedTextRef.current
    if (saved === null) return
    pendingSavedTextRef.current = null
    editorRef.current?.markSaved(saved)
  }, [docId])

  useEffect(() => {
    props.onReady({
      doSaveAs,
      editorRef,
      isDirty: () => editorRef.current?.dirty() ?? false,
    })
  })

  return createElement(CodeMirrorEditor, {
    text,
    onChange: setText,
    visible: true,
    documentId: docId,
    indentType: 'space',
    indentSize: 2,
    showLineNumbers: false,
    ref: editorRef,
  })
}

describe('handleSaveAs 基线修正机制（App 层 stub）', () => {
  let container: HTMLDivElement
  let root: Root
  let apiRef: { current: SaveAsApi | null }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    apiRef = { current: null }
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  function mount(): SaveAsApi {
    act(() => {
      root.render(createElement(AppStub, { onReady: (a) => (apiRef.current = a) }))
    })
    return apiRef.current!
  }

  it('保存等待期间继续输入：documentId 变化 + kernel.open 重置后，基线仍=落盘文本 → dirty 保持 true', () => {
    const api = mount()
    expect(api.isDirty()).toBe(false)
    // 用户继续输入（模拟保存 await 期间）：内核文本='NEWT1'，React text 同步
    act(() => {
      api.editorRef.current!.setText('NEWT1')
    })
    expect(api.isDirty(), '前置：输入后应为 dirty').toBe(true)
    // 另存为返回：落盘文本='T1'（发起保存时捕获），新路径 ≠ 旧路径
    act(() => {
      api.doSaveAs('T1', 'path-b')
    })
    // 子组件 kernel.open({text:'NEWT1'}) 曾把基线误设为 'NEWT1'，父组件消费
    // effect 已用 markSaved('T1') 拉回 → 基线='T1' ≠ 内核 'NEWT1' → dirty=true
    expect(api.editorRef.current!.getText()).toBe('NEWT1')
    expect(api.isDirty(), '未落盘的输入必须仍判 dirty（不得静默丢数据）').toBe(true)
  })

  it('无并发输入：另存为后基线=落盘文本 → dirty=false', () => {
    const api = mount()
    expect(api.isDirty()).toBe(false)
    act(() => {
      api.doSaveAs('T1', 'path-b')
    })
    expect(api.editorRef.current!.getText()).toBe('T1')
    expect(api.isDirty()).toBe(false)
  })

  it('路径不变（覆盖保存）：无 kernel.open，markSaved(savedText) 直接生效 → 并发输入仍判 dirty', () => {
    const api = mount()
    act(() => {
      api.editorRef.current!.setText('NEWT1')
    })
    expect(api.isDirty()).toBe(true)
    // 覆盖保存到同一路径：documentId 不变 → 无 kernel.open；基线直接=落盘文本
    act(() => {
      api.doSaveAs('T1', 'path-a')
    })
    expect(api.editorRef.current!.getText()).toBe('NEWT1')
    expect(api.isDirty(), '同路径覆盖保存后，未落盘输入仍判 dirty').toBe(true)
  })
})
