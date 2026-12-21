# OncePad v2 · KaTeX 实施记录（数学公式）

> 状态：**KaTeX 接入已闭环并推送 fork main = `b068cff`；用户 2026-12-21 晚终审确认（独立里程碑，不占 M5），见 §八**（历史过程：Batch 1 + Batch 2 实施完成并落主线 `2569249` → L2 r2 22/23 PASS、两席对抗审查 PASS（无 P0/P1）→ 2026-12-21 遗留项收尾（K15 修复并经 L2 r3 真实 Electron 复验 PASS、`injectMathHtml` @internal 标注、占位清理、woff2 归因订正、mermaid 嵌套 katex 登记已接受风险、§9 八项待决全部已决，分支 `fix/katex-leftover`，见 §七）→ L2 r3 全量复验 23/23 PASS 后合入主线并推送 fork）
> 规格：设计书 `docs/architecture-v2-design.md` §8.2 / §16 M7 行 / §18 D13；方案 `docs/working/plan-katex-v3-20261221.md`（§1.2 统一扫描、§1.4.1 数量门禁、§3 live 设计、§4 预览模式、§9 用户裁决）
> 证据：Batch 0 实测索引 `05_CACHE/agent_ws/oncepad/compat-matrix-oncepad_20261220-1819/out/katex-batch0/MANIFEST.md`（权威数据 `out/20261221-004055/phaseA-results.json`）；L2 证据 `05_CACHE/agent_ws/oncepad/l2-katex-r1_20261221-0246/out/`；主线门禁 `05_CACHE/agent_ws/oncepad/fix-katex-l2r1_20261221-0341/out/main-gate.log`、`integrate-katex-b1_20261221-0151/verify-gate{,-b2}.log`；用户裁决 `docs/working/user-decisions-20261220.md`
> 说明：KaTeX 的 L2 r2 与两席审查**记录文件尚未归档到 `docs/reviews/`**（该目录现有记录属 M4 系列）；本文引用的结论口径来自实施方与审查方交付记录，归档由主 agent 负责。

## 一、范围与拆分（提交链 `87ccee5..2569249`）

| 块 | 内容 | 提交 |
|---|---|---|
| Batch 0 预研 | 真 Electron 实测（净化 / 恶意 TeX / 性能 / linkify / 色值 / 补充校准）+ `file://`+CSP 动态 CSS/字体验证；**代码零改动** | —（证据见工作区 `katex-batch0/`） |
| KaTeX-a 依赖 | `katex@0.19.1` **精确锁定** + 声明检查 | `cb59e0b` |
| 共享扫描与门禁 | `core/math/scan.ts`：统一扫描规则 + `MAX_MATH_TOKENS = 150` + `countMathTokens` / `hasMathSyntax` / `isMathBudgetAllowed` | `56f4b4e` |
| 净化 | `lib/katex/sanitize.ts`：`sanitizeKatexHtml`（DOMPurify profiles + `stripUriAttrs` 全覆盖 + 禁 annotation/semantics） | `89c9657` |
| 渲染器 | `lib/katex-renderer.ts`：同步 `renderToString` + DOMParser/importNode 安全写入 + 长度门禁 + LRU + 降级 | `44d62d5` |
| 行内层 | `live-preview/inline-math-deco.ts` + core 注入通道（`setInlineMathRenderer`） | `e040b5f` |
| 原子块 | `atomic-blocks.ts`：math 块 `content`（纯 TeX）+ `mathBudgetExceeded` 门禁分支 | `2051c6c` |
| 探测对齐 | `detect.ts`：`hasMath` 改调共享扫描 `hasMathSyntax`（审查 P2① / 安全 P2⑩） | `b289f1b` |
| locale | 11 份语言包各 **324 key**，新增 `editor.katexRenderFailed` / `editor.katexTooLong` | `b86692b` |
| UI 接线（路 A2） | `LAZY_LOADERS.katex` + `katexReady` 注册渲染器 + 数量门禁透传 | `a5a72a2` |
| **Batch 1 合入** | 上述合并为主线 | `c63c437` |
| 预览插件 | `core/markdown/math-plugin.ts`：markdown-it 数学规则（零新依赖、不 import katex） | `fc8a0d0` |
| 渲染管线 | `core/markdown/index.ts`：`renderMarkdown` 增 `math` 选项 + 数量门禁 + **占位后置注入**（DOMPurify 之后） | `517045b` |
| 预览接线（路 D） | `App.tsx`：`renderedHtml` 传 `math` 选项 + 预览渲染器实例 | `6764120` |
| **Batch 2 合入** | 上述合并为主线 | `f792871` |
| L2 r1 P1 修复 | `atomic-blocks.ts` `mathBlocksFromFroms` `$$` 行配对丢失奇数索引行（L2 K1 铁证） | `b81fb41` |
| **主线** | 修复合入 | `2569249` |

