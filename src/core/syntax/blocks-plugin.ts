// ============================================================================
// core/syntax/blocks-plugin.ts —— M5 L0 结构化 ::: 块容器插件（方案 v2.1 §6.2）
//
// 参照 markdown-it-container 的成熟递归模式**自实现**（不新增依赖）。仅识别
// 启用包声明的 name；宿主生成全部类名（N-2：`op-container op-tone-<tone> op-block-<name>`，
// name 永不直接拼 `op-`，不冒用宿主固定类）。文本一律转义；无任何包提供的模板。
//
// 注册：md.block.ruler.before('paragraph', 'op_container', fn,
//   { alt: ['paragraph','reference','blockquote','list'] })
//   —— 位于内建 fence/math_block/table/code/hr 之后、paragraph 之前；alt 含
//   paragraph 使 `:::name` 开行能中断段落（paragraph.mjs 经 getRules('paragraph')
//   silent 探测）。内建块规则先尝试，故 $$ 块/围栏/缩进代码/标题/表格不被抢走。
//
// 嵌套：maxNesting（1..3，宿主强制包级上限 3）由插件自身闭包栈计数（与 state.level
// 无关）；超过时内层 ::: 开行按普通段落文本。未闭合 → 到文末/所在外层块末尾自动
// 收口；空容器合法。容器内容用 state.md.block.tokenize 递归解析（内部围栏/数学/
// 表格/列表/引用/嵌套容器照常）。
//
// 纯渲染层模块：用 DOM（escapeHtml 自实现，不依赖 markdown-it 深层导出）；
// 不 import electron / node:* / platform / ui。
// ============================================================================

import type MarkdownIt from 'markdown-it'
import type { RuntimeBlockRule } from './types'

export interface SyntaxBlocksPluginOptions {
  /** 已启用的块容器运行规则（优先级已排：启用包 id 升序 + 包内声明序） */
  blocks: RuntimeBlockRule[]
}

// --- 转义与正则工具（自实现，纯函数） ----------------------------------------

const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** HTML 文本转义（标题/类名/属性值；DOMPurify 前的第一道） */
export function escapeHtml (s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPE_MAP[c])
}

