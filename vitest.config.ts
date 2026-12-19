import { defineConfig } from 'vitest/config'

// OncePad v2 测试基建（设计书 §16 M0a / §20.4 P2）
// - 默认 node 环境（core 是平台无关纯逻辑）；
// - 需要 DOM 的测试（markdown/DOMPurify）在文件头用 `// @vitest-environment jsdom` 切换；
// - 测试文件 collocated 于源码旁（src/**/*.test.ts），vite build 不会打包它们
//   （tsconfig noEmit，tsc 仅类型检查；vite 从 index.html 入口按需 tree-shake）。
export default defineConfig({
  test: {
    environment: 'node',
    // jsdom 缺失的 Range 几何方法在此补齐（node 环境的测试不受影响）；详见该文件头注释
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist-renderer/**', 'dist-electron/**', 'release/**'],
  },
})