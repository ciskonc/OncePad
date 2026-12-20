// ============================================================================
// core/feature/detect.test.ts —— 文档特性探测单测（设计书 §7.1）
//
// ★ 对抗审查 P0-2：detectFeatures 实现从 core/kernel/cm6/kernel.ts 迁至
//   core/feature/detect.ts（设计书 §7.1 指定落点）。本测试固化迁移后的行为，
//   并验证内核委托调用结果一致。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { detectFeaturesFromText } from './detect'
import { createCM6Kernel } from '../kernel/cm6'

describe('detectFeaturesFromText（§7.1 六项）', () => {
  it('识别图片 / 图表 / 数学 / 本地资源', () => {
    const f = detectFeaturesFromText('![img](./a.png)\n```mermaid\ngraph TD\n```\n$$x^2$$\n')
    expect(f.hasImage).toBe(true)
    expect(f.hasDiagram).toBe(true)
    expect(f.hasMath).toBe(true)
    expect(f.hasLocalAsset).toBe(true)
    expect(f.hasPluginSyntax).toBe(false)
  })

  it('远程图片不算本地资源', () => {
    const f = detectFeaturesFromText('![img](https://x.com/a.png)')
    expect(f.hasImage).toBe(true)
    expect(f.hasLocalAsset).toBe(false)
  })

  it('表格识别', () => {
    const f = detectFeaturesFromText('| a | b |\n|---|---|\n| 1 | 2 |')
    expect(f.hasTable).toBe(true)
  })

  it('纯文本无重特征', () => {
    const f = detectFeaturesFromText('just some plain text')
    expect(f.hasImage).toBe(false)
    expect(f.hasDiagram).toBe(false)
    expect(f.hasMath).toBe(false)
    expect(f.hasTable).toBe(false)
    expect(f.hasLocalAsset).toBe(false)
    expect(f.hasPluginSyntax).toBe(false)
  })

  it('内核 detectFeatures 委托到纯函数（结果一致）', () => {
    // ★ Batch 4 路 F2：hasDiagram 收紧只认 mermaid（M4 唯一落地的图表能力），
    //   本委托用例的样本文本随之由 plantuml 改为 mermaid（委托一致性断言不变；
    //   plantuml 不再触发 hasDiagram 的新口径由 detect.mermaid-only.test.ts 锁定）。
    const text = '![img](./a.png)\n```mermaid\ngraph TD;\nA-->B\n```\n'
    const k = createCM6Kernel(text)
    expect(k.detectFeatures()).toEqual(detectFeaturesFromText(text))
    expect(k.detectFeatures().hasImage).toBe(true)
    expect(k.detectFeatures().hasDiagram).toBe(true)
  })
})