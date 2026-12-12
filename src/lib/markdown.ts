// 兼容再导出：实现已迁至 core/markdown/index.ts（设计书 §3.1），导出签名不变
// （renderMarkdown / detectMarkdownSyntax），并新增 mermaid/KaTeX 懒加载入口占位（§8.1/§8.2）。
// 既有 `import ... from './lib/markdown'` 保持不变；新代码请直接引用 core 路径。
export * from '../core/markdown'