## 二、关键设计（实施口径）

1. **统一扫描与数量门禁**（`core/math/scan.ts`，安全 P1）：live 行内层、预览规则、`detect.hasMath` 三者共用同一扫描真源。`MAX_MATH_TOKENS = 150`（`scan.ts:37`）——**初值 200，按 Batch 0 真 Electron 实测定稿**：200 token 最坏密集排布 211.7 ms 超出 ~150 ms 软预算，150 token = 138.8 ms 在预算内。**all-or-nothing 语义**：超阈值时整份文档按字面 `$...$` 显示（不渲前 N 个），live 与预览共用 `isMathBudgetAllowed` 保证两模式行为一致。围栏代码块跳过为文本级近似（行首 trim 后 ` ``` `/`~~~` 判定）。
2. **长公式长度门禁**（`katex-renderer.ts:121-122`）：块 **5000** 字符 / 行内 **2000** 字符（单行 `$$...$$` 同用行内限——行内产物插入段落流），防输出体积与 DOM 膨胀（Batch 0 实测 20k 源码可产出 ~1.5 MB 产物）；超限**不调 katex**、直接降级源码 + 通用原因。
3. **渲染路径**：同步 `renderToString` → `DOMParser('text/html')` + `importNode` 安全写入（**绝不用 innerHTML 写未净化串**）；降级为 note + `<pre><code>` 源码；错误日志经主进程通道并**截断 2000**（`ERROR_LOG_MAX`）；结果缓存 LRU **100** 条，key = `displayMode + '\0' + tex`。
4. **KATEX_OPTIONS 快照**（`katex-renderer.ts:99-103` 等）：`trust:false`（第一道闸，不产生危险输出）、`throwOnError:true`（抛 ParseError 由渲染器自 catch 降级，不用 `false` 的红色 katex-error）、`strict:'ignore'`（避免 console.warn）、`maxExpand:200`（默认 1000 基础上加严，审查 P2⑧）、`maxSize:20`（em，限 `\rule{500em}{500em}` 类膨胀）、`macros:{}`、`globalGroup:false`、`output:'htmlAndMathml'`（Batch 0 拍板）；`displayMode` 由调用方传入。
5. **净化**（`lib/katex/sanitize.ts`）：`USE_PROFILES { html, svg, svgFilters, mathMl }` + `FORBID_TAGS`[script, style, iframe, object, embed, link, meta, base, form, input, button, select, textarea, img, video, audio, a, foreignObject, use, image] + `stripUriAttrs(href | xlink:href | src | action | formaction)`（非 `#` 值整属性移除）。两条硬规则：**不设 `ALLOWED_URI_REGEXP:/^#/`**（M4 实测会误剥合法属性，URI 白名单由 `stripUriAttrs` 预处理承担）；**禁止 `ADD_TAGS annotation/semantics`**（mathMl profile 默认剥除二者即够，防 mXSS 面；若剥除破坏结构只能退 `output:'html'`）。`sanitizeCss` **复用 M4 `lib/mermaid/sanitize`**（含 P2-NEW-1 转义归一化），避免触碰已审代码。
6. **live 接线**：`LAZY_LOADERS.katex`（模块级常量、引用稳定；`Promise.all` 预取使 chunk 进模块缓存）；`katexReady` effect 内 `createKatexRenderer` → `registerBlockRenderer('math')` + `setInlineMathRenderer`；超门禁经 `setMathBudgetExceeded` → 行内层零替换 + 原子块 math 中性源码占位；`detect.hasMath` 与共享扫描对齐（顺带修 `\\$` 边界漏判）。
7. **行内层**（`inline-math-deco.ts`）：行内数学是行内节点，**不进 atomicRanges**（光标可自然进入，进入后 U5 自动 reveal 显示源码供编辑）；替换需**三者缺一不可**的前提门禁，否则全部保留源码字面；`skipRanges` = 代码区间 + 原子块区间 + 图片块区间；选区变化走 `rebuildForSelection`（复用已扫描 nodes 重算 revealed）。
8. **预览路径**：`math-plugin.ts` 行内规则 `math_inline` 注册在 `before('strikethrough')`（backticks 之后、emphasis 之前；Batch 0 exp5 探针证明放 `before('linkify')` 会被 `$` 位置不匹配而失败），块规则 `math_block` 注册在 `before('fence')` + `alt:['paragraph']`（只认独占行 `$$` 成对）；命中推占位 `span/div.oncepad-math-ph` + `data-math-idx`（= push 前数组长度），**后置注入在 DOMPurify 净化之后**（`index.ts:142-148`，`injectMathHtml` 为受信任内部 API，唯一调用方 `renderMarkdown` 传已净化串）；渲染器抛错回退 `.katex-preview-fallback` 源码；`data-source-line` 保留（搜索定位 / 模式切换行号映射依赖）；markdown-it 四实例（不带数学 ×2 + 带数学 ×2）按 `math` 选项与门禁选用。
9. **L2 r1 P1 缺陷与修复**（`b81fb41`）：`mathBlocksFromFroms` 的配对分支 `i += 2` 叠加循环末尾统一 `i += 1` 使实际步进为 3，**跳过奇数索引 `$$` 行** → 含 ≥3 个 math 块的文档块丢失、普通段落被误吞（L2 K1 铁证）。修复把 `i += 1` 移入未闭合分支（`atomic-blocks.ts:202-206` 注释留痕）；新增 `atomic-blocks.math-pairing.test.ts` **7 项**测试；K1/K2/K3 在容器复跑 PASS（blockCount=3 / renderedCount=3）。

