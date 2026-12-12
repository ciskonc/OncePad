# OncePad v2 重构 · M0a 实施记录

> 规格来源：`docs/architecture-v2-design.md`（重点 §3.1 分层 / §3.2 契约 / §3.3 模块化硬约束 / §3.4 能力映射 / §9.3 保真保存 / §14 国际化 / §16 里程碑 M0a 行 / §17 风险）。
> 本文记录 M0a 里程碑的实际落地内容、对应章节、验证结果与已知延后项。

## 概要

M0a 落地 v2 重构的**骨架层**：三层目录骨架、核心契约与平台端口接口、纯函数模块迁移、测试基建（vitest）、三个可执行门禁脚本、依赖清理与语言包动态加载。**编辑器内核（textarea → CodeMirror 6）不在本次范围**（M0b）。

硬约束遵守情况：每一步 `npm run build` 通过；既有功能不回归（产物入口行为不变）；迁移采用「移动 + 兼容再导出」；未触碰 9 个既有未提交改动（`package.json` 的 `allowScripts` 补丁等保持原样，仅在其上叠加必要改动）；门禁脚本真实可执行（已逐项制造违规验证拦截）；`core/` 内无 Electron / node 内置依赖；未引入 CM6 或预算外重量依赖。

## 范围边界

| 项 | 本里程碑处置 | 归属 |
|---|---|---|
| 编辑器内核 textarea → CM6 | 不做（仅落 `IEditorKernel` 契约定义） | M0b |
| CM6 往返基准实测 | 不做（以纯字符串往返 + 编码探测替代，诚实标注） | M0b |
| `FileMeta` 落盘（读写真正按编码还原） | 仅落算法与契约，未接 IPC | M0b |
| App.css 接入 schemes.ts 生成 | 仅落数据源与生成函数 + 一致性单测 | M1 |
| 只读全量 HTML 预览删除 | 不做 | M2 |
| CSP 注入 / Electron 升级 | 不做 | M0b |

## 一、三层骨架与端口契约（§3.1 / §3.2）

目录骨架（`src/src/` 下新建，未破坏现有 `App.tsx` 等）：

```
core/      平台无关内核
  kernel/contracts.ts        IEditorKernel / PlatformPorts / FileMeta 等契约（只定义，不实现）
  kernel/ports/*.ts          8 个端口接口（fs/window/os/store/print/assets/clock/logger）
  model/index.ts             数据模型单一数据源
  markdown/index.ts          markdown-it 管线 + mermaid/KaTeX 懒加载入口占位
  feature/{sequence,notes,format}.ts   纯函数
  theme/schemes.ts           9 套配色唯一数据源 + 生成函数
  syntax/ export/ config/ util/        占位 / 编码工具
platform/  平台适配层
  ports.ts                   平台侧端口再导出入口
  electron/index.ts          占位（M0b 落 PlatformPorts 实现）
ui/        渲染层占位（现有 App.tsx / components / hooks / styles / locales 暂留原位，M0b 再迁）
```

**依赖方向**（§3.1）：`ui → core ← platform`。端口契约归 `core/kernel/ports/` 所有，`platform/ports.ts` 仅再导出，避免 core 反向依赖 platform（由 `check-architecture.mjs` 门禁强制）。

**端口能力面**：每个端口文件头部注释列出其覆盖的现有 IPC handler 清单（对照 `electron/preload.ts` 与 `electron/main.ts` 的 82 个 handler）。设置类 30+ IPC 收敛进 `StorePort` 的泛化 KV 方法（§3.4）；窗口控制 11 个 handler 收敛为 `WindowPort` 的 5 个方法。`print` / `assets` / `clock` 现有 handler 面为空，为 M6 / M3 / autosave 预留（接口先行）。

## 二、模块迁移（移动 + 兼容再导出）

| 原路径 | 新路径 | 旧路径处置 |
|---|---|---|
| `lib/sequence.ts` | `core/feature/sequence.ts` | 再导出（`export *`） |
| `lib/notes.ts` | `core/feature/notes.ts`（import 改指 `../model`） | 再导出 |
| `lib/format.ts` | `core/feature/format.ts`（移除未用的 i18next 类型 import） | 再导出 |
| `lib/markdown.ts` | `core/markdown/index.ts`（导出签名不变 + 懒加载入口占位） | 再导出 |
| `types.d.ts` 数据模型 | `core/model/index.ts` | `types.d.ts` 改 `import type` + `export type` 再导出 |

