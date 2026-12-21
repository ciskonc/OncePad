# OncePad v2 · M2 实施记录（静默懒加载）

> 状态：**✅ 已关闭**（用户 2026-12-19 终审确认；「各能力手动加载入口」按用户裁决「全部一起做完」，未推迟到 M3/M4/M7）
> 规格：设计书 `docs/architecture-v2-design.md`（AOS 项目文档区）§7 静默懒加载、§16 M2 行、§3.2 契约、§18 D26–D29
> 提交链：`cde21f4` → `8cc93e6` → `9414899` → `4a24a8d` → `2cfe097` → `63955fa` → `36948b6` → `bcb4cde` → `732cfde` → `0df16f2` → `28c58ff`

## 一、范围与拆分

| 块 | 内容 | 提交 |
|---|---|---|
| M2-a | 加载状态机（五态 + `unavailable`）+ hook 接线 | M2 开工前已进主线（`670f0fd` / `adf9eaa`） |
| M2-b | 原子块三态显示 | `cde21f4` |
| M2-c | 「自动加载重内容」设置项 + 各能力手动加载入口 | `4a24a8d` + `28c58ff` |
| M2-d | 体积门禁护栏 | **未做**（当前无 mermaid / katex 依赖，护栏空转；体积门禁本身已计 modulepreload 且 fail-closed） |
| M2-e | `dirty` / `search` / `applyPatch` 契约接线 + U12 | `8cc93e6` + 修补 `9414899` |
| 收尾 | 语法树漏检两处修复 + 三路审查修复 | `2cfe097` / `63955fa` / `36948b6` / `bcb4cde` / `732cfde` / `0df16f2` |

## 二、关键设计

1. **加载状态机**（`core/feature/loadRegistry.ts`）：`planned | loading | ready | failed | unavailable`；并发去重、缓存、失败可重试；`unavailable` = 本构建未注册 loader，不算失败。M2 **不注册任何 loader**（占位 loader 留给 M4 / M7），三能力探测后皆 `unavailable`。
2. **原子块三态显示**（`core/kernel/cm6/live-preview/*`）：core 不 import ui / React / i18n，能力状态、文案、块渲染器经 `LivePreviewOptions`（facet + Compartment）注入——`kernel.setLazyFeatureStates` / `setLazyLabels` / `registerBlockRenderer`。显示规则：`loading` → 一行灰字 + 加载态；`failed` → 源码 + 简短原因；`ready` 且有渲染器 → 真实内容；其余（`unavailable` / `idle` / `planned` / 无渲染器的 `ready`）→ 中性源码占位；U5 光标 reveal 优先。状态变化走 `rebuildForOptions`，复用已扫描的 blocks，不重扫全文档。
3. **契约接线**：`useSearchReplace` 经 `editor.search()` 的 `SearchSession` 驱动匹配与导航（`setAnchor` + `next` / `prev`），替换落 `editor.applyPatch` 单事务（全部替换一次撤销）；`App.tsx` 的 `isFileDirty` 改读 `editorRef.current?.dirty()`；`setLastSavedText` 11 处调用点审计后补 3 处 `markSaved`；U12（换词后 navAnchor 残留）修复。契约纯增量扩展 `SearchSession.setAnchor(pos)`（设计书 §18 D27）。
4. **保存基线语义**（三路审查 P1-1 修复）：`markSaved(savedText?)` 以**实际落盘文本**为基线；三个保存路径传发起保存时捕获的 `text`；`handleSaveAs` 路径变化时经 ref + 父组件 effect 在 `kernel.open` 之后把基线拉回落盘文本；`handleExternalReload` 先 `handle.setText(reloaded)` 再 `markSaved(reloaded)`（外部重载时序修补）。
5. **设置项与手动加载入口**：`autoLoadHeavy`（默认开、仅显式 `false` 关），照 `copyOnHide` 样板贯穿 model / schema / settings-fields / normalize / store / ipc / App / SettingsPanel / 11 语言包；`useFeatureLazyLoad({ autoLoad })`。开关**关闭**时设置面板常规 Tab 显示「手动加载」区块：mermaid / katex / image 三行，各带状态文案（idle 未检测到 / planned 待加载 / loading 加载中 / ready 已加载 / failed 加载失败（附 reason）/ unavailable 本构建未提供）与「加载」按钮（loading 中禁用，`aria-live="polite"`）；状态取 hook 的 `states`，按钮调 hook 的 `load`。开关打开时不渲染该区块。M2 无 loader，点「加载」转 `unavailable`、编辑器显示不变（预期）；M3 / M4 / M7 注册真实 loader 后同一入口即有真实效果（设计书 §18 D26）。
6. **语法树未解析完漏检**（两处）：CM6 `EditorState.create` 的初始视口只覆盖 `min(3000, doc.length)`、每次事务只给约 20 ms 解析工作片，`syntaxTree(state)` 返回的是「解析到当前为止」的树。`findAtomicBlocks` 与 `extractOutline` 改用 `ensureFullTree(state)`（`ensureSyntaxTree(state, doc.length, 50) ?? syntaxTree(state)`，公共函数在 `core/kernel/cm6/ensure-tree.ts`）。