## 三、实施期裁决与偏差

| # | 事项 | 结论 |
|---|---|---|
| 1 | `output:'htmlAndMathml'` 拍板 | Batch 0 实测：MathML 主体保留 + 视觉保留，DOMPurify mathMl profile 默认剥除 annotation/semantics 后**无障碍与安全两全**；退路 `output:'html'` 实测亦可行 |
| 2 | `maxExpand:200` 语料回归 | 合法公式矩阵（matrix / align（须 `displayMode:true`）/ sum / frac / text 中文）**不误伤**；唯一抛错为 align 在 `displayMode:false` 下的预期行为，与 maxExpand 无关（exp7 7c 确认） |
| 3 | `ALLOWED_URI_REGEXP:/^#/` 不设 | 沿用 M4 实测教训（会误剥 `d`/`x`/`y`/`viewBox` 等合法属性）；URI 白名单改由 `stripUriAttrs` 预处理承担 |
| 4 | 禁 `ADD_TAGS annotation/semantics` | 审查 P2⑥ 硬规则：mathMl profile 默认剥除即够，防 mXSS 面；不以放宽净化换 LaTeX 源保留 |
| 5 | 两份渲染器 LRU 不共享 | live 与预览各一实例（`katexPreviewRenderer` state），共用同一 `createKatexRenderer` 工厂 / katex 模块缓存 / CSS 与字体——**有意取舍**（方案 §9 已定），避免跨模式失效耦合 |
| 6 | mermaid 嵌套 katex | mermaid 自带 katex@0.16.47 与本项目 0.19.1 并存（重复版本，供应链面扩大、非功能缺口）→ P3 登记，后续可评估 mermaid 升级 |
| 7 | 行内失败不显原因 | 行内层失败只回退源码字面、不插降级 note（避免段落流噪声）；块级失败才显 note |

## 四、验证状态

