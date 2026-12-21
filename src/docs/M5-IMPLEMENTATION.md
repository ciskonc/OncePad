# OncePad v2 · M5 实施记录（L0 声明式语法包）

> 状态：**实施进行中（M5-0 探针 / M5-1 / M5-2a 全部 / M5-2b 全部 / M5-3 后端 / M5-3 i18n（99 键 ×11 locale）/ M5-3 校验基础设施（syntax-validate + safe-regex 依赖门禁）/ M5-3 settings UI（SyntaxPacksPanel + SettingsPanel 懒加载子页 + 14 测试）完成并提交，分支 `feat/m5-syntax-packs-20261222`，1907 测试全绿）**；剩余：M5-3 App 预览接线（syntaxRuntime 单源 + 预览协调器调用 `renderWithSyntaxPacks`，高风险预览重构，详见 §6.3）、配色 P0-E 收尾、M5-4（门禁/L2/文档回写）、M5-0 补 P0-D/F。
> 规格：设计书 `docs/architecture-v2-design.md`（AOS 项目文档区）§10；唯一实施依据 `docs/working/plan-m5-20261221-v2.1.md`（两席复审通过稿，取代 v1/v2）；用户定案 U1–U12 见方案 §0。
> 证据：M5-0 探针原始产物在实施工作区 `out/probe/`（P0-A/B/C 的 JSON/日志；由 lead 决定是否归档）；本记录内联关键数据。
> 基线：`main = fork/main = 024bb04`（M1–M3 cleanup 已合入）；本分支基于 `024bb04`。

## 一、范围与拆分（提交链，`024bb04` 之后）

