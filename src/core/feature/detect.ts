// ============================================================================
// core/feature/detect.ts —— 文档特性探测（设计书 §7.1 指定落点）
//
// ★ 对抗审查 P0-2 修复：M0b 初版把 detectFeatures 的实现写在
//   core/kernel/cm6/kernel.ts 里（落点错误）。设计书 §7.1 明确：
//   「文档打开时，core/feature/detect.ts（纯函数）扫描内容特征」。
//   本模块是**平台无关纯函数**（只吃文本、吐 FeatureSet），内核与 UI 都可调用；
//   CM6 内核的 detectFeatures() 委托到这里的 detectFeaturesFromText()。
//
// 依赖方向：只 import core 内部类型（contracts 的 FeatureSet），
// 不 import electron / node:* / platform / ui（check:arch 规则①）。
// ============================================================================

import type { FeatureSet } from '../kernel/contracts'

/**
 * 从文档文本探测特性集合（§7.1 六项）。
 * 落点迁移自 M0b 初版 kernel.detectFeatures；★ Batch 4 路 F2 收紧 hasDiagram（见下）：
 *   - hasImage：![...](...) 或 <img>
 *   - hasDiagram：mermaid 围栏（★ 路 F2：M4 仅落地 mermaid 一个图表能力，
 *     plantuml/ditaa/graphviz/dot 不再触发，避免误启 mermaid 懒加载。★ P2-②：
 *     围栏定界符与 atomic-blocks FENCE_INFO_RE 对齐 —— ``` 与 ~~~（各 ≥3 个）均认，
 *     避免 ~~~mermaid 文档漏判 hasDiagram 致 mermaid 懒加载不触发）
 *   - hasMath：$$...$$ 或 $...$（排除转义 \$）
 *   - hasTable：管道表格（表头 + 分隔行）
 *   - hasPluginSyntax：M0b 无已装载语法包，恒 false（M5 接缝）
 *   - hasLocalAsset：指向本地文件的图片（非 http/data/#）
 */
export function detectFeaturesFromText(text: string): FeatureSet {
  return {
    hasImage: /!\[[^\]]*\]\([^)]*\)|<img\s/i.test(text),
    hasDiagram: /^[ \t]*(?:`{3,}|~{3,})[ \t]*mermaid\b/im.test(text),
    hasMath: /\$\$[\s\S]+?\$\$|(?<!\\)\$[^$\n]+\$(?!\$)/.test(text),
    hasTable: /^\s*\|?[^\n]*\|[^\n]*\n\s*\|?[\s:-]+\|/m.test(text),
    hasPluginSyntax: false, // M0b 无已装载语法包（M5 声明式语法包接缝）
    hasLocalAsset: /!\[[^\]]*\]\((?!https?:\/\/|data:|#)[^)]+\)/.test(text),
  }
}