### 4.1 门禁（主线容器 `verify-docker.ps1 -Install`，exit 0）

| 项 | 结果 |
|---|---|
| `npm ci && npm run build` | exit 0 |
| `npm test` | **98 文件 / 1618 tests passed**（`main-gate.log`） |
| `check:locales` | **11 份 × 324 key**（基准 de） |
| `check:arch` | 通过（core 无反向依赖 / 色值零容忍 / 中文债务基线生效，`lib/katex-renderer.ts` 2 行中文兜底文案入基线） |
| `size:gate` | 首屏 gzip **360.94 KB ≤ 450 KB**（余量 89.06 KB；M4 基线 358.42 KB） |
| 产物 | `dist-renderer/index.html` **无 katex 引用**（`NO_KATEX_IN_INDEX`）；assets 有独立 katex JS chunk（gzip 77.57 / 77.96 KB）与独立 `katex-renderer-*.css`；KaTeX 字体 woff2 / woff / ttf **三份齐全**、不走 CDN |
| CSP | **不改**（`csp.ts` 无变更；KaTeX 产物经净化后内联样式由既有 `style-src 'unsafe-inline'` 覆盖） |

### 4.2 独立 L2（Docker `oncepad-l2-electron:latest`，真 Electron 45.7.0 / Chromium 156，只证伪不修）

- **r1（Batch 2 合入后）**：发现 P1 配对缺陷（见 §二.9）→ 修 `b81fb41` → K1/K2/K3 容器复跑 PASS；变异自检三组（`sab-budget` / `sab-lengthgate` / `sab-trust-sanitize`）证据留存。
- **r2（main `2569249`）**：**23 条运行时断言 22 PASS / 0 FAIL / 1 UNVERIFIED**——K15（Ctrl+/ live↔source 切换）属 M1 既有命令链路、非 KaTeX 引入，另开小任务；全程 **0 console error / 0 pageerror / 0 CSP 违规**；反自证 mutation（trust-sanitize / lengthgate / budget）均使对应断言精确 FAIL；主题跟随经标题栏按钮驱动 PASS；预览阈值内 150 个公式不冻结、超阈值 155 全字面且两模式一致。
- **P3 观察（记录不判失败）**：① 产物 woff2 计数 19 —— **精确归因（2026-12-21 遗留收尾）**：缺的是 `KaTeX_Size3-Regular.woff2`（包内 3624 B，是 katex 全部 60 个字体文件中**唯一** < Vite 默认 `assetsInlineLimit` 4096 B 者），被 Vite 内联为 base64 data URI 嵌入 katex CSS chunk，**并非文件缺失或功能缺陷**（Size3 的 woff 4420 B / ttf 7588 B 均 > 4096 故独立输出，woff/ttf 各 20 齐全；其余 woff2 最小 5208 B 亦 > 4096）。订正此前「Size3 无 woff2 变体」与「`fontsCheckSize3=false` 因文件缺失」的错误归因——包内确有 Size3 woff2，check=false 系测试文档未触发 Size3 按需加载（字体数据在 CSS 中以 data URI 存在，需要时浏览器正常解码）；② 行内层为全文档线性扫描（已知限制）；③ 两份渲染器 LRU 不共享（有意取舍，见 §三.5）。

### 4.3 对抗审查落实

方案审查 P2①②⑥⑦⑧⑨ 与最终两席结论逐项落实：技术可行性 **PASS（with findings，无 P0/P1）**；安全边界 **PASS（无 P0/P1/P2，探针 38/38）**。P2-NEW-1（`sanitizeCss` CSS 转义绕过，M4 系列修复）已修复并被 katex 链路复用；`injectMathHtml` 定性为受信任内部 API（唯一调用方传已净化串）。

### 4.4 未做 / 保持登记

K15（Ctrl+/ 切换）已在 2026-12-21 遗留收尾中定位根因并修复（见 §七；M1 既有 `kernel.open()` 重置动态命令 keymap 缺陷，非 KaTeX 引入）；IME 组合态自动化、另存为 / P1-1 保存竞态 E2E 沿用 M4 登记；detect `~~~` 口径无专项 L2（单测覆盖）。