| 块 | 内容 | 提交 |
|---|---|---|
| M5-1 核心数据层 | `core/syntax/`：`types.ts`（数据契约 + 运行期类型）、`limits.ts`（宿主强制常量 §4.2）、`errors.ts`（34 个 `E_SYNTAX_*`）、`validate.ts`（schema 校验 + B-P0-3 空默认值 + 模板文法 + N-5 全异常 JSON 解析 + 深度/节点/禁键预扫）、`regex-scan.ts`（静态扫描 + N-8 结论缓存 + N-3 leadGuard 派生 + 反向引用拒绝 + patternHash）、`rules-order.ts`（运行表优先级 + `describeActionTargets`/`changedOrigins` N-6）；`index.ts` 占位替换为真实导出。**safe-regex 不静态 import（注入设计）**。100 单测 | `fb1e914` |
| M5-2a 纯块容器同步路径 | `core/markdown/engine.ts`（引擎抽取：`createBaseMarkdownIt`/`renderWithInstance`/`injectMathHtml`/`SANITIZE_OPTIONS`，输出逐字节一致）；`core/syntax/blocks-plugin.ts`（自实现 `:::` 容器，N-2 类名 `op-block-<name>`）；`compiler.ts`（实例按运行指纹缓存）；`preview-renderer.ts`（`renderWithSyntaxPacks` 异步入口，无包 baseline / 仅块同步）；`syntax.css`（零色值 tone 映射）。28 单测 | `b1d2650` |
| M5-2b-1 Worker 协议 | `worker-protocol.ts`（init/ready/run/done/rule-error + gen/sessionId/单调 jobId/ruleKey 身份）；`regex-worker.js`（自包含全英文 IIFE，leadGuard `d` 索引、per-content stats、零长码点前进、捕获截断）；`regex-worker-harness.test.ts`（真实 `?raw` 源码假 `self` 执行，22 测）。**修复 worker captureBytes 截断重复计算 bug** | `ce6b415` |
| M5-2b-2 行内装饰插件 | `inline-plugin.ts`（`op_syntax_inline` 查表规则：linkLevel/起始符守卫、N-1 装饰硬上限 8000、每 token 每规则 200、leadGuard 核心区间、`resolveActionUrl`/`expandTemplate` 主线程重算 href、`<a>` 仅 class+href、escapeHtml）；`compiler.ts` 追加 inline 注册。21 单测（手工 tables） | `9c25456` |
| M5-2b-3/4 analyzer + 完整 preview-renderer | `analyzer.ts`（集中 Worker 状态机 gen/sessionCounter/单调 jobId/cachedHash，D-M5-26；occurrences 加权预算 + raw 硬上限，N-1；20ms watchdog + terminate + 会话停用 `fusedSession`；冷却重检 `retryState`（30s/每会话 3 次）；single-flight superseded；dispose；`createBlobWorker` ?raw+Blob URL）；`preview-renderer.ts` 完整编排（干跑收集 contents+occurrences+contentHash → N-4 超限不干跑不建 Worker → analyzer.analyze → 终渲注入 `env.__opSyntax`（tables/values 按包/rules/metrics）→ 装饰触顶聚合提示 → metrics/budget/notices；unavailable/superseded 回落 baseline）；`compiler.getDryInstance`（A-P0-1 对齐干跑实例）；`engine.renderWithInstance` 增 extraEnv；`inline-plugin` values 改按包（pkgId→values）。测试：analyzer.test 18（状态机/init 一次/同哈希复用/异哈希重发/超时熔断重建/加权预算/冷却重检/superseded/dispose）+ preview-renderer.test 10 + dry-final-alignment.test 13（A-P0-1 对齐向量 + 变异锚点 + occurrences）+ occurrences-budget.test 3（加权估算 vs 实际装饰 vs DOM 计数交叉校验）。**M5-2b 全部完成** | `9331de3` |
| M5-3 后端（存储/IPC/日志/鉴权/接线/safe-regex） | `core/syntax/port.ts`（IPC 契约 SyntaxPort 8 方法 + SyntaxDiagEvent 移此，见偏差 9）；`platform/electron/syntax/`：`syntax-store.ts`（`<userData>/syntax-packs.json` 原子写 tmp→fsync→rename、损坏/超限/高版本降级只读锁写、reset `.bak-<epochMs>` 备份 N-7、单条目 invalid 隔离、values/启用冲突名/上限门禁、N-5 `Buffer.byteLength`）、`syntax-log.ts`（白名单诊断格式化，禁正文/捕获/参数/URL/path，单行防注入）、`sender.ts`（`isTrustedSyntaxSender` 属主窗口+主帧，fromWebContents 注入可测）、`syntax-ipc.ts`（7 invoke + 1 send + 统一 sender 鉴权 + 入参逐字段校验 + 主进程对话框自选自读自写）；`electron/main.ts`/`preload.ts`/`src/types.d.ts` 接线；`safe-regex@2.1.1` 精确锁版入 package.json（仅校验期注入，运行时零调用）。50 后端单测（store 17 + log 11 + sender 7 + ipc 15） | `f7b7490` |
| check-locales 值非空门禁 | `scripts/check-locales.mjs` 第 3 项检查（所有叶子值非空字符串且非纯空白）+ `CHECK_LOCALES_DIR` 参数化；`src/lib/gates.locales.test.ts` 夹具双向验证（现网 PASS / 空值 FAIL）。先红后绿 | `b2aa89a` |
| M5-3 i18n 数据 | 11 份 locale `settings.syntax.*` 子树 99 键（35 错误码映射 errJsonParse…errValidation + 64 界面文案），值非空、占位符跨语言一致（生成脚本 gate + check-locales）；check-locales 报 11×423。生成工具在工作区 out/（不提交） | `054d5cc` |
| M5-3 校验基础设施 | `src/lib/syntax-validate.ts`（`validateSyntaxPackText`：静态 import validate.ts，safe-regex 经 dynamic import 懒加载，渲染层静态图不含 safe-regex；TextEncoder 字节计量 N-5；抛异常保守拒绝）；`src/lib/safe-regex.d.ts`（渲染层模块声明）；`src/lib/syntax-deps.test.ts`（依赖门禁：safe-regex@2.1.1 精确版本 package/lock/node_modules + MIT 许可 + 渲染层静态图无 safe-regex + dynamic 懒加载点存在，7 测） | `936125c` |
| M5-3 settings UI | `src/components/SyntaxPacksPanel.tsx`（受控单源面板：runtime/fused/onRefresh/onRecheck props，不自调 state()，写经 window.electronAPI.syntax 后 onRefresh；空态 + 填入示例仅填不存 / 包列表（名称/id@version/规则摘要/状态徽标/启用开关）/ 启用确认 role=alertdialog + describeActionTargets 域名摘要取消不写 / 参数表单 string·boolean·enum + N-6 origin 变化提示 + 明文备份警示 / 编辑器 textarea + 校验·保存 + 错误码·path·line/col + 同 id 覆盖确认 / 导入·导出对话框 / 删除·重置确认含数量·不可撤销·备份警示 / 熔断 + 重新检测冷却·上限禁用 / storeError 横幅；`SyntaxPacksContainer` 受控/默认双模式；错误码→i18n key 显式映射；A11y；无硬编码色值）；`SettingsPanel.tsx`（management 第 5 子页「语法包」+ React.lazy + Suspense + SyntaxPacksErrorBoundary 兜底 + 可选 syntax props）；`SyntaxPacksPanel.test.ts` 14 测（jsdom+act+createRoot+真实 zh-CN i18n+mock electronAPI.syntax+mock validateSyntaxPackText） | `e849051` |

> M5-2a 的 UI 接线（App 预览异步化 + SettingsPanel 语法包子页）与 M5-3 UI/i18n 一并交付（见 §四 偏差 2 与 §6.3）。**M5-2b 已全部完成**；**M5-3 后端已完成**（存储/IPC/日志/鉴权/接线/safe-regex）；M5-3 UI/i18n 待补。

