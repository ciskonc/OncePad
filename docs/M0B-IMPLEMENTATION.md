# OncePad v2 重构 · M0b 实施记录

> 规格来源：`docs/architecture-v2-design.md`（重点 §4 编辑内核 / §4.2 体积预算 / §5 块级编辑语义 / §9.3 保真保存 / §10.5 CSP / §14 国际化 / §16 里程碑 M0b 行 / §17 风险 / §18 D10）。
> 前置：M0a（`docs/M0A-IMPLEMENTATION.md`，提交 `d768bf4`）。本文记录 M0b 的实际落地、对应章节、验证结果、降级项与风险。
> **修订记录**：本文经两轮修订——① M0b 初版落地；② **对抗审查修复轮**（14 项审查发现全部修复，见第四节；文中所有"★ 对抗审查"标注的代码注释与该节编号对应）。本文数字与表述以修复轮全量复验为准。
> 硬约束遵守：每阶段 `npm run build` 通过；`npm test` 通过；三道门禁通过且**逐项注入违规验证拦截后恢复**（含命名色 / 动态 import / require / hsl / Unicode 转义中文 / locale 多余 key / 体积阈值，见第五节）；`core/` 无 electron/node:*/platform 依赖；未触碰 7 个既有未提交改动（workflows / README×2 / docs×2 / tsconfig×2）；`package.json` 的 `allowScripts` 本地补丁原样保留（仅叠加 `electron@45.7.0`）；未引入预算外重量依赖（**未装独立 `@codemirror/history`**；**已按 §3.3 死依赖清理移除 `@codemirror/search`**）。

## 概要

M0b 落地 v2 重构的**编辑内核切换与保真保存**：textarea → CodeMirror 6（源码模式）、Electron 28 → 45.7.0、`FsPort` 接通编码探测与 `FileMeta` 字符串级还原（删 `normalizeText`）、CSP 注入、`AppConfig`/`Note` schema 校验器、GBK/latin1 写回（iconv-lite）。**live preview 装饰层不在本次范围**（M1）。

对抗审查修复轮在初版之上完成 **14 项修复**（第四节对照表），核心是**编辑内核"双皮"的统一**：UI 不再自建第二套 `EditorState`/`EditorView`/keymap，一切编辑操作经 `CM6EditorKernel` 契约方法驱动，扩展集单一来源为 `buildBaseExtensions()`。

实测结论（容器内真实 Electron，非代理）：
- **打包产物在真实 Electron 45.7.0（xvfb 无头）下启动并渲染成功**：`#root` 子节点 1、CM6 `.cm-editor` 存在、样式生效（主题背景色 + 545 条 CSS 规则）、**控制台零错误**（修复轮复验，探针输出见第九节）。
- **ICU**：Electron 45（Node 24.23.0）与 Electron 28（Node 18.18.2）的 `TextDecoder('gbk',{fatal:true})` **均可用且解码正确** → 编码探测无需降级方案。
- **`sendSync`**：sandbox preload 下 `ipcRenderer.sendSync` **可用**（`StorePort.setSync` 前置成立）。
- **`generateDocumentOutline`**：Electron 45 需 `generateTaggedPDF:true` 同开才产出 `/Outlines`；Electron 28 双开仍不产出 → 该能力要求 **Electron ≥29**（本次锁 45.7.0，可用）。
- **CSP**：`session.defaultSession.webRequest.onHeadersReceived` 对 `file://` 主文档**触发**（命中 1 次），注入 CSP 后应用仍正常渲染、零违规。

## 范围边界

| 项 | 本里程碑处置 | 归属 |
|---|---|---|
| textarea → CM6（源码模式） | ✅ 落地 | M0b |
| live preview 装饰层 / cursor reveal | 不做（`setMode('live')` 显式抛错防误用） | M1 |
| `normalizeText` 删除 + FileMeta 落盘 | ✅ 落地 | M0b |
| CSP 注入 | ✅ 落地 | M0b |
| Electron 28 → 45 | ✅ 落地 | M0b |
| minimap | ❌ 降级移除（**用户授权的降级窗口**） | 后续/不做 |
| 视觉行号（软换行展开计数） | ❌ 降级（**用户授权的降级窗口**；行号用 CM6 逻辑行号） | M1 |
| 序号补全 inline suggestion 预览 | ✅ 修复轮落地（幽灵预览 + Enter/Tab 接受，P1-5） | M0b |
| `indentType`/`indentSize` 精确 CM6 集成 | ✅ 修复轮落地（indentUnit Compartment，P1-6） | M0b |
| Ctrl+滚轮缩放字号 | ✅ 修复轮恢复（P1-7） | M0b |
| focusLine viewportFrac/highlightMs | ✅ 修复轮落地（P1-9） | M0b |
| StorePort 完整收敛（30+ IPC） | 🔶 仅落 schema 校验器接入 save-note | 后续 |
| 只读全量 HTML 预览删除 | 不做 | M2 |

## 一、依赖与运行时（阶段 1，设计书 §18 D10 / §4.2）

### Electron 28.3.3 → 45.7.0
- `devDependencies.electron`: `^28.0.0` → `45.7.0`（锁版本）。理由：Electron 28 已 EOL，安全修复不回填（§17 R11）。
- `electron-builder`: `^26.15.3` → `^26.18.0`（兼容 Electron 45；打包目标 win=nsis+portable、linux=AppImage 配置不变）。
- **实测**：容器内 Electron 45.7.0 = Chromium 156.0.8078.129 / Node 24.23.0；Electron 28.3.3 = Chromium 120.0.6099.291 / Node 18.18.2。
- 升级后 `npm run build` / `npm test` / 三道门禁全绿（基线未破坏）。

### CM6 依赖（锁版本，设计书 §4.2 / D21）
```
@codemirror/state@6.7.6        @codemirror/view@6.44.3
@codemirror/language@6.13.1    @codemirror/lang-markdown@6.5.3
@codemirror/commands@6.11.2
```
- **★ 死依赖清理（对抗审查 P0-2 / §3.3）**：初版曾装 `@codemirror/search@6.7.3` 但全仓零 import。修复轮的决策是**移除依赖**而非引入：搜索高亮用手写 `StateField`/`StateEffect` + `Decoration`（`CodeMirrorEditor.tsx` 的 `searchDecorationField`，约 20 行），预览态用 CSS Custom Highlight API（第四节 #13）。理由：`@codemirror/search` 的 SearchPanel/SearchState 体量与本项目"计数 + 装饰高亮 + navAnchor 自管导航"的需求不匹配，引入反而增加状态耦合；手写 Decoration 已覆盖全部需求且可单测。**`package.json` 与 `package-lock.json` 均已无 `@codemirror/search`**。
- **未装独立 `@codemirror/history`**（0.x 遗留，会嵌套安装旧版 CM6 +68 KB）——撤销/重做用 `@codemirror/commands` 的 `history()`/`historyKeymap`（§4.2 硬规则）。实测 `node_modules/@codemirror/history` 不存在、无嵌套旧版 CM6。
- `iconv-lite@0.6.3`（GBK/latin1 写回，仅主进程，见第二节）。
- **移除 `mark.js` + `@types/mark.js`**（搜索高亮改 CM6 Decoration，§3.4；预览态恢复见第四节 #13，**不重新引入 mark.js**）。

