// ============================================================================
// core/markdown/math-plugin.ts —— KaTeX Batch 2 路 D：markdown-it 数学规则插件
//   （方案 v3 §4.3；零新依赖、不 import katex）
//
// 预览模式数学的 tokenizer 侧：把数学 token 转成**占位** HTML（方案 A：占位符 +
// DOMPurify 后置注入），真实渲染由 renderMarkdown 在 DOMPurify 之后经
// opts.math.render（= lib/katex-renderer 的 renderToHtml）后置替换完成。这样
//   - 现有预览 DOMPurify 白名单（SANITIZE_OPTIONS）不扩大（占位仅 span/div +
//     data-* 属性，DOMPurify 默认放行 data-*）；
//   - KaTeX 产物（含 svg/MathML）不经过预览 DOMPurify，改经 sanitizeKatexHtml
//     （renderToHtml 内部已净化）—— 两套净化职责清晰。
//
// 规则（与 live 行内层共用 core/math/scan.ts 的 tryMatchMathAt，同一真源）：
//   - 行内规则 math_inline：before('strikethrough')（backticks 之后、emphasis 之前）
//     —— 行内代码优先被 backticks 消费；`$...$` 整段先于 `*`/`_` 强调被消费；
//     $ 位置 linkify 不匹配而失败（Batch 0 exp5 探针 beforeStrikethroughOk PASS）。
//     命中推 math_inline token（content=tex，meta={display}）；单行 $$...$$ 由本
//     规则处理（display=true，与 live 行内层一致）。
//   - 块规则 math_block：before('fence') + alt:['paragraph']，只认**独占行 $$ 成对**
//     （开行 trim === '$$'，向后找 trim === '$$' 闭行；闭行不存在 → 返回 false 交回
//     段落/行内 —— 预览侧不吞到文尾，与 live「未闭合到文尾」的差异登记，方案 §1.2
//     规则 C）。命中推 math_block token（map=[startLine, closed+1]）。
//
// ★ 类型策略：规则函数**内联**传给 ruler.before/before，由 Ruler<RuleInline/RuleBlock>
//   的 fn: T 签名上下文推断参数类型 —— markdown-it 的 @types 经 `export =` 导出，
//   default import 下命名空间类型（MarkdownIt.ParserBlock.RuleBlock 等）不可见
//   （TS2702），故不显式标注、不用命名空间类型；本文件仅以 MarkdownIt 作类型
//   （md 参数 / 返回类型），type-only import 即可。
//
// ★ 启用控制：本插件**无 enabled 开关** —— 是否注册由 renderMarkdown 按
//   「opts.math 存在 && isMathBudgetAllowed(text)」选择带/不带本插件的 md 实例
//   决定（超数量门禁 → 用无数学实例 → 规则根本不注册 → 全部字面，all-or-nothing；
//   比 Batch 0 原型的 budget 闭包开关更干净、无可变状态、缓存有界）。
//
// ★ 占位 idx：用 env.__mathTokens 数组索引（push 前 length 即 idx），**每次 render
//   重置** —— 修复 Batch 0 原型「闭包 idx 跨 render 累加」导致第二次 render 的
//   data-math-idx 越界（与新 env 的空 __mathTokens 不一致）的 bug。
//
// 依赖方向：core/markdown → core/math（tryMatchMathAt）+ markdown-it（type-only），
//   同在 core/ 内合法；不 import electron / node:* / platform / ui / katex。
// ============================================================================

import type MarkdownIt from 'markdown-it'
import { tryMatchMathAt } from '../math/scan'

/** 单个数学 token（占位后置注入的索引项） */
export interface MathToken {
  /** TeX 源码（不含首尾定界符） */
  tex: string
  /** true = display（独占行 $$ 块 / 单行 $$...$$）；false = inline（$...$） */
  display: boolean
}

/**
 * renderMarkdown 经 markdown-it env 传递的数学上下文。__mathTokens 由 renderer
 * 规则按文档序 push（占位 data-math-idx = push 前数组长度）；后置注入按 idx 取回。
 */
export interface MathPluginEnv {
  __mathTokens?: MathToken[]
}

