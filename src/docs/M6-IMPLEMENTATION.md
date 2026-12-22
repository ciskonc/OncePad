# OncePad v2 · M6 实施记录（导出 HTML/PDF）

> 状态：**四层全部完成，本地未推送**。main 基线 `aca6181`（三层已合入）；本轮接线分支 `feat/m6-export-ui-20261222`（5 提交 `01d2aa0…<docs>`，基于 `aca6181`）。本机门禁：`npm test` 141 文件 / 2266 测试全过（基线 140/2241 + 本轮 25）、`check:locales` 11×488、`check:arch` 通过、渲染层 `tsc --noEmit` 通过、主进程口径 `tsc -p tsconfig.export-wiring.json --noEmit` 通过；容器完整门禁见 §六。L2 独立真机验收（E1–E9）未激活，见 §七交接。
> 方案唯一依据：`docs/working/plan-m5-closeout-m6-20261222-v1.md`（§4 架构 / §8 UI / §10 降级总表 / §11 验收）。
> 分工：契约层（`src/core/export/`）与渲染层（`src/lib/export/`）、主进程（`src/platform/electron/export/`）由执行者席 B 前序轮交付；本轮（B4）负责进程间接线、导出对话框、11 语 i18n、App 接线与本文档。

## 一、范围与提交链

### 1.1 前序三层（lead 登记 sha ↔ main 实际 sha）

lead 登记的执行分支 sha 与 main 祖先存在改写（合并时 rebase/cherry-pick）；`git log` 实测如下，主题一一对应：

| 层 | lead 登记（执行分支） | main 祖先实际（同主题等价提交） |
|---|---|---|
| 契约层 | `f6ec5e5`（image mime 抽取）… `91b83ab`（images 模块补漏） | `b6a3125`、`8ff1f44`（契约类型/port/limits D-M6-13）、`bd6555e`（打印配色/导出样式/主题快照）、`981142d`（CJK 字体/规模预估/文档组装）、`a5ec8c6`（四件单测） |
| 渲染层 | `f17d90e`（LAYOUT_EVENT 导出）… `af78074`（路径域 assetsInlineLimit 内联字体） | `37c5eb6`、`f6891e4`（buildKatexCss + loadKatexAssets）、`8d710e3`（buildExportStyles + loadStyleAssets）、`6c679ab`（离屏 mermaid 批渲染）、`be1e850`（plan 编排）、`aca6181` |
| 主进程 | `d91bc95` … `c3c3e19`（**原 sha 直接在 main 祖先**） | `76b9fc6`（PrintToPdfOptions 扩展）、`88f0b6b`（页眉页脚去色值兜底）、`87e5e91`、`d91bc95`（resolve-images）、`3a9f75d`（write-html 原子写）、`2978227`（print 隐藏窗口端口）、`6aebdf5`（export:run 编排 + busy 单飞）、`54e8fa2`（isTrustedOwnerSender 别名）、`6f9a5e1`、`f79b7c7`（bundle 豁免单文件上限）、`c3c3e19`（intent 字节上限） |

### 1.2 本轮（B4，分支 `feat/m6-export-ui-20261222`，未推送）

| 提交 | 内容 |
|---|---|
| `01d2aa0` | `feat(export): wire export IPC port through preload, renderer types and main` —— preload 暴露 `electronAPI.export.run`（恰 1 invoke，通道同源 `EXPORT_CHANNELS`）；`ElectronAPI.export` 派生 `ExportPort`；main.ts 在 syntax 接线后接 `registerExportIpc` + `createPrintPort`（鉴权共用 windows Map、defaultDir=downloads、原子写注入、白名单日志） |
| `030ef1f` | `feat(export): forward mermaid degraded-copy labels through createPlanDeps` —— `PlanDepsOptions.mermaidLabels` 透传（渲染器内置兜底文案为中文，导出路径必须转发当前语言；plan.test +2） |
| `124d177` | `feat(locales): add export.* subtree to all 11 locales` —— 每语 61 键（a11y 2 + notice 11 + err 9 + 界面 39）；纯新增式写入（每文件 diff +70/-0，保留 CRLF 与 2 空格缩进） |
| `bd50923` | `feat(export): add ExportDialog component with full state machine` —— 对话框组件 + 23 测 |
| `<本轮 docs 提交>` | `docs(export): add M6 implementation record` —— 本文档（本表上方 4 笔 + 本笔 = 本轮全部 5 提交） |

