// ============================================================================
// detect.mermaid-only.test.ts —— hasDiagram 收紧只认 mermaid（Batch 4 路 F2 / M4）
//
// 背景：M4 之前 detect.ts 的 hasDiagram 认 mermaid|plantuml|ditaa|graphviz|dot
// 五种围栏，但懒加载规划（planFeatureLoads / useFeatureLazyLoad）只把 hasDiagram
// 映射到 mermaid 一个能力 —— plantuml/ditaa/graphviz/dot 文档会被误判为「有图表」
// 从而触发 mermaid 懒加载（实际无法渲染）。收紧后只认 mermaid 围栏，与 M4 唯一
// 落地的图表能力对齐。
//
// 既有 detect.test.ts 的「内核委托」用例原用 plantuml 文本断言 hasDiagram=true，
// 已随本收紧同步改为 mermaid（见该文件；lead 预授权）。本文件锁定新口径：
//   - mermaid 围栏（``` 与 ~~~ 两种定界符；含大小写 / 前导空白 / 围栏信息后边界）→ true
//   - plantuml / ditaa / graphviz / dot 围栏 → false（不再触发图表能力）
// ============================================================================

import { describe, it, expect } from 'vitest'
import { detectFeaturesFromText } from './detect'

describe('hasDiagram 收紧 —— 只认 mermaid 围栏', () => {
  it('```mermaid 围栏 → true（现行唯一图表能力）', () => {
    expect(detectFeaturesFromText('```mermaid\ngraph TD;\nA-->B\n```\n').hasDiagram).toBe(true)
  })

  it('大小写不敏感 + 前导空白容忍（与既有正则口径一致）', () => {
    expect(detectFeaturesFromText('  ```MERMAID\ngraph TD;\n```\n').hasDiagram).toBe(true)
    expect(detectFeaturesFromText('\t```Mermaid\nsequenceDiagram\n```\n').hasDiagram).toBe(true)
  })

  it('mermaid 后须为词边界（```mermaidx / ```mermaid-x 不算独立 mermaid 标签的旧口径保持）', () => {
    // \b 边界：mermaid 后紧跟字母/数字/下划线不构成 mermaid 标签。
    expect(detectFeaturesFromText('```mermaidx\nx\n```\n').hasDiagram).toBe(false)
  })

  it.each(['plantuml', 'ditaa', 'graphviz', 'dot'])(
    '```%s 围栏 → false（M4 仅落地 mermaid，其余不再触发图表能力）',
    (lang) => {
      const f = detectFeaturesFromText(`\`\`\`${lang}\nsome diagram source\n\`\`\`\n`)
      expect(f.hasDiagram, `${lang} 不应再触发 hasDiagram`).toBe(false)
    },
  )

  it('纯文本 / 其他围栏 → false', () => {
    expect(detectFeaturesFromText('plain text\n```js\nconsole.log(1)\n```\n').hasDiagram).toBe(false)
  })

  it('~~~mermaid 波浪线围栏 → true（★ P2-②：与 atomic-blocks FENCE_INFO_RE 口径对齐）', () => {
    // atomic-blocks FENCE_INFO_RE 同时认 ``` 与 ~~~；此前 detect 只认反引号，
    // ~~~mermaid 文档漏判 hasDiagram=false → mermaid 懒加载不触发 → 块无法渲染。
    expect(detectFeaturesFromText('~~~mermaid\ngraph TD;\nA-->B\n~~~\n').hasDiagram).toBe(true)
  })

  it('围栏定界符 ≥3 个均识别（{3,} 口径）+ 波浪线负例', () => {
    expect(detectFeaturesFromText('````mermaid\nx\n````\n').hasDiagram).toBe(true)
    expect(detectFeaturesFromText('~~~~mermaid\nx\n~~~~\n').hasDiagram).toBe(true)
    expect(detectFeaturesFromText('~~~mermaidx\nx\n~~~\n').hasDiagram).toBe(false)
  })
})