既有 `import ... from './lib/xxx'` 与 `from '../types'` 写法保持不变，无需一次性大改。`core/markdown` 按 §8.1/§8.2 预留 `createMermaidLoader` / `createKatexLoader` 懒加载入口（仅接口与占位，未引依赖，调用即抛错防止误用）。

## 三、测试基建（§16 M0a / §20.4 P2）

- 引入 **vitest@3 + jsdom@25**（devDependencies），`vitest.config.ts`（默认 node 环境，DOM 测试以 `// @vitest-environment jsdom` 按需切换），`npm test` 可跑。
- 测试文件 collocated 于源码旁（`src/**/*.test.ts`），`tsconfig` 为 `noEmit`、vite 从 `index.html` 入口 tree-shake，测试文件不进生产产物。
- **共 5 个测试文件 / 88 个用例全绿**：
  - `core/util/encoding.test.ts`（32）—— 编码探测 + 字符串级保真往返基准；
  - `core/theme/schemes.test.ts`（15）—— 生成变量与 App.css `html.scheme-*` 块逐项一致；
  - `core/feature/sequence.test.ts`（25）—— 9 种序号模式迁移回归；
  - `core/markdown/render.test.ts`（11，jsdom）—— 渲染管线不回归 + 懒加载占位；
  - `i18n.test.ts`（5）—— 语言包动态加载与 `t()` 取值。

**往返基准边界（诚实标注）**：M0a 不引入 CM6，本轮往返基准 = 纯字符串 `decode→encode` 往返 + 编码探测，验证 §9.3「字符串级还原」算法本身；§20.4 P2 中「CM6 `doc.toString()` 必规范化行尾 / BOM 保留」的断言留 M0b 在真实 CM6 上复验。

**编码探测**（`core/util/encoding.ts`，§9.3 三级判定）：BOM 签名 → 严格 UTF-8（`fatal:true`）→ ICU GBK（`fatal:true`）→ `unknown`。覆盖 UTF-8 / UTF-8-BOM / UTF-16LE（含无 BOM 安全失败）/ GBK / ASCII / 二进制 / 空文件。**硬规则**：`unknown` 禁止静默写回 —— `FileMeta.encoding` 类型不含 `unknown`（类型级拦截）+ `canWriteBack` 返回 false + `toFileMeta` / `encodeWithMeta` 抛错（运行级拦截）。

## 四、门禁脚本（§3.3，均加入 `package.json` scripts）

| 脚本 | 命令 | 检查内容 |
|---|---|---|
| `scripts/check-locales.mjs` | `npm run check:locales` | 11 份语言包 key 集合一致 + `{{占位符}}` 一致；违规 exit 1 |
| `scripts/size-gate.mjs` | `npm run size:gate` | 首屏关键 chunk（入口 + 静态依赖，不含懒加载）gzip level 9 总和 ≤ 450 KB；超限 exit 1 |
| `scripts/check-architecture.mjs` | `npm run check:arch` | ① core 禁 import electron/node:*/platform/ui；② 色值仅允许 `core/theme/schemes.ts`（M0a 对 core 严格，渲染层留 M1）；③ 渲染层禁中文字面量（豁免集 + 已知债务基线，拦新增） |

**拦截验证**（故意制造违规，确认 exit 1 后恢复）：
- `check-architecture`：临时注入 core 违禁 import + 色值 + 渲染层中文 → 三项全部报违规、exit 1 → 删除临时文件；
- `check-locales`：临时给 `en.json` 注入多余 key → 报「en 多出 1 个 key」、exit 1 → 备份恢复（git diff 确认无改动）；
- `size-gate`：临时改阈值为 1 KB → 报「173.10 KB > 1 KB」、exit 1 → 恢复 450 KB 后重跑通过。

## 五、依赖清理与 i18n 动态加载（§15 / §14）

