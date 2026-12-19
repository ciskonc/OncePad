// ============================================================================
// core/kernel/cm6/ensure-tree.ts —— 语法树「强制解析到文档尾」公共工具
//
// ★ M2 修复（三路对抗审查 C2 DRY）：atomic-blocks.ts（findAtomicBlocks）与
//   outline.ts（extractOutline）原先各持一份 ENSURE_PARSE_TIMEOUT_MS 常量与
//   `ensureSyntaxTree(state, len, T) ?? syntaxTree(state)` 回退模式（同一段根因
//   修复代码两处复制）。现抽到本文件共用 —— 行为不变，仅消除重复。
//
// 背景（根因详见 atomic-blocks.parse-tree.test.ts / outline.parse-tree.test.ts）：
//   syntaxTree(state) 返回「解析到当前为止」的树（LanguageState 构造时快照）——
//   CM6 每次事务只给 20ms 解析工作片、EditorState.create 初始视口只覆盖
//   min(3000, doc.length)，headless / 高负载 / 大文档下树长期不完整 → 未解析区域
//   的节点不存在 → 漏检。ensureSyntaxTree 强制解析到文档尾（有界 T 毫秒）并取
//   其返回值；返回 null（无语言 / T 内解析不完）时回退 syntaxTree（不抛错不死等）。
//
// 依赖方向：core/，只 import @codemirror/*，不 import electron / node:* / platform / ui。
// ============================================================================

import { syntaxTree, ensureSyntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

/**
 * 强制解析的有界超时（毫秒）—— atomic-blocks / outline 共用（单一来源）。
 *
 * 取值理由：
 * - 与 @codemirror/language `ensureSyntaxTree` 的默认超时一致（源码 `timeout = 50`），
 *   也是 CM6 生态「同步等解析完成」的惯例上限（forceParsing 用 100，事务工作片用 20）；
 * - 树已完整时 ensureSyntaxTree 走 isDone 短路（零解析开销），只有树不完整时才可能
 *   消耗至多 T 毫秒的同步解析 —— 单次调用最多多阻塞 50ms，用户无感；
 * - 仍解析不完（超大文档 / 极慢机器）时回退 syntaxTree，行为不劣于修复前。
 */
export const ENSURE_PARSE_TIMEOUT_MS = 50

/**
 * 取一棵「尽可能解析完整」的、覆盖全文档的语法树。
 *
 * - 树已完整：isDone 短路，返回与 syntaxTree(state) 同一棵树（零额外开销）；
 * - 树不完整但 T 内解析完：返回解析完成时的最新树（注意：它是 ensureSyntaxTree 的
 *   返回值，不是 LanguageState.tree 快照，故调用方不能再读 syntaxTree）；
 * - 仍解析不完 / 无语言：返回 null → 回退 syntaxTree（不抛错、不死等）。
 */
export function ensureFullTree(state: EditorState): NonNullable<ReturnType<typeof ensureSyntaxTree>> {
  return ensureSyntaxTree(state, state.doc.length, ENSURE_PARSE_TIMEOUT_MS) ?? syntaxTree(state)
}