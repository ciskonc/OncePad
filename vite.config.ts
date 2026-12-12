import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'

export default defineConfig({
  // v2 清理（设计书 §15）：vite-plugin-electron-renderer 为空转依赖（仅贡献 base:'./'），
  // 已删除；其唯一作用直接写进此处。删除后 npm run build 仍产出相对路径资源（file:// 可用）。
  base: './',
  build: {
    outDir: 'dist-renderer',
  },
  plugins: [
    react(),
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
