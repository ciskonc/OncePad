// ============================================================================
// core/syntax/worker-protocol.ts —— M5 L0 Worker 消息协议（方案 v2.1 §6.4.2）
//
// 宿主（analyzer.ts）与经典 Worker（regex-worker.js）之间的结构化克隆纯数据
// 协议。worker 源码自包含零 import（check:arch 扫 core/**/*.js），故协议类型
// 只在此处定义、两侧手工对齐（不共享运行时代码）。
//
// 身份三重校验（B-P0-4 / D-M5-26）：gen（每新建 Worker 递增）+ sessionId（仅在
// 发送 init 时递增）+ 会话级单调 jobId（永不随 Worker 重建归零）+ ruleKey。
// 宿主只接受四者全匹配的消息；旧 Worker/旧会话/已超时任务的迟到消息一律丢弃。
// ============================================================================

import type { WorkerMatch, WorkerStat } from './types'

/** 宿主 → Worker：一次性投递去重后的 unique inline 内容（init 只在
 *  新建 Worker 或 contentHash 变化时发送；同哈希复用不重发）。 */
export interface WorkerInitMsg {
  t: 'init'
  gen: number
  sessionId: number
  contents: string[]
  contentHash: string
}

/** Worker → 宿主：就绪（boot 完成标志；新建 Worker 首次 init 或异哈希重发 init 都等 ready）。 */
export interface WorkerReadyMsg {
  t: 'ready'
  gen: number
  sessionId: number
}

/** 单规则限额（宿主按文档预算计算后传入；§6.4.3）。 */
export interface WorkerRunLimits {
  /** 每 unique content 命中上限（= MAX_MATCHES_PER_TOKEN=200） */
  maxPerContent: number
  /** 本规则 raw 匹配上限（min(MAX_MATCHES_PER_RULE_DOC, 剩余 raw 额度, 剩余加权额度)） */
  maxMatches: number
  /** 本规则捕获 UTF-8 字节上限（min(剩余 raw 捕获额度, 剩余加权捕获额度)） */
  maxCaptureBytes: number
  /** 单个捕获截断长度（字符，= MAX_CAPTURE_LENGTH=512） */
  maxCaptureLen: number
  /** 位置捕获组上限（= MAX_CAPTURE_GROUPS=9） */
  maxGroups: number
}

/** 宿主 → Worker：单规则匹配任务（不含 contents——内容已由 init 投递）。 */
export interface WorkerRunMsg {
  t: 'run'
  gen: number
  sessionId: number
  jobId: number
  ruleKey: string
  pattern: string
  /** 已规范化 flags（u / iu）；worker 内部追加 g（leadGuard 另加 d 取捕获索引） */
  flags: string
  /** N-3：宿主从已校验规则派生（守卫前缀 → 装饰核心取第 1 捕获组） */
  leadGuard: boolean
  limits: WorkerRunLimits
}

/** Worker → 宿主：匹配结果（仅非空 content 的匹配）。 */
export interface WorkerDoneMsg {
  t: 'done'
  gen: number
  sessionId: number
  jobId: number
  ruleKey: string
  /** [contentIndex, [[start, len, captures], ...]]；start/len 为 content 内核心文本 UTF-16 偏移 */
  matches: Array<[number, WorkerMatch[]]>
  /** 每个有命中的 unique content 的 [contentIndex, 原始命中数, 捕获 UTF-8 字节数]（N-1 加权用） */
  stats: WorkerStat[]
  /** raw 合计匹配数（约束 raw 硬额度） */
  matchCount: number
  /** raw 合计捕获 UTF-8 字节 */
  captureBytes: number
  truncated: { perContent: boolean; perRule: boolean; captureBytes: boolean }
}

/** Worker → 宿主：规则执行错（new RegExp 或执行抛错；不含异常明细）。 */
export interface WorkerRuleErrorMsg {
  t: 'rule-error'
  gen: number
  sessionId: number
  jobId: number
  ruleKey: string
}

/** Worker → 宿主全部消息 */
export type WorkerToHostMsg = WorkerReadyMsg | WorkerDoneMsg | WorkerRuleErrorMsg
/** 宿主 → Worker 全部消息 */
export type WorkerToClientMsg = WorkerInitMsg | WorkerRunMsg