### 体积影响（§4.2 门禁口径，修复轮实测）
| 项 | M0a | M0b（修复轮实测） | 增量 | 说明 |
|---|---|---|---|---|
| 首屏关键 chunk gzip | 173.44 KB | **343.84 KB** | **+170.40 KB** | CM6 进入首屏（index.js gzip 335.06 KB + index.css 8.78 KB，gzip level 9）；mark.js 移除的 ~7.9 KB 已含在净增量内 |
| 首屏门禁阈值 | 450 KB | 450 KB | — | **余量 106.16 KB**，通过 |
| 主进程 main.js | ~39 KB | 182.61 KB（raw） | ~+143 KB | iconv-lite 编码表进主进程 bundle；不进首屏门禁（优化项见第七节） |
| Electron 二进制 | Chromium 120 | Chromium 156 | 安装包增大 | 定性；实际打包体积留 CI |

> CM6 实测增量落在设计书 §4.2 预估的 A2 常用集（185.7–201.6 KB）区间内（tree-shake 后略低）。

## 二、平台侧落地（阶段 2，M0a 审查 7 条前置）

### ① FsPort 接 IPC（前置③，§3.2 / §9.3）
- 新增 `platform/electron/fs-port.ts`：`read()` 走 `core/util/encoding.ts` 的 `detectEncoding` 三级探测（BOM→严格 UTF-8→ICU GBK→unknown），返回 `{text, meta: FileMeta, probe, mtimeMs}`；`writeAtomic()` 按 `meta` 字符串级还原（eol→encoding→BOM）+ 临时文件 rename 原子落盘；`unknown` 编码**禁止静默写回**（返回 `UNKNOWN_ENCODING`）。
- 原子写加固（对抗审查，fs-port.ts）：symlink 目标解析、tmp 名随机后缀（pid+时间+随机串，防并发互覆）、保留原文件权限、**写入 + fsync 落盘后再 rename**（原子性 + 持久性；初版缺 fsync）。
- `electron/main.ts` 的 `open-file` / `reload-file` / `open-file-dialog` 改走 `fsPort.read`；`save-file` / `save-file-as` 接受可选 `meta` 走 `fsPort.writeAtomic`。
- **★ 对抗审查 P1-1 修复（save-file 盲写）**：初版 `save-file`/`save-file-as` 在 `meta` 缺失时走 `fs.writeFileSync(resolved, content, 'utf-8')` —— 非原子 + 强制 utf-8 + 绕过 unknown 守卫，且 `save-file` 缺 `validateFilePath`。修复：**移除该降级盲写**；meta 缺失时先 `probeFileMeta()`（main.ts，走 `detectEncoding` + iconv 往返校验）探测现有文件编码，**探测不出则拒绝写**（返回 `META_PROBE_FAILED`）；`save-file` 补 `validateFilePath`（与 open-file/reload-file 一致）；`save-file-as` 目标不存在（另存为新文件）时用默认 UTF-8 meta 但仍走 `writeAtomic`。UI 侧对 `META_PROBE_FAILED` 给专门文案（"编码无法识别；保存已拒绝，请另存为 UTF-8 或选择编码"，i18n key `file.saveProbeFailed` 等，11 份语言包同步）。
- **`content` vs `text` 命名映射**：既有 IPC 契约 `FileContent.content` 与端口 `text` 不一致 → 在**适配层同时返回** `content`（兼容旧渲染层）与 `text`/`meta`/`probe`/`mtimeMs`（保真链路）。新代码一律读 `text`+`meta`；`content` 为兼容保留（后续里程碑移除）。`types.d.ts` 的 `FileContent`/`ElectronAPI` 已同步扩展。
- **行尾交付口径**：`fsPort.read` 交付前把行尾规范化为 **LF**（原始行尾记录在 `meta.eol`），渲染层永远只接触 LF —— 这是 `normalizeText` 得以安全删除的前提（与 CM6 `DefaultSplit` 行为对齐）。

### ② 删除 normalizeText（前置⑤，§9.3 / §15）
- `App.tsx` 的 `normalizeText` 定义与 **5 处调用点全部删除**（启动 `?file=`、`loadFileFromExternal`、`handleOpenFileViaDialog`、拖拽、`handleExternalReload`）。
- 替代：打开时 `setFileMeta(result.meta)`，保存时 `saveFile(path, text, fileMeta)` 走字符串级还原。
- **顺序依赖说明**：`normalizeText` 的删除技术上与 CM6 接入耦合（textarea 依赖它防 caret 错位，CM6 天然规范化行尾）。本轮因 `fsPort.read` 已交付 LF，删除对 textarea/CM6 均安全，故与 CM6 替换同轮落地。

### ③ GBK / latin1 写回（前置⑥，§9.3）
- 新增 `platform/electron/file-codec.ts`：用 **iconv-lite** 实现 decode/encode 四编码（utf-8/utf-16le/gbk/latin1），补上 core `encodeWithMeta` 不支持的 GBK/latin1（Node `TextEncoder` 仅支持 utf-8）。
- **★ 对抗审查 P1-3 修复（latin1 往返校验）**：初版 latin1 字节会被误判为 gbk（GBK 解码"成功"但语义错误）。修复：① `core/util/encoding.ts` 的 latin1 语义统一为**真 latin1（iso-8859-1）**手工编解码；② 探测链路注入 **iconv 往返校验钩子**（`roundTripOk`：GBK 候选解码后再编码，字节不一致则否决）；③ GBK/latin1 启发式分流（可打印字符比例等）。单测 `encoding.test.ts` 专设 `P1-3 · latin1 / gbk 启发式分流` 区块固化。
- `core/util/encoding.ts` 保持平台无关（探测/行尾还原纯函数）；主进程文件 IO 走 file-codec。
- **体积记账**：iconv-lite 进主进程 bundle，不进首屏门禁。
- 单测：`file-codec.test.ts`（13 用例）覆盖 GBK/latin1 往返、eol 还原、BOM 加回/剥离、unknown 禁写回、**探测→FileMeta→编解码完整往返字节一致**（UTF-8/GBK/CRLF+BOM）。

