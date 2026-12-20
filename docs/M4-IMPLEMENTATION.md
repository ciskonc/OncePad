# OncePad v2 · M4 实施记录（Mermaid）

> 状态：**实施完成并落主线（main = `9e12e82`）；L2 首轮 FAIL(D1) 已修复待复跑；待最终对抗审查与用户终审 / 推送授权**（2026-12-20）
> 规格：设计书 `docs/architecture-v2-design.md`（AOS 项目文档区）§8.1、§16 M4 行、§18（D22 等）、§20.8；方案 `docs/working/plan-all-20261220-v2.md` §二
> 证据：路 B 兼容实证 `docs/working/compat-evidence-20261220.md`；路 C 偏差裁决 `docs/working/m4-c-deviations-20261220.md`；L2 首轮结果 `docs/reviews/20261220_l2_m4.md`

## 一、范围与拆分（提交链，b48ae8b 之后）

| 块 | 内容 | 提交 |
|---|---|---|
| M4-b 渲染器 + 净化 | `src/lib/mermaid-renderer.ts` + `src/lib/mermaid/sanitize.ts`（冻结接口、loadMermaid 注入、不 import mermaid） | `c04d175` |
| M4-a 依赖 + M4-c 主题通道与接线 | `mermaid@11.17.2` + `@lezer/markdown@1.8.3` 显式声明；纯动态 import 自然分包；LAZY_LOADERS mermaid loader + 失败收敛；core theme 通道；CodeMirrorEditor / EditorArea / App 接线；locales 11×322 | `1b3c369` |
| 配套小修 | `detect.ts` hasDiagram 收紧只认 mermaid；`engines.node ">=23.6"`；widgets a11y 等（路 F2） | `18f5b8f` |
| D1 修复 | 渲染器改收围栏内容纯源码（`AtomicBlock.content`），修复全图降级 | `a754bfd` |
| U8 性能（非 M4 本体，随批落主线） | 原子块增量扫描 + `ensureTreeForScan` 大文档降频 + 视觉行号视口化 | `9e12e82` |

## 二、关键设计（实施口径）

1. **渲染器**（路 D）：有界串行队列（并发 1、pending 上限 16、超限直接降级不排队）；渲染超时 `Promise.race` 10 s（标 failed、立即释放队列、晚到结果按 settled 丢弃）；源码长度门禁 `MAX_TEXT_SIZE = 50000`（超限不排队直接降级——mermaid `maxTextSize` 实测不可靠，渲染器侧自实现）；LRU 缓存 32 条（source+theme）；主题 epoch stale guard + `el.isConnected` 检查；每图唯一 id `oncepad-mmd-<n>`；每次渲染前以当前 theme `initialize`；SVG 写入后派发 `oncepad:block-layout-changed` → `view.requestMeasure()`；`DOMParser` + `importNode` 安全写入（**绝不用 innerHTML**，parsererror 降级）。
2. **净化**（`lib/mermaid/sanitize.ts`）：DOMPurify SVG profile + `FORBID_TAGS` 含 foreignObject/script/image（纵深防御）+ `sanitizeCss`（剥 `@import`/`expression(`/`behavior:`/`-moz-binding`/外部 `url()`，仅留 `url(#…)`）。**实测修正**：`ALLOWED_URI_REGEXP: /^#/` 会误剥 `d`/`x`/`y`/`width`/`height`/`viewBox` 等合法属性破坏渲染，改用精准 URI 属性预处理（证据见路 D 交付报告）。
3. **loader 失败收敛**（路 C，`lib/lazy-load-convergence.ts`，对抗审查 P2-1）：动态 import 失败细节仅经 `writeErrorLog` 送主进程日志，仅抛固定通用码 `lazy-load-failed`（不含 path/URL/盘符/node_modules）；UI 把该码投影为无 reason（只显示既有本地化文案「加载失败」）。L2 断言 15 PASS。
4. **主题通道**（路 C，core 唯一改动点，只出现 `'dark'|'default'`）：`options.ts` 增 `BlockTheme` 与 `BlockRenderContext.theme` / `LivePreviewOptions.blockTheme`；`kernel.setBlockTheme`（disposed 守卫）；`RenderedBlockWidget.eq` 增比 theme；App 计算 `mermaidThemeFor(effectiveScheme)` 注入；mermaid 降级文案 keys（`editor.mermaid{RenderFailed,RenderTimeout,TooLong,QueueFull}`）11 份 locale 同步。
5. **D1 修复**（`a754bfd`）：L2 首轮根因——`findAtomicBlocks` 对 FencedCode 取的 source 含开闭围栏标记，`mermaid.render` 收到带围栏文本 → `No diagram type detected` → 所有图降级。修法：`AtomicBlock` 增 `content` 字段（FencedCode 的 CodeText 子节点纯内容），渲染器 `ctx.source` 对 diagram 用 `content`；占位 widget 仍用 `source`（源码保真）；14 例新测试（先红后绿 + 变异自检）。

## 三、实施期裁决与偏差（已追认 / 已定）

