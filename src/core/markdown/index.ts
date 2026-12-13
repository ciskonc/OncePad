import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'

// 配置 markdown-it：启用 GFM（GitHub Flavored Markdown）和换行符转 <br>
// 同时通过自定义 render rule 在每个 HTML 元素上添加 data-source-line 属性
// 用于编辑/预览模式切换时的精确行号映射（业界标准方案，VSCode/Markdown Preview Enhanced 均使用此方案）
//
// ★ M1 ④（§5.2 / D11）：Typora 式空行设置项同时影响两处 —— Enter 插入内容 与
//   markdown-it 的 breaks 配置，避免"Enter 插什么"与"渲染怎么断"不一致：
//   - breaks=true（默认，v1 习惯）：单换行渲染为 <br>（配合 Enter 插单个 \n）；
//   - breaks=false（Typora 式）：仅空行分段（配合 Enter 插空行 \n\n）。
// 两实例缓存（MarkdownIt 的 breaks 是构造期选项，不可变）。
function createMarkdownIt(breaks: boolean): MarkdownIt {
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

  return md
}

/** breaks=true（v1 习惯，默认）与 breaks=false（Typora 式）两实例 */
const mdBreaks = createMarkdownIt(true)
const mdNoBreaks = createMarkdownIt(false)

export interface RenderMarkdownOptions {
  /**
   * 单换行是否渲染为 <br>。默认 true（v1 习惯）。
   * ★ M1 ④：Typora 式空行开启时传 false（仅空行分段，§5.2）。
   */
  breaks?: boolean
}

// 渲染 Markdown 为净化后的 HTML（使用 DOMPurify 防 XSS）
// 每个 HTML 元素都带有 data-source-line 属性，记录对应的源码行号
export function renderMarkdown(text: string, opts: RenderMarkdownOptions = {}): string {
  const md = (opts.breaks ?? true) ? mdBreaks : mdNoBreaks
  const html = md.render(text)
  return DOMPurify.sanitize(html, { ADD_ATTR: ['data-source-line'] })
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
// Mermaid / KaTeX 懒加载入口（设计书 §8.1 / §8.2）
//
// M0a 只预留接口与占位，**不引入 mermaid / katex 依赖**（体积预算 §4.2：
// 二者均不进启动关键路径）。实现归属：
//   - mermaid：M4（§8.1：`await import('mermaid')` + Vite manualChunks 拆包；
//     每张图必须唯一 id —— §20.5 P4 实测相同 id 连渲会互相覆盖）；
//   - KaTeX：M7（§8.2：76 KB gzip，离线字体，与 mermaid 同批懒加载）。
// 主题跟随由 core/theme/schemes.ts 统一给出（§8.1「主题」行）。
// ============================================================================

/** 懒加载句柄：load 异步取回实现，isLoaded 同步判断是否已就绪 */
export interface LazyLoader<T> {
  load(): Promise<T>
  isLoaded(): boolean
}

/** 懒加载渲染上下文（M4 实现时填充：容器元素、唯一 id 分配器、主题） */
export interface LazyRenderContext {
  /** 每张图唯一 id（自增计数器或时间戳；§8.1 硬要求） */
  nextId(): string
  /** mermaid theme：'dark' | 'default'，由 theme/schemes.ts 给出 */
  theme: 'dark' | 'default'
}

/** mermaid 懒加载入口占位（M4 落地；现在调用会抛错，防止误用） */
export function createMermaidLoader(): LazyLoader<unknown> {
  return {
    load: () => Promise.reject(new Error('[oncepad] mermaid lazy-load is reserved for M4 (see docs/architecture-v2-design.md §8.1)')),
    isLoaded: () => false,
  }
}

/** KaTeX 懒加载入口占位（M7 落地） */
export function createKatexLoader(): LazyLoader<unknown> {
  return {
    load: () => Promise.reject(new Error('[oncepad] KaTeX lazy-load is reserved for M7 (see docs/architecture-v2-design.md §8.2)')),
    isLoaded: () => false,
  }
}