### ④ StorePort.setSync 可行性（前置①，§3.2 / M0a P1-e）
- **容器实测**：sandbox preload 下 `ipcRenderer.sendSync('probe-sync-echo', {...})` **可用**（往返一致，`usable:true`）。v1 的 `save-note-sync` 已在用此路径，结论一致。
- `StorePort.setSync` 契约（M0a 已定义）的前置成立；完整 StorePort 收敛留后续（本轮仅 schema 校验器接入，见⑤）。

### ⑤ AppConfig / Note schema 校验器（前置④，§3.3）
- 新增 `core/config/schema.ts`：`validateNote`（严格校验笔记结构）+ `validateAppConfig`（配置形状校验），纯函数、平台无关、可单测；不引入 zod（控制体积）。
- **接入**：`electron/main.ts` 的 `save-note` / `save-note-sync` 落盘前过 `validateNote`，非法笔记拒绝落盘并记错误日志（返回当前索引，渲染层不崩溃）。
- `validateAppConfig` 已提供；`loadConfig` 保持原有逐字段容错逻辑（避免回归），StorePort 收敛时作为 get/set('config') 前置闸。

### ⑥ 主进程 TextDecoder('gbk') ICU 实测（前置②，§9.3 / D20）
- **容器实测（两个版本各一次）**：
  - Electron 45.7.0（Node 24.23.0）：`TextDecoder('gbk',{fatal:true})` 解码 GBK 字节 `D6 D0 CE C4` → `中文`，**available:true, correct:true**。
  - Electron 28.3.3（Node 18.18.2）：同样 **available:true, correct:true**。
- **结论**：两版主进程 ICU 均完整含 GBK → `detectEncoding` 的 GBK 分支可用，**无需降级方案**。
- 注意：`TextEncoder` 仅支持 utf-8（Web 标准），GBK **编码方向**必须 iconv-lite（已落地，见③）。

### ⑦ CSP 注入（§10.5 / R12）
- 新增 `platform/electron/csp.ts`：`buildCsp(isDev)` + `installCsp(isDev)`，用 `session.defaultSession.webRequest.onHeadersReceived` 对主文档注入。
- 生产：`script-src 'self'`（无 unsafe-inline）+ `style-src 'self' 'unsafe-inline'`（配色变量必需）+ `img/connect-src` 含 `oncepad-img:`；dev 放宽 `script-src 'unsafe-inline'` + `connect-src ws:`（vite HMR）。
- **容器实测**：`onHeadersReceived` 对 `file://` 主文档**触发**（`CSP_HITS:1`）；注入 CSP 后应用仍正常渲染（CM6 + 样式）、**控制台零 CSP 违规**；Electron 28 探针对比显示无 CSP 时 Chromium 报安全警告（印证 R12 必要性）。
- `electron/main.ts` 在 `app.whenReady` 中、窗口加载前调用 `installCsp(!!VITE_DEV_SERVER_URL)`。

### ⑧ generateDocumentOutline 可用性锁定（§11.2 / D18 / §16 M0b 验收）
- **容器实测（真实 Electron，带 h1/h2/h3 标题页面）**：
  - Electron 45.7.0：`printToPDF({generateTaggedPDF:true, generateDocumentOutline:true})` → PDF 含 `/Outlines`（`hasOutlinesRef:true`）；不传 `generateDocumentOutline` → 无（`false`）。**开关有效**。
  - Electron 28.3.3：双开仍 `hasOutlinesRef:false` → **不产出**。
- **结论**：该能力要求 **Electron ≥29**；本次锁 45.7.0，**可用**。精确层级书签验证见设计书 §20.7（真实 Electron 45 + pdf-lib/qpdf：双开产出层级书签）。兜底：pdf-lib 后处理书签（M6 若遇边界）。

## 三、CM6 内核接入（阶段 3，§4 / §5；★ P0-2 修复后为统一架构）

### core/kernel/cm6/（IEditorKernel 的 CM6 实现，源码模式）
- `kernel.ts`：`CM6EditorKernel` 实现 `IEditorKernel`（§3.2），双模式（headless `EditorState` 供单测 / `attachView(EditorView)` 供 UI），`applyTr` 屏蔽差异。`open({text, meta})` 记录 FileMeta 并**重建 EditorState**（history 随之清空，P1-10 跨文件撤销隔离）；`setMode('live')` 显式抛错（装饰层 M1）。
- **★ P0-2 修复（编辑内核"双皮"统一）**：初版内核完整实现契约，但 UI 运行时从未实例化它（`CodeMirrorEditor.tsx` 自建 `EditorState`/`EditorView` 并自配第二套扩展集，`attachView` 零调用，两套扩展集漂移）。修复后：
  - **UI 持有内核实例**：`CodeMirrorEditor.tsx` 创建 `CM6EditorKernel`，`EditorView` 用内核的 state 构建后 `attachView`；文档读写（`getText`/`open`）、搜索、大纲（`getOutline`）、聚焦（`focusLine`）、设置（`setSequenceOptions`/`setIndent`/`setPlaceholder`）、dirty（`markSaved`）全部经契约方法。
  - **扩展集单一来源**：`buildBaseExtensions()` 是唯一出处（markdown 语言 + lineWrapping + 序号幽灵预览/Enter/Tab 命令 + oncepadEnter + markdownKeymap + defaultKeymap + historyKeymap + indentWithTab + history）。UI 特有项（lineNumbers / drawSelection / highlightActiveLine / 搜索高亮 field / updateListener / domEventHandlers）经 `kernel.registerUIExtension()` 注册点接入 uiCompartment；**UI 不再另配任何 keymap**（EditorArea/CodeMirrorEditor 中零 keymap）。
  - **序号 inline 预览接入此路径**：`sequence-cm6.ts`（P1-5 修复新增）的幽灵预览 field + `sequenceEnterCommand`/`sequenceAcceptTabCommand` 在 `buildBaseExtensions` 内装配，keymap 置于 markdownKeymap 之前（标题行 Enter 优先 oncepadEnter → 序号续行/空项退出 → 官方列表续行）。
  - **detectFeatures 落点**：实现迁至 `core/feature/detect.ts`（§7.1 指定落点），`core/kernel/cm6/` 内仅 `kernel.ts` 委托调用（`detectFeaturesFromText`），无残留重复实现；`core/feature/detect.test.ts` 独立覆盖。
