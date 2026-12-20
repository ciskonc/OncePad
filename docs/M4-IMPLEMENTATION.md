# OncePad v2 · M4 实施记录（Mermaid）

> 状态：**M4 已通过 L2（r4）与最终对抗审查，闭环；待推送 fork 与用户终审**（main = `f10fec9`，2026-12-20）
> 规格：设计书 `docs/architecture-v2-design.md`（AOS 项目文档区）§8.1、§16 M4 行、§18（D22 等）、§20.8；方案 `docs/working/plan-all-20261220-v2.md` §二
> 证据：路 B 兼容实证 `docs/working/compat-evidence-20261220.md`；路 C 偏差裁决 `docs/working/m4-c-deviations-20261220.md`；L2 四轮 `docs/reviews/20261220_l2_m4.md` / `20261220_l2_m4_r2.md` / `20261220_l2_m4_r3.md` / `20261220_l2_m4_r4.md`；最终对抗审查 `docs/reviews/20261220_impl_review.md`；用户裁决 `docs/working/user-decisions-20261220.md`

## 一、范围与拆分（提交链，b48ae8b 之后）

| 块 | 内容 | 提交 |
|---|---|---|
| M4-b 渲染器 + 净化 | `src/lib/mermaid-renderer.ts` + `src/lib/mermaid/sanitize.ts`（冻结接口、loadMermaid 注入、不 import mermaid） | `c04d175` |
| M4-a 依赖 + M4-c 主题通道与接线 | `mermaid@11.17.2` + `@lezer/markdown@1.8.3` 显式声明；纯动态 import 自然分包；LAZY_LOADERS mermaid loader + 失败收敛；core theme 通道；CodeMirrorEditor / EditorArea / App 接线；locales 11×322 | `1b3c369` |
| 配套小修 | `detect.ts` hasDiagram 收紧只认 mermaid；`engines.node ">=23.6"`；widgets a11y 等（路 F2） | `18f5b8f` |
| D1 修复 | 渲染器改收围栏内容纯源码（`AtomicBlock.content`），修复全图降级 | `a754bfd` |
| U8 性能（非 M4 本体，随批落主线） | 原子块增量扫描 + `ensureTreeForScan` 大文档降频 + 视觉行号视口化 | `9e12e82` |
| D2 修复 | `kernel.focusLine` 程序性定位避让原子块，修复模式切换后 mermaid 首块丢失（L2 D2 / P1） | `5af270e` |
| 最终审查 P2 修补 | detect 围栏口径对齐（认 `~~~mermaid`）+ mermaid 降级文案语言切换刷新（`setLabels`）+ 队列满测试边界修正 | `44c238d` |
| 安全审查 P2-NEW-1 修补 | `sanitizeCss` 转义归一化堵 `url()` 过滤绕过（探针 C1/C2） | `ac7fb3e` |
| D3 修复 | `canWrite` epoch 竞态放宽，修复主题切换后空容器（L2 D3 / P1） | `f10fec9` |

## 二、关键设计（实施口径）