function escapeRegExp (s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// --- 容器 token 元数据 -------------------------------------------------------

interface ContainerMeta {
  className: string
  title: string
  sourceLine: number
}

// --- 插件工厂 ----------------------------------------------------------------

export function createSyntaxBlocksPlugin (
  opts: SyntaxBlocksPluginOptions,
): (md: MarkdownIt) => void {
  // name → 规则（先注册者优先；同 name 冲突在启用时已由 E_SYNTAX_CONFLICT_NAME 拦截）
  const byName = new Map<string, RuntimeBlockRule>()
  for (const b of opts.blocks) {
    if (!byName.has(b.name)) byName.set(b.name, b)
  }
  const names = Array.from(byName.keys())

  // 开行正则缓存（每 name 一个）：^:::[ \t]*<name>(?:[ \t]+(.*))?[ \t]*$
  const openRes = new Map<string, RegExp>()
  function getOpenRe (name: string): RegExp {
    let re = openRes.get(name)
    if (!re) {
      re = new RegExp('^:::[ \\t]*' + escapeRegExp(name) + '(?:[ \\t]+(.*))?[ \\t]*$')
      openRes.set(name, re)
    }
    return re
  }

  /** 行（去首尾空白后）是否为任一启用 name 的开行 */
  function matchesAnyOpen (trimmed: string): boolean {
    for (let i = 0; i < names.length; i++) {
      if (getOpenRe(names[i]).test(trimmed)) return true
    }
    return false
  }

  // 嵌套深度闭包栈计数（单次同步渲染内有效；递归 tokenize 同步进出）
  let depth = 0

  // markdown-it 的 @types 经 `export =` 导出，默认导入下命名空间类型
  // （MarkdownIt.StateBlock 等）不可见（TS2702；见 math-plugin.ts「类型策略」）。
  // 容器规则为独立函数（非内联），无法靠 ruler.before 签名推断 state 类型，
  // 故以 any 标注 state（仅插件内部使用、不向外暴露；运行时行为不变）。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function containerRule (state: any, startLine: number, endLine: number, silent: boolean): boolean {
    const pos = state.bMarks[startLine] + state.tShift[startLine]
    const max = state.eMarks[startLine]
    const raw = state.src.slice(pos, max)
    const trimmed = raw.trim()
    if (!trimmed.startsWith(':::')) return false
    // ::::（4+ 冒号）不视为开行：trimmed 第 4 字符为 ':' 时，任何 name 正则都不
    //   匹配（name 首字符 [a-z]），matchesAnyOpen 已排除；此处显式短路。
    if (trimmed.charCodeAt(3) === 58) return false // ':'

    // 尝试每个启用 name 的开行
    let matchedName: string | null = null
    let titleRaw: string | undefined
    for (let i = 0; i < names.length; i++) {
      const m = getOpenRe(names[i]).exec(trimmed)
      if (m) {
        matchedName = names[i]
        titleRaw = m[1]
        break
      }
    }
    if (matchedName === null) return false

    const rule = byName.get(matchedName) as RuntimeBlockRule
    // maxNesting：当前已打开容器数 >= 该 name 上限 → 不开行（内层 ::: 按普通文本）
    if (depth >= rule.maxNesting) return false

    // silent 探测：是合法开行即可终止段落（不产 token）
    if (silent) return true

    // 找闭行：栈配对所有语法开行（:::name）与闭行（:::），不管 maxNesting
    //   （超过上限的内层 ::: 仍按普通文本显示，但其标记在文档里需正确配对）。
    let nest = 1
    let closed = -1
    for (let j = startLine + 1; j < endLine; j++) {
      const p = state.bMarks[j] + state.tShift[j]
      const lt = state.src.slice(p, state.eMarks[j]).trim()
      if (lt === ':::') {
        nest--
        if (nest === 0) {
          closed = j
          break
        }
      } else if (lt.startsWith(':::') && matchesAnyOpen(lt)) {
        nest++
      }
    }
    if (closed === -1) closed = endLine // 未闭合 → 收口到文末/外层块末尾

    // 标题：文档开行尾随文本优先（trim），否则 block.title 默认；空则省略标题 div
    const docTitle = titleRaw !== undefined ? titleRaw.trim() : ''
    const title = docTitle.length > 0 ? docTitle : rule.title

    // 宿主生成类名（N-2）：op-container op-tone-<tone> op-block-<name>
    const className = 'op-container op-tone-' + rule.tone + ' op-block-' + rule.name

    const meta: ContainerMeta = { className, title, sourceLine: startLine + 1 }

    depth++
    try {
      const tokenOpen = state.push('op_container_open', 'div', 1)
      tokenOpen.markup = ':::'
      tokenOpen.map = [startLine, closed + 1]
      tokenOpen.meta = meta

      // 递归解析容器内部内容（开闭行之间）
      state.md.block.tokenize(state, startLine + 1, closed)

      state.push('op_container_close', 'div', -1)
    } finally {
      depth--
    }

    // 跳过闭行（未闭合时收口到 endLine）
    state.line = closed < endLine ? closed + 1 : endLine
    return true
  }

  return function syntaxBlocksPlugin (md: MarkdownIt): void {
    md.block.ruler.before('paragraph', 'op_container', containerRule, {
      alt: ['paragraph', 'reference', 'blockquote', 'list'],
    })

    // --- renderer：固定结构（无任何包提供的模板） ----------------------------
    md.renderer.rules.op_container_open = (tokens, idx) => {
      const t = tokens[idx]
      const meta = t.meta as ContainerMeta | undefined
      if (!meta) return ''
      let html =
        '<div class="' + escapeHtml(meta.className) + '" data-source-line="' + meta.sourceLine + '">'
      if (meta.title) {
        html += '<div class="op-container-title">' + escapeHtml(meta.title) + '</div>'
      }
      return html
    }
    md.renderer.rules.op_container_close = () => '</div>'
  }
}