- `search.ts`：`findMatches`（修复 v1 的 O(n²) 行号计算 → 行首偏移数组 + 二分，O(log n)）+ `createSearchSession`（navAnchor 语义 next/prev/replaceCurrent/replaceAll）+ `buildSearchRegExp`（★ P0-2：正则构造单一来源，搜索面板与预览态高亮共用）。**UI 侧 `useSearchReplace.ts` 的逐行匹配副本已删除**，改为委托 core 纯函数（仅做 Match 形状适配）。
- `outline.ts`：`extractOutline` 走 Lezer tree（★ P0-2：`App.tsx` 大纲已改接 `editor.getOutline()` 契约方法，替代逐行正则；兑现 §3.4 承诺的 `~~~` 围栏 / 缩进代码块 / setext 标题漏解析修复）。
- `commands.ts`：`oncepadEnter`（标题行 Enter → 转正文）。
- `nodes.ts`：Lezer 节点辅助（标题级别判定，被 commands/outline 共用）。
- **事实修正（探针实测）**：设计书 §5.2 写的节点名 `ATXHeading`/`SetextHeading` 不带级别，实际 Lezer 产出**带级别**的 `ATXHeading1-6` / `SetextHeading1-2`；列表 `BulletList`/`OrderedList`/`ListItem`/`ListMark`，引用 `Blockquote`，代码块 `FencedCode`。代码以实测为准。
- **事实修正（源码实测）**：`deleteMarkupBackward` 的 `getContext` 只收集 `ListItem`/`Blockquote` —— **ATX 标题的 `#` 不被官方覆盖**（设计书 §5.1 假设修正）。单测诚实固化此行为；标题 `#` 的 Backspace 删除如需实现留 M1 自定义。

### EditorArea textarea → CM6
- `components/CodeMirrorEditor.tsx`：CM6 `EditorView` 的 React 包装 + `EditorHandle` 命令式接口（focus/getText/setText/getSelection/setSelection/replaceRange/getCursorLine/scrollToLine/focusLine/**getOutline**/getScrollTop/setScrollTop/getLineHeight/getClientHeight/getScrollDom/getDom/getState/dispatch）。
- **受控同步**：用户编辑 → updateListener.docChanged → onChange；`documentId` 变化（打开/切换文件）→ `kernel.open`（重建 state，history 隔离，P1-10）；同文档 text 外部变化 → 单事务整体替换（保留 undo 栈）；`lastTextRef` 防回环。
- IME / 撤销 / 选区 / 滚动：CM6 原生（删 textarea compositionend 技巧 / mirror 测量）。
- 行号：CM6 `lineNumbers`（逻辑行号，`showLineNumbers` 经 uiCompartment 内的子 Compartment 动态显隐）。
- keymap：**全部由内核 `buildBaseExtensions` 提供**（oncepadEnter → 序号 Enter/Tab → markdownKeymap → defaultKeymap → historyKeymap → indentWithTab），UI 层零 keymap。
- `EditorArea.tsx` 重写：textarea → `CodeMirrorEditor`；**移除** minimap / 视觉行号 / 手写 gutter / 搜索 overlay / mark.js / mirror / 序号 mirror；**保留** MD 预览区 + 链接点击、大纲面板、状态栏、toast、模式切换、拖拽；透传 `documentId`/`fileMeta`（P1-10）与 `indentType`（P1-6）；恢复 Ctrl/Cmd+滚轮缩放（P1-7，non-passive wheel 监听）。
- `App.css` 新增 CM6 样式（`.cm-editor-host`/`.cm-editor`/`.cm-scroller`/行号栏/搜索高亮 `.cm-search-match`/`.cm-search-current`/焦点行 `.cm-focused-line`/预览高亮 `::highlight(oncepad-search-preview)`），对齐 v1 视觉（字体/行高/padding/主题配色）。

### Enter / Backspace 语义（§5.1 / §5.2 / D11）
- 标题行 Enter → 转正文（`oncepadEnter` 读 `syntaxTree` 判断 ATX/Setext）。
- 普通段落 Enter → **只插一个 `\n`**（v1 习惯，`oncepadEnter` 返回 false 放行，交 CM6 默认；Typora 式插空行是默认关闭设置项，M1）。
- 列表/引用 Enter → `markdownKeymap` 的 `insertNewlineContinueMarkup`（续行/空项退出）。
- Backspace 在列表/引用标记后 → `deleteMarkupBackward` 去标记。
- 序号补全（sequence.ts 9 模式）：`sequence-cm6.ts` 幽灵预览（半透明 inline suggestion）+ Enter/Tab 接受 + 空项退出（`parseListPrefix`/`nextListPrefix`/`computeSequenceGhost`，幽灵计算为纯函数可单测）。

### 搜索（§3.4：删 mark.js 与手写 overlay）
- 编辑态高亮：CM6 `Decoration`（`CodeMirrorEditor` 的 `searchMatches` prop → StateField/StateEffect 驱动 `.cm-search-match`/`.cm-search-current`）。
- **预览态高亮（★ P1-11 修复）**：CSS Custom Highlight API（`CSS.highlights.set('oncepad-search-preview', new Highlight(...ranges))`），TreeWalker 遍历预览 DOM text node + core `buildSearchRegExp` 定位 Range；按当前匹配行的 `data-source-line` scrollIntoView（block:center）。Highlight API 不可用 / 正则非法时静默降级（仅保留计数）。**不重新引入 mark.js**（§4.2 预算与死依赖规则）。
- 匹配算法单一来源：`useSearchReplace.ts` 委托 `core/kernel/cm6/search.ts` 的 `findMatches`/`nextIndexByAnchor`/`prevIndexByAnchor`（副本已删）。
- 替换：走 `EditorHandle.replaceRange`/`setText`（CM6 单事务，undo 天然支持，删 v1 的 `execCommand('insertText')` + scrollTop 还原技巧）。
- navAnchor 语义（v1.3.2 的 VS Code/Sublime 风格）保留。

## 四、对抗审查发现与修复（★ 14 项对照表）

> 编号说明：任务书口径为 14 项（初轮已修 9 + 本轮修复 5）；代码注释中的 `P*-*` 编号为实施时的细分标注，两者映射如下表。全部 14 项状态为**已修**，并经第五节注入验证与回归单测固化。