- **删除 `marked`**（死依赖，全仓无 import 引用）。
- **删除 `vite-plugin-electron-renderer`**（空转）：其唯一作用 `base:'./'` 直接写进 `vite.config.ts`；构建产物 `index.html` 资源引用确认为相对路径（`./assets/...`）。
- **语言包动态加载**（§14）：`i18n.ts` 改为默认语言 `zh-CN` 同步加载 + 其余 10 份动态懒加载（`ensureLanguageLoaded` + `languageChanged` 钩子 + `addResourceBundle` + 就位后 `emit` 触发 react-i18next 重渲染）。
  - **权衡说明**：未采用「11 份全异步动态」，因全异步会导致启动首帧闪现 i18n key（视觉回归，违反「不得破坏现有功能」硬约束）。当前方案启动关键路径仅含 zh-CN（约 5 KB），其余 10 份拆为懒加载 chunk，体积收益与 §14 一致。11 种语言均可用，切换功能不回归（加载层由 `i18n.test.ts` 验证；GUI 切换重渲染待可运行 Electron 环境复验）。
  - 体积收益实测：渲染层入口 chunk gzip 由 204.78 KB 降至 168.71 KB（10 份语言包拆出懒加载 chunk）。

## 六、保真保存（FileMeta）与 normalizeText 处置（§9.3 / §15）

- **新增保真能力**：`core/util/encoding.ts` 落地 `detectEncoding` / `detectEol` / `decodeBytes` / `restoreEol` / `encodeWithMeta` / `toFileMeta`，`FileMeta` 进 `IEditorKernel.open()` 契约签名（红线①从口号变成类型约束）。
- **`normalizeText`（`App.tsx:39`）保守处置**：M0a **未删除**其调用点。原因：v1.3.2 注释明确 textarea 依赖该规范化（保留 CRLF 会使 `match.start` 偏移大于 `ta.value.length` → caret 错位回归）；且 CM6 尚未接入（M0b）。故本轮仅落地 `FileMeta` 能力，调用点删除留 M0b 随 CM6 接入一并处理。此决策符合任务给定的保守选项，避免回归。
- GBK 写回留 M0b（`encodeWithMeta` 对 gbk 抛错；Node `TextEncoder` 不支持 GBK 编码，需 iconv-lite 或平台层 iconv，未引入预算外依赖）。

## 七、验证方式与结果

| 验证项 | 命令 | 结果 |
|---|---|---|
| 构建 | `npm run build` | ✓ tsc 类型检查 + vite build 通过（渲染层 171 模块；主进程 / preload 正常） |
| 单测 | `npm test` | ✓ 5 文件 / 88 用例全绿 |
| locale 门禁 | `npm run check:locales` | ✓ 11 份语言包 × 290 key，key 集合与占位符一致 |
| 架构门禁 | `npm run check:arch` | ✓ core 20 源文件无违禁依赖；色值仅 schemes.ts；渲染层 17 文件无新增中文 |
| 体积门禁 | `npm run size:gate` | ✓ 首屏 gzip 173.10 KB ≤ 450 KB（余量 276.90 KB） |
| 门禁拦截 | 逐项制造违规 | ✓ 三脚本均 exit 1 拦截，恢复后重跑通过 |

环境注意：构建前需将 `TEMP` / `TMP` 指向可写目录（本机 DSH 会话默认临时目录对 esbuild 不可写）；本机无法运行 Electron GUI，运行时验证留可运行环境。

## 八、已知未做 / 延后项

1. **CM6 往返基准实测**留 M0b（本轮为纯字符串往返 + 编码探测，未触碰真实 CM6）。
2. **App.css 接入 `schemes.ts` 生成**留 M1（本轮仅落数据源 + 生成函数 + 一致性单测，CSS 仍为手写）。
3. **只读全量 HTML 预览删除**留 M2。
4. **渲染层色值门禁**（App.css / `lib/constants.ts` COLOR_HEX / `App.tsx` SCHEME_WCO_COLORS）留 M1 启用全局检查（本轮仅 core 范围严格）。
5. **§14 中文硬编码清零**（现有 5 个基线文件 / 166 行含中文，含 7 处 alert/JSX 真硬编码）留后续里程碑；本轮门禁以「基线豁免 + 拦新增」方式落地，避免历史债务误伤。
6. **`normalizeText` 调用点删除**留 M0b（见第六节）。
7. **GBK / latin1 写回**留 M0b（见第六节）。
8. **`platform/electron/` 端口实现**留 M0b（本轮仅占位 + 契约）。
9. **i18n 切换重渲染的 GUI 复验**待可运行 Electron 环境（加载层已单测覆盖）。

