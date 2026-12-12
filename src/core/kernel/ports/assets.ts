// ============================================================================
// core/kernel/ports/assets.ts —— AssetStorePort：图片内部图库端口
//
// 现状对照：现有 82 个 IPC handler 中没有图片类 handler —— 本端口为设计书
// §9（图片：加载、插入与管理）与 M3 里程碑预留，接口先行。
// 存储约定（§9.1）：内部便签图片存 userData/assets/<noteId>/，
// 文档内写内部引用 oncepad-img://（协议注册在 platform/electron，M3）。
// ============================================================================

/** 图片保存结果：返回可写入文档的内部引用 URI */
export interface AssetSaveResult {
  success: boolean
  /** oncepad-img:// URI（成功时） */
  uri?: string
  code?: 'EACCES' | 'READONLY_DIR' | 'TOO_LARGE' | 'UNSUPPORTED_TYPE' | string
}

export interface AssetStorePort {
  /** 保存一张图片到内部图库，返回文档内引用 URI */
  saveAsset(noteId: string, data: Uint8Array, ext: string): Promise<AssetSaveResult>
  /** 按内部 URI 读取图片字节（oncepad-img:// 协议 handler 的数据源） */
  loadAsset(uri: string): Promise<Uint8Array | null>
  /** 列出某便签图库中的全部资源 URI */
  listAssets(noteId: string): Promise<string[]>
  /** 删除资源（笔记删除时的回收站联动，M3） */
  deleteAsset(uri: string): Promise<boolean>
}