| # | 审查项（问题） | 代码编号 | 修法 | 状态 | 证据 |
|---|---|---|---|---|---|
| 1 | 软换行丢失（中文长段落水平滚动，与 v1 textarea 行为相悖） | P0-1 | `EditorView.lineWrapping` 入 `buildBaseExtensions` | 已修 | `kernel.ts:94`；回归单测 `kernel.test.ts:277` |
| 2 | 原子写缺 fsync（断电可致空/半文件） | fs-port 加固（M0a P1-2①-④） | 临时文件 + 随机 tmp 名 + 写入后 fsync 再 rename + 保留原权限 + symlink 目标解析 | 已修 | `fs-port.ts:94-112` |
| 3 | latin1 字节被误判为 gbk（GBK 解码"成功"但语义错误） | P1-3 | latin1 语义统一为真 iso-8859-1 手工编解码 + iconv 往返校验钩子（解码→再编码字节比对否决）+ 启发式分流 | 已修 | `encoding.ts:8,110,143,206,266`；`file-codec.ts:94`；单测 `encoding.test.ts:228` |
| 4 | 设置切换需重开文件才生效 | P1-6 / P1-12 | Compartment reconfigure：序号选项 / 缩进 / 占位符 / UI 扩展四个 compartment，设置即时生效 | 已修 | `kernel.ts:157-166,254-288`；`CodeMirrorEditor.tsx:283-300` |
| 5 | unknown 编码 / 文件过大 / 路径无效静默失败 | P1-4 | 打开/保存失败 toast 提示用户（不再静默） | 已修 | `App.tsx:1701,1922`；i18n `file.openFailed` 等 |
| 6 | 序号补全被降级为「Enter 直接续行」，丢 inline 预览 | P1-5 | 新增 `sequence-cm6.ts`：幽灵预览（半透明 inline suggestion）+ Enter/Tab 接受 + 空项退出；幽灵计算纯函数化可单测。**注**：v1.1.0 起即只提供 Tab/Enter 两种接受方式（"继续输入即接受" 已在 v1.1.0 移除，见 v1 `SettingsPanel.tsx:157`），故 M0b 未实现该项**不是回归**；v1 locale 里残留的 `seqAcceptOnType` 文案为历史孤儿键 | 已修 | `sequence-cm6.ts`；`kernel.test.ts:311`；设置项 `settings.enableSequenceSuggestion` |
| 7 | indentType/indentSize 未精确集成 CM6 | P1-6 | `indentUnit` Compartment（number 归一为重复空白字符串，CM6 只接受字符串）+ `indentWithTab`（Tab=indentMore / Shift+Tab=indentLess） | 已修 | `kernel.ts:85-113,268-276`；`EditorArea.tsx` 透传 indentType |
| 8 | Ctrl/Cmd+滚轮缩放字号丢失 | P1-7 | `editor-container` 上 non-passive wheel 监听（React onWheel 在 root 上 passive，需原生命中） | 已修 | `EditorArea.tsx:64,129-138` |
| 9 | 门禁可绕过：裸内置模块黑名单手写 12 个 + electron/ 主进程目录是扫描盲区 | P2-13 / P2-16 | 黑名单改用 Node `builtinModules` 全量列表；中文扫描范围扩到 `electron/`（基线同步生成） | 已修 | `check-architecture.mjs:29,38,75-76`；`gen-cjk-baseline.mjs:23,47` |
| 10 | **编辑内核"双皮"**：内核完整实现但 UI 从未实例化；UI 自建第二套 state/view/keymap；搜索匹配算法两份副本；大纲走 UI 正则；`@codemirror/search` 死依赖 | P0-2 | UI 持有 `CM6EditorKernel`、扩展集单一来源 `buildBaseExtensions`、UI 特有项经 `registerUIExtension`；`useSearchReplace` 委托 core `findMatches`；`App.tsx` 大纲接 `getOutline()`；`detectFeatures` 落点 `core/feature/detect.ts`；**移除 `@codemirror/search` 依赖**（手写 Decoration + CSS Highlight API 已覆盖需求）。**残留（M1 接线）**：`IEditorKernel` 的 `search` / `dirty` / `markSaved` / `applyPatch` / `setMode` / `registerCommand` / `onLinePrefixSuggestion` / `detectFeatures` / `registerExtension` 目前**UI 运行时零消费**（仅单测覆盖）——搜索走 core 纯函数 + `EditorHandle.replaceRange`，dirty 走 App 侧文本比较 | 已修（残留登记） | `CodeMirrorEditor.tsx:157-237`；`kernel.ts:85-113,238-248`；`useSearchReplace.ts:19-24,111-133`；`App.tsx:2202-2222`；`package.json` 无 search 依赖 |
| 11 | **save-file 无 meta 盲写**：非原子 + 强制 utf-8 + 绕过 unknown 守卫 + 缺 validateFilePath | P1-1 | 移除盲写降级；meta 缺失先 `probeFileMeta` 探测（iconv 往返校验），探测不出拒绝写（`META_PROBE_FAILED`）；补 `validateFilePath`；UI 专门文案 | 已修 | `main.ts:1365-1378,2685-2711,2809-2850`；`App.tsx:1662,1806`；i18n `file.saveProbeFailed` |
| 12 | **跨文件撤销污染**：打开 A→打开 B→Ctrl+Z 把 A 回退进 B，再 Ctrl+S 写错路径 | P1-10 | `kernel.open` 重建 EditorState（history 清空）；UI 以 `documentId` 驱动文档切换；单测固化（切换后 undoDepth=0，undo 不回到旧文档；同文档 undo 不受影响） | 已修 | `kernel.ts:299-309`；`CodeMirrorEditor.tsx:239-262`；`kernel.test.ts:366-389` |
| 13 | **预览模式搜索高亮丢失**（v1.3.2 曾有 mark.js 高亮 + 定位，M0b 只剩计数） | P1-11 | CSS Custom Highlight API 恢复预览态高亮（视觉与编辑态一致）+ 当前匹配 scrollIntoView；正则构造复用 core `buildSearchRegExp`；**不重新引入 mark.js**。**当前匹配项单独用橙色**（v1.3.2 P3 语义：所有命中统一黄则看不出跳到哪）——按 `data-source-line` 拆成 `oncepad-search-preview` / `oncepad-search-preview-current` 两个 highlight | 已修 | `App.tsx:2129-2200`；`App.css:897,902`；`search.ts:54-63` |
| 14 | **门禁可绕 CSS 命名色**：COLOR_RE 只认 #hex/rgb()/hsl()，`'red'` 等命名色可绕 | P2-14 | 补 40+ 常用命名色词表（含 gray/grey 等变体）+ negative lookbehind 排除引号包裹的字符串字面量（防误伤 NoteColor='red' 等领域枚举）；注入裸 `red` 验证拦截、注入 `'red'` 验证不误伤 | 已修 | `check-architecture.mjs:133-140`；注入验证见第五节 |

