// ============================================================================
// platform/electron/index.ts —— Electron 平台实现（设计书 §3.1 platform/electron/）
//
// M0a：占位。M0b 落地：
//   - 主进程按域分模块实现 PlatformPorts 的 8 个端口（§3.4：main.ts 82 handler
//     按域收敛；设置类进 StorePort）；
//   - preload 桥接、自定义协议（oncepad-img://，M3）、CSP 注入（M0b，§10.5）；
//   - 文件 IO 走 FsPort（read 返回 FileMeta，替代 main.ts:2606 盲读）；
//   - 文件监听带 origin（self/external），替代 main.ts:290-298 的 500ms 盲窗。
//
// 本目录是 platform 层中**唯一允许** import electron / node:* 的位置
// （check-architecture.mjs 门禁：core/** 禁 electron/node:*/../platform/）。
// ============================================================================

export const PLATFORM_ELECTRON_NOTE =
  'M0a: placeholder. Electron implementations of PlatformPorts land in M0b ' +
  '(see docs/architecture-v2-design.md §3.1 / §3.4 / §16).'