## 五、当前状态与用户裁决

- **当前状态**：Batch 1 + Batch 2 + L2 r1 P1 修复已落主线（main `2569249`），门禁与 L2 r2 通过、两席审查 PASS；其后遗留收尾（§七）经 L2 r3 全量复验 23/23 PASS 合入主线，并已按用户授权推送 fork main `b068cff`；**用户 2026-12-21 晚终审确认，见 §八**。
- **已定（方案 §9「已定（不再待决）」）**：预览模式本轮做（用户 2026-12-21）；对抗审查 2 席（技术可行性 / 安全边界，千问 high）；既有「加载失败」文案保持现状（用户 2026-12-20）；行内数学纳入本轮；安全 P1 数量门禁全部落实（all-or-nothing，初值 200 经 Batch 0 校准 → **定稿 150**）；`maxExpand:200`（语料通过）；`trust:false` 表述订正（不产生危险输出）；禁 `ADD_TAGS annotation/semantics`；`stripUriAttrs` 含 `action`；`detect.hasMath` 对齐；两份渲染器 LRU 不共享为有意取舍；size-gate 基线 358.42 KB。
- **已决结论（2026-12-21，lead 按用户「遗留都做完」授权裁决；对应方案 §9「仍待用户裁决」逐项）**：
  1. `output`：**定稿 `'htmlAndMathml'`**（Batch 0 实测拍板，理由见 §三.1；退路 `output:'html'` 实测亦可行）；
  2. **`strict:'ignore'`**（避免 `console.warn` 噪音）；**`throwOnError:true` 自捕获降级接受**（ParseError 由渲染器自 catch → 源码 + 通用原因，不用 `false` 的红色 katex-error）；
  3. **文案保持**：`editor.katexRenderFailed`=「公式渲染失败，已显示源码」、`editor.katexTooLong`=「公式源码过长，已显示源码」；**行内失败只回退源码不显原因接受**（避免段落流噪声；块级失败才显 note）；
  4. **字体全量打包**（woff/woff2/ttf 三份保留，不限于 woff2）；产物 woff2=19 的精确结论见 §4.2 P3 观察 ①（Size3 woff2 被 Vite 内联，非文件缺失）；
  5. **`createKatexLoader` / `createMermaidLoader` 占位清理完成**（2026-12-21，commit `0371f34`）：死占位与 `LazyLoader`/`LazyRenderContext` 接口无生产调用方，一并移除；`render.test.ts` 对应占位契约测试同步移除（真实三态/收敛契约由 `useFeatureLazyLoad.test.ts` 与 loadRegistry 覆盖，非弱化）；详见 §七；
  6. **里程碑命名**：KaTeX 接入作为独立里程碑（不占用 M5 编号，路线图更新时再定）；实施记录沿用 `KATEX-IMPLEMENTATION.md`；
  7. **预览未就绪时显示字面 `$...$`、就绪后自动重渲染（无 loading 占位）的交互接受**（自动重渲染链路已在 L2 r2 验证）；
  8. **`MAX_MATH_TOKENS = 150` 定稿确认**（Batch 0 真 Electron 实测：200 token 最坏密集排布 211.7 ms 超 ~150 ms 软预算，150 token 138.8 ms 在预算内）；**all-or-nothing 语义接受**（超阈值整份文档字面，不渲前 N 个）。

## 六、残余风险与登记项

