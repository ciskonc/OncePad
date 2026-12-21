// ============================================================================
// core/markdown/engine.ts —— markdown-it 引擎工厂与渲染后处理（M5-2a 引擎抽取）
//
// 从 core/markdown/index.ts 原样抽出（方案 v2.1 §6.2「引擎抽取（零行为变化）」）：
//   - createBaseMarkdownIt(breaks, math)：base 实例工厂（data-source-line 块属性 +
//     image src 解析 + 可选数学规则插件）。M5 compiler 在此基础上 .use(语法插件)
//     构造终渲/干跑实例；无语法包时 index.ts 仍用本工厂创建的四常量（逐字节不变）。
//   - renderWithInstance(md, text, opts)：md.render → DOMPurify 净化 → 数学占位后置
//     注入（与既有 renderMarkdown 后处理逐字节一致）。
//   - injectMathHtml：数学占位后置注入（@internal；index.ts 再导出保持导出不变）。
//   - SANITIZE_OPTIONS：DOMPurify 选项（M3-b URI 白名单 + data-source-line）。
//     M5 预览/导出的语法 HTML 复用同一选项（「DOMPurify 选项与 CSP 一字不改」）。
//
// 依赖方向：core/markdown → core/image + core/math + markdown-it + dompurify，
// 同在 core/ 内合法；不 import electron / node:* / platform / ui。
// ============================================================================

import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import { resolveImageSrc, type ImageContext } from '../image/resolve'
// ★ KaTeX Batch 2 路 D（方案 v3 §4.4）：预览数学 —— 数量门禁共享真源（与 live 行内层
//   同一函数/常量，all-or-nothing）+ markdown-it 数学规则插件（占位后置注入）。
import { isMathBudgetAllowed } from '../math/scan'
import { createMathPlugin, type MathToken, type MathPluginEnv } from './math-plugin'

// ★ M3-b：DOMPurify URI 白名单（设计书 §20.5 P6 实测正则；m3-plan §1.4）
// - 保留 http/https/ftp 与常见协议，新增 oncepad-img:（图片协议，§9.1）；
// - javascript: / data: 可执行形态 / file: / magnet: 等仍被拒 —— 既有测试
//   （render.test.ts / render-sanitize.test.ts）锁定的剥离行为不变；
// - 注意：DOMPurify 对 <img> 的 data:image/* 另经 DATA_URI_TAGS 机制放行（与本
//   正则无关），data:text/html 等可执行载荷仍被剥 —— 详见 resolve.ts 头注释与
//   交付报告「偏离与待裁决项」。
const SANITIZE_URI_REGEXP =
  /^(?:(?:f|ht)tps?:|mailto:|tel:|callto:|sms:|cid:|xmpp:|oncepad-img:|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i

/** DOMPurify 净化选项（M5 语法 HTML 复用同一选项；「DOMPurify 选项一字不改」） */
export const SANITIZE_OPTIONS = {
  ADD_ATTR: ['data-source-line'],
  ALLOWED_URI_REGEXP: SANITIZE_URI_REGEXP,
}

// 配置 markdown-it：启用 GFM（GitHub Flavored Markdown）和换行符转 <br>
// 同时通过自定义 render rule 在每个 HTML 元素上添加 data-source-line 属性
// 用于编辑/预览模式切换时的精确行号映射（业界标准方案，VSCode/Markdown Preview Enhanced 均使用此方案）
//
// ★ M1 ④（§5.2 / D11）：Typora 式空行设置项同时影响两处 —— Enter 插入内容 与
//   markdown-it 的 breaks 配置，避免"Enter 插什么"与"渲染怎么断"不一致：
//   - breaks=true（默认，v1 习惯）：单换行渲染为 <br>（配合 Enter 插单个 \n）；
//   - breaks=false（Typora 式）：仅空行分段（配合 Enter 插空行 \n\n）。
// 实例缓存（MarkdownIt 的 breaks 是构造期选项，不可变）。
// ★ KaTeX Batch 2：增 math 参数 —— 是否注册数学规则插件（math-plugin）。
export function createBaseMarkdownIt(breaks: boolean, math: boolean): MarkdownIt {
  const md = new MarkdownIt({
    breaks,
    html: false,
    linkify: true,
  })

  // 自定义 render rule：为每个块级元素添加 data-source-line 属性
  // markdown-it 的 Token.map 属性记录了 token 对应的源码行号范围 [startLine, endLine]
  const originalRenderRules = { ...md.renderer.rules }

  // 需要添加 data-source-line 的块级元素类型
  const blockTypes = ['paragraph_open', 'heading_open', 'bullet_list_open', 'ordered_list_open',
    'list_item_open', 'blockquote_open', 'fence', 'code_block', 'hr', 'table_open', 'thead_open',
    'tbody_open', 'tr_open', 'td_open', 'th_open']

  blockTypes.forEach(type => {
    const original = originalRenderRules[type]
    md.renderer.rules[type] = (tokens, idx, options, env, self) => {
      const token = tokens[idx]
      if (token.map) {
        // token.map = [startLine, endLine]，记录源码行号（0-based）
        token.attrSet('data-source-line', String(token.map[0] + 1))
      }
      if (original) {
        return original(tokens, idx, options, env, self)
      }
      return self.renderToken(tokens, idx, options)
    }
  })

  // ★ M3-b：image src 解析（m3-plan §1.2 / §1.4；设计书 §9.1）
  // imageContext 经 markdown-it env 传入；规则用 resolveImageSrc 重写 src。
  // alt / title 不动。覆盖默认规则前先保存它（rules.image 可能未定义，回退
  // self.renderToken，与上方 data-source-line 规则同构）。
  // data: 图片不在支持范围：resolveImageSrc 对 data: 专门分支原样返回（与 docPath
  // 解耦，★ P3-1），DOMPurify 白名单不含 data: 可执行形态（data:image/* 经
  // DATA_URI_TAGS 保留，详见 resolve.ts 头注释与交付报告「偏离与待裁决项」）。
  const originalImageRule = md.renderer.rules.image
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const src = token.attrGet('src')
    if (src !== null) {
      const imageEnv = env as { imageContext?: ImageContext } | undefined | null
      const ctx: ImageContext = imageEnv?.imageContext ?? { docPath: null, noteId: null }
      token.attrSet('src', resolveImageSrc(src, ctx))
    }
    if (originalImageRule) {
      return originalImageRule(tokens, idx, options, env, self)
    }
    return self.renderToken(tokens, idx, options)
  }

  // ★ KaTeX Batch 2 路 D：数学规则插件（math-plugin）—— 仅 math=true 时注册。
  //   注册顺序在 data-source-line / image 规则之后（math_inline / math_block 是
  //   新规则名，不覆盖既有；块规则 alt:['paragraph'] 中断段落见 math-plugin.ts）。
  //   是否注册由 renderMarkdown 按数量门禁选择实例决定（超门禁 → 无数学实例 → 字面）。
  if (math) md.use(createMathPlugin())

  return md
}

