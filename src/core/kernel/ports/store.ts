// ============================================================================
// core/kernel/ports/store.ts —— StorePort：统一 KV + schema 存储端口
//
// 设计书 §3.2/§3.4：「store 统一 KV+schema，收敛 30+ 设置类 IPC」。
// 现有 82 个 handler 中的设置类与应用内部数据类全部收敛到本端口的 5 个泛化方法：
//
// 【设置类 → get/set】（30+ 个 handler）
//   'get-config' (main.ts:1853)                                  → get('config')
//   'set-shortcut' / 'set-local-shortcut' (1857/1867)            → set('shortcuts.*')
//   'set-always-on-top' (1884) / 'set-close-last-window-behavior' (1895)
//   'set-indent' (1904) / 'set-font-en' / 'set-font-cn' / 'set-font-size'
//   / 'set-font-split' / 'set-ui-scale' / 'set-language' (1923-1964)
//   'set-draft-ttl-days' (2131) / 'set-blur-to-hide' (2184)
//   'set-show-system-window' (2192) / 'set-show-line-numbers' (2242)
//   / 'set-line-number-mode' (2250) / 'set-editor-line-height' (2258)
//   / 'set-editor-padding' (2266) / 'set-show-minimap' (2274)
//   / 'set-navbar-button' (2381) / 'set-show-debug-tab' (2407)
//   / 'set-enable-sequence-suggestion' (2282) / 'set-seq-accept-mode' (2290)
//   / 'set-link-click-behavior' (2299) / 'set-default-workspace' (2493)
//
// ★ M0a 审查 P2-7：'get-file-association-groups'(2307) / 'set-file-association-group'(2321)
//   已移出本端口 —— 它们有 Windows 注册表副作用（reg add/delete），属**系统域**，
//   归 OsPort（见 ports/os.ts 的 getFileAssociationGroups / setFileAssociationGroup）。
//   本端口只存"启用了哪些分组 id"的状态。
//
// 【应用数据类 → list/upsert/remove/get】
//   笔记：'get-notes'(2034) 'get-note'(2054) 'save-note'(2059) 'save-note-sync'(2065)
//         'delete-note'(2076) 'pin-note'(2082) 'set-note-pinned'(2093)
//         'search-notes'(2568)
//   ★ 'save-note-sync'(2065) 是**同步**写（beforeunload 路径，v1.1.2 Bug S-1 修复），
//     由 setSync() 承接，见下方接口注释。
//   回收站：'get-trash-notes'(2107) 'restore-note'(2112)
//           'permanently-delete-note'(2118) 'empty-trash'(2124)
//   工作区：'get-workspaces'(2416) 'create-workspace'(2421) 'delete-workspace'(2436)
//           'rename-workspace'(2462) 'update-workspace-icon'(2473) 'move-note-to-workspace'(2483)
//   标签：'get-tags'(2504) 'create-tag'(2509) 'delete-tag'(2524)
//         'rename-tag'(2544) 'update-tag-color'(2555)
//   历史：'get-history'(1816) 'save-to-history'(1820) 'delete-history-entry'(1837) 'sync-text'(1848)
//   最近文件：'add-recent-file'(2647) 'get-recent-files'(2652) 'clear-recent-files'(2656)
//
// schema 校验（§3.3「外部输入经 schema 校验」）：M0b 起在 platform 实现中接入
// AppConfig / Note 等模型的校验器；接口层先以泛型 T 表达。
// ============================================================================

export interface StorePort {
  /** 读单个值（配置 / 单条记录）；key 为点分层级（如 'config.indentSize'）或集合键 */
  get<T>(key: string): Promise<T | null>
  /** 写单个值；实现侧做 schema 校验与原子落盘 */
  set<T>(key: string, value: T): Promise<boolean>
  /**
   * ★ M0a 审查 P1-1：**同步**写单个值。
   * 供 beforeunload 等"窗口即将关闭、异步写会丢"的路径使用 —— v1 的
   * 'save-note-sync'（preload.ts:31 → ipcRenderer.sendSync → main.ts:2065，
   * 注释明言"beforeunload 场景，避免异步保存未完成窗口已关闭"）正是为此。
   * 若 M0b 收敛时只保留异步 set()，会丢掉"关窗不丢数据"的能力（v1.1.2 Bug S-1 修复）。
   * 实现约束：sandbox preload 下 sendSync 可用（现有 v1 已在用），但**会阻塞**，
   * 因此只允许在卸载路径调用，不可用于常规写入。
   */
  setSync<T>(key: string, value: T): boolean
  /** 删除单个值 */
  remove(key: string): Promise<boolean>
  /** 读取集合并可选过滤（笔记/工作区/标签/历史/最近文件/回收站的列表查询） */
  list<T>(collection: string, filter?: Partial<T>): Promise<T[]>
  /** 集合写入（新增或按 id 更新），返回写入后的集合快照（兼容现有 handler 的返回形态） */
  upsert<T extends { id?: string }>(collection: string, item: T): Promise<T[]>
}