1. **渲染器**（路 D）：有界串行队列（并发 1、pending 上限 16、超限直接降级不排队）；渲染超时 `Promise.race` 10 s（标 failed、立即释放队列、晚到结果按 settled 丢弃）；源码长度门禁 `MAX_TEXT_SIZE = 50000`（超限不排队直接降级——mermaid `maxTextSize` 实测不可靠，渲染器侧自实现）；LRU 缓存 32 条（source+theme）；主题 epoch stale guard + `el.isConnected` 检查；每图唯一 id `oncepad-mmd-<n>`；每次渲染前以当前 theme `initialize`；SVG 写入后派发 `oncepad:block-layout-changed` → `view.requestMeasure()`；`DOMParser` + `importNode` 安全写入（**绝不用 innerHTML**，parsererror 降级）。
2. **净化**（`lib/mermaid/sanitize.ts`）：DOMPurify SVG profile + `FORBID_TAGS` 含 foreignObject/script/image（纵深防御）+ `sanitizeCss`（剥 `@import`/`expression(`/`behavior:`/`-moz-binding`/外部 `url()`，仅留 `url(#…)`）。**实测修正**：`ALLOWED_URI_REGEXP: /^#/` 会误剥 `d`/`x`/`y`/`width`/`height`/`viewBox` 等合法属性破坏渲染，改用精准 URI 属性预处理（证据见路 D 交付报告）。
3. **loader 失败收敛**（路 C，`lib/lazy-load-convergence.ts`，对抗审查 P2-1）：动态 import 失败细节仅经 `writeErrorLog` 送主进程日志，仅抛固定通用码 `lazy-load-failed`（不含 path/URL/盘符/node_modules）；UI 把该码投影为无 reason（只显示既有本地化文案「加载失败」）。L2 断言 15 PASS。
4. **主题通道**（路 C，core 唯一改动点，只出现 `'dark'|'default'`）：`options.ts` 增 `BlockTheme` 与 `BlockRenderContext.theme` / `LivePreviewOptions.blockTheme`；`kernel.setBlockTheme`（disposed 守卫）；`RenderedBlockWidget.eq` 增比 theme；App 计算 `mermaidThemeFor(effectiveScheme)` 注入；mermaid 降级文案 keys（`editor.mermaid{RenderFailed,RenderTimeout,TooLong,QueueFull}`）11 份 locale 同步。
5. **D1 修复**（`a754bfd`）：L2 首轮根因——`findAtomicBlocks` 对 FencedCode 取的 source 含开闭围栏标记，`mermaid.render` 收到带围栏文本 → `No diagram type detected` → 所有图降级。修法：`AtomicBlock` 增 `content` 字段（FencedCode 的 CodeText 子节点纯内容），渲染器 `ctx.source` 对 diagram 用 `content`；占位 widget 仍用 `source`（源码保真）；14 例新测试（先红后绿 + 变异自检）。
6. **D2 修复**（`5af270e`）：preview→code 模式切换经 `kernel.focusLine` 恢复阅读位置，目标行落入 mermaid 块内时 U5 cursor reveal 把该块从渲染 widget 换成源码显示（首块丢失、5s 不恢复；Docker Electron 实证，非猜测）。修法：`resolveFocusPosAvoidAtomic` 把光标避让到原子块外（取块尾下一行行首；连续块逐块跳过；块延伸至文档尾退回块首前一位）；用户主动点进块内走 CM6 原生 selection（U5 reveal 编辑语义完整保留），大纲跳转等主路径行为不变；5 例新测试（真实 EditorView + oracle）。
7. **D3 修复**（`f10fec9`）：主题切换时两个 effect 声明顺序固定——先 `kernel.setBlockTheme`（compartment reconfigure → 装饰重建 → render() 创建新主题任务，epoch 取旧值）后 `renderer.setTheme`（epoch 递增）；微任务 pump 出队时 `task.epoch === themeEpoch` 比对失败 → 新主题任务被 stale guard 误拦且直接 settled → 容器永久空（无 SVG 无降级）。修法：`canWrite` 主题守卫放宽为「epoch 未过期 或 任务主题与当前主题一致」——epoch 比对仍拦截旧主题任务（含运行中），新主题任务不因创建时序被误拦；3 例新测试（渲染器级 effect 顺序复现 + 端到端真实 EditorView 接线）。

## 三、实施期裁决与偏差（已追认 / 已定）

