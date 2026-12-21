// ============================================================================
// core/markdown/index.ts —— 渲染层 markdown 管线公共入口
//
// ★ M5-2a 引擎抽取（方案 v2.1 §6.2「零行为变化」）：createMarkdownIt（现
//   createBaseMarkdownIt）、SANITIZE_OPTIONS、injectMathHtml 与「md.render 后处理
//   （DOMPurify + 数学占位注入）」已原样移至 core/markdown/engine.ts。本文件保持
//   导出不变：renderMarkdown / detectMarkdownSyntax / injectMathHtml /
//   RenderMarkdownOptions 与模块内四常量（mdBreaks / mdNoBreaks / mdBreaksMath /
//   mdNoBreaksMath）。无语法包时预览走这四常量，输出与抽取前逐字节一致。
//
// 依赖方向：core/markdown → core/image + core/math + markdown-it + dompurify（经
// engine）；不 import electron / node:* / platform / ui。
// ============================================================================

import { isMathBudgetAllowed } from '../math/scan'
import {
  createBaseMarkdownIt,
  renderWithInstance,
  injectMathHtml,
  type RenderMarkdownOptions,
} from './engine'

// 无数学规则两实例（缺省路径；与 Batch 2 前输出逐字节一致 —— 既有测试锁定）
const mdBreaks = createBaseMarkdownIt(true, false)
const mdNoBreaks = createBaseMarkdownIt(false, false)
/** ★ KaTeX Batch 2：带数学规则两实例（opts.math 存在且数量门禁通过时使用） */
const mdBreaksMath = createBaseMarkdownIt(true, true)
const mdNoBreaksMath = createBaseMarkdownIt(false, true)

// 保持既有导出面不变（RenderMarkdownOptions 类型与 injectMathHtml @internal API）
export type { RenderMarkdownOptions }
export { injectMathHtml }

// 渲染 Markdown 为净化后的 HTML（使用 DOMPurify 防 XSS）
// 每个 HTML 元素都带有 data-source-line 属性，记录对应的源码行号
export function renderMarkdown(text: string, opts: RenderMarkdownOptions = {}): string {
  const useBreaks = opts.breaks ?? true
  // ★ KaTeX Batch 2 数量门禁（方案 §1.4.1 / §4.4，安全 P1）：opts.math 存在且
  //   isMathBudgetAllowed(text)（与 live 行内层 / detect 同一函数/常量，
  //   MAX_MATH_TOKENS=150）才启用数学规则；超阈值 → 无数学实例 → 全部字面
  //   （all-or-nothing，不创建占位、不调 render）。
  const mathOn = opts.math !== undefined && isMathBudgetAllowed(text)
  const md = mathOn
    ? (useBreaks ? mdBreaksMath : mdNoBreaksMath)
    : (useBreaks ? mdBreaks : mdNoBreaks)
  // 后处理（render + DOMPurify + 数学占位注入）委托 engine.renderWithInstance
  // （与抽取前 renderMarkdown 内联逻辑逐字节一致；mathOn 在 engine 内按同一口径
  //   重算，纯函数同输入同输出，行为不变）。
  return renderWithInstance(md, text, opts)
}

// 检测文本是否包含 Markdown 语法特征
// 用于决定是否显示模式切换按钮：仅当内容确实包含 MD 语法时才显示阅读模式按钮
// 检测规则覆盖常见 MD 语法：标题、代码块、列表、引用、水平线、表格、粗体、行内代码、链接、图片
export function detectMarkdownSyntax(text: string): boolean {
  if (!text || !text.trim()) return false
  const lines = text.split('\n')
  for (const line of lines) {
    // 标题：# ~ ######
    if (/^#{1,6}\s/.test(line)) return true
    // 代码块：``` 或 ~~~
    if (/^(```|~~~)/.test(line)) return true
    // 无序列表：- * + 后跟空格
    if (/^[-*+]\s/.test(line)) return true
    // 有序列表：数字. 后跟空格
    if (/^\d+\.\s/.test(line)) return true
    // 引用：> 后跟空格
    if (/^>\s/.test(line)) return true
    // 水平线：--- *** ___
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) return true
    // 表格行：| ... |
    if (/^\|.*\|$/.test(line.trim())) return true
  }
  // 行内格式检测（跨行）
  // 粗体：**text** 或 __text__
  if (/\*\*[^*]+\*\*/.test(text) || /__[^_]+__/.test(text)) return true
  // 行内代码：`code`
  if (/`[^`]+`/.test(text)) return true
  // 链接：[text](url)
  if (/\[[^\]]+\]\([^)]+\)/.test(text)) return true
  // 图片：![alt](url)
  if (/!\[[^\]]*\]\([^)]+\)/.test(text)) return true
  return false
}

// ============================================================================
// Mermaid / KaTeX 懒加载入口 —— 已迁移至 App 层（2026-12-21 遗留项收尾清理）
//
// M0a 曾在此预留 createMermaidLoader / createKatexLoader 占位与 LazyLoader /
// LazyRenderContext 接口（load 抛错防误用，留给 M4/M7 替换）。mermaid（M4）与
// KaTeX（Batch 1/2）落地后，真实懒加载入口为 App.tsx 的 LAZY_LOADERS
// （convergeLoaderFailure 包装，经 useFeatureLazyLoad 的 loaders 注入状态机）；
// 上述占位与接口已无任何生产调用方，属死代码，一并移除。真实懒加载的三态 /
// 收敛 / unavailable-vs-failed 契约由 useFeatureLazyLoad.test.ts 与
// core/feature/loadRegistry 测试覆盖（占位契约测试的移除非弱化）。
// ============================================================================