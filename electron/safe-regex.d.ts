// ============================================================================
// electron/safe-regex.d.ts —— safe-regex 模块类型声明（主进程）
//
// safe-regex@2.1.1 无自带 .d.ts；本声明供 tsconfig.electron.json（main.ts 静态
// import）使用。esModuleInterop 已启用，`import safeRegex from 'safe-regex'`
// 对 `export =` 合成 default 可行。仅校验期使用（syntax-store 注入），运行时
// 预览/分析路径零调用。
// ============================================================================

declare module 'safe-regex' {
  interface SafeRegexOptions {
    /** 重复展开启发式上限（safe-regex 内部） */
    limit?: number
  }
  /** 返回 true 表示正则无灾难性回溯风险；false 或抛错视为不安全 */
  function safeRegex (re: RegExp, opts?: SafeRegexOptions): boolean
  export = safeRegex
}