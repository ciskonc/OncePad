// ============================================================================
// lib/safe-regex.d.ts —— 渲染层 safe-regex 模块类型声明（M5-3）
//
// safe-regex@2.1.1 无自带 .d.ts；本声明供 tsconfig.json（include ["src"]）使用，
// 使 lib/syntax-validate.ts 的 dynamic import('safe-regex') 通过类型检查。
// 主进程侧的等价声明在 electron/safe-regex.d.ts（tsconfig.electron.json include
// electron/**）；两个 tsconfig 的 include 不重叠，ambient 声明互不冲突。
//
// 仅校验期懒加载使用（编辑器「校验」/保存前）；运行时预览/分析路径零调用。
// 渲染层**静态** import 图不得含 safe-regex（门禁见 lib/syntax-deps.test.ts）。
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