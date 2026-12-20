// ============================================================================
// core/kernel/contracts.ts —— v2 核心契约（设计书 §3.2）
//
// 本文件只定义契约（TypeScript 接口），不含任何实现。
// 实现归属：
//   - IEditorKernel 的 CM6 实现 → core/kernel/cm6/（M0b 引入，M0a 不装依赖）
//   - PlatformPorts 的实现       → platform/electron/（M0b 落盘）
//
// 依赖方向（§3.1）：ui → core ← platform。
// 本文件不得 import electron / node:* / platform/**（check-architecture.mjs 门禁）。
// ============================================================================

import type { FileMeta } from './ports/fs'

// ---------------------------------------------------------------------------
// 基础工具类型
// ---------------------------------------------------------------------------

/** 可释放资源（订阅 / 命令注册 / 监听器的统一句柄） */
export interface Disposable {
  dispose(): void
}

/** 快捷键绑定（CM6 KeyBinding 的结构化镜像，避免 core 依赖 @codemirror/*） */
export interface KeyBinding {
  key: string
  /** macOS 用 Command 替代 Control；shift/alt 修饰 */
  preventDefault?: boolean
  stopPropagation?: boolean
  precondition?: string
}

// ---------------------------------------------------------------------------
// 文件元数据（§3.2 / §9.3 红线①：保真元数据进契约签名）
// ---------------------------------------------------------------------------

export type { FileMeta }

// ---------------------------------------------------------------------------
// 搜索（§3.2 search 契约）
// ---------------------------------------------------------------------------

export interface SearchOptions {
  caseSensitive?: boolean
  regex?: boolean
  wholeWord?: boolean
}

export interface SearchMatch {
  from: number
  to: number
  line: number
}

/** 搜索会话：matches/next/prev/replaceCurrent/replaceAll，内置 navAnchor 语义 */
export interface SearchSession extends Disposable {
  readonly matches: ReadonlyArray<SearchMatch>
  next(): SearchMatch | null
  prev(): SearchMatch | null
  replaceCurrent(text: string): boolean
  replaceAll(text: string): number
  /**
   * ★ M2-e：设置导航锚点（navAnchor 下沉通道）。
   * next/prev 以 anchor 为起点查找（next=from>anchor 第一个，prev=from<anchor 最后一个，均回卷）。
   * UI 侧 useSearchReplace 维护 navAnchor 状态（首次搜索 caret-based 定位、resetNavAnchor 后
   * 的 caret 回退、U12 换词对齐），必须能把锚点同步给会话，否则会话 next/prev 起点与 UI
   * 当前定位错位（首次 next 空转 / caret 回退失效）。纯增量方法，不改 next/prev 语义。
   */
  setAnchor(pos: number): void
}

// ---------------------------------------------------------------------------
// 大纲（§3.4：替代 App.tsx:2143 正则；M0b 基于 Lezer tree）
// ---------------------------------------------------------------------------

export interface OutlineItem {
  line: number
  level: number
  text: string
}

// ---------------------------------------------------------------------------
// 行首序号建议（§3.4：承载 feature/sequence.ts 的 9 种模式）
// ---------------------------------------------------------------------------

/** 行首前缀建议：prefix=建议插入的前缀，kind 供 UI 决定展示形态 */
export interface Prefix {
  prefix: string
  kind: 'number' | 'bullet' | 'cjk' | 'letter' | 'circle'
}

// ---------------------------------------------------------------------------
// 扩展与特性探测（§10 声明式语法包 / §7 静默懒加载的接缝）
// ---------------------------------------------------------------------------

/** 声明式扩展（M5 语法包 / M0b 起注册入口；M0a 只留类型） */
export interface EditorExtension {
  id: string
  /** 扩展初始化（注册 markdown-it 规则 / CM6 插件等，M0b+ 实现） */
  setup?(ctx: unknown): void
}