| # | 项 | 处置 |
|---|---|---|
| 1 | mermaid 嵌套 katex@0.16.47 与本项目 0.19.1 并存（重复版本，供应链面扩大） | **已接受残余风险（2026-12-21 遗留收尾评估，详见 §七）**：无可平滑升级至 katex ≥0.19 的 mermaid 稳定版（12.x 仍用 0.18、13.0.0 架构重构无顶层 katex 依赖）；11→13 跨两个大版本需重做并重验 M4 集成，风险远大于收益。复评触发条件：mermaid 发布使用 katex ≥0.19 且 API 与 M4 集成兼容的稳定版，或嵌套 katex 被证实造成实际安全/体积问题 |
| 2 | 行内数学全文档线性扫描（大文档开销） | 已知限制登记；如成瓶颈再走增量/视口化（参照 U8 模式） |
| 3 | 两份渲染器 LRU 不共享（缓存命中各自计算） | 有意取舍登记（§三.5） |
| 4 | `output:'htmlAndMathml'` 依赖 DOMPurify mathMl profile 默认剥除 annotation/semantics | 已有硬规则禁止 `ADD_TAGS` 回退；若上游 profile 行为变化需重评（退路 `output:'html'`） |
| 5 | K15（Ctrl+/ 切换）未在本轮验证 | **已修复（2026-12-21 遗留收尾，commit `a255fd6`）**：根因为 M1 既有 `kernel.open()` 重建 state 时重置动态命令 keymap/resolver（非 KaTeX 引入），详见 §七 |
| 6 | 数量门禁为 all-or-nothing（超 150 整份字面） | 方案 §9 已定语义；若用户要求「渲前 N 个」需改共享扫描口径 |

## 七、2026-12-21 遗留项收尾（fix/katex-leftover）

> 分支 `fix/katex-leftover`（基于 main `841e61f`，即 KaTeX 接入 + 实施记录已推送 fork 的状态）。lead 按用户「遗留都做完」授权，对方案 §9 全部待决项作出裁决（结论见 §五「已决结论」），并收尾下列遗留项。提交链：`a255fd6`（K15 修复）→ `9315844`（injectMathHtml @internal）→ `0371f34`（占位清理）→ 本节文档。**不 push**（待 lead 派 L2 验证者复验 K15/全量后推 fork）。

### 7.1 K15：Ctrl+/（oncepad.toggleLiveSource）真实 Electron 不触发 —— 已修复

**现象**（L2 r2 唯一 UNVERIFIED）：Ctrl+/ 三种注入（press / downUp / dispatch）均不触发 live↔source 切换，而 Ctrl+A 对照有效；code↔preview（`.mode-toggle-btn`，App 侧 DOM 驱动）正常。

**根因**（M1 ⑤ 既有命令链路缺陷，**非 KaTeX 引入**）：App 打开 / 切换文件时 `documentId` 变化（`App.tsx` `documentId = fileInfo?.filePath ?? currentNoteId ?? draftDocumentId`）→ `CodeMirrorEditor` 文档同步 effect 调 `kernel.open()` → `open()` 以 `buildExtensions()` 重建整套扩展集。`buildBaseExtensions` 中 `commandKeymapCompartment` 初值硬编码 `keymap.of([])`、`linePrefixResolverCompartment` 初值硬编码 `null`，故 `open()` 之前 `registerCommand` / `onLinePrefixSuggestion` 写入 compartment 的动态 keymap / resolver 被重置，且 `open()` 后无路径重新同步（`syncCommandKeymap` / `syncPrefixResolver` 仅由 `registerCommand` / `dispose` / `onLinePrefixSuggestion` 自身触发）。Ctrl+A 属 `defaultKeymap`（`buildExtensions` 静态包含）故不受影响 —— 与 L2「Ctrl+A 有效、Ctrl+/ 三种注入均不触发」证据完全吻合。`kernel-m1.test.ts` 单测只测 `getCommand().run()`，未覆盖 `open()` 后的 keymap 路径，故通过却未暴露此缺陷。**排除项**：Electron `Menu.setApplicationMenu(null)`（无菜单 accelerator）+ `DEFAULT_SHORTCUT='Alt+Q'`（非 Ctrl+/），非全局快捷键 / accelerator 抢占；亦非 Xvfb/Playwright 对符号键的注入限制（Ctrl+A 对照有效、修复后 press 单次即触发）。

**修复**（`a255fd6`）：`kernel.open()` 重建 state 后重新 `syncCommandKeymap()` + `syncPrefixResolver()`，把 commands / prefixCallbacks 两个镜像重新装回 compartment。新增 `src/core/kernel/cm6/kernel-open-command-keymap.test.ts` 2 项（jsdom + 真实 EditorView + 真实 keydown 派发）锁定：registerCommand(Mod-/) 后 open()，Ctrl+/ 仍触发；onLinePrefixSuggestion 后 open()，resolver facet 仍非 null。**先红**（修复前 open() 后 calls 停在 1 / resolver 为 null）**后绿**。