**补充修复项**（代码注释中另有细分编号，一并登记）：
- **P1-8**：模式切换的 paddingTop 用 `getComputedStyle` 实测（初版硬编码 24 近似）——`App.tsx:2416`、`CodeMirrorEditor.tsx:82`（`getScrollDom`）。
- **P1-9**：`focusLine` 完整语义 —— `viewportFrac`（目标行置于视口上 1/3，scrollIntoView + rAF 精调 scrollTop）+ `highlightMs`（目标行 `.cm-focused-line` 高亮，到时自动清除）——`kernel.ts:387-419`、`App.tsx:2229-2232`。
- **P2-15**：门禁中文扫描补 `\u{…}` 大括号码点转义 + 豁免收紧（行内任意位置豁免 → 仅整行豁免）——`scripts/lib/cjk-scan.mjs:19,33,41,108`。

**仍然延后**（用户授权的降级窗口，非审查遗漏）：
- **minimap**：M0b 降级移除（任务允许），恢复归属后续/不做。
- **视觉行号**（软换行展开计数）：行号暂用 CM6 逻辑行号，恢复归属 M1。

## 五、测试与门禁（阶段 4）

### 单测（npm test：8 文件 / 161 用例全绿）
- M0a 基线 98 用例不变（无回归）。
- M0b 共 63 用例（含对抗审查回归）：
  - `core/kernel/cm6/kernel.test.ts`（35）：文档/FileMeta、dirty/markSaved、applyPatch、setMode('live') 抛错、Enter/Backspace 语义、搜索（findMatches 各模式/零宽过滤/SearchSession navAnchor/replaceCurrent/replaceAll）、大纲（ATX+setext/围栏内#不误判）、序号补全、detectFeatures；**★ 对抗审查回归区块**：P0-1 软换行、P0-2 大纲委托契约、P1-5 幽灵预览 + 空项退出、**P1-10 跨文件撤销隔离**（open 后 undoDepth=0、undo 不回旧文档、同文档 undo 不受影响）。
  - `platform/electron/file-codec.test.ts`（13）：utf-8/utf-16le 往返、BOM、eol 还原、GBK/latin1 写回、unknown 禁写回、探测→FileMeta→编解码完整往返字节一致。
  - `core/util/encoding.test.ts`（42，含 **P1-3 latin1/gbk 启发式分流** 区块与 P2-3 编译期断言修正）。
  - `core/feature/detect.test.ts`（5）：detectFeatures 落点迁移后的独立覆盖。
  - `core/feature/sequence.test.ts`（25）、`core/theme/schemes.test.ts`（15）、`i18n.test.ts`（9）、`core/markdown/render.test.ts`（17）。

### 三道门禁（均通过 + 注入违规验证拦截后恢复，修复轮全量复跑 13/13）
| 门禁 | 结果 | 注入拦截验证（全部 exit 1 → 恢复 exit 0） |
|---|---|---|
| `check:locales` | ✓ 11 份 × 293 key | en.json 注入多余 key → 报「多出 1 个 key」exit 1 → 恢复 exit 0 |
| `size:gate` | ✓ 首屏 343.84 KB ≤ 450 KB（余量 106.16 KB） | 阈值临时降为 1 KB → exit 1 → 恢复 exit 0 |
| `check:arch` | ✓ core 无违禁 import / 色值 / 新增中文 | ① core 注入动态 `import('node:fs')` → 「① 违禁 import」exit 1；① 注入 `require('electron')` → exit 1；② 注入裸词 `red`（**命名色，P2-14**）→ 「② 色值越界」exit 1；② 注入 `hsl(120,50%,50%)` → exit 1；③ 注入 `'\u4fdd\u5b58'`（Unicode 转义中文）→ 「③ 新增硬编码中文」exit 1；**误伤验证**：注入 `'red'` 字符串字面量（NoteColor 领域枚举语义）→ **不拦截**（lookbehind 生效）；恢复后文件 SHA256 与注入前一致 |

### 容器验证（真实 Electron 45.7.0，xvfb 无头，`--no-sandbox --disable-gpu`）
探针：`probe-main.js` + `probe-preload.js`（electronAPI 桩用**普通对象**——实测 contextBridge **不支持 Proxy**，会报 "An object could not be cloned"）。
- **修复轮复验（最终产物）**：`rootExists:true`、`rootChildCount:1`、`cmEditorExists:true`、`cmContentExists:true`、`cmLineCount:1`、`styleSheetCount:2`、`cssRulesCount:545`、`bodyBg:rgb(30,30,46)`（主题色，编辑器背景一致）、`titlebarExists:true`、`hasElectronApi:true`、状态栏「OncePad 1 在此输入... 0 字 0 字符 0 行」（中文 UI 正常）、**`consoleMessages:[]`（零错误）**、`loadMode:file`（与生产一致）、`renderGone:null`。
- **CSP**（初版实测）：`CSP_HITS:1`（onHeadersReceived 对 file:// 触发），注入后渲染正常、零违规。
- 同一份产物在 Electron 28.3.3 下亦能渲染（对照）。

## 六、降级项清单（M0b 降级窗口，单独验收）

> 修复轮订正：初版清单中的「序号补全形态」「indentType/indentSize」「Ctrl+滚轮缩放」「focusLine viewportFrac/highlightMs」四项**已在对抗审查修复轮落地**（见第四节 #6/#7/#8 与补充项 P1-9），移出降级清单。仍降级如下：

| # | 项 | v1 行为 | M0b 处置 | 恢复归属 |
|---|---|---|---|---|
| 1 | **minimap** | 编辑区右侧 DOM 缩略图 + 点击/拖动跳转 | **移除**（用户授权的降级窗口） | 后续/不做 |
| 2 | **视觉行号** | 软换行展开计数，每个显示行编号 | 行号用 CM6 `lineNumbers`（**逻辑行号**）；视觉行号暂缺（用户授权的降级窗口） | M1 |
| 3 | 模式切换行高亮条 | 精确 lineHeight/paddingTop/scrollTop | CM6 近似（paddingTop 已改 getComputedStyle 实测，P1-8；行高仍近似） | M1 |

## 七、未完成项与风险（诚实登记）