## 二、契约摘要（以代码为准）

- `core/export/types.ts`：`ExportIntent`（schemaVersion 1 / title / lang / bodyHtml / style{mode,cssVars,css,pageCss} / images / notices / stats）；`ExportNotice.kind` 共 11 种；`ExportResult` 三态（成功 + fileName/warnings、canceled、错误码）；`ExportErrorCode` 9 码；结构化克隆安全（plain/string/number/bool/Uint8Array）。
- `core/export/port.ts`：`ExportPort.run` + `EXPORT_CHANNELS.run = 'export:run'`（恰 1 invoke；preload / 渲染层 / 主进程三处同源）。
- `core/export/estimate.ts`：三档规模判定 ok / large（chars>200k ∨ diagrams>30 ∨ images>50）/ too-large（chars>2M），reasons 为稳定 token。
- `core/export/fonts.ts`：`checkCjkFont(text, fontNames)` —— 正文含 CJK 且系统未检出 CJK 字体 → false（非阻断提示，PDF 尤其）。
- `core/export/limits.ts`：D-M6-13 上限常量 + `checkRequestShape` / `checkIntentBytes` / `checkSingleFileLimit`（html-bundle 豁免单文件上限，`f79b7c7`）。

## 三、渲染管线与 PDF 编排要点

- `lib/export/plan.ts` `buildExportPlan(text, deps, opts)`：正文（private 协调器 + single-flight 250ms×8 重试）→ 离屏 mermaid 批渲染（进度 done/total、上限 100、可取消）→ DOM 级剥离（data-source-line / data-math-idx / script / on* / javascript:，零 `<script>` 断言）→ 图片分流（data: 原样；oncepad-img: fetch→别名；http(s) HTML 保留、PDF 占位；其余占位）→ 样式拼合（export.css + syntax.css + KaTeX CSS 字体 data: + 打印配色/主题快照 + @page 仅 PDF）。取消 = `ExportCancelledError` 静默。
- `createPlanDeps`：private 协调器实例（永不与 App 共享）、懒 KaTeX、mermaid 批 + 动态 import、协议 fetch。本轮新增 `mermaidLabels` 透传（见 §五偏差 B-1）。
- `platform/electron/export/print.ts`：隐藏窗口（show:false、sandbox、contextIsolation、无 preload、无 IPC）+ 独立内存 session（分区 `oncepad-export`）+ `onBeforeRequest` 模块级一次性注册拦截全部 http/https（零出站，计数进日志）→ temp 一次性目录 loadFile → executeJavaScript 等字体/图片就绪 → printToPDF（printBackground、preferCSSPageSize、outline 双开 generateDocumentOutline/generateTaggedPDF、页眉页脚模板可选；**不传** pageSize/landscape/margins —— 纸张与方向由 @page 控制）→ 60s 超时 → finally 关窗删临时目录。
- 落盘：`write-html.ts` 单文件 tmp→rename 原子写；bundle `_files/` 复用/创建（不删无关文件），HTML 主文件最后写、成败以主文件为准；`sanitizeBaseName`（非法字符/保留名/120 限长）。

## 四、IPC 与主进程二次校验清单（不信任渲染层，§9）

接线（`electron/main.ts`）→ `registerExportIpc`：