**复核**（L2 r3，容器 `oncepad-l2-electron:latest` 真实 Electron 45.7.0 / Chromium 156 / Xvfb，commit `0371f34`）：**K15 PASS** —— `sourceSwitchWorked=true`（press 单次注入即切换，renderedMath 3→0）、`sourceShowsRaw=true`（source 显示 `$$`/`$` 原文）、`restored=true`（切回 live 恢复渲染）、`modeTogglePass=true`；**K1 / K2 / K3 / K5 全 PASS（KaTeX 块渲染 / 多公式 / 中文 / 行内无回归）**；5 断言 **0 console error / 0 pageerror / 0 dialog / 0 CSP 违规**。证据：`05_CACHE/agent_ws/oncepad/fix-katex-leftover_20261221-0846/out/evidence/2026-12-21T1-10-20Z-0371f34/`（K15.json / K1·K2·K3·K5.json / SUMMARY.json + 截图）。

### 7.2 injectMathHtml 标注 @internal（`9315844`）

最终审查席 2 P3 登记落实：`core/markdown/index.ts` 的 `injectMathHtml` JSDoc 增信任约束说明（**仅受信任内部 API：调用方必须传入已净化 HTML 串**；唯一生产调用方 `renderMarkdown` 传入前已 DOMPurify，render 产物已 `sanitizeKatexHtml`）+ `@internal` 标签。**无行为变更**，函数名 / 导出保持不变（不影响 `preview-math.test.ts` 直测越界/伪造占位）。

### 7.3 woff2=19 精确归因（订正此前错误归因）

产物 `dist-renderer/assets` 的 KaTeX woff2 计数 19（woff / ttf 各 20）。**精确归因**：缺的是 `KaTeX_Size3-Regular.woff2` —— 包内 3624 B，是 katex 全部 60 个字体文件中**唯一** < Vite 默认 `assetsInlineLimit`（4096 B）者，被 Vite 内联为 base64 data URI 嵌入 `katex-renderer-*.css`。**容器产物实证**：assets 中 Size3 仅有 `KaTeX_Size3-Regular-*.woff` / `*.ttf`（无 woff2）；katex CSS 中恰好 **1** 个 `data:font/woff2` 内联、0 个 `data:font/woff`。Size3 的 woff（4420 B）/ ttf（7588 B）> 4096 故独立输出；其余 19 个 woff2 最小 5208 B 亦 > 4096。**非文件缺失 / 功能缺陷** —— Size3 字体数据在 CSS 中以 data URI 存在，浏览器需要时正常解码（CSP `font-src 'self' data:` 覆盖）。订正此前「Size3 无 woff2 变体」与「`fontsCheckSize3=false` 因文件缺失」的错误归因（包内确有 Size3 woff2；check=false 系测试文档未触发 Size3 按需加载）。**决策：不修复** —— 内联是 Vite 对小资产的正常优化（减少请求），改 `assetsInlineLimit` 会影响全局资产打包，风险大于收益。

### 7.4 mermaid 嵌套 katex@0.16.47 —— 已接受残余风险（不改依赖）

评估（`npm view`，2026-12-21）：mermaid@12.4.1 依赖 katex `^0.18.0`（仍 < 0.19）；mermaid@13.0.0（最新）顶层 dependencies **无 katex**（架构重构为 38 个 `@mermaid-js/*` 子包，katex 下沉 / 机制改变）。**不存在可平滑升级到 katex ≥0.19 的 mermaid 稳定版**；当前 11.17.2 依赖 `^0.16.47`（与顶层精确锁 0.19.1 冲突 → npm 嵌套 0.16.47）。11→13 跨两个大版本 + 架构重构，M4 集成（render API / 主题 / 有界队列 / `lib/mermaid-renderer.ts`）需重做并重验，风险远大于「消除嵌套 katex 双版本」的收益。**决策：不改依赖**，登记为已接受残余风险（§六.1）。复评触发条件：mermaid 发布使用 katex ≥0.19 且 API 与 M4 集成兼容的稳定版，或嵌套 katex 被证实造成实际安全 / 体积问题。

