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

// ---------------------------------------------------------------------------
// ★ U8 性能（Batch 5 路 U8 / M2 遗留 #7）：超大文档「降频」的树获取
//
// 根因（实测，out/probe-tree.ts / out/bench-decompose.ts，2026-12-20）：
//   - headless / 大文档下 syntaxTree(state) 快照只覆盖初始视口（~3000 字符），
//     对同一 state 反复 ensureFullTree 会**每次重解析**全文档（1 MB 实测 54–67 ms）；
//   - 但 EditorState.update 产生的新 state，其语法树基于上一棵树的 fragment 做
//     增量解析，事务后通常已覆盖全文档（1 MB 实测 tr 后 tree.length === doc.length）；
//   - ≥500 KB 文档在 50 ms 工作片内解析不完（tree.length < doc.length），树节点
//     漏检属 M2 #7 既有降级（atomic-blocks.parse-tree.test.ts「降级安全」已接受）。
//
// 因此「每次按键的扫描」不需要每次强制解析到文档尾：树已完整时直接复用快照
// （isDone 级零开销），仅在不完整时才尝试强制解析 —— 且超大文档（>100 KB）用
// 更小的每事务上限，把「每键至多 50 ms 阻塞」降为「每键至多 LARGE 毫秒」，
// 剩余解析量交给 CM6 parseWorker（真实 EditorView 空闲时）后台补全。
// outline.ts 仍走 ensureFullTree（50 ms，打开大纲的一次性成本，行为不变）。
// ---------------------------------------------------------------------------

/** 超大文档阈值（字符数）：超过后强制解析的每事务上限调低，避免每键阻塞（M2 #7） */
export const LARGE_DOC_THRESHOLD_CHARS = 100_000

/**
 * 超大文档的强制解析每事务上限（毫秒）。
 *
 * 取值理由：显著低于默认 50 ms（CM6 惯例上限），把超大文档「每键同步阻塞」压到
 * 用户无感的个位数毫秒；解析不完时回退当前快照（漏检属既有降级语义，见上）。
 * 不取 0：保留一点同步解析量，让小缺口（差几十行）的文档能在事务内就地补全。
 */
export const ENSURE_PARSE_TIMEOUT_LARGE_DOC_MS = 8

/**
 * ★ U8：「扫描用」树获取 —— 树已完整则零开销复用快照，不完整才强制解析。
 *
 * 与 ensureFullTree 的差别只在「超时按文档大小自适应」+「先查快照短路」：
 * - syntaxTree(state).length >= doc.length：树已完整，直接返回快照（不触发任何解析）；
 * - 否则 ensureSyntaxTree(state, doc.length, T)，T 按 LARGE_DOC_THRESHOLD_CHARS 自适应；
 * - 仍解析不完 / 无语言：回退当前快照（不抛错、不死等；降级语义与 ensureFullTree 一致）。
 *
 * 供 atomic-blocks / image-deco 的 docChanged 增量扫描使用（每次按键不再全文档重解析）。
 */
export function ensureTreeForScan(state: EditorState): NonNullable<ReturnType<typeof ensureSyntaxTree>> {
  const snap = syntaxTree(state)
  if (snap.length >= state.doc.length) return snap
  const timeout =
    state.doc.length > LARGE_DOC_THRESHOLD_CHARS
      ? ENSURE_PARSE_TIMEOUT_LARGE_DOC_MS
      : ENSURE_PARSE_TIMEOUT_MS
  return ensureSyntaxTree(state, state.doc.length, timeout) ?? snap
}