| # | 事项 | 结论 |
|---|---|---|
| 1 | **未用 vite `manualChunks`**（路 C 偏差 A，lead 追认） | 实测对象 / 函数形式显式拆 chunk 均触发 Vite 向 index.html 注入 `<link rel=modulepreload>`，使 mermaid chunk 计入首屏 size-gate（534.28 KB / 1196.96 KB 均超 450 KB）；改纯动态 import 自然分包后 size-gate 357.66 KB 通过、mermaid 仍为独立动态 chunk、index.html grep mermaid = 0。方案目标（不进首屏 + 独立 chunk + ≤450 KB）全部达成 |
| 2 | mermaid 11 `export default` 桥接（偏差 B，追认） | `loadMermaid` 用 `.default as unknown as MermaidLike`；运行时路 B 实证兼容 |
| 3 | detect.ts 收紧（偏差 C「登记后续」） | **已落地**（`18f5b8f`）：hasDiagram 只认 mermaid 围栏，去掉 plantuml/ditaa/graphviz/dot，避免误启懒加载 |
| 4 | 队列口径 | §20.5 P4「多图 id 不冲突 → 渲染队列串行化可取消」的推断被对抗审查 P1-1（安全边界：渲染 DoS）推翻 → **保留有界串行队列**（并发 1、pending 16、可取消未开始任务） |
| 5 | 路 B 兼容实证要点（优先于方案旧写法） | ① `htmlLabels:false` 必须 **initialize 根级**（mermaid 11.17.2 flowchart 级配置无效，label 仍在 foreignObject）；② `maxTextSize` 不可依赖（51007 字符未拦截，先触发 maxEdges 默认 500）；③ DOMPurify 默认保留 `<style>` 且 mermaid CSS 已按图 id 作用域（57/61 选择器带 #id）；④ 外部 `url()` 与 `data:` URI 默认不被剥 → 必须显式白名单；⑤ render 无 abort/cancel；⑥ 临时 DOM 渲染后自清理（finally 清理属冗余保险） |

## 四、验证状态（闭环）

### 4.1 门禁

各提交在实施 worktree 内门禁全过（build / npm test / locales 11×322 / check:arch / size:gate，Docker verify-docker exit 0）：D1 `a754bfd` 1326 测试；D2 `5af270e` 1335（gzip 358.43 KB）；p2 `44c238d` 1339（gzip 358.43 KB）；p2b `ac7fb3e` 1354；D3 `f10fec9` 1338（gzip 358.42 KB）；均 ≤ 450 KB。L2 r4 复跑对象 = main `f10fec9`（git archive 快照入容器构建，npm ci + build exit 0）。

### 4.2 独立 L2 四轮（Docker 真 Electron 45.7.0 / Chromium 156，只证伪不修）

| 轮 | 对象 | 总评 | 结论与处置 |
|---|---|---|---|
| r1 | `1b3c369` | FAIL（P0 D1） | 围栏标记进入 `mermaid.render` 致全图降级 → 修 `a754bfd`（`docs/reviews/20261220_l2_m4.md`） |
| r2 | `a754bfd` 全量 + `9e12e82` 复验 | FAIL（P1 D2） | D1 修复验证有效；D2 = preview→code 切换首块丢失 → 修 `5af270e`；A7 经独立排查为 harness 踩中 D2 的误判（产品行为正常：64k/50,001/60k/120k 字符均正确触发「源码过长」降级）（`20261220_l2_m4_r2.md`） |
| r3 | `5af270e` | FAIL（P1 D3） | D1/D2 修复验证有效（code 模式 A1–A7/A13 恢复 PASS）；新缺陷 D3 = 主题切换后空容器 → 修 `f10fec9`（`20261220_l2_m4_r3.md`） |
| **r4** | **`f10fec9`** | **PASS（15/17）** | D3 修复经严格判定验证有效（A4/A10 真实 PASS，r3 假阳性消除、空容器消失）；p2/p2b 无回归（A14 转义归一化后仍 PASS、A15 setLabels 后仍 PASS）；断言 17 反自证成立；全程 0 console error / 0 pageerror / 0 dialog（`20261220_l2_m4_r4.md`） |

r4 断言明细：1–7、10–17 PASS（含 4/10 严格判定、7 原序列 64k/50k1 触发降级、13/14 净化产物静态断言、15 通用文案无路径、16 首屏无 mermaid、17 破坏 htmlLabels+固定 id 后 a2Fail/a3Fail 成立）；**8 部分**（超时子项 PASS；「后续图正常」受 L2 视口限制未验证，单测覆盖）；**9 未验证**（20 图仅 4 块入队 < 16，viewport 限制，单测覆盖）。

### 4.3 最终对抗审查（2 席，用户定；`docs/reviews/20261220_impl_review.md`）