## 二、关键设计（实施口径）

1. **生效面（U1）**：只读预览（`editorMode==='preview'`）+ 未来 M6 导出；live/源码/复制/保存永远 MD 原文。`renderWithSyntaxPacks` 为唯一异步入口，M6 必须 `await` 并采用其 `html`（已过 DOMPurify）。
2. **引擎抽取零行为变化**：`createMarkdownIt`/后处理原样移至 `engine.ts`；`index.ts` 四常量（`mdBreaks` 等）保持模块内常量、无包预览逐字节走原路径。既有 `render*/preview-math/render-sanitize` 全绿锁定。
3. **块容器（N-2）**：宿主生成类 `op-container op-tone-<tone> op-block-<name>`；`name` 只拼专有前缀 `op-block-`，永不直接拼 `op-`，不冒用宿主固定类。注册 `ruler.before('paragraph', …, { alt:['paragraph','reference','blockquote','list'] })`（内建 fence/math_block/table/code/hr 之后、paragraph 之前，且能中断段落）。嵌套由插件闭包栈计数（`maxNesting` 1..3）；未闭合自动收口；空容器合法；标题 `escapeHtml`。
4. **行内查表不执行用户正则（ReDoS 安全）**：正则只在 Worker 预跑；主线程 `op_syntax_inline` 只按 `env.__opSyntax.tables`（`Map<contentSrc, InlineRuleTable[]>`，优先级序）查表装饰。守卫：`linkLevel>0` 拒绝 + 保留起始符（`` ` \ * _ ~ [ ] ! < & $ : @ `` 与空白）拒绝。
5. **N-1 三口径**：① Worker 仍只处理 unique contents（去重省序列化/计算）；② 宿主文档级预算按 `count_ci × occurrences[ci]` 加权（估算/上界，analyzer 已实现）；③ 主线程 `MAX_DECORATIONS_PER_DOC=8000` 对实际装饰 token 硬封顶（已实现，跨 token 共享 `env.metrics`），触顶后按原文纯文本 + 一条聚合提示。`MAX_MATCHES_PER_TOKEN=200` 主/Worker 同值同序。三口径交叉校验由 `occurrences-budget.test.ts` 锁定（加权估算 vs 实际装饰 vs DOM 计数）。
6. **leadGuard 回退约定（N-3）**：模式形如 `(?:^|[^…])(` 派生 `leadGuard:true`（内部标志，不写 source）；Worker 以 `flags+'gd'` 编译，装饰核心取 `m.indices[1]`（守卫字符不入 span/链接文本/href 捕获）。标准 lookbehind 路径 `leadGuard:false`。
7. **URL 安全（B-P0-3/U12）**：`settings.default` 强制空值（`E_SYNTAX_NON_EMPTY_DEFAULT`）；href 由 `resolveActionUrl` 主线程重算（`expandTemplate` 单次扫描、展开值不二次解析；trim 后 1..2048 且 `new URL` 成功且 protocol ∈ {http:, https:}），非法/未填降级纯 span；`<a>` 只输出 `class`/`href`。
8. **safe-regex 注入设计**：`core/syntax` 不静态 import safe-regex（`regex-scan.ts` 接受注入的 `SafeRegexFn`）；主进程（M5-3 syntax-ipc）与渲染层设置懒 chunk 各自提供适配。理由：safe-regex 无类型声明、渲染层 tsconfig 无 esModuleInterop、core 零第三方依赖更符合「校验器纯函数 + 可测 + 不进 worker 源」。示例包标准路径实测通过（§三 P0-B），**无需自研回退**。
9. **N-5 字节计量与异常归一**：`validateSyntaxPackage` 经注入 `utf8ByteLength`（主进程 `Buffer.byteLength`、渲染层 `TextEncoder`）；`parseSyntaxJson` 捕获全部异常（`RangeError`→`TOO_DEEP`、`SyntaxError`/其它→`JSON_PARSE`，按消息换算 line/col，取不到则省略）。
10. **N-8 结论缓存**：`regex-scan.ts` 进程内 `verdictCache`，精确键 `flags+'\0'+pattern`（防 32 位哈希碰撞误复用）；通过/拒绝都缓存；`state()` 刷新不重扫同模式。

## 三、M5-0 探针证据（Batch 0）

环境：本机 Docker `oncepad-l2-electron:latest`（Electron 45.7.0 / Chromium 156 / Xvfb）+ 本机 Node 24.24（V8 与 Electron 同源）。容器 `oncepad-m5-probe` 用完即删。

### P0-A Worker 路线（硬门禁，**通过**）
真 Electron 45.7.0 `file://` + **生产 CSP 原样**（`worker-src 'self' blob:`，未放宽）下，`?raw` 字符串 → `Blob` → `URL.createObjectURL` → `new Worker(url)` 经典 worker：

| 判据 | 实测 | 结论 |
|---|---|---|
| URL scheme | `blob` | ✓ 必须 `blob:` |
| init→ready→run→done | `protocolReady=true`、`protocolDone=true`（done 含正确 matches/stats） | ✓ |
| 忙等 `terminate()` | `terminateImmediate=true`、`busyMsgsAfterTerminate=0` | ✓ 立即生效、不再回消息 |
| `data:` URL 对照 | `dataUrlBlocked=true`（触发 1 条 `worker-src data` 违规 = CSP 拦截 data: 的证据） | ✓ CSP 生效 |
| Blob 路线真实 CSP 违规 | `realCspViolations=0`、`workerErrors=0` | ✓ 0 违规 |
| 计时参考 | create≈0.9ms、init→ready≈10.4ms、run→done≈10.2ms | 文档预算校准参考 |

**结论：Blob 经典 worker 路线可行，M5-2b 不触发停止条件**（证据 `out/probe/P0-A-result.txt`）。

### P0-B safe-regex 选型（硬门禁，**通过，标准路径**）
`safe-regex@2.1.1`（MIT，unpacked 16453 B，依赖 `regexp-tree@~0.1.1`）。第一回归向量 = 示例包模式：

| 向量 | flags | 期望 | 实测 |
|---|---|---|---|
| 示例包 `(?<![\w/&#])#(\d+)\b` | `u` | 通过 | **通过**（标准路径，无需自研回退） |
| 回退示例 `(?:^|[^\w/&#])(#(\d+))\b` | `u` | 通过 | 通过（leadGuard:true） |
| `TODO` / `CVE-\d{4}-\d{4,}` / 中文起始 / email-ish | `u`/`iu` | 通过 | 8/8 通过 |
| `(a+)+$` / `(a*)*` / `([a-z]+)*` / `(x+x+)+y` / 嵌套量词 | `u` | 拒绝 | 全拒 |
| `(a|aa)+$` / `.*a.*a.*a=$` | `u` | （观察） | **放行**（第一层启发式漏报 → 运行期 20ms 熔断兜底，方案已预期） |

全包（16 规则）扫描 2.217ms。误报清单：无（示例包通过）；漏报：`(a|aa)+$`、`.*a.*a.*a=$`（登记，运行期兜底）。**最终路径 = 标准（safe-regex 可用且示例通过），未启用自研保守扫描回退**（证据 `out/probe/sr/P0-B-result.json`）。

### P0-C ReDoS 真实向量（L2 S8 夹具候选）
Node V8（与 Electron 45 同 V8）worker_threads 计时（每测量可被宿主 terminate）：

| 模式 | safe-regex | 对抗输入 → 耗时 |
|---|---|---|
| `(a|aa)+$` + `u` | 放行 | `'a'×26+'X'`→**42.77ms**、×30→295.47ms、×34→2000.28ms（指数回溯） |
| `^\w*(×10)$` + `u` | 放行 | `'a'×20+'!'`→**1195.69ms**、×26→爆炸 |
| `(a+)+$`（对照） | 拒绝 | ×22→734.84ms（静态扫描拦截，不进运行期） |
| `.*a.*a.*a=$` | 放行 | 0.2–1.18ms（V8 优化不爆炸，不适合 S8） |

**L2 S8 候选向量**：`(a|aa)+$`+`u` 配 `'a'×26+'X'`（42ms > 20ms 阈值，温和触发熔断）或 `^\w*(×10)$`+`u` 配 `'a'×20+'!'`（1195ms）。两者均过静态扫描 → 进运行期 → 20ms watchdog terminate。（证据 `out/probe/sr/P0-C-result.json`）

### P0-D/E/F（**待补**，校准类，不阻塞已提交代码）
- **P0-D** 时间/内存校准（50/100/300 KB 分位耗时、64 规则最坏、重复段落 1000×50、8000 span 渲染/内存）：当前阈值用 §四.5 初值；P0-D 实测后**只能收紧**并回填 `M5-IMPLEMENTATION` 与 `limits.ts`。
- **P0-E** 主题 tone 对比度（**有界初步证据，`out/probe/p0e-contrast.mjs` → `P0-E-result.json`**）：① **变量存在性通过**——syntax.css 全部 10 个 `var()`（--border/--bg-secondary/--text-primary/--accent-tint-1/--accent/--success-tint-1/--success/--warning/--danger-tint-1/--danger）均在 `SEMANTIC_VARS` ∪ `LIGHT_CONTAINER_VARS` 定义，运行时无缺变量失效；② **day 模式文字对比度全部达标**（--text-primary on 各 tone 背景，tint 混合近似）：neutral/warning 6.57、info 6.17、success 6.36、danger 6.24（均 ≥4.5:1）；③ **发现**：边条强调色 on --bg-secondary（day）中 **success 2.75、warning 2.15 低于 3:1 非文本目标**（info 3.53、danger 4.46 达标）。**待补/待决**：night 模式 + 完整 9 scheme × 日/夜 tint 混合对比度需 `schemes.ts` 调色板 + 真实渲染；若完整实测确认边条不达标，按方案 §6.5 仅在 `semantic.ts` 增 `--op-tone-*` day/night 成对值（**不在 syntax.css 写色值**），属配色变更，需 lead/用户确认后实施（本轮未擅自改 semantic.ts）。
- **P0-F** 构建产物形态（`index.html` 无 syntax/worker 引用、懒 chunk 含 worker 源、主进程 bundle 增量、懒 CSS 在 `file://`+CSP 下加载）：待容器 build 时核验（M5-4 门禁一并）。

## 四、实施期裁决与偏差

| # | 事项 | 结论 |
|---|---|---|
| 1 | **safe-regex 注入而非静态 import** | `core/syntax` 零第三方依赖；`regex-scan.ts` 接受注入 `SafeRegexFn`。M5-3 接线时主进程/渲染懒 chunk 各自提供适配并处理类型声明（safe-regex 无 `.d.ts`；渲染层 tsconfig 无 esModuleInterop，拟以 `export default` 风格 ambient 声明解决，不改全局 tsconfig）。示例包标准路径已实测通过，回退方案（自研保守扫描）保留为备用未启用 |
| 2 | **M5-2a UI 接线推迟到 M5-3** | M5-2a 无存储/IPC 时 `syntaxRuntime` 恒空，预览恒走 baseline，UI 壳无真实数据；`App.tsx`（3000+ 行核心）接线风险宜与 M5-3 存储/IPC/预览协调器协同。M5-2a 交付**渲染核心**（blocks-plugin/compiler/preview-renderer/syntax.css，可单测验证），UI 接线（App 预览异步化 + SettingsPanel 语法包子页 + 提示条兄弟节点）随 M5-3 交付 |
| 3 | **M5-2b 拆分提交（已全部完成）** | M5-2b-1（worker 协议 + harness）、M5-2b-2（inline-plugin）、M5-2b-3/4（analyzer 状态机 + 完整 preview-renderer 编排 + 测试矩阵）均已提交且各自测试全绿（M5-2b-3/4 = `9331de3`）。完整测试矩阵：analyzer.test 18 + preview-renderer.test 10 + dry-final-alignment.test 13 + occurrences-budget.test 3。变异锚点由 dry-final-alignment 负向用例锁定（干跑改纯 base → 容器内 inline content 不一致） |
| 4 | **P0-D/E/F 待补** | 校准类探针，不阻塞已提交代码（阈值用初值，P0-D 后只能收紧）；M5-4 门禁阶段或下一任务补齐并回填 |
| 5 | **worker captureBytes 截断 bug（harness 发现并修复）** | 原 `captureBytesTotal + perBytes + capBytes > maxCaptureBytes` 对单 content 重复计算（两者同步增长）致限额实际减半；修为 `captureBytesTotal + capBytes`（`captureBytesTotal` 已含本 content 已收录字节；`perBytes` 仅用于 stats）。harness 测试锁定（50 字节限额 → 恰 50 匹配） |
| 6 | **宿主类名最终集合** | `op-container` / `op-tone-{neutral,info,success,warning,danger}` / `op-block-<name>` / `op-container-title` / `op-syn-inline` / `op-inline-<id>` / `op-link` / `op-syntax-notice`（提示条类，M5-3 UI 用）。`syntax.css` 零色值（只 `var(--…)`，`transparent` 为非色值关键字） |
| 7 | **已知限制：行内模式核心起始位置须为终止符字符** | markdown-it 的 `text` 规则贪婪消费连续非终止符字符（终止符集 `\n ! # $ % & * + - : < = > @ [ \ ] ^ _ \` { } ~`，见 `node_modules/markdown-it/lib/rules_inline/text.mjs`），故 L0 行内规则的模式**核心起始位置必须是终止符字符**（或恰在 text 规则停止处），否则模式起始被 text 规则吞掉、`op_syntax_inline` 无机会在匹配 pos 被调用。示例包 `(?<![\w/&#])#(\d+)\b`（核心以 `#` 起始）与回退示例 `(?:^|[^\w/&#])(#(\d+))\b`（leadGuard 核心为 `#`）均满足。**纯字母/中文起始模式（如 `TODO`）不被支持**——markdown-it 固有机制（方案 §2.3 偏差 3 已部分承认「纯字母/中文起始模式会被吞」），非实现缺陷。实施中由 preview-renderer/dry-final-alignment 测试验证（终止符起始模式正确装饰、纯字母起始不装饰）。**建议 lead 在用户文档（方案 §12.2）补充此约束**，避免用户写不生效的模式 |
| 8 | **对话框 filter name 用英文（M5-3 偏差）** | 方案 §5.2 import filter name 原写中文（'OncePad 语法包'/'所有文件'），但 check:arch ③ 禁 platform/ 新增中文字面量（基线只降不升）；改英文 'OncePad Syntax Pack'/'All Files'（功能不变、避免门禁）。export filter 'JSON' 本就英文。用户可见文件名仍为 `<id>.oncepad-syntax.json` |
| 9 | **SyntaxDiagEvent 定义移至 port.ts（M5-3 架构微调）** | 原定义在 analyzer.ts（渲染层模块，含 DOM Worker / `?raw`）；port.ts（IPC 契约层）import 它会使主进程类型检查传递拉入 analyzer（tsconfig.electron lib 仅 ES2020、无 DOM/vite-client，报 TS2307/TS2304）→ 移到 port.ts，analyzer.ts `import type` + re-export 供测试等消费方。功能与契约不变 |

### 4.5 宿主强制常量初值（`limits.ts`；标注项 P0-D 校准，只能收紧）
`SYNTAX_SCHEMA_VERSION=1`/`SYNTAX_API_VERSION=1`；`MAX_PACKAGE_BYTES=262144`；`MAX_STORE_BYTES=1048576`；`MAX_PACKAGES=32`；`MAX_BLOCKS_PER_PACKAGE=16`/`MAX_INLINE_PER_PACKAGE=16`；`MAX_ENABLED_BLOCKS=64`/`MAX_ENABLED_INLINE_RULES=64`；`MAX_JSON_DEPTH=16`/`MAX_JSON_NODES=20000`；`MAX_PATTERN_LENGTH=512`；`MAX_CAPTURE_GROUPS=9`/`MAX_CAPTURE_LENGTH=512`；`MAX_URL_LENGTH=2048`；**`MAX_MATCHES_PER_TOKEN=200`**（每 inline token 每规则）；`MAX_MATCHES_PER_RULE_DOC=2000`；**`MAX_MATCHES_PER_DOC=8000`**；**`MAX_CAPTURE_BYTES_PER_DOC=262144`**；**`MAX_DECORATIONS_PER_DOC=8000`**（N-1 主线程硬上限）；`RULE_TIMEOUT_MS=20`；`RULE_BUDGET_PER_DOC_MS=200`；`WORKER_BOOT_TIMEOUT_MS=1500`；`WORKER_MAX_CONSECUTIVE_FAILURES=3`；`MAX_ANALYZE_CHARS=262144`；`RETRY_COOLDOWN_MS=30000`；`RETRY_MAX_ATTEMPTS_PER_RULE=3`；`LOADING_NOTICE_DELAY_MS=120`。

## 五、验证状态

### 5.1 门禁与测试（实施 worktree 内，本机原生）
| 提交点 | 测试 | tsc（渲染层） | check:arch | check:locales |
|---|---|---|---|---|
| 基线 `024bb04` | 100 文件 / 1623 测试 | — | 通过 | 11×324 通过 |
| M5-1 `fb1e914` | 103 文件 / 1723 | exit 0 | 通过 | 通过 |
| M5-2a `b1d2650` | 105 文件 / 1751 | exit 0 | 通过 | 通过 |
| M5-2b-1 `ce6b415` | 106 文件 / 1773 | exit 0 | 通过 | 通过 |
| M5-2b-2 `9c25456` | 107 文件 / 1794 | exit 0 | 通过 | 11×324 通过 |
| M5-2b-3/4 `9331de3` | 109 文件 / 1832 | exit 0 | 通过 | 11×324 通过 |
| M5-3 后端 `f7b7490` | +50（store/log/sender/ipc） | exit 0 | 通过 | 通过 |
| check-locales `b2aa89a` | +4（夹具） | exit 0 | 通过 | 11×324 通过 |
| M5-3 i18n `054d5cc` | locale 数据（无新测试） | exit 0 | 通过 | **11×423** 通过 |
| M5-3 校验基础设施 `936125c` | +7（syntax-deps） | exit 0 | 通过 | 通过 |
| M5-3 settings UI `e849051` | +14（SyntaxPacksPanel） | exit 0 | 通过 | 通过 |

既有断言只读未改；新增 `SettingsPanel` syntax props 一律可选（不传 runtime 时 `SyntaxPacksContainer` 默认自管，过渡到 App 接线）；`core/syntax/index.ts` 空壳已替换为真实导出。**累计至 HEAD `e849051`：1907 测试全绿，双 tsc（渲染层 + 主进程）/ check:arch / check:locales（11×423）全过。**

### 5.2 未跑（待 M5-4）
容器全量门禁（`npm run build` + `size:gate` ≤450 KB）与独立 L2（S1–S15）：**本轮未跑**。本机原生 build/size:gate 受杀软干扰 esbuild（`system_info.md`），须进容器（`solution/verify-docker.ps1 -Path <worktree>` 或 `oncepad-l2-electron:latest`）。P0-A 已在容器验证 Worker 路线（§三）。

## 六、M5-2b 完成状态与 M5-3/M5-4 交接点

### 6.1 已完成（M5-2b 全部，`9331de3`）
- **`analyzer.ts`**：集中 Worker 状态机（`ensureReadyFor` 同哈希复用不重发 init / 异哈希同 Worker 重发 init（gen 不变、sessionId 递增、旧迟到丢弃）/ 终止后新建重发 init 计入文档预算）；occurrences 加权预算（`effMatches += Σ count_ci × occurrences[ci]`、raw 硬上限并存、限额 `min(...)`）；20ms watchdog + terminate + 会话停用 `fusedSession`；冷却重检 `retryState`（30s / 每会话 3 次）；single-flight superseded；dispose；`createBlobWorker`（?raw + Blob URL，CSP `worker-src 'self' blob:`）。依赖注入 now/setTimeout/clearTimeout/createWorker/report（确定性单测，假 Worker + 假时钟 + 假定时器）。
- **完整 `preview-renderer.ts`**：干跑（`getDryInstance.parse` 收集 contents+occurrences+contentHash）→ N-4 超 `MAX_ANALYZE_CHARS` 不干跑不建 Worker → `analyzer.analyze` → 终渲（注入 `env.__opSyntax`：tables/values 按包/rules/metrics）→ `renderWithInstance`（DOMPurify + math inject 原样）→ `{ html, status, notices, metrics, budget, fingerprint }`。装饰触顶追加 `budget-exhausted/decoration-cap` 聚合提示；unavailable/superseded 回落 baseline。
- **`compiler.getDryInstance`**（A-P0-1 对齐干跑实例，breaks=true 固定，运行指纹缓存）。
- **测试矩阵**（均全绿）：analyzer.test 18（状态机/init 一次/同哈希复用/异哈希重发/超时熔断重建/加权预算/冷却重检/superseded/dispose）+ preview-renderer.test 10（baseline/仅块/行内装饰/N-4/装饰触顶/unavailable 回落/notices 透传）+ dry-final-alignment.test 13（对齐向量 + 负向变异锚点 + occurrences）+ occurrences-budget.test 3（加权估算 vs 实际装饰 vs DOM 计数交叉校验）。

### 6.2 已冻结的接口（M5-3/M5-4 必须对齐）
- **worker 协议**（`worker-protocol.ts`）：init/ready/run/done/rule-error；`gen`+`sessionId`+会话级单调 `jobId`+`ruleKey` 四重校验。
- **tables 契约**（`inline-plugin.ts`）：`InlineTables = Map<contentSrc, InlineRuleTable[]>`（优先级序）；`InlineRuleTable = { ruleKey, pkgId, ruleId, action?, leadGuard, matches }`；`SyntaxInlineEnv = { tables, values（pkgId→values 按包）, rules, metrics }`。
- **`renderWithSyntaxPacks(text, opts, runtime, analyzerOpt?) → Promise<SyntaxRenderResult>`**：M6 导出唯一入口；M5-3 App 预览协调器调用（App 持 syntaxRuntime 单源，写后 onSyntaxRefresh）。
- **limits 常量**（§4.5）。

### 6.3 M5-3 剩余：App 预览接线（高风险）+ 配色收尾 + 变异验证

**已完成（M5-3）**：后端存储/IPC/日志/鉴权/接线/safe-regex（`f7b7490`）；i18n 99 键 ×11 locale（`054d5cc`）；校验基础设施（`936125c`）；settings UI——SyntaxPacksPanel 全套管理交互（空态/示例/列表/启用确认域名摘要/参数表单 N-6/编辑器校验/导入导出/删除重置确认/熔断重检/storeError 横幅）+ SettingsPanel 懒加载子页 + SyntaxPacksErrorBoundary + 14 测试（`e849051`）。

**剩余——App 预览接线（M5-3 核心，高风险预览重构，交接点）**：
- 现状：`App.tsx:2531` 的 `renderedHtml` 是**同步 useMemo**（`if (editorMode!=='preview') return ''`，调 `renderMarkdown`），`EditorArea.tsx:257-261` 经 `dangerouslySetInnerHTML` 同步消费；`App.tsx:3175-3183` 传 `renderedHtml` 给 EditorArea。
- `renderWithSyntaxPacks(text, opts, runtime, analyzerOpt?)` 已就绪（`preview-renderer.ts:112`；**无包时回退 `renderMarkdown` 逐字节一致**，preview-renderer.ts:122；unavailable/superseded 回落 baseline）。
- 接线需求（方案 §7）：App 持 `syntaxRuntime{loaded,revision,packages}` 单源（调 `syntax.state()`，写后 `onSyntaxRefresh` 重拉）+ `syntaxPreview` 协调器在 preview 模式且有启用包时调 `renderWithSyntaxPacks`。
- **关键风险（必须处理，否则回归）**：
  1. **同步→异步**：`renderedHtml` 需从同步 useMemo 改异步 state；无包路径必须保留同步回退（零变化）。
  2. **搜索高亮时序**：`App.tsx:2562` 搜索高亮 useEffect 依赖 `[editorMode, text, searchReplace.*]` 操作 previewRef DOM；异步化后 DOM 更新滞后于 effect，高亮停留旧 DOM 且不重跑。须把「当前生效预览 html」纳入依赖（异步 html 更新时重跑高亮）。
  3. **竞态守卫**：快速切换文档/编辑时旧异步结果不得覆盖新结果（currentNoteId/filePath key 或 requestId）。
  4. **KaTeX/math 协调**：renderMarkdown 内部处理 math 占位 + 后置注入；renderWithSyntaxPacks 亦处理 mathRegistered——两者需协调。
  5. **提示条**：EditorArea 在 `.md-preview` 前渲染兄弟节点（`role=status aria-live=polite`、稳定 key、loading 不占 live region）。
  6. **测试覆盖缺口**：预览渲染路径无单测，异步重构后「测试全绿」不能证明无回归——建议同轮补预览渲染/搜索高亮集成测试。
- **建议方案**：保留同步基线（无包零变化）+ 有包异步覆盖（竞态守卫）+ 搜索高亮加生效 html 依赖 + 单独提交并跑全量门禁。

**配色 P0-E 收尾**：完整测 9 套 scheme × day/night 的 tone 文字与边条对比度；不达标按方案 §6.5 仅在 `core/theme/semantic.ts` 增/调 `--op-tone-*` day/night（不散落色值，过色值门禁），记录前后对比度。有界探针已发现 success/warning 边条 day 对比度 2.75/2.15 < 3:1（§三 P0-E）。

**变异验证**（M5-4，§9.2 关键项）：去 occurrences 加权 / 去 `MAX_DECORATIONS_PER_DOC` / 关看门狗 / `run` 附带 contents / jobId 重建归零 等逐条「破坏 → 断言变红」记录（「干跑改纯 base」锚点已由 dry-final-alignment 负向用例锁定）。

## 七、下一步建议（排队）

1. **M5-3 App 预览接线**（剩余核心，高风险预览重构）：详见 §6.3。App `syntaxRuntime` 单源 + 预览协调器调用 `renderWithSyntaxPacks` + 搜索高亮时序 + 竞态守卫 + 提示条。建议同轮补预览渲染/搜索高亮集成测试；单独提交并跑全量门禁（lead 要求：不破坏现有预览/搜索/导出占位/主题/KaTeX/Mermaid/懒加载）。
2. **配色 P0-E 收尾**：9 套 scheme × 日夜对比度完整测量；不达标仅 `semantic.ts` 调 `--op-tone-*`（§6.3）。
3. **M5-0 补 P0-D/F**：时间/内存校准（重复段落 + 8000 span，容器实测）、构建产物形态；阈值回填（只收紧）。
4. **M5-4**：容器全量门禁（`-Install` 若需）→ 独立 L2 S1–S15 → 变异验证（§6.3）→ 文档回写（设计书 §10.2/§10.3/§10.4/§10.5/§11/§15/§16/§17 R12–R14/§18 D16/§22；README/README_CN 用户小节，**含 §四.7 终止符起始限制**）→ 两席复审 → 用户终审 → 授权后 push fork。

## 八、非目标（明确不做，方案 §11）

可执行插件/任意 JS/HTML/CSS/模板引擎；在线市场/远程下载；跨设备同步；自定义块 open/close 正则；fences highlight-only、输入规则、非 `:::` 标记；除 `openUrl` 外动作；用户 `class`/`limits`/`exclude`；用户可调阈值；熔断持久化；额外调试面板/统计页；持久化编辑模式（U11 相邻口径）；顺带修改 DOMPurify/CSP/KaTeX/Mermaid/导出实现（M6 负责导出）。

*（完；M5-2b 剩余/M5-3/M5-4 由后续任务接续。本记录以方案 v2.1 章节为准；实施中回填的数值与偏差以本节及 `limits.ts` 为真源。）*