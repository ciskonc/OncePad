# OncePad v2 · M3 实施记录（图片）

> 状态：✅ 已关闭（用户 2026-12-20 终审确认；UNC 收紧用户授权主 agent 依安全优先代决）
> 规格：设计书 `docs/architecture-v2-design.md`（AOS 项目文档区）§9（图片：加载、插入与管理）、§16 M3 行、§4.2（进入懒加载）、§10.5 CSP、§18 D5 / D22、§20.5 P6、§20.7；方案 `01_PROJECTS/oncepad/docs/working/m3-plan-20261219.md`
> 提交链：`d973948` → `448c8c1` → `7136c4e` → `945b481` → `7bc3762` → `cd2f602`（L2-6 修复）→ `ab6b955` / `18efc5a`（R2 审查修复）→ `4d779ea` / `7e7fc73` / `17c8ad2`（R1 审查修复）

## 一、范围与拆分

| 块 | 内容 | 提交 |
|---|---|---|
| M3-a | `oncepad-img://` 特权协议 + 内部图库 + assets IPC | `d973948` |
| M3-b | 渲染层图片 src 解析与预览净化 | `448c8c1` |
| M3-c | 粘贴 / 拖拽图片落盘并插入引用 | `945b481` |
| M3-d | Lightbox 懒加载 + hook loaders + 预览点击委托 | `7136c4e` |
| M3-e | live 模式内联图片 widget | `7bc3762` |

验收（§16 M3 行）：本地（外部文件相对 / 绝对路径）、远程（http(s)）、内部（内部图库 `oncepad-img://note/...`）三类图片均可见、可点击放大；粘贴 / 拖拽图片落盘并插入引用；lightbox 不进首屏；core 不碰 Electron；不关闭 `webSecurity`；文档源码保真。

## 二、关键设计