### 7.5 createKatexLoader 占位清理 —— 清理完成（`0371f34`）

方案 §9 待决第 5 项落地。`core/markdown/index.ts` 的 `createMermaidLoader` / `createKatexLoader` 占位与 `LazyLoader` / `LazyRenderContext` 接口**无任何生产调用方**（真实懒加载入口为 `App.tsx` 的 `LAZY_LOADERS`，经 `useFeatureLazyLoad` 的 `loaders` 注入状态机；hook 从不调用占位），属 M0a 死代码，一并移除。`render.test.ts` 对应占位契约测试同步移除（**先红**：移除导出后 `createKatexLoader is not a function`；**后绿**：15 tests 过）；真实三态 / 收敛 / unavailable-vs-failed 契约由 `useFeatureLazyLoad.test.ts` 与 `core/feature/loadRegistry` 测试覆盖，**非弱化**。`useFeatureLazyLoad{,.test}.ts` 与 `lib/markdown.ts` 过时注释同步更新。**决策：清理完成**。

### 7.6 门禁与验证（2026-12-21）

| 项 | 结果 |
|---|---|
| 本机 `npm test` | **99 文件 / 1618 tests passed**（exit 0；基线 98/1618 + K15 新增 2 - 占位移除 2） |
| 本机 `tsc --noEmit` | exit 0 |
| 容器构建（`oncepad-l2-electron:latest`，`0371f34`，build-inside.sh） | npm ci + electron + `npm run build` exit 0；index.html 无 katex 引用；assets 有独立 katex chunk（gzip 77.57 / 77.96 KB）+ 独立 `katex-renderer-*.css`；产物 woff2=19 / woff=20 / ttf=20 |
| 容器全量门禁（`verify-docker.ps1 -Install -Path <wt>`，node:24-bookworm-slim） | **exit 0**：build（tsc + vite + electron 类型门禁）/ `npm test` **99 文件通过** / `check:locales` **11 份 × 324 key**（基准 de）/ `check:arch` 通过 / `size:gate` **首屏 gzip 360.94 KB ≤ 450 KB**（余量 89.06 KB） |
| L2 r3 复跑（真实 Electron，`0371f34`） | **K15 PASS + K1/K2/K3/K5 PASS（5/5）**，0 console/page error、0 dialog、0 CSP 违规（§7.1） |

门禁原始日志：`out/gate-full.log`（verify-docker）、`out/build-k15.log`（容器构建）；K15 证据 `out/evidence/2026-12-21T1-10-20Z-0371f34/`。

## 八、终审确认（2026-12-21 晚）

- **用户终审确认**：M4（Mermaid）+ KaTeX（4+1）闭环通过，用户于 2026-12-21 晚终审确认（原话：「后面部分继续做吧：终审确认 KaTeX 接入」）。
- **里程碑定性**：KaTeX 记为**独立里程碑、不占 M5**（用户澄清）；设计书 §16 里程碑表与 §18 D13 已同步订正。
- **最终状态**：main = fork/main = `b068cff`。§七所述「**不 push**（待 lead 派 L2 验证者复验 K15/全量后推 fork）」为当时状态，作为历史保留；其后 L2 r3 全量复验通过、合入主线并推送 fork。
- **最终验收证据**：L2 r3（真实 Electron 45.7.0）23/23 PASS、0 UNVERIFIED、0 console/CSP；容器门禁 99 文件 1618 tests、首屏 gzip 360.94 KB；两席最终审查（技术可行性 / 安全边界，对象 main `2569249`）无 P0/P1。证据：`05_CACHE/agent_ws/oncepad/l2-katex-r1_20261221-0246/out/evidence/2026-12-21T1-20-18Z-b068cff/SUMMARY.json`（sha=b068cff，total=23 / pass=23 / fail=0）。
- **下一里程碑顺序（用户定）**：M5（L0 声明式语法包，方案撰写中）→ M6（导出 HTML+PDF）→ M7 余项（i18n 全量同步 + Win/Linux 打包）。