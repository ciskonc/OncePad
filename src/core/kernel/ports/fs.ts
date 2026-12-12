// ============================================================================
// core/kernel/ports/fs.ts —— FsPort：外部文本文件端口
//
// 能力面覆盖（electron/main.ts 现有 IPC handler 对照）：
//   - 'open-file'      (main.ts:2591)  → read()
//   - 'reload-file'    (main.ts:2662)  → read()
//   - 'save-file'      (main.ts:2617)  → writeAtomic()
//   - 'save-file-as'   (main.ts:2711)  → pickSavePath() + writeAtomic()
//   - 'open-file-dialog'(main.ts:2676) → pickOpenFile()
//   - 'file:external-change' 事件 + main.ts:290-298 文件监听 500ms 盲窗
//                                        → watch()（§3.4：事件带 origin，写入快照比对判定 self/external）
//
// §9.3 红线①：read 返回 { text, meta: FileMeta }，writeAtomic 按 meta 还原写回；
// meta.encoding === 'unknown' 时禁止静默写回（调用方必须先走 UI 选编码）。
// ============================================================================

import type { Disposable } from '../contracts'

/** 文件编码（§3.2 FileMeta.encoding；'unknown' 不允许出现在 FileMeta 中） */
export type FileEncoding = 'utf-8' | 'gbk' | 'utf-16le' | 'latin1'

/** 行尾风格 */
export type Eol = 'lf' | 'crlf'

/** 保真元数据（§3.2）：encoding / eol / bom 三元组 */
export interface FileMeta {
  encoding: FileEncoding
  eol: Eol
  bom: boolean
}

/** watch 事件来源：'self'=本应用写入触发 / 'external'=外部进程修改 */
export type WatchOrigin = 'self' | 'external'

export interface FsReadResult {
  /** 解码后的文本（BOM 已剥离；行尾保持原样，由 meta.eol 记录） */
  text: string
  meta: FileMeta
  /** 探测置信度说明（'bom' | 'strict-utf8' | 'icu-gbk' | 'ascii' | 'fallback'），供 UI 提示 */
  probe: string
  /**
   * ★ M0a 审查 P2-6：承接现有 'reload-file'（types.d.ts:195 返回 {content?, mtimeMs?}）
   * 的 mtimeMs —— 外部变更检测用它比对"文件是否被我改过"，缺了会导致
   * 外部改动被误判为自身写入。字段名沿用既有 IPC 的 mtimeMs。
   */
  mtimeMs?: number
}

export interface FsWriteResult {
  success: boolean
  /** 失败原因使用枚举码，不用中文字面量（§3.3） */
  code?: 'ENOENT' | 'EACCES' | 'EPERM' | 'UNKNOWN_ENCODING' | 'BUSY' | string
}

export interface FsWatchEvent {
  filePath: string
  origin: WatchOrigin
  /** 兼容现有 'file:external-change' 事件的 eventType（change/rename） */
  eventType: string
}

export interface FsPort {
  /** 读取文件并探测编码/行尾/BOM（替代 main.ts:2606 的 readFileSync(path,'utf-8') 盲读） */
  read(filePath: string): Promise<FsReadResult | null>
  /** 原子写入：按 meta 还原行尾/编码/BOM；meta.encoding='unknown' 必须拒绝（返回 UNKNOWN_ENCODING） */
  writeAtomic(filePath: string, text: string, meta: FileMeta): Promise<FsWriteResult>
  /** 系统打开文件对话框，返回读取结果（含 FileMeta） */
  pickOpenFile(): Promise<FsReadResult & { fileName: string; filePath: string } | null>
  /** 系统另存为对话框，仅返回用户选择的路径（null=取消） */
  pickSavePath(suggestedName?: string): Promise<string | null>
  /** 监听文件变更：事件带 origin（self/external），watcher 按 filePath 全局去重（§3.4） */
  watch(filePath: string, cb: (e: FsWatchEvent) => void): Disposable
}