- **席 1/2 技术可行性：PASS（附条件，已闭环）**——P1-① 主仓 node_modules 缺 mermaid 致 13/86 套件加载失败 → `npm ci` 后复跑全绿；P2-② detect 围栏口径对齐、P2-③ 降级文案语言切换刷新、P2-⑤ 队列满测试边界 → 已修（`44c238d`）；P2-④（mermaid ready 语义）、P2-⑥（缓存命中同步路径布局事件冗余兜底）、P2-⑦（无引号属性值实际不可达）→ 登记。
- **席 2/2 安全边界：PASS（无 P0/P1）**——P1-1 DoS 防护、P1-2 foreignObject、P2-1/4/5/6/7/8/9 落实或登记确认；新发现 P2-NEW-1（`sanitizeCss` url() 过滤可被 CSS 转义绕过）→ 已修（`ac7fb3e`，登记 R8）；P2-NEW-2（initialize 未设 `secure:true`）→ 登记 R7，暂不改。

### 4.4 可选未做（保持登记）

IME 组合态自动化、另存为 / P1-1 保存竞态 E2E；detect `~~~` 口径对齐无专项 L2 覆盖（单测覆盖）。

## 五、当前状态与用户裁决

- **当前状态**：M4 通过 L2 r4 与最终对抗审查，**闭环**（main `f10fec9`，含 D1/D2/D3/U8/F1/F2/p2/p2b）；**待推送 fork 与用户终审**。
- **用户裁决记录（2026-12-20，`docs/working/user-decisions-20261220.md`）**：
  - UNC 网络共享盘图片路径：**不允许**（保持拒绝 `\\`/`//` 开头；现状即拒绝，无需改代码）
  - HTTP(S) 图片：**允许**（保持现状：CSP `img-src` 含 http:/https:，resolve 原样透传）
  - save-file 目录白名单：**不做**（保存不限制文件夹，保持现状；审查建议不再纳入）
  - 加载失败提示文案：**保持现状**（「加载失败」「图表渲染失败/超时/源码过长/队列繁忙，已显示源码」）
  - 上游 origin/main 2 提交（v1.3.1/v1.3.2）：**不合并**（功能已在 v2 移植）
  - KaTeX 数学公式：**要做**（原方案排 M7；本轮 M4 收尾后安排，具体批次待定）
  - push 授权：**闭环通过后直接推送** oncepad fork main 与 Telegram origin main（不含 tag / npm 发布 / 101 部署）
- **下一步**：用户终审 → 按裁决推送 fork。

## 六、残余风险登记（M4 相关，已接受）

| # | 风险 | 缓解 |
|---|---|---|
| R6 | 超时渲染任务后台可能继续占用 CPU 直到自完成 / 失败（mermaid API 无 AbortSignal） | 长度门禁 + 并发 1 + pending 上限 16 + 超时释放队列；若 mermaid 支持取消再接入（方案 §五 R6） |
| R3 | CSP `img-src` 允许任意 http/https 网络图片（远程图片功能既有取舍） | 登记不改 CSP；Mermaid 产物另由净化器禁止外部 URI / `url()`（方案 §五 R3）；用户 2026-12-20 裁决 HTTP(S) 图片**允许**（`docs/working/user-decisions-20261220.md`） |
| R7 | mermaid `initialize` 未设 `secure:true`（11.17.2 含 themeCSS 作用域修复；安全审查 P2-NEW-2 建议评估作为纵深） | 登记暂不改 renderer 配置（`docs/reviews/20261220_impl_review.md`） |
| R8 | `sanitizeCss` url() 过滤可被 CSS 转义绕过（安全审查 P2-NEW-1，探针 C1/C2：`u\72 l(...)` 等等价形态） | **已修**（`ac7fb3e` 转义归一化后检测，先红后绿 + 变异自检 12 用例捕获）；留档防回归 |
| — | 最终审查登记项：P2-④ mermaid ready 语义（渲染器模块就绪而非 mermaid 本体就绪）；P2-⑥ 缓存命中同步路径布局事件无祖先接收（冗余兜底，CM6 首测即得高度）；P2-⑦ `stripExternalUriAttrs` 不处理无引号属性值（mermaid 产物经 XML 序列化带引号，实际不可达） | 登记不改（`44c238d` / 审查记录） |
| — | 渲染器 `queueMicrotask(pump)` 要求容器在微任务前同步插入 DOM | CM6 widget toDOM 满足；L2 r4 断言 5 几何 PASS 验证（路 C 偏差记录） |