| # | 事项 | 结论 |
|---|---|---|
| 1 | **未用 vite `manualChunks`**（路 C 偏差 A，lead 追认） | 实测对象 / 函数形式显式拆 chunk 均触发 Vite 向 index.html 注入 `<link rel=modulepreload>`，使 mermaid chunk 计入首屏 size-gate（534.28 KB / 1196.96 KB 均超 450 KB）；改纯动态 import 自然分包后 size-gate 357.66 KB 通过、mermaid 仍为独立动态 chunk、index.html grep mermaid = 0。方案目标（不进首屏 + 独立 chunk + ≤450 KB）全部达成 |
| 2 | mermaid 11 `export default` 桥接（偏差 B，追认） | `loadMermaid` 用 `.default as unknown as MermaidLike`；运行时路 B 实证兼容 |
| 3 | detect.ts 收紧（偏差 C「登记后续」） | **已落地**（`18f5b8f`）：hasDiagram 只认 mermaid 围栏，去掉 plantuml/ditaa/graphviz/dot，避免误启懒加载 |
| 4 | 队列口径 | §20.5 P4「多图 id 不冲突 → 渲染队列串行化可取消」的推断被对抗审查 P1-1（安全边界：渲染 DoS）推翻 → **保留有界串行队列**（并发 1、pending 16、可取消未开始任务） |
| 5 | 路 B 兼容实证要点（优先于方案旧写法） | ① `htmlLabels:false` 必须 **initialize 根级**（mermaid 11.17.2 flowchart 级配置无效，label 仍在 foreignObject）；② `maxTextSize` 不可依赖（51007 字符未拦截，先触发 maxEdges 默认 500）；③ DOMPurify 默认保留 `<style>` 且 mermaid CSS 已按图 id 作用域（57/61 选择器带 #id）；④ 外部 `url()` 与 `data:` URI 默认不被剥 → 必须显式白名单；⑤ render 无 abort/cancel；⑥ 临时 DOM 渲染后自清理（finally 清理属冗余保险） |

## 四、验证状态（诚实清单）

### 4.1 门禁

各提交在实施分支 / worktree 内门禁全过（build / npm test / locales 11 份 / check:arch / size:gate，exit 0；逐提交数字见各提交消息，size-gate 首屏 gzip 357.66–358 KB ≤ 450 KB）。**主线集成后的全量门禁复跑与 L2 复跑未在本记录断言，交接时建议对最新 main 快照复跑。**

### 4.2 独立 L2 首轮（main = `1b3c369`，Docker 真 Electron 45.7.0，只证伪不修）

总评 **FAIL（P0 D1 阻塞）**，详见 `docs/reviews/20261220_l2_m4.md`：

| 结果 | 断言 |
|---|---|
| PASS | 11（自动加载 探测→loading→ready，rendered=3）、12（手动加载 off→planned→点加载→ready；katex unavailable）、15（loader 失败仅「加载失败」通用文案、无路径、细节进主进程日志）、16（首屏无 mermaid chunk、index.html 仅入口 JS/CSS、控制台 CSP/pageError 全 0） |
| 部分（模块级 PASS） | 13 / 14（净化单测正确；真实应用产物断言被 D1 阻塞） |
| FAIL / 未验证 | 1–5、8–10（D1 阻塞或依赖渲染成功）；6 降级机制有效但「另一图正常」被 D1 阻塞；7 被 O1 阻塞（64k 文档语法树超 50 ms 预算，门禁已由单测覆盖）；17 反自证未做 |

观察项：O1（64k 解析超预算）→ U8 已修（`9e12e82`），待复验；O2（loading/planned 瞬态未捕捉，时序限制，单测覆盖）。

**D1 已修复（`a754bfd`），待对最新 main 快照复跑**（复用脚手架 `run-m4.ps1`，`-Tests` 指定子集）。

### 4.3 可选未做（保持登记）

IME 组合态自动化、另存为 / P1-1 保存竞态 E2E、断言 17 反自证破坏提交实验。

## 五、当前状态与下一步

- **当前状态**：实施完成并落主线（main `9e12e82`）；L2 首轮 FAIL(D1) 已修复待复跑；对抗审查复审（用户定 2 席）未做；用户终审 / 推送授权未做。**本里程碑未关闭。**
- **下一步**：① 对最新 main 复跑 L2（含 D1 / U8 修复验证）；② 对抗审查复审；③ 用户终审通过并明确授权后 push fork；④ 更新 STATUS / AGENTS / handoff。

## 六、残余风险登记（M4 相关，已接受）

| # | 风险 | 缓解 |
|---|---|---|
| R6 | 超时渲染任务后台可能继续占用 CPU 直到自完成 / 失败（mermaid API 无 AbortSignal） | 长度门禁 + 并发 1 + pending 上限 16 + 超时释放队列；若 mermaid 支持取消再接入（方案 §五 R6） |
| R3 | CSP `img-src` 允许任意 http/https 网络图片（远程图片功能既有取舍） | 登记不改 CSP；Mermaid 产物另由净化器禁止外部 URI / `url()`（方案 §五 R3） |
| — | 渲染器 `queueMicrotask(pump)` 要求容器在微任务前同步插入 DOM | CM6 widget toDOM 满足；端到端时序由 L2 断言 5 复跑验证（路 C 偏差记录） |