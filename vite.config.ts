import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'

export default defineConfig({
  build: {
    outDir: 'dist-renderer',
    // v1.3.2 热修：生产环境渲染层经 file:// 加载，而 file:// 的 origin 为 null，
    // ES module 脚本与带 crossorigin 的样式表会被 CORS 直接拦掉 → 打包版白屏。
    // 改为产出经典脚本（iife + 单 chunk），并去掉 HTML 上的 crossorigin。
    rollupOptions: {
      output: {
        format: 'iife',
        inlineDynamicImports: true,
      },
    },
    modulePreload: false,
  },
  plugins: [
    react(),
    {
      // v1.3.2 热修：Vite 给 script/link 打上 crossorigin，file:// 下同样触发 CORS 拦截；
      // 产物已是真 IIFE（无 import/export/import.meta），去掉 type="module" 即可作经典脚本加载；
      // 经典脚本在 <head> 内会立即执行（module 本是隐式 defer），故须显式加 defer，
      // 否则 React 挂载时 #root 尚未解析（React error #299）。
      name: 'oncepad-strip-crossorigin',
      enforce: 'post',
      transformIndexHtml: {
        order: 'post',
        handler(html: string) {
          return html
            .replace(/\s+crossorigin(="[^"]*")?/g, '')
            .replace(/\s+type="module"/g, '')
            .replace(/<script(\s+)(src="[^"]*")>/g, (m, sp, src) =>
              m.includes(' defer') ? m : `<script${sp}defer ${src}>`)
        },
      },
    },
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
    renderer(),
  ],
})