/**
 * 创建数学规则插件（无参；启用与否由调用方决定是否 .use）。
 * 注册：行内 math_inline（before strikethrough）+ 块 math_block（before fence，
 * alt paragraph 中断段落）+ 两者 renderer 占位规则。
 * 返回类型 (md: MarkdownIt) => void 与 MarkdownIt.PluginSimple 同构（避免命名空间
 * 类型访问；见文件头「类型策略」）。
 */
export function createMathPlugin(): (md: MarkdownIt) => void {
  return function mathPlugin(md: MarkdownIt): void {
    // ---- 行内规则：before('strikethrough')（backticks 之后、emphasis 之前） ----
    // 参数类型由 Ruler<RuleInline>.before 的 fn 签名上下文推断（见文件头「类型策略」）。
    md.inline.ruler.before('strikethrough', 'math_inline', (state, silent) => {
      const m = tryMatchMathAt(state.src, state.pos)
      if (!m) return false
      if (!silent) {
        const token = state.push('math_inline', 'math', 0)
        token.content = m.tex
        token.meta = { display: m.display }
        token.markup = m.display ? '$$' : '$'
      }
      state.pos = m.end
      return true
    })

    // ---- 块规则：before('fence') + alt:['paragraph']，只认独占行 $$ 成对 ----
    // ★ alt:['paragraph']（与 fence/blockquote/list/hr 同型）：声明 math_block 进入
    //   段落终止规则集（paragraph.mjs 经 ruler.getRules('paragraph') 取该集，对每个
    //   后续行以 silent=true 试探）。缺了它，`pre\n$$\nx\n$$`（无空行分隔）会被段落
    //   规则整体吞掉（$$ 行不触发块规则）；加上后 $$ 行中断段落、块规则独立成块。
    md.block.ruler.before(
      'fence',
      'math_block',
      (state, startLine, endLine, silent) => {
        const pos = state.bMarks[startLine] + state.tShift[startLine]
        const max = state.eMarks[startLine]
        // 开行：trim 后恰为 $$（独占行）
        if (state.src.slice(pos, max).trim() !== '$$') return false
        // 向后找闭合 $$ 行（不跨 endLine）
        let closed = -1
        for (let j = startLine + 1; j < endLine; j++) {
          const p2 = state.bMarks[j] + state.tShift[j]
          if (state.src.slice(p2, state.eMarks[j]).trim() === '$$') {
            closed = j
            break
          }
        }
        // 未闭合 → 交回段落/行内（预览侧不吞到文尾；与 live 差异登记）
        if (closed === -1) return false
        if (silent) return true
        // 收集块内容（开闭行之间的行，保留原缩进与换行）
        const contentLines: string[] = []
        for (let k = startLine + 1; k < closed; k++) {
          const p3 = state.bMarks[k] + state.tShift[k]
          contentLines.push(state.src.slice(p3, state.eMarks[k]))
        }
        const token = state.push('math_block', 'math', 0)
        token.content = contentLines.join('\n')
        token.meta = { display: true }
        token.map = [startLine, closed + 1]
        token.markup = '$$'
        state.line = closed + 1
        return true
      },
      { alt: ['paragraph'] },
    )

    // ---- renderer：占位（方案 A：外部后置注入；idx = env.__mathTokens 索引） ----
    md.renderer.rules.math_inline = (tokens, i, _options, env) => {
      const t = tokens[i]
      const arr = (env as MathPluginEnv | undefined)?.__mathTokens
      const id = arr ? arr.length : 0
      if (arr) arr.push({ tex: t.content, display: Boolean(t.meta && t.meta.display) })
      return `<span class="oncepad-math-ph" data-math-idx="${id}"></span>`
    }
    md.renderer.rules.math_block = (tokens, i, _options, env) => {
      const t = tokens[i]
      const arr = (env as MathPluginEnv | undefined)?.__mathTokens
      const id = arr ? arr.length : 0
      const line = t.map ? t.map[0] + 1 : 0
      if (arr) arr.push({ tex: t.content, display: true })
      return `<div class="oncepad-math-ph-block" data-math-idx="${id}" data-source-line="${line}"></div>`
    }
  }
}