## 三、验证

### 3.1 门禁（主线，容器内执行）

| 项 | 结果 |
|---|---|
| `npm run build`（tsc + vite build，含主进程类型门禁） | exit 0 |
| `npm test` | **54 文件 868 用例**，退出码 0（容器内连跑 2 次） |
| `check:locales` | 11 份 × **314 key** |
| `check:arch` | 通过 |
| `size:gate` | 首屏 gzip **353.43 KB ≤ 450 KB** |

### 3.2 独立 L2（容器内真实 Electron 45.7.0）

| 断言 | 结果 |
|---|---|
| A 无弹窗 / 占位正确 / 稳定（code 模式） | PASS；A-4 三态切换 `UNVERIFIABLE_BY_DESIGN`（M2 无 loader） |
| B 搜索高亮、导航回卷、替换、全部替换后 Ctrl+Z 一次整体还原、U12、非法正则 | PASS（真实按键） |
| C 编辑后关闭弹「未保存」/ 保存后不弹 / **外部重载后不弹** / 另存为 | 前三条 PASS；另存为 `UNVERIFIABLE_ENV`（原生 GTK 对话框无法自动化） |
| C-5 保存发起后立刻继续输入 → 关闭 | PASS（磁盘只有发起时的文本、内核含新输入 → 弹「未保存」；P1-1 修复的运行时验证） |
| D 既有设置项落盘与重启保持 | PASS |
| E `autoLoadHeavy` 关 / 开落盘、重启保持、占位不变 | PASS |
| F 手动加载入口（最终提交） | PASS（关开关 → 区块出现、三行「未检测到」→ 点「加载」→ 「本构建未提供」→ 开开关 → 区块消失；文档占位不受影响、控制台零错误） |

反自证：「外部重载后关闭不弹未保存」在修补前提交 `8cc93e6` 上精确失败。
全量轮在 `0df16f2` 上 17 条可验证断言全过；最终提交 `28c58ff` 另做聚焦复跑（L2-E / L2-F / A-1 / C-1/2/3）全过、无回归。
脚手架：`run-l2.ps1 -Sha <sha> -Tests L2-A,L2-B,L2-C,L2-D,L2-E,L2-F`（镜像 `oncepad-l2-electron:latest`）。

### 3.3 三路对抗审查（千问、深度、容器探针）

| 路 | 结论 | 处置 |
|---|---|---|
| R1 架构一致性 | PASS | P2-1 `LazyFeature*` 类型双定义 → 收敛为 core 单一来源（`bcb4cde`）；P3 清理见 `732cfde` |
| R2 安全与 Electron | **FAIL → 已修** | **P1-1 保存竞态致静默丢数据** → `36948b6`；P3 登记 |
| R3 回归与体验 | PASS | P3 死代码 / 死字段 → `732cfde` / `0df16f2` |

## 四、遗留与 M3+ 待办（不阻塞 M2 关闭）

> **2026-12-20 更新**：M4 落地与 Batch 1/4/5 已落提交后，本节多数遗留已处理；逐条标注状态与依据（提交号见各条；L2 结果见 `docs/reviews/20261220_l2_m4.md`）。