1. **协议与图库**（M3-a，`src/platform/electron/protocol/` + `assets/`）：特权协议 `oncepad-img://` 在 `app.whenReady()` 之前经 `protocol.registerSchemesAsPrivileged` 注册（standard / secure / supportFetchAPI / corsEnabled），whenReady 内、窗口创建前 `protocol.handle` 接线，**不关闭 `webSecurity`、不用 `file://`**。URI 解析 `parseImgUri`（纯函数）：`note` 段两段解码后须整体匹配 `[A-Za-z0-9._-]`、拒绝 `.` / `..` / 含 `..` 段、noteId ≤ 64；`doc` 段解码后须为绝对路径（Windows 盘符 / POSIX）、无 NUL、扩展名在白名单（png jpg jpeg gif webp bmp avif svg ico）；UNC 网络路径经对抗审查后**拒绝**（防 SMB 出站 / NTLM 泄漏，见 3.3）。handler 对 note 分支再做 `path.resolve` + 前缀双保险；响应带 Content-Type / `X-Content-Type-Options: nosniff` / `Cache-Control: no-store`，SVG 加 `Content-Security-Policy: sandbox`，不返回 `Access-Control-Allow-Origin`。内部图库 `createAssetStore(userDataDir)` 实现 `AssetStorePort`（`userData/assets/<noteId>/`，原子写，单张 ≤ 20 MB）。assets IPC 归属规则：`noteId` 优先 → 内部图库；否则 `docPath` → `<文档目录>/assets/`（重名加序号）；目录写入失败降级内部图库 + `fallback:'READONLY_DIR'`（L2-6 修复后口径放宽为「非 ENOSPC 即降级」，见 3.2）。
2. **渲染层解析与净化**（M3-b，`src/core/image/resolve.ts` + `core/markdown/index.ts`）：`resolveImageSrc(src, ctx)` 纯函数（core 零 import，路径规范化纯字符串实现）——http / https / `oncepad-img:` 原样；`file://` 去 scheme；绝对路径 → `oncepad-img://doc/<encodeURIComponent>`；相对路径按 `docPath` 解析（无 docPath 原样）。`renderMarkdown` 的 image 规则经 `env.imageContext` 重写 src（alt / title 不动）；DOMPurify 白名单加 `oncepad-img:`。**实测澄清**：DOMPurify 3.4 的 `DATA_URI_TAGS` 会放行 `<img>` 的 `data:image/*`（与 `ALLOWED_URI_REGEXP` 无关），`data:text/html` 等可执行载荷仍被剥——维持现状，不额外加 hook。
3. **粘贴 / 拖拽**（M3-c，`src/lib/image-insert.ts` + CodeMirrorEditor + App）：纯逻辑（扩展名判定 MIME 优先、基名清洗、`![alt](ref)` 转义、`applyPatch` 单事务插入）。CodeMirrorEditor 经 `registerUIExtension(domEventHandlers)` 拦截：纯图片粘贴（有 image/* 且**无** text/plain）与拖入图片（`preventDefault` + `stopPropagation` 阻断容器级拖拽打开）；带文本的粘贴放行。App 按归属规则调 `assets.save` 后单事务插入；降级 / 失败 toast。
4. **Lightbox 懒加载**（M3-d，`src/components/Lightbox.tsx` + `useFeatureLazyLoad`）：hook 增 `loaders` 选项（缺省不注册，M2 行为不变），App 注入 image loader = 动态 `import('./components/Lightbox')`；`React.lazy` + Suspense，**首屏不含 Lightbox**（独立 chunk）。仅 `states.image.status === 'ready'` 才打开；Esc / 背景点击 / 滚轮缩放（夹 0.5–4）/ 焦点进入与还原。预览区点击委托拦截 `oncepad-img:` / `file:` 链接导航。
5. **live 内联图片**（M3-e，`live-preview/image-deco.ts` + `image-widget.ts`）：`imageBlockField`（与 `atomicBlockField` 并列，复用性能分层：docChanged / mode 变化才全量扫描）识别 Lezer `Image` 节点；U5 光标在范围内 / 紧邻显示源码；**不进 atomicRanges**（行内节点，光标可自然进入）。`kernel.setImageContext` / `setImageOpener` 经选项注入（disposed 守卫）；widget src 经 `resolveImageSrc`、点击调 opener。

## 三、验证

### 3.1 门禁（主线 `17c8ad2`，容器内执行）

| 项 | 结果 |
|---|---|
| `npm run build`（tsc + vite build，含主进程类型门禁） | exit 0 |
| `npm test` | **68 文件 1156 用例**，退出码 0 |
| `check:locales` | 11 份 × **318 key** |
| `check:arch` | 通过 |
| `size:gate` | 首屏 gzip **356.38 KB ≤ 450 KB**（Lightbox 独立 chunk 1.22 kB，不进首屏） |

### 3.2 独立 L2（容器内真实 Electron 45.7.0）

全量轮（`7bc3762`）24 项断言：23 PASS / 1 FAIL；FAIL 为 L2-6 只读降级，定性为**真实缺陷**并修复（`cd2f602`），聚焦复验 5/5 PASS。

| 断言 | 结果 |
|---|---|
| 1 三类图片可见（外部相对路径 / 远程 http / 内部图库 URI） | PASS（src 分别为 `oncepad-img://doc/…` / 原样 http / `oncepad-img://note/…`，`naturalWidth>0`） |
| 2 协议安全 | PASS（note 穿越 5 变体 403；doc 非图片 403；不存在 404；doc 存在 png 200 + `image/png`；SVG 带 `Content-Security-Policy: sandbox`） |
| 3 Lightbox | PASS（打开 `role=dialog`+`aria-modal`；Esc / 背景关闭；滚轮夹 0.5–4；焦点还原） |
| 4 粘贴插入 | PASS（落 `<docDir>/assets/` + 插入引用 + Ctrl+Z 一次撤销；带 text/plain 不接管） |
| 5 拖拽插入 | PASS（落盘 + 插入 + 撤销；拖入非图片不接管） |
| 6 只读降级 | **首轮 FAIL → 修复后 PASS**（见下） |
| 7 live 内联图片 | PASS（widget 渲染；光标入节点 revealed 显源码；移开恢复） |
| 8 控制台 | PASS（应用自身 console error / pageError / 未捕获 dialog 均 0；L2-2 主动 fetch 的预期 403/404 日志单列） |

**L2-6 缺陷与修复**：`ipc-assets.ts` 降级判定原为 `errno ∈ {EACCES, EPERM, EROFS}`，而 Node v24 的 recursive mkdir 在只读文件系统上抛 **ENOENT**（9p 只读挂载与只读 tmpfs 两处实测一致）→ 文档目录只读且 `<docDir>/assets` 不存在（首次粘贴的典型场景）时降级分支被绕过、报「图片插入失败」。修复（`cd2f602`）：口径放宽为「**非 ENOSPC 即降级**」，ENOSPC（磁盘满）仍直接报错。聚焦复验（`cd2f602`，双只读挂载）5/5 PASS：降级触发 + toast 正确 + 图库落盘 + 引用可加载 + 只读目录未被写入；对照（assets 已存在）与可写目录无回归。ENOSPC 分支无法在容器内模拟（无特权造满盘），由单测覆盖。

脚手架：镜像 `oncepad-l2-electron:latest`；编排 `m3-l2-e2e_20261220-0127\out\scaffold\run-m3.ps1`（只读挂载 `-v <dir>:/ro-docs:ro`）；聚焦 `focus-cd2f602.mjs`。

### 3.3 两路对抗审查（千问、深度、容器探针；用户裁决 2 路）

审查对象 `e3f02f5..cd2f602`（M3 五块 + L2-6 修复）。两路均 **PASS**（无 P0 / P1），发现已全部修复或登记。

| 路 | 结论 | 发现与处置 |
|---|---|---|
| R1 协议与图库安全 | PASS | **P2-1** 协议读取无大小上限（大文件 DoS）→ `4d779ea` stat.size 护栏（20 MB，超限 413，文件体不读）；**P2-2** doc 分支放行 UNC（SMB 出站 / NTLM 泄漏）→ `7e7fc73` 拒绝 UNC（安全收紧，见四）；P3-1/2/3/4/7 → `17c8ad2`（前缀校验注释 / ENOTDIR 覆盖 / tmp 残留清理 / list 扩展名过滤 / ACAO 注释修正）；P3-5/6/8/9/10 登记（见四） |
| R2 渲染层与回归体验 | PASS | **P2-1** 多张拖拽顺序颠倒（CM6 不带 selection 时光标停在插入点而非文本末尾）→ `ab6b955` 改为收集引用后一次性插入（顺序正确 + 单事务一次撤销）；**P3-1** `data:` 在 docPath 有值时被当相对路径拼接破坏 → `18efc5a` 原样返回 |

修复均先红后绿 + 变异自检；主线合集门禁见 3.1。

## 四、遗留与 M4+ 待办（不阻塞 M3 关闭）

> **2026-12-20 更新**：Batch 4 路 F1（`35e2271`）/ 路 F2（`18f5b8f`）已落提交后，本节多数登记项已修复；逐条标注状态与依据。`data:` 现状、UNC 死路径、host 小写化按裁决保持登记。

- `data:` 图片维持现状（DOMPurify `DATA_URI_TAGS` 放行 `data:image/*`，可执行载荷仍被剥）；M3 不新增支持也不剥除。**（M4 补注）** Mermaid 产物净化器另行明确**不放行 `data:image/svg+xml`**（方案 §五 R4），通用 markdown 图片的 `data:` 现状不变。
- 渲染层经 `doc` URI 可读任意**本地**图片文件（盘符 / POSIX 绝对路径）——与既有 IPC 能力同级；缓解 = 扩展名白名单 + nosniff + SVG sandbox + 20 MB 大小护栏 + 预览拦截协议 / `file:` 链接导航。**UNC 网络路径已被拒**（`7e7fc73`，防 SMB 出站 / NTLM 泄漏）——这是对方案 §1.2「支持 UNC」的**安全收紧**，个人便签场景内网共享盘用图极少；如确有需要可后续加配置开关回退（保留与否待用户确认）。`resolve.ts` 仍保留 UNC 形态处理（生成的 UNC doc URI 会被 handler 403），属「生成即被拒」的死路径，登记不清理。**（2026-12-20 补注）** 路 F1（`35e2271`）已在 `ipc-assets.ts` 增 docPath 形态闸 `isUsableDocPath`：非绝对 / UNC 路径**不写盘、直接降级内部图库**（同 key 规则、不打 READONLY_DIR 标签），与 parseDoc 的 doc-unc 拒绝口径一致，防主进程向网络共享出站 SMB；本地图片可读范围与存在性探测面仍为已登记残余风险（方案 §五 R2）。
- 对抗审查登记未修（R1）——**（2026-12-20 逐条更新）**：
  - ~~相对 docPath 会在 cwd 建 assets~~ **✅ 已修（`35e2271` 路 F1）**：非绝对 / UNC docPath 降级内部图库，不再在进程 cwd 建 `assets/`；+ 5 条测试。
  - ~~`fallback:'READONLY_DIR'` 标签对非只读失败语义泛化~~ **部分缓解，保持登记**：路 F1 新增的非绝对 / UNC 降级路径**不带**该标签（目录并非只读，而是路径形态不合法）；只读降级判定本身（「非 ENOSPC 即降级」+ READONLY_DIR 标签，`cd2f602` 口径）未改。**（2026-12-22 评估：按失败原因细分标签本轮不做）** 该标签直接驱动渲染层 toast `editor.imageSavedToGallery`，其 11 语文案均明确声称「文档目录为只读」（如 zh-CN「图片已存入笔记图库（文档目录为只读）」）；细分要么改变用户可见文案（需 11 语产品决策），要么仅为主进程内部日志而不解决语义泛化。用户已裁决多项保持现状，本项正确修法超出「行为不变小改」范畴，登记待产品决策。
  - ~~saveAsset 失败错误码统一报 EACCES~~ **✅ 已修（`35e2271` 路 F1）**：失败码封闭集 `ASSET_FAIL_CODES`（含 ENOSPC）+ `toFailCode` 收窄；store 透传的未知 / 缺失码归一 EACCES 为有意口径（与原 `?? 'EACCES'` 一致）。
  - ~~`types.d.ts` 的 `code` 联合因 `| string` 退化~~ **✅ 已修（`35e2271` 路 F1 + `18f5b8f` 路 F2）**：F1 收紧 `types.d.ts`（去 `| string`、补 ENOSPC，双 tsc 过）；F2 进一步收紧 core `ports/assets.ts` 的封闭联合 `AssetSaveFailCode` 与 `asset-store.ts` 的 `fail()` 参数（白名单外失败码无法通过编译），`asset-store.codes.test.ts` 运行时白名单 + 类型断言锁定。
  - 协议 host 大小写在 standard scheme 下可能被 Chromium 小写化（方向安全）——**保持登记**（仅记录，F1/F2 未做）。
- ~~草稿期图片存 `draft-<draftDocumentId>` key（实际得 `draft-draft-N`，冗余但合法）~~ **✅ 已修（2026-12-20 `18f5b8f` 路 F2）**：抽纯函数 `draftGalleryNoteId`，`draft:N` → `draft-N` 单前缀（去掉多余字面量拼接）；已知限制注释修订；草稿 key 为会话级 id、笔记保存后引用 URI 仍有效的语义不变。
- ~~`CSP_DEV` 的 `connect-src` 不含 `oncepad-img:`~~ **✅ 已修（2026-12-20 `35e2271` 路 F1）**：`connect-src` 补 `oncepad-img:`（与 CSP_PROD 对齐）；新增 `csp.test.ts` 锁定 dev/prod CSP 契约（既有测试未锁字符串）。
- ~~M3-e 的 alt 提取不剥离行内格式；URL 尖括号形态未去壳~~ **✅ 已修（2026-12-20 `35e2271` 路 F1）**：`stripInlineMarkdown` 剥轻量行内格式（`** ~~` 等）+ `stripAngleBrackets` 去首尾 `<>`（Lezer 实测 URL 节点含 `<>`）；纯函数单测 + `findImageNodes` 集成断言 + 变异自检。
- M2 遗留：**（2026-12-20 更新）** 多数已处理（三态可触发、widget 无障碍、autoLoadHeavy 竞态、净化器、口径差注释、`ensureSyntaxTree` 降频）；另存为 E2E / P1-1 竞态 E2E 未做、reason 全量本地化口径待用户决——见 `M2-IMPLEMENTATION.md` 第四节（2026-12-20 更新）。
- M1 遗留未修项：**（2026-12-20 更新）** U6 / U8 / U9 / U12 已修、U10 措辞已澄清（见 `M1-IMPLEMENTATION.md` §7.5 订正记录）；仍开放：U7（IME）、U11（待用户决）、U13 / U14、中文 IME 实测、12 项 GUI 人工验收。

## 五、本里程碑的坑与纪律

- **子 agent 回报的提交对象可能从对象库消失**（M3-b 的 `58f0e05` 事故：两次 `git show` 间对象消失、工作树未提交）→ 回报后先 `git cat-file -t <sha>` 核对对象存在，再看工作树；对象没了但工作树完整则复验后重提。
- 两路并行改同一文件（`App.tsx` / `CodeMirrorEditor.tsx` / `EditorArea.tsx`）拣选时可能冲突 → 手动保留双方（M3-c 与 M3-e 在 props 接口 / JSX 传参处冲突）。
- 本机原生 `npm run build` 被杀毒软件干扰 esbuild 临时文件机制 → 完整验证放本机 Docker（设计书 §18 D28）。
- CM6 `runHandlers` 在处理器返回 `true` 时**自动** `preventDefault`（`@codemirror/view`），显式 `preventDefault` 是冗余防御——去掉它变异自检不会变红，需改用「去掉回调」验证拦截。
- `npm test` 必须看退出码；容器内 `gates.arch.test.ts` 的子进程用例要放宽超时。
