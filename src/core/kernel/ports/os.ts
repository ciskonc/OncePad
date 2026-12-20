// ============================================================================
// core/kernel/ports/os.ts —— OsPort：系统能力端口
//
// 能力面覆盖（electron/main.ts 现有 IPC handler 对照）：
//   - 'open-external'      (main.ts:2752) → openExternal()（系统默认浏览器）
//   - 'show-file-in-folder'(main.ts:2788) → showItemInFolder()（资源管理器高亮选中）
//   - 'open-logs-folder'   (main.ts:2773) → openPath(logsDir)
//   - 'get-logs-path'      (main.ts:2800) → logsPath()
//   - 'get-system-fonts'   (main.ts:1911) → getSystemFonts()（font-list 库）
//   - 'get-app-info'       (main.ts:2737) → getAppInfo()
//   - 'copy-to-clipboard'  (main.ts:1844) → copyToClipboard()
//   - 'set-auto-launch'    (settings/ipc-settings.ts:212) → setAutoLaunch()
//     （开机自启=系统集成；★ Batch 4 路 F1 注释订正：旧 handler 已并入 settings 域，
//      原引 main.ts:2169 过时，实际执行器为 ipc-settings APPLIERS.autoLaunch）
// ============================================================================

/** 应用信息（'get-app-info' 返回值，关于对话框使用） */
export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
}

export interface OsPort {
  /** 用系统默认浏览器打开外部链接（避免在 Electron 内部打开） */
  openExternal(url: string): Promise<boolean>
  /** 在系统文件管理器中显示文件（高亮选中）；目录打开走 openPath */
  showItemInFolder(filePath: string): Promise<boolean>
  /** 打开目录（日志文件夹等）；返回是否成功 */
  openPath(dirPath: string): Promise<boolean>
  /** 日志存储路径（设置界面显示；与 LoggerPort.logsPath 同值，此处供 OS 域使用） */
  logsPath(): string
  /** 枚举系统字体（font-list） */
  getSystemFonts(): Promise<string[]>
  /** 应用 / 运行时信息 */
  getAppInfo(): Promise<AppInfo>
  /** 写入剪贴板 */
  copyToClipboard(text: string): Promise<void>
  /** 开机自启开关（hidden=登录时最小化） */
  setAutoLaunch(enabled: boolean, hidden: boolean): Promise<boolean>
  /**
   * ★ M0a 审查 P2-7：文件关联（Windows 注册表副作用）归**系统域**而非存储域。
   * 现状 'get-file-association-groups'(main.ts:2307) / 'set-file-association-group'(main.ts:2321)
   * 会执行 `reg add/reg delete`（main.ts:2321-2351），不是纯 KV 写入。
   * StorePort 只存"启用了哪些分组 id"的状态，注册表副作用由本端口承接。
   */
  getFileAssociationGroups(): Promise<FileAssociationGroup[]>
  setFileAssociationGroup(groupId: string, enabled: boolean): Promise<{ success: boolean; error?: string; detail?: string }>
}

/** 文件关联分组（Windows 注册表关联；平台层定义具体分组列表） */
export interface FileAssociationGroup {
  id: string
  name: string
  extensions: string[]
  enabled: boolean
}