/** 文档特性集合（§7 静默懒加载的特征探测结果；§7.1 六项，M0a 只留类型） */
export interface FeatureSet {
  /** 存在图片引用 ![...](...) 或 <img> */
  hasImage: boolean
  /** 存在图表 fence（mermaid / plantuml 等） */
  hasDiagram: boolean
  /** 存在数学公式（$$...$$ 或 $...$） */
  hasMath: boolean
  /** 存在 Markdown 表格 */
  hasTable: boolean
  /** 命中已装载的声明式语法包贡献点 */
  hasPluginSyntax: boolean
  /** 存在指向本地文件的图片（需加载图片解码器 / lightbox） */
  hasLocalAsset: boolean
}

// ---------------------------------------------------------------------------
// 编辑内核契约（§3.2 审查修订版）
//
// 相对 v2.0 的变化：
//   ① FileMeta 进 open()，红线①从口号变成签名约束；
//   ② 补齐 6 项现有能力（搜索 / 大纲 / 命令注册 / 行首建议 / dirty / 滚动语义）；
//   ③ 删除"渲染内核可替换"承诺与自有 Decoration 中间表示 —— CM6 是终态内核。
// ---------------------------------------------------------------------------

export interface IEditorKernel {
  /** 打开文档：保真元数据（encoding/eol/bom）随文本一起进契约（§9.3） */
  open(doc: { text: string; meta: FileMeta }): void
  getText(): string
  /** 应用增量补丁（M0b CM6 transaction 批量封装） */
  applyPatch(patches: Array<{ from: number; to: number; text: string }>): void
  dirty(): boolean
  search(q: string, o: SearchOptions): SearchSession
  getOutline(): OutlineItem[]
  registerCommand(id: string, run: () => void, binding?: KeyBinding): Disposable
  /** 行首序号建议回调：承载 core/feature/sequence.ts 的 9 种模式 */
  onLinePrefixSuggestion(cb: (line: string) => Prefix | null): Disposable
  /** 滚动语义：聚焦某行（viewportFrac=目标视口位置 0~1，highlightMs=高亮时长）。
   *  ★ D2：目标行落在原子块（mermaid/表格/数学）内时光标避让到块外 —— 程序性定位
   *  （模式切换恢复阅读位置 / 大纲跳转）不应误触发 U5 cursor reveal 使渲染块变源码；
   *  用户主动点入块内（原生 selection）不受影响，reveal 编辑语义保留。 */
  focusLine(line: number, opts?: { viewportFrac?: number; highlightMs?: number }): void
  /** 编辑模式：source=源码 / live=装饰渲染（§4.3 decoration, never transformation） */
  setMode(mode: 'source' | 'live'): void
  registerExtension(ext: EditorExtension): Disposable
  detectFeatures(): FeatureSet
  dispose(): void
}

// ---------------------------------------------------------------------------
// 平台端口汇总（§3.2）
//
// 8 个端口的接口定义在 core/kernel/ports/*.ts（契约归 core 所有，
// platform 层 implements 它们；依赖方向 ui → core ← platform）。
// platform/ports.ts 提供平台侧再导出入口。
// ---------------------------------------------------------------------------

import type {
  FsPort,
  WindowPort,
  OsPort,
  StorePort,
  PrintPort,
  AssetStorePort,
  ClockPort,
  LoggerPort,
} from './ports'

export type {
  FsPort,
  WindowPort,
  OsPort,
  StorePort,
  PrintPort,
  AssetStorePort,
  ClockPort,
  LoggerPort,
}

export interface PlatformPorts {
  /** 外部文本文件：read→{text,meta} / writeAtomic(text,meta) / watch→origin（§3.2） */
  fs: FsPort
  /** 窗口控制 / 状态 / 外观（WCO）/ 窗口事件 */
  window: WindowPort
  /** 系统能力：外链 / 资源管理器 / 字体 / 剪贴板 / 自启 / 应用信息 */
  os: OsPort
  /** 统一 KV + schema：收敛 30+ 设置类 IPC 与应用内部数据持久化（§3.4） */
  store: StorePort
  /** PDF 打印编排（M6 落实现；现有 handler 面为空，接口先行） */
  print: PrintPort
  /** 图片内部图库（M3 落实现；接口先行） */
  assets: AssetStorePort
  /** 时钟 / 节拍（autosave 防抖、外部变更轮询等） */
  clock: ClockPort
  /** 日志：错误 / 调试日志的写入、读取、清空 */
  logger: LoggerPort
}