## 九、改动文件清单

**新增**：
- `src/src/core/kernel/contracts.ts`、`src/src/core/kernel/ports/{index,fs,window,os,store,print,assets,clock,logger}.ts`
- `src/src/core/model/index.ts`
- `src/src/core/feature/{sequence,notes,format}.ts`（+ `sequence.test.ts`）
- `src/src/core/markdown/index.ts`（+ `render.test.ts`）
- `src/src/core/theme/schemes.ts`（+ `schemes.test.ts`）
- `src/src/core/util/encoding.ts`（+ `encoding.test.ts`）
- `src/src/core/{config,syntax,export}/index.ts`
- `src/src/platform/ports.ts`、`src/src/platform/electron/index.ts`
- `src/src/ui/index.ts`
- `src/src/i18n.test.ts`
- `scripts/{check-locales,size-gate,check-architecture}.mjs`
- `vitest.config.ts`
- `docs/M0A-IMPLEMENTATION.md`（本文）

**修改**：
- `src/src/types.d.ts`（数据模型改再导出，保留平台/IPC 契约）
- `src/src/lib/{sequence,notes,format,markdown}.ts`（改兼容再导出）
- `src/src/i18n.ts`（动态加载）
- `vite.config.ts`（删 renderer 插件、写入 `base:'./'`）
- `package.json`（加 5 个 scripts、删 `marked` / `vite-plugin-electron-renderer`、加 vitest/jsdom）
- `package-lock.json`（依赖同步）
- `src/src/locales/zh-CN.json`（补 `editor.linkOpenConfirm`，修复 v1.2.0 漏翻）

**删除**：无源文件删除（`marked` / `vite-plugin-electron-renderer` 为依赖移除，非源文件）。
---

## 九、M0a 对抗审查与修复（3 路：架构一致性 / 门禁与安全 / 回归与体验）

三路审查均为只读，结论一致：**无 P0、用户数据零风险、既有 19 项功能无回归，可进入 M0b**。以下为已修项。

### 9.1 已修（P1）

| # | 问题 | 修法 | 文件 |
|---|---|---|---|
| P1-a | **i18n 切换/非中文启动闪原始 key** —— `changeLanguage` 先切语言、资源后到，且 `fallbackLng:'en'` 也未加载 | 新增 `applyLanguage()`：先确保资源就位再切换；`primeLanguage()` 在**首帧渲染前**预载保存的语言（`main.tsx`）；`en` 一并预载作兜底 | `src/i18n.ts`、`src/main.tsx`、`src/App.tsx` |
| P1-b | **语言包加载失败无兜底** —— 界面会永久停在满屏 key | 失败时回退 zh-CN + 记录失败语言不再重试 | `src/i18n.ts` |
| P1-c | **门禁可被绕过** —— 动态 `import('electron')`、`require('node:fs')`、模板字符串 import、`.js/.mjs/.cjs` 文件、`hsl()` 色值、Unicode 转义中文、`t(k) \|\| '中文'` 全部放行 | 逐条加固；中文扫描逻辑抽到共享模块 `scripts/lib/cjk-scan.mjs`（门禁与基线生成共用，避免漂移）；中文豁免改为**行数基线**（`scripts/baselines/zh-cjk.json`），基线文件里**新增**中文同样被拦 | `scripts/check-architecture.mjs`、`scripts/lib/cjk-scan.mjs`、`scripts/gen-cjk-baseline.mjs` |
| P1-d | **跨进程错误中文字面量耦合** —— `App.tsx:1834 ↔ main.ts:2724` 的 `'用户取消'` | 新增 `core/model/result-codes.ts`（`ResultCode`）；主进程改返回码 + `detail`（仅展示），渲染层比较码 | `src/core/model/result-codes.ts`、`electron/main.ts`、`src/App.tsx` |
| P1-e | **`saveNoteSync` 同步语义无端口承接** —— beforeunload 落盘能力无处安放 | `StorePort` 增加 `setSync()`（注明映射 `ipcRenderer.sendSync` 语义与"仅限卸载路径"的约束） | `src/core/kernel/ports/store.ts` |