- ~~三态（loading / failed / ready）在真实应用**无法触发**（M2 无 loader），仅单测覆盖~~ **已解决（2026-12-20）**：M4 注册 mermaid 真实 loader（`1b3c369`），三态在真实应用可触发；L2 首轮断言 11（自动加载 探测→loading→ready）/ 12（手动加载 off→planned→点加载→ready）PASS。katex 仍 `unavailable`（M7）。
- 手动加载入口在 M2 下点「加载」只会转 `unavailable`（无 loader），编辑器显示不变——预期行为，非缺陷。**（2026-12-20 更新）** M4 注册 mermaid loader 后该入口已有真实效果（L2 断言 12 PASS）；katex 仍 `unavailable`。
- ~~三态 widget 缺无障碍标注~~ **✅ 已修（2026-12-20 `18f5b8f` 路 F2）**：LoadingPlaceholderWidget 根节点 `role="status"` + `aria-live="polite"`；SourcePlaceholderWidget failed 原因行 `role="status"`；RenderedBlockWidget 包装层不加 role（ready 为稳定内容、产物自负责语义）；口径由 `widgets.a11y.test.ts` 锁定。
- `failed` / `unavailable` 的 `reason` 是英文诊断串，未本地化。**（2026-12-20 部分处理）** mermaid loader 失败 reason 已按对抗审查 P2-1 收敛为固定通用码 `lazy-load-failed`（细节仅主进程日志；UI 只显示既有本地化文案；`1b3c369` `lazy-load-convergence.ts`，L2 断言 15 PASS）；**其余能力与 unavailable 的全量本地化口径待用户决**。
- ~~`autoLoadHeavy` 配置异步加载与文档探测的竞态；「关掉再打开」不补加载已 `planned` 的能力~~ **✅ 已修（2026-12-20 `faa8af2` Batch 1 路 A）**：App 侧增「配置已加载」门（`configLoaded`，配置未返回前不自动触发）；hook 增 autoLoad false→true 的补加载 effect（只补 planned、不自动重试 failed/unavailable、不打断 in-flight）；新增 5 用例 + 变异自检。
- ~~`RenderedBlockWidget` 产物净化是软约束~~ **✅ M4 已加净化器与测试（2026-12-20 `c04d175` 路 D）**：`lib/mermaid/sanitize.ts`（DOMPurify SVG profile + FORBID foreignObject + `sanitizeCss` 剥外部 url/`@import`/expression + URI 白名单）+ DOMParser/importNode 安全写入（不用 innerHTML）；净化单测 + 变异自检。真实应用产物的 L2 断言 3/13/14 **待 D1 修复后复跑**。
- ~~`ipc-settings` applier（`=== true`）与 `normalizeConfig`（`!== false`）归一分歧~~ **✅ 已补注释 + 测试锁定（2026-12-20 `35e2271` 路 F1；不改行为）**：写盘严格与读盘容错是有意组合；`settings-ipc.test.ts` / `config-normalize.test.ts` 各一组测试锁定两侧。
- ~~`ensureSyntaxTree` 在超大文档（>100 KB）首次编辑有至多 50 ms 有界阻塞~~ **✅ 已降频（2026-12-20 `9e12e82` U8）**：新增 `ensureTreeForScan`（树完整快照短路 + >100 KB 每事务降至 8 ms），atomic-blocks / image-deco 扫描已切换；outline 仍走 `ensureFullTree`（行为不变）。L2 观察项 O1（64k 文档解析超预算）待复验。
- 另存为端到端未自动化验证；P1-1 保存竞态的覆盖现状 **（2026-12-22 澄清）**：机制层已有 `kernel.markSaved.test.ts`（5）+ `CodeMirrorEditor.dirty.test.ts` P1-1 段（3）+ `CodeMirrorEditor.saveAs.test.ts` App 层 stub（5）；**handleSaveToFile / handleUnsavedDialogSave 路径的真实 Electron 运行时验证已由 §3.2 独立 L2 断言 C-5 完成（PASS：保存发起后立刻继续输入 → 磁盘只有发起时文本、内核含新输入 → 弹「未保存」）**。仍未自动化的是 **另存为（saveFileAs）路径** 的真实 Electron E2E：`save-file-as` handler（`electron/main.ts:2419`）直接调用原生 `dialog.showSaveDialog`（GTK 原生窗口），容器/CI 无法确定性驱动（M2 L2 曾标 UNVERIFIABLE_ENV），且仓库内无 Electron E2E 测试基础设施（仅 vitest jsdom/node 单测，无 Playwright/Selenium）；test-only 对话框替身需主进程 seam + 安全门控 + 对抗审查，超出小遗留范围，本轮不做。
- M1 遗留未修项：**（2026-12-20 更新）** U6 / U8 / U9 / U12 已修、U10 措辞已澄清、clipboard await / context-menu rejection / OsPort 注释 / engines 已处理（见 `M1-IMPLEMENTATION.md` §7.5 订正记录与 §7.8）；仍开放：U7（IME）、U11（待用户决）、U13 / U14、中文 IME 实测、12 项 GUI 人工验收。

## 五、本里程碑的坑与纪律

- 本机原生 `npm run build` 会被杀毒软件干扰 esbuild 的「>1 MB 输入走临时文件」机制（`Access is denied`）→ 完整验证放本机 Docker（设计书 §18 D28）。
- 容器验证不能把工作树绑定挂载进容器（worktree 的 node_modules junction 会被容器 `npm ci` 换成 Linux 依赖目录）→ tar 打包进容器 + 打包后逐文件核对（bsdtar 偶发 `Can't add archive to itself`，退出码仍为 0）。
- `npm test` 必须看退出码；容器内 `gates.arch.test.ts` 的子进程用例要放宽超时。
- 「把判断改读内核状态」这类真相源切换，要逐条审保存 / 关闭链路的时序（M2-e 因此出了 P1-1）。
- 测试套件偶发失败时，先查「语法树是否解析完」再谈重试。
- 子 agent 可能因服务端错误（502）中途退出：接手时先看工作树是否有未提交改动、最后一次编辑是否停在半步状态（本里程碑 `m2c-manual-load` 即如此，主 agent 补完并独立复验先红后绿与变异自检后才拣选）。