1. **sender 鉴权**：`isTrustedOwnerSender`（= `isTrustedSyntaxSender` 同一引用）—— 属主窗口（main windows Map + BrowserWindow.fromWebContents）+ 主帧（senderFrame === sender.mainFrame）；不可信 → `E_EXPORT_FORBIDDEN_SENDER`，零写盘零打印，仅记 `[export] kind=sender-rejected channel=export:run`。
2. **形状校验** `checkRequestShape`：字段缺失 / schemaVersion≠1 / 别名格式 / 数量 → `E_EXPORT_BAD_REQUEST` / `E_EXPORT_IMG_ALIAS` / `E_EXPORT_TOO_LARGE`。
3. **PDF 选项补验** `isPdfTargetOptions`（checkRequestShape 不覆盖 pdf 选项）。
4. **意图字节上限** `checkIntentBytes`（bodyHtml+css+pageCss+图片字节近似，`c3c3e19`）。
5. **busy 单飞**：同一时刻仅 1 任务，`E_EXPORT_BUSY`（D-M6-11）。
6. `runExport` 纯编排：`resolveExportImages`（别名→data:/bundle 相对路径；单文件上限、缺失别名拒绝）→ `buildExportDocument` 零残留断言 → PDF 先 renderPdf 后对话框（§7.4）/ HTML 先对话框后落盘（取消零写盘）→ 扩展名固定追加 → `fsWriteFileAtomic` 原子写（PDF）。
7. **日志白名单**：每路径恰一行 `[export] fmt= mode= bytes= imgs= diag= ms= code=`；字段全过滤，绝不记标题/路径/正文/别名/URL；`log` = `writeErrorLog('WARN', line)`。
8. `electronAPI.export` 仅经 contextBridge 暴露 `run`；渲染层无任何路径输入（保存对话框主进程自选，defaultDir=`app.getPath('downloads')`）。

## 五、偏差登记

- **A（契约/渲染/主进程层，继承自各层头注释）**：
  - `core/kernel/ports/print.ts` 的 `PrintPort`（「对当前窗口打印」假设）与隐藏窗口方案不匹配，**M6 未使用该预留接口**，`print.ts` 另提供单方法 `ExportPrintPort.renderPdf`（已登记 lead）。
  - 协调器 `status` 为 `'syntax' | 'fallback'` 二值——导出与预览同语义：fallback 时采用其 html 并按 notices 映射提示。
  - `fonts.ts` 匹配表只含 ASCII/罗马化 family 名：系统仅报中文本地名时漏判为「无 CJK 字体」→ 方向是多提示、不漏真警告（门禁③禁中文字面量，登记不修）。
  - mermaid 渲染器内置降级文案为**中文兜底**（`DEFAULT_LABELS`）。
  - `math-plugin` 预览侧未闭合公式不吞到文尾（与 live 差异，既有登记，导出沿用预览语义）。
- **B（本轮 B4）**：
  - B-1 `createPlanDeps` 最小扩展：新增 `mermaidLabels?` 透传给 mermaid 批渲染（A 中「中文兜底」会随导出物落盘，必须转发当前语言文案）；plan.test.ts 同步 +2 测。`buildExportPlan` 签名未动。
  - B-2 测试文件名为 `ExportDialog.test.ts`（方案 §11.1 写 `.tsx`）：仓库 vitest `include` 仅 `src/**/*.test.ts`，React 组件测试沿用 `SyntaxPacksPanel.test.ts` 同款 `.ts` + `createElement` 范式（jsdom）。内容等价，无 JSX。
  - B-3 i18n 未建 `export.canceled`（保存对话框取消 / 渲染取消均**静默**回 idle，方案 §10「无提示」口径）；selectors.mjs 中的 `statusPrinting` 键未落地（processing 一态覆盖「主进程处理+打印」），回填时已从选择器移除并补 `estimateTooLarge`。
  - B-4 错误边界复用 `SettingsPanel` 导出的 `SyntaxPacksErrorBoundary`（SettingsPanel 为 App 静态 import，零 chunk 开销、不改其文件）；fallback 文案 `export.errLoad` + 关闭按钮。
  - B-5 对话框 `mermaidLabels` prop 为 API 兼容透传（经 `createPlanDeps` 进入批渲染），组件本体不直接消费。

## 六、实证记录（lead 探针 + 本轮实测）