export interface RenderMarkdownOptions {
  /**
   * 单换行是否渲染为 <br>。默认 true（v1 习惯）。
   * ★ M1 ④：Typora 式空行开启时传 false（仅空行分段，§5.2）。
   */
  breaks?: boolean
  /**
   * ★ M3-b：图片 src 解析上下文（m3-plan §1.4）。
   * 外部文档传 docPath（绝对路径）→ 相对/绝对图片路径解析为 oncepad-img://doc/…；
   * 内部便签 docPath=null → 相对路径原样（内部图库引用本就是 oncepad-img://note/…，
   * 经 resolveImageSrc 规则 2 原样透传）。未传时等价 { docPath: null, noteId: null }。
   */
  imageContext?: ImageContext
  /**
   * ★ KaTeX Batch 2 路 D（方案 v3 §4.4）：同步数学渲染（预览用）。
   * render(tex, display) 返回**已净化**的 KaTeX HTML 串（= lib/katex-renderer 的
   * renderToHtml；超长/失败时返回安全回退串 .katex-preview-fallback）。缺省 / 超数量
   * 门禁（isMathBudgetAllowed）时本选项不生效（数学规则不注册 → 全部字面，既有
   * 行为；all-or-nothing，不渲前 N 个，方案 §1.4.1 安全 P1）。
   */
  math?: { render: (tex: string, display: boolean) => string }
}