1. **交互细节需真实 GUI 复验**：容器验证了「启动并渲染 + 控制台无错」，但 IME 中文输入、选区拖拽、滚动同步、搜索导航等**交互行为**无法在无头容器验证，需可运行 Electron 环境人工复验（本机 GUI 崩溃，留 Docker/真机）。
2. **iconv-lite 主进程体积**：main.js +~143 KB（编码表）。可优化为按需引入 gbk/latin1/utf-8 编码表（后续优化项，不影响首屏门禁）。
3. **StorePort 完整收敛未做**：本轮仅 schema 校验器接入 save-note；30+ 设置类 IPC 收敛进 StorePort 留后续（§3.4）。
4. **FsPort.watch origin 未切换**：`fs-port.ts` 实现了带 origin 的 watch，但 `main.ts` 现有 `installFileWatcher`（500ms 盲窗）未切换（避免回归）；切换留后续。
5. **electron-winstaller install script 被 allowScripts 拦截**：win target 为 nsis+portable（非 Squirrel），预期不受影响，但**实际打包产出未在本轮验证**（留 CI；本机打包流程耗时且受网络/工具限制）。
6. **generateDocumentOutline 精确层级**：探针做了字符串级 `/Outlines` 验证；pdf-lib 层级书签验证引用设计书 §20.7（已实测）。M6 落地时建议复验。
7. **App.tsx 残留**：`showMinimap`/`lineNumberMode`/`debugMode` 等 state 仍存在（设置面板用），但部分已无编辑区消费方；设置项与 CM6 能力的对齐留后续（避免设置项「有开关无效果」的困惑，建议在 UI 标注或隐藏）。

## 八、M1 的前置条件

1. **live preview 装饰层**：`core/kernel/cm6/` 追加装饰 ViewPlugin（§4.3 decoration-never-transformation、cursor reveal）；`setMode('live')` 解除抛错。
2. **视觉行号**：软换行展开计数（CM6 原生可测）。
3. **StorePort 完整收敛**（30+ IPC）+ `validateAppConfig` 接入 loadConfig。
4. **App.css 接入 `schemes.ts` 生成**（消灭四真相源，§3.3）+ 渲染层色值门禁启用。
5. **Enter 语义「Typora 式插空行」设置项**（默认关闭，§5.2 / D11）。
6. **交互回归的人工 GUI 复验**（IME/选区/滚动/搜索导航）。

> 初版清单中的「indentType/indentSize 的 CM6 集成」「序号补全 inline 预览」已由对抗审查修复轮完成（P1-6 / P1-5），不再列为 M1 前置。

## 九、验证结果汇总（七项证据，修复轮全量复验）

1. **build**：`npm run build`（tsc + vite build）✓（渲染层 1 入口 chunk + 主进程 182.61 KB + preload）。
2. **test**：`npm test` ✓ **8 文件 / 161 用例全绿**（M0a 98 无回归 + M0b 63，含对抗审查回归区块）。
3. **三门禁**：`check:locales`（293 key × 11）/ `size:gate`（343.84 KB）/ `check:arch` 均 ✓；注入违规验证 **13/13**（命名色 `red`、动态 import、require、hsl、Unicode 转义中文、locale 多余 key、体积阈值，均 exit 1 拦截；`'red'` 字符串字面量不误伤；恢复后哈希一致）。
4. **容器真实 Electron 45 启动**：✓ Electron 45.7.0 / Chromium 156.0.8078.129 / Node 24.23.0，file:// 加载，`#root` 子节点 1、CM6 渲染、545 条 CSS 规则、主题背景色生效、**控制台零错误**（探针输出见第五节）。
5. **体积**：首屏 gzip **343.84 KB ≤ 450 KB**（余量 106.16 KB）；主进程 main.js 182.61 KB（iconv-lite，不进首屏门禁）。
6. **改动文件清单**：见第十节；`git status` 确认 7 个既有未提交改动（workflows/README×2/docs×2/tsconfig×2）保持原样未提交，`allowScripts` 补丁原样保留（仅叠加 electron@45.7.0）。
7. **降级/未完成/风险**：见第六、七节（诚实清单；minimap / 视觉行号为授权降级窗口）。

## 十、改动文件清单

**新增**：
- `src/components/CodeMirrorEditor.tsx`（CM6 包装 + EditorHandle + 内核持有）
- `src/core/kernel/cm6/{index,kernel,search,outline,commands,nodes,sequence-cm6}.ts`（内核；sequence-cm6 为 P1-5 修复新增）
- `src/core/kernel/cm6/kernel.test.ts`（35 用例，含对抗审查回归区块）
- `src/core/config/schema.ts`（AppConfig/Note 校验器）
- `src/core/feature/detect.ts` + `detect.test.ts`（detectFeatures 落点迁移，P0-2）
- `src/platform/electron/{fs-port,file-codec,csp}.ts`（平台端口实现）
- `src/platform/electron/file-codec.test.ts`（13 用例）
- `docs/M0B-IMPLEMENTATION.md`（本文）

**修改**：
- `package.json`（electron 45.7.0、electron-builder ^26.18.0、CM6 五依赖、iconv-lite、移除 mark.js/@types/mark.js、**移除 @codemirror/search 死依赖**、allowScripts 叠加 electron@45.7.0）
- `package-lock.json`（依赖同步）
- `electron/main.ts`（FsPort 接线、CSP 注入、schema 校验接入 save-note、**save-file/save-file-as 盲写移除 + probeFileMeta + validateFilePath（P1-1）**）
- `electron/preload.ts`（saveFile/saveFileAs 增 meta 参数）
- `src/types.d.ts`（FileContent/ElectronAPI/reloadFile 扩展 FileMeta）
- `src/App.tsx`（删 normalizeText、fileMeta state、textareaRef→editorRef、**大纲接 getOutline（P0-2）**、**预览态 CSS Highlight API 高亮（P1-11）**、META_PROBE_FAILED 文案（P1-1）、unknown 提示（P1-4）、focusLine 语义（P1-9）、paddingTop 实测（P1-8））
- `src/components/EditorArea.tsx`（重写为 CM6 版；documentId/fileMeta 透传、indentType 透传、Ctrl+滚轮缩放）
- `src/hooks/useSearchReplace.ts`（textareaRef→editorRef；**匹配算法委托 core findMatches（P0-2）**）
- `src/App.css`（CM6 样式 + `::highlight(oncepad-search-preview)` + `.cm-focused-line`）
- `src/core/util/encoding.ts` + `encoding.test.ts`（**P1-3 latin1 语义统一 + 启发式分流**）
- `src/locales/*.json`（11 份：新增 file.openFailed/saveProbeFailed/saveFailed、序号补全设置等 key，293 key）
- `scripts/check-architecture.mjs`（**P2-13 builtinModules、P2-14 命名色词表、P2-16 electron/ 扫描**）
- `scripts/gen-cjk-baseline.mjs` + `scripts/lib/cjk-scan.mjs`（**P2-15 \u{…} 转义 + 豁免收紧；electron/ 基线**）
- `scripts/baselines/zh-cjk.json`（基线同步）