- **KaTeX 字体内联（lead，Vite 5.4.21）**：`import.meta.glob('…', { query: '?inline' })` 对 glob 资产**无效**——原写法仅 1 个字体被内联、其余 19 个输出为文件；修法 = 普通 glob + `vite.config` 路径域 `assetsInlineLimit` → 20 个 woff2 全部内联为 `data:font/woff2`（`katex-css.test` 20 映射断言为阶段 1B 首个单测）。
- **vitest 资产语义**：vitest 下 `.css?raw` 为空串、普通 glob 为空 Map —— 相关单测全部走**注入路径**（不依赖真实资产）。
- **首屏基线**：容器构建首屏 gzip **366.48 KB**（接线前，≤ 450 KB 门禁）。
- **本机五项门禁（本轮实测，2026-12-22）**：`npm test` **141 文件 / 2266 tests 全过** exit 0；`check:locales` **11×488** exit 0；`check:arch` exit 0（electron/main.ts 89 行 / mermaid-renderer 4 行均在硬编码基线内）；`npx tsc --noEmit` exit 0；`npx tsc -p tsconfig.export-wiring.json --noEmit`（主进程口径，lib ES2020 无 DOM）exit 0。
- **容器完整门禁（接线后实测，verify-docker -Install）**：exit=**0**（build + 容器内 141/2266 tests + locales 11×488 + arch + size:gate 全过）；**首屏 gzip 368.89 KB**（index.js 358.94 + index.css 9.95），较 366.48 基线 **+2.41 KB**（= 工具栏按钮 + exportOpen + 懒容器 + 复用错误边界的首屏增量；略超方案预估 ≤1 KB，如实登记）。
- **字体统计（接线后导出模块进产物的最终证据）**：`BUILD_OK`；`KATEX_DATA_URI_COUNT=20`（20 个 woff2 全部内联）；`WOFF2_FILES_IN_DIST=0`（产物零散落字体文件）；`dist-renderer/index.html` **无任何 export / katex / plan chunk 的 `modulepreload`**（仅首屏 css link）；导出链懒 chunk 实测落盘：`ExportDialog-*.js` 33 KB、`katex-css-*.js` 375 KB（含字体 data:）、`mermaid-batch-*.js`、`katex-*.js` ×2、`katex-renderer-*.js`——首屏关键 chunk 均不含。

## 七、L2 交接（待激活）

- 脚手架：`05_CACHE/agent_ws/oncepad/m6-l2_20261222-1210/out/l2/`（复用 M5 真 Electron 容器镜像 `oncepad-l2-electron:latest`）。
- `selectors.mjs` 已由本轮回填：SEL 全部关键控件选择器（`uiReady()` 依赖的 `formatRadioPdf` / `btnExport` / `btnCancel` / `doneRegion`）与 I18N 的 en 文案按实际 DOM 填写；「按钮按 `data-export` 属性定位、单选按 name/value 定位」。同目录 `README.md` 已注明回填完成。
- E1–E9 待激活：E1 入口/懒加载/默认值；E2 HTML 单文件离线可看（字体 fonts.check、mermaid svg、CSP、零残留）；E3 文件夹包；E4 PDF（pdf-lib 校验 MediaBox//Outlines/拦截日志）；E5 取消零写盘；E6 安全面注入向量；E7 回归 + i18n（en/ja 无裸键）；E8 反自证五项；E9 规模提示。
- PDF 校验工具：镜像内无 qpdf/pdfinfo 等，需在 L2 工作目录预装 `pdf-lib` 挂载进容器（方案 §11.4）。

## 八、已知限制与非目标

- 非目标（方案 §2.3 原样）：远程图片下载、自定义页眉页脚模板、预览渲染 Mermaid、包定义导出、PDF 字体子集内置（仅探测+提示）。
- bundle 文件夹整体非原子（以 HTML 主文件为成败标志；已落地图片可复用）。
- 非 zh-CN/en 的 9 语译文为机写初翻，待人工校对（方案 §16 已预期登记）。
- 对话框选项控件在 rendering/processing 期间禁用；processing 不可取消（主进程 busy 单飞窗口期）。

## 九、状态

- 分支 `feat/m6-export-ui-20261222`（worktree：`05_CACHE/agent_ws/oncepad/m6-wiring_20261222-1250/out/wt`），**本地提交，未推送**（推送须经用户明确授权，仅推 `fork`）。
- 合入 main 由 lead 执行；合入前建议跑容器完整门禁与 L2 E1/E2 抽验。