### 9.2 已修（P2）

| # | 问题 | 修法 |
|---|---|---|
| P2-a | `FeatureSet` 字段与设计书 §7.1 六项不一致 | 改为 `hasImage/hasDiagram/hasMath/hasTable/hasPluginSyntax/hasLocalAsset` |
| P2-b | `FsReadResult` 缺 `mtimeMs`（外部变更检测要用） | 补字段并注明承接 `reload-file` 既有语义 |
| P2-c | 文件关联注册表副作用错放在 StorePort | 移到 `OsPort`（`getFileAssociationGroups` / `setFileAssociationGroup`），StorePort 只存启用状态 |
| P2-d | `normalizeText` 延后无代码级提醒 | `App.tsx:39` 加 `TODO(M0b)` 注释并写明替换方案（CM6 + FileMeta 还原） |
| P2-e | locale 门禁用 Set 比较占位符，丢失出现次数 | 改为按「占位符 → 出现次数」逐项比较 |
| P2-f | 测试只测桩没测真实行为 | 新增 DOMPurify 净化层独立用例（onerror / javascript: / data:text-html / data-source-line 保留 / 自定义协议剥离 / 扩白名单后保留且不放行 javascript:）；类型级断言改为 `@ts-expect-error` 编译期断言 |
| P2-g | `schemes.test.ts` 只校验 10 个容器变量 | 保持现状（M1 接入时补 editor/titlebar/wco 比对，已记入 §9.4） |

### 9.3 门禁加固后的实测（注入违规 → 必须拦住）

| 违规样例 | 结果 |
|---|---|
| core 内 `await import('electron')` | ✗ 拦（① electron（动态 import）） |
| core 内 `require('node:fs')` | ✗ 拦（① node:* 内置模块（require）） |
| core 内 ``await import(`electron`)`` | ✗ 拦（①） |
| core 内 `hsl(210, 50%, 40%)` | ✗ 拦（② 色值越界） |
| 渲染层新文件硬编码中文 | ✗ 拦（③ 新增硬编码中文） |
| 渲染层 `t('some.key') \|\| '兜底文案'` | ✗ 拦（③） |
| 清理后复跑 | ✓ exit 0 |

### 9.4 留给 M0b / M1 的事项（诚实登记）

| # | 事项 | 归属 |
|---|---|---|
| 1 | 删除 `normalizeText` 调用点（CM6 接入后） | M0b |
| 2 | `FsPort` 接 IPC（编码探测 + `writeAtomic(text, meta)` + `FileMeta` 落盘） | M0b |
| 3 | `StorePort` 实现（含 `setSync` 的 `sendSync` 路径可行性实测） | M0b |
| 4 | 主进程 `TextDecoder('gbk')` 可用性实测（Electron 28 内置 Node 18 的 ICU 是否含 GBK） | M0b |
| 5 | `OsPort` 文件关联实现（Windows 注册表副作用） | M0b |
| 6 | `AppConfig` / `Note` 的 schema 校验器接入 StorePort | M0b |
| 7 | GBK / latin1 的**写回**（需 iconv-lite 或平台层编解码） | M0b |
| 8 | `schemes.ts` 与 App.css 的 editor/titlebar/wco 全面比对；purewhite/default 的推断值复核 | M1 |
| 9 | 渲染层色值收敛到 `core/theme/schemes.ts`（启用全局色值门禁） | M1 |
| 10 | §14 中文债务清零（当前硬编码基线 39 行，债务报告含豁免共 164 行） | M1+ |
| 11 | 只读全量预览的删除（设计书 §15/§16/实施说明三处口径已统一归 M2） | M2 |