/**
 * ★ 仅受信任内部 API（@internal）：调用方必须传入**已净化**的 HTML 串 —— 唯一
 * 生产调用方 renderMarkdown 传入前已经 DOMPurify.sanitize（SANITIZE_OPTIONS），
 * render 回调产物亦已经 sanitizeKatexHtml 净化；不得对未净化串调用本函数。
 * （2026-12-12 遗留项收尾标注；安全边界见方案 §4.4 与最终审查席 2 P3 登记。）
 *
 * ★ KaTeX Batch 2 路 D（方案 v3 §4.4 方案 A 后置注入；内部 helper，导出供
 * preview-math.test 直测越界/伪造占位）：把 DOMPurify 净化串里的数学占位
 * （[data-math-idx]）替换为 opts.math.render 产物（已净化 HTML）。
 *
 * - 占位 idx → tokens[idx]；越界 / 非数字 / 无对应 token → 安全移除占位（不抛错，
 *   伪造防护，方案 §4.4）；
 * - render 抛异常 / 空产物 → 回退源码文本 span（.katex-preview-fallback，textContent
 *   构建，保留 data-source-line），整页不失败（方案 §4.8）；
 * - 块占位 data-source-line 转移到渲染产物首个 Element（编辑/预览行号映射不丢）；
 * - 安全写入：renderToHtml 产物已经 sanitizeKatexHtml 净化，再经 DOMParser('text/html')
 *   + importNode 搬入（绝不用 innerHTML 注入未净化内容）；sanitized 入参本身已过
//   预览 DOMPurify（可信），故 container.innerHTML = sanitized 解析占位安全。
 *
 * @internal
 */
export function injectMathHtml(
  sanitized: string,
  tokens: readonly MathToken[],
  render: (tex: string, display: boolean) => string,
): string {
  const container = document.createElement('div')
  container.innerHTML = sanitized
  const phs = container.querySelectorAll('[data-math-idx]')
  for (const ph of Array.from(phs)) {
    const idxRaw = ph.getAttribute('data-math-idx')
    const idx = idxRaw === null ? NaN : Number(idxRaw)
    // 越界 / 非数字 / 无对应 token → 安全移除占位（不抛错；伪造防护）
    const token =
      Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : undefined
    const sourceLine = ph.getAttribute('data-source-line')
    if (!token) {
      ph.remove()
      continue
    }
    // renderToHtml 产物（已净化）→ DOMParser + importNode 安全写入
    let nodes: Node[] = []
    try {
      const html = render(token.tex, token.display)
      const parsed = new DOMParser().parseFromString(html, 'text/html')
      for (let child = parsed.body.firstChild; child; child = child.nextSibling) {
        nodes.push(document.importNode(child, true))
      }
    } catch {
      nodes = []
    }
    if (nodes.length === 0) {
      // render 抛异常 / 空产物 → 回退源码文本（保留 data-source-line）
      const fallback = document.createElement('span')
      fallback.className = 'katex-preview-fallback'
      fallback.textContent = token.tex
      if (sourceLine !== null) fallback.setAttribute('data-source-line', sourceLine)
      ph.replaceWith(fallback)
      continue
    }
    // 块占位 data-source-line 转移到渲染产物首个 Element（行号映射不丢）
    if (sourceLine !== null) {
      const firstEl = nodes.find((n) => n.nodeType === 1)
      if (firstEl) (firstEl as Element).setAttribute('data-source-line', sourceLine)
    }
    ph.replaceWith(...nodes)
  }
  return container.innerHTML
}

/**
 * 用给定 markdown-it 实例渲染 + 净化 + 数学占位后置注入（与既有 renderMarkdown
 * 后处理逐字节一致）。mathOn 由 opts.math 存在 && isMathBudgetAllowed(text) 决定
 * （与 renderMarkdown 选实例同一口径）；mathOn 时 env.__mathTokens 收集占位。
 *
 * extraEnv（M5-2b-3）：合并进 markdown-it env 的额外字段（如 L0 的 __opSyntax
 * 查表上下文）。renderMarkdown 不传（行为不变）；preview-renderer 传
 * { __opSyntax: { tables, values, rules, metrics } } 供行内插件查表。
 */
export function renderWithInstance(
  md: MarkdownIt,
  text: string,
  opts: RenderMarkdownOptions,
  extraEnv: Record<string, unknown> = {},
): string {
  const mathOn = opts.math !== undefined && isMathBudgetAllowed(text)
  const env: MathPluginEnv & { imageContext?: ImageContext } & Record<string, unknown> = {
    imageContext: opts.imageContext,
    ...extraEnv,
  }
  if (mathOn) env.__mathTokens = []
  const html = md.render(text, env)
  const sanitized = DOMPurify.sanitize(html, SANITIZE_OPTIONS)
  const tokens = env.__mathTokens
  if (mathOn && opts.math && tokens && tokens.length > 0) {
    return injectMathHtml(sanitized, tokens, opts.math.render)
  }
  return sanitized
}