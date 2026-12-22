import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import * as path from 'node:path'
import * as ts from 'typescript'

// ============================================================================
// ★ M1 收尾：主进程/预加载脚本纳入类型门禁（配置详见 tsconfig.electron.json 头注释）
//
// 背景：`npm run build` = `tsc && vite build`，其中 tsc 只检查 src/（渲染层）。
// electron/main.ts 与 electron/preload.ts 从不在类型检查范围内（vite-plugin-electron
// 用 esbuild 打包主进程，esbuild 同样不做类型检查），主进程类型写错构建照样通过。
//
// 本插件在 `vite build` 阶段用 tsconfig.electron.json（独立 Node 上下文：lib 无 DOM、
// types 仅 node，与渲染层 DOM 上下文隔离）对 electron/ 驱动 `tsc --noEmit`，
// 存在类型错误即抛异常中止构建 —— 实现"electron/ 出现类型错误时 npm run build 失败"。
//
// 为何不改 package.json 的 scripts：该文件含不可提交的本地补丁，故门禁经 vite 配置
// 接入既有 `tsc && vite build` 链条（tsc 管渲染层，本插件管主进程/预加载）。
// 仅 build 生效（apply: 'build'），`npm run dev` 不受影响、不增加 dev 启动开销。
// ============================================================================
function electronTypeCheck(): Plugin {
  return {
    name: 'oncepad:electron-typecheck',
    apply: 'build',
    buildStart() {
      const root = process.cwd()
      const configPath = path.join(root, 'tsconfig.electron.json')
      const host: ts.FormatDiagnosticsHost = {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => root,
        getNewLine: () => '\n',
      }
      const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile)
      if (error) {
        throw new Error(ts.formatDiagnostic(error, host))
      }
      const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root)
      const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true })
      const diagnostics = ts.getPreEmitDiagnostics(program)
      if (diagnostics.length > 0) {
        throw new Error(
          `[oncepad] electron/ 类型检查未通过（${diagnostics.length} 个错误）：\n` +
          ts.formatDiagnostics(diagnostics, host),
        )
      }
    },
  }
}

export default defineConfig({
  // v2 清理（设计书 §15）：vite-plugin-electron-renderer 为空转依赖（仅贡献 base:'./'），
  // 已删除；其唯一作用直接写进此处。删除后 npm run build 仍产出相对路径资源（file:// 可用）。
  base: './',
  build: {
    outDir: 'dist-renderer',
    // KaTeX woff2 fonts must be inlined as data URIs for self-contained export documents.
    // Vite 5.4: `?inline` has no effect on glob assets; a path-scoped limit fixes that
    // without touching the default 4 KB rule for other assets (verified in Docker, 2026-12-22).
    assetsInlineLimit: (filePath) => (filePath.includes('katex/dist/fonts/') ? true : undefined),
    // ★ M4-a：mermaid 分包策略（实证修订方案 §2.3 M4-a #2 的 manualChunks 写法）。
    //
    //   方案原要求「manualChunks 显式拆 mermaid 独立 chunk」。实测（2026-12-20，
    //   容器 node:24-bookworm-slim，本工作树）发现：manualChunks 无论对象形式
    //   { mermaid: ['mermaid'] } 还是函数形式，凡**显式命名** mermaid chunk，vite
    //   都会向 index.html 注入 <link rel="modulepreload" href="./assets/mermaid-*.js">，
    //   使该 chunk 被 size-gate 计入首屏关键路径 —— 对象形式首屏 gzip 534.28 KB、
    //   函数形式 1196.96 KB，均超 450 KB 阈值；且函数形式把 mermaid 内部的图型
    //   懒加载（flowDiagram/sequenceDiagram 等原生动态分包）强制合并成 3.1 MB
    //   单 chunk，反而破坏 mermaid 11 的原生分包。
    //
    //   移除 manualChunks 后：mermaid 仅经动态 import('mermaid') 与
    //   import('./lib/mermaid-renderer') 引用（App.tsx LAZY_LOADERS + CodeMirrorEditor
    //   effect），rollup 自然分包为独立**动态** chunk（mermaid.core-*.js 等），
    //   index.html 不引用该 chunk、无 modulepreload；size-gate 实测首屏 gzip
    //   357.66 KB ≤ 450 KB 通过（基线 356.38 KB，增量约 1.3 KB 为入口静态新增的
    //   lib/lazy-load-convergence 等极小模块）。
    //
    //   结论：纯动态 import 自然分包即达成方案「mermaid 独立 chunk + 不进首屏关键
    //   路径 + size-gate ≤ 450 KB」的目标（方案 P2-3 口径：动态 import 带括号被
    //   size-gate 正则排除）；manualChunks 显式命名反而是触发 modulepreload 注入、
    //   破坏该目标的根因。故此处**不使用** manualChunks，保留 vite 默认分包。
  },
  plugins: [
    react(),
    electronTypeCheck(),
    electron([
      {
        entry: 'electron/main.ts',
        onstart(args) {
          args.startup()
        },
        vite: {
          build: {
            rollupOptions: {
              external: ['font-list', 'uuid'],
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(args) {
          args.reload()
        },
      },
    ]),
  ],
})