**删除**：`mark.js` / `@types/mark.js` / `@codemirror/search` 依赖；EditorArea 的 minimap/视觉行号/overlay/mark.js/mirror 相关代码；App.tsx 的 `normalizeText`/`handleTabKey`/`handleWheel`/`overlayRef`；useSearchReplace 的逐行匹配副本。

**未触碰**（既有未提交改动，保持原样）：`.github/workflows/deploy-pages.yml`、`README.md`、`README_CN.md`、`docs/RELEASE.md`、`docs/manifest.json`、`tsconfig.json`、`tsconfig.node.json`，及 `package.json` 的 `allowScripts` 原有补丁内容。---

## 十、修复验证轮（3 路）发现的追加修复

M0b 提交（`02ecc70`）后另开 3 路验证审查（架构一致性 / 数据安全与门禁 / 回归与体验）。结论：**M0b 可判通过**（核心修复经独立实测真实有效、无回归），但"回归与体验"路实测出 **4 处用户可感知差异**（原审查表未列），已全部修复（提交 `5588d0e` + `d48877d`）：

| # | 问题 | 根因 | 修法 |
|---|---|---|---|
| 1 | **序号「Enter 接受」语义回退** —— `① foo` 按 Enter 不再续成 `② `（中文数字/圆圈数字等 9 种前缀全受影响） | v1.1.0 起 Enter **始终**接受序号建议（修"双回车退出列表"的 bug，v1 `EditorArea.tsx:300-306`）；M0b 的 `acceptOnEnter` 默认 false 改掉了它 | 设置**真正生效** + 默认改为**开**（老用户无该配置项时即为 true，行为与 v1 一致）；内核兜底默认同步为 true |
| 2 | **`seqAcceptOnTab` 开关失效** | 设置面板有该开关，但 props 未串接、组件里硬编码 `acceptOnTab: true` | 全链路串接：App → EditorArea → CodeMirrorEditor → `kernel.setSequenceOptions` |
| 3 | **状态栏「字数」口径变更** | v1 = 去空白字符数（中文每字计 1）；M0b 改成了词数（中文整句计 1）→ 数字剧变 | 恢复 v1 口径 |
| 4 | **预览态搜索高亮无当前项区分** | v1.3.2 P3 用橙色标当前项；M0b 只有单一黄色 | 按 `data-source-line` 拆成两个 highlight，配色对齐 v1（普通 `rgba(255,235,59,.4)` / 当前 `rgba(255,152,0,.6)`） |

### 两处"过度声称"的订正

| 文档原文 | 事实 | 订正 |
|---|---|---|
| 序号补全"已恢复…+ 继续输入接受" | v1.1.0 起即只提供 Tab/Enter（"继续输入即接受"在 v1.1.0 被移除，v1 `SettingsPanel.tsx:157` 注释可证）；v1 locale 里的 `seqAcceptOnType` 是历史孤儿键 | 改为"v1.1.0 起不再提供该项"，非回归 |
| "搜索/dirty 全部经契约方法" | UI 搜索走 core 纯函数 + `EditorHandle.replaceRange`（非 `kernel.search`），dirty 走 App 侧文本比较（`text !== lastSavedText`） | 登记为 M1 接线项：`IEditorKernel` 尚有 9 个方法 UI 运行时零消费（仅单测覆盖） |

### 验证审查给出的非阻塞观察项（移交后续里程碑）

| # | 观察项 | 归属 |
|---|---|---|
| 1 | `save-file` 不限目录：可写任意**已存在**的受支持文本文件（v1.1.0 既有设计；M0b 补了 `validateFilePath` 但未加目录白名单），CSP 是唯一纵深防线 | 安全加固（后续） |
| 2 | `set-draft-ttl-days`：`entry.id` 来自 index.json 未二次过 UUID 校验（需 index.json 先被篡改） | 低危，可延后 |
| 3 | `writeAtomic` 的权限保留在 Windows 上失效（`chmodSync` 对非只读位无效，0o600→0o666） | 平台差异，已知 |
| 4 | `size-gate.mjs` 漏计 `modulepreload` 链接（当前单 chunk 不触发；未来代码分割会漏计首屏） | 门禁加固（M1） |
| 5 | CSP `onHeadersReceived` 无 urls 过滤（默认 `<all_urls>`，第三方请求也过 JS 回调） | 性能，非安全 |
| 6 | 门禁命名色词表会误伤英文句子中独立出现的颜色词（`brown`/`red`/`grey`） | 低危，范围窄 |
| 7 | 编码探测仍有两类边界：GBK 字节恰构成合法 UTF-8 时真误判（概率极低）；latin1 的 cp1252 特有字节（0x80/0x93）保守拒识（安全失败，用户需转存 UTF-8） | 已知局限 |

### 必须在有 GUI 的机器上人工验收的清单（容器无头只能验到"渲染 + 零错误"）

**P0（核心手感）**：① 无空格中文长段落正确折行、无横向滚动条；② 中文 IME 候选期间无错乱（重点验 IME 确认 Enter 与序号幽灵的交互）；③ 序号补全的幽灵预览与接受（Tab/Enter）、空项 Enter 退出列表、①/一、 等前缀；④ Ctrl+滚轮缩放且不触发页面缩放。

**P1（定位与高亮）**：⑤ 大纲跳转 → 目标行置于视口 1/3 + 高亮 3 秒后清除；⑥ 模式切换高亮条跟随滚动且位置准确；⑦ 编辑态与预览态的搜索高亮（当前项区分）与 next/prev 回卷；⑧ 选区拖拽 / 复制粘贴 / 撤销重做手感。

**P2（开关与反馈）**：⑨ 占位符随语言切换即时变；⑩ 设置即时生效（行号/序号/缩进/占位符/两个接受方式开关）；⑪ unknown 编码 / 无效路径打开有 toast 提示；⑫ 状态栏字数口径符合预期。

**跨平台**：Windows 与 Linux 分别核 WCO 标题栏按钮位置与圆角、CJK 字体度量与行高、Ctrl/Cmd 快捷键、IME 时序、GBK 文件往返。

