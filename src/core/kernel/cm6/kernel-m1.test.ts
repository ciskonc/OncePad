// @vitest-environment node
// ============================================================================
// core/kernel/cm6/kernel-m1.test.ts —— ★ M1 ⑤ 契约接线 + ⑥ 懒加载规划单测
//
// 纪律①：本文件为 M1 新增（既有 kernel.test.ts 不改）。覆盖 IEditorKernel 中
//   M0b 空转、M1 接线的契约方法：setMode / onLinePrefixSuggestion（resolver 注入）/
//   registerCommand，以及 ⑥ 的 planFeatureLoads 纯函数。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { createCM6Kernel } from './kernel'
import { computeSequenceGhost, linePrefixResolverFacet } from './sequence-cm6'
import { livePreviewOptionsFacet, livePreviewOptionsField } from './live-preview'
import { planFeatureLoads } from '../../../hooks/useFeatureLazyLoad'

describe('M1 ⑤ 契约 · setMode（§24.4 前置 1 / §4.3）', () => {
  it('setMode("live") 不抛错且 getMode/facet/field 一致反映 live', () => {
    const k = createCM6Kernel('# hi')
    expect(() => k.setMode('live')).not.toThrow()
    expect(k.getMode()).toBe('live')
    // facet 与 field 投影同步（compartment reconfigure 生效）
    expect(k.state.facet(livePreviewOptionsFacet).mode).toBe('live')
    expect(k.state.field(livePreviewOptionsField).mode).toBe('live')
  })

  it('setMode("source") 切回 source', () => {
    const k = createCM6Kernel('')
    k.setMode('live')
    k.setMode('source')
    expect(k.getMode()).toBe('source')
    expect(k.state.field(livePreviewOptionsField).mode).toBe('source')
  })

  it('默认 mode=source（M0b 基线，UI 显式切 live）', () => {
    const k = createCM6Kernel('')
    expect(k.getMode()).toBe('source')
  })
})

describe('M1 ⑤ 契约 · onLinePrefixSuggestion resolver 注入（§3.4 / §24.4 前置 5）', () => {
  it('注册回调后 resolver facet 非 null 且按回调链产出', () => {
    const k = createCM6Kernel('')
    expect(k.state.facet(linePrefixResolverFacet)).toBeNull()
    k.onLinePrefixSuggestion((line) => {
      if (line.startsWith('1.')) return { prefix: '99. ', kind: 'number' }
      return null
    })
    const resolver = k.state.facet(linePrefixResolverFacet)
    expect(resolver).not.toBeNull()
    expect(resolver!('1. hello')).toBe('99. ')
    expect(resolver!('plain')).toBeNull()
  })

  it('dispose 后 resolver 回到 null（回退内建 nextListPrefix）', () => {
    const k = createCM6Kernel('')
    const d = k.onLinePrefixSuggestion((line) => ({ prefix: 'X ', kind: 'number' }))
    expect(k.state.facet(linePrefixResolverFacet)).not.toBeNull()
    d.dispose()
    expect(k.state.facet(linePrefixResolverFacet)).toBeNull()
  })

  it('computeSequenceGhost 第三参 resolver 优先于内建 nextListPrefix', () => {
    const s = EditorState.create({ doc: '1. hello' }).update({ selection: { anchor: 8 } }).state
    const opts = { enabled: true, acceptOnEnter: true, acceptOnTab: true }
    // 内建逻辑会产出 '2. '；注入 resolver 应产出 '99. '
    const ghost = computeSequenceGhost(s, opts, () => '99. ')
    // 变异自检：若 ghost 忽略 resolver → next 为 '2. ' → 红
    expect(ghost?.next).toBe('99. ')
    // 不传 resolver → 回退内建
    const ghost2 = computeSequenceGhost(s, opts)
    expect(ghost2?.next).toBe('2. ')
  })
})

describe('M1 ⑤ 契约 · registerCommand（§24.4 前置 5）', () => {
  it('注册命令可取回并执行；dispose 后移除', () => {
    const k = createCM6Kernel('')
    let ran = 0
    const d = k.registerCommand(
      'test.toggle',
      () => {
        ran++
      },
      { key: 'Mod-/', preventDefault: true },
    )
    expect(k.getCommand('test.toggle')).toBeDefined()
    k.getCommand('test.toggle')!.run()
    expect(ran).toBe(1)
    d.dispose()
    expect(k.getCommand('test.toggle')).toBeUndefined()
  })

  it('无 binding 的命令也登记（供 getCommand 查询，不入 keymap）', () => {
    const k = createCM6Kernel('')
    k.registerCommand('test.nobinding', () => {})
    expect(k.getCommand('test.nobinding')).toBeDefined()
  })
})

describe('M1 ⑥ 懒加载规划 planFeatureLoads（§7.1 / §24.4 前置 9）', () => {
  const base = {
    hasImage: false,
    hasDiagram: false,
    hasMath: false,
    hasTable: false,
    hasPluginSyntax: false,
    hasLocalAsset: false,
  }

  it('hasDiagram → mermaid', () => {
    expect(planFeatureLoads({ ...base, hasDiagram: true })).toEqual(['mermaid'])
  })

  it('hasMath → katex', () => {
    expect(planFeatureLoads({ ...base, hasMath: true })).toEqual(['katex'])
  })

  it('hasImage / hasLocalAsset → image', () => {
    expect(planFeatureLoads({ ...base, hasImage: true })).toEqual(['image'])
    expect(planFeatureLoads({ ...base, hasLocalAsset: true })).toEqual(['image'])
  })

  it('hasTable 不进懒加载（表格 widget 已由装饰层内建）', () => {
    // 变异自检：若把 hasTable 也规划为懒加载 → 红
    expect(planFeatureLoads({ ...base, hasTable: true })).toEqual([])
  })

  it('纯文本 → 空列表', () => {
    expect(planFeatureLoads(base)).toEqual([])
  })

  it('多特征命中 → 按 mermaid/katex/image 顺序', () => {
    const loads = planFeatureLoads({ ...base, hasDiagram: true, hasMath: true, hasImage: true })
    expect(loads).toEqual(['mermaid', 'katex', 'image'])
  })
})