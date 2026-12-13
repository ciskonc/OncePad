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
