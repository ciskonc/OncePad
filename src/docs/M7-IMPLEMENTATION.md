# OncePad v2 · M7 实施记录（i18n 全量同步 + Win/Linux 打包）

> 状态：**四线全部完成并合入本地 main，未推送**。main=`9caa355`（领先 fork/main 20 提交）；门禁：`npm test` 148 文件 / 2362 tests 全过、`check:locales` 11×520、`check:arch` 通过（硬编码基线仅 `sequence.ts` 24 / `format.ts` 1）、容器完整门禁 ALL_GATES_OK（首屏 gzip 371.06 KB）。产物验收（D-M7-13/14）与发布编排（D-M7-15）未激活，见 §九。
> 方案唯一依据：`docs/working/plan-m7-20261222-v1.md`（v1.1；§0.3 修订对照；D-M7-01…16）。
> 分工：IPC 契约冻结、合流、错误码提升（lead）；三路并行实施（均 glm-5.3-flash high）——B 打包与 CI（`m7-b-pack`）/ P 主进程与 Linux 三项（`m7-p-main`）/ R 渲染层 i18n（`m7-r-renderer`）；译文复核 GLM 5.4 ×3 批只读，修订 GLM 5.3 Flash ×3 批。

## 一、范围与用户定案（U1–U6，方案 §0.1 原样）

| # | 定案 |
|---|---|
| U1 | M6 终审确认通过；授权 `push fork`（已执行 `866dd41..3a95057`）；开工 M7，流程 = lead 方案 → 两席审查 → GLM 执行 |
| U2 | 版本号 = `v2.0.0`；tag 由用户打，实施期不打 |
| U3 | Windows + Linux 必做并验收；macOS 保留 CI 矩阵但不验收 |
| U4 | Linux 三项代码债纳入 M7：全局快捷键（`desktopName`）、开机自启（平台守卫）、MIME 文件关联 |
| U5 | Windows 产物验证：lead 解包便携版启动冒烟（不安装、不注册关联）；安装版由用户人工验证，lead 给清单 |
| U6 | 终审席位沿用千问 + GLM 5.3 flash；译文复核用 GLM 5.4 |

- 追加指令（2026-12-22 17:05）：「之后的子 Agent 都用 GLM 5.3 Flash」——译文修订轮、两席终审及后续全部子代理一律 glm-5.3-flash；已在跑的 GLM 5.4 复核按原派发跑完。

## 二、提交链（`fork/main..main`，20 提交，`git log --oneline` 实测照录）

| 线 | 提交 | 主题 |
|---|---|---|
| 契约（lead） | `8d0d237` | chore(contract): freeze M7 IPC contract for renderer parallel work |
| B 打包 | `7aee6bd` | ci(release): split per-platform build jobs and gate publishing behind tag input |
| B 打包 | `57eca3a` | chore(release): bump version to 2.0.0 with builder artifact/desktop naming |
| B 打包 | `2c9899b` | chore(deps): re-resolve lockfile against registry.npmjs.org |
| B 打包 | `2317279` | docs(readme): update version badge, artifact names and install notes for 2.0.0 |
| P 主进程 | `005fe06` | refactor(association): extract win32 registry logic, shared group defs, ipc dispatcher and shortcut guard (D-M7-12) |
| P 主进程 | `68f4228` | feat(linux): MIME file association via mimeapps.list and OncePad.desktop (D-M7-12) |
| P 主进程 | `81489e7` | feat(i18n): 11-language native dialogs/menus copy table with lookup fallback chain (D-M7-07) |
| P 主进程 | `d948227` | refactor(main): wire extracted association modules, native i18n, zero CJK literals and enum-only error codes (D-M7-06/07/08/10/11/12) |
| P 主进程 | `cd53277` | fix(export): make print interceptor counters instance-scoped, use current deps.log (A-P2-5) |
| P 主进程 | `961ef80` | chore(gates): shrink zh-cjk baseline to domain-literal exceptions only (D-M7-06) |
| R 渲染层 | `64c9b34` | feat(components): add InlineNotice and runtime-status helper |
| R 渲染层 | `0819c12` | refactor(app): replace native confirm/alert with in-page notices |
| R 渲染层 | `9f88530` | feat(settings): file-association localization, confirm flow, login-item and shortcut notices |
| R 渲染层 | `fed07bd` | refactor(renderers): switch DEFAULT_LABELS fallback copy to English |
| R 渲染层 | `55519e6` | feat(locales): add M7 keys across 11 languages |
| 提升（lead） | `ac67666` | chore(contract): promote M7 result codes into core ResultCode |
| 译文修订 | `96f21ad` | fix(locales): apply review batch 2 for de, fr and es |
| 译文修订 | `aed14c1` | fix(locales): apply review batch 1 for zh-TW, ja and ko |
| 译文修订 | `9caa355` | fix(locales): apply review batch 3 for it, ru and pt-BR |

- P / R 分支经 rebase 后 ff 合入，main 上 sha 与执行分支原 sha 存在改写（原链见 `06_LOGS/project_facts/proj_oncepad.md` M7 实施段）；B 线 4 提交无变基直接 ff 合入。译文三批合入顺序为 batch 2 → batch 1 → batch 3。

## 三、方案与两席审查

- 方案 v1（15 章，D-M7-01…16）：A 线 i18n（清零口径 + `native-dialogs.json` + 错误枚举化 + GLM 5.4 三批复核）、B 线打包与 CI、C 线 Linux 三项、D 线顺带，三执行者并行、接口冻结后派发。送两席审查。
- 席 A（千问，技术 / 可行性 / 测试，有条件通过）：**A-P0-1** electron-builder 26 不支持自定义 `.desktop.ejs` 模板（`.desktop` 由 `LinuxTargetHelper.computeDesktopEntry` 结构化生成）→ 改 `build.linux.mimeTypes` + `linux.syncDesktopName: true`；**P1 ×8**：lock 仍含 47 个 npmmirror 条目（事实纠错）、主进程对话框盘点范围错、分组中文文案经 IPC 直上设置页（应返 id）、`file-association/` 目录不存在（先抽取 `win32.ts`）、macOS 失败阻塞 Win/Linux（拆独立 job）、无 tag 会自动建 tag（无 tag 不发布）、artifact 路径通配疑不匹配（首次 CI `ls -R` 核对）、接口冻结不足（扩全）。
- 席 B（GLM 5.3 flash，安全 / 隐私 / 体验，有条件通过）：**B-P0-1** AppImage 下 `process.execPath` 指向运行时挂载点，`.desktop` 的 `Exec` 必然失效 → 取 `process.env.APPIMAGE ?? execPath` + 关联闭环验收；**P1 ×4**：build job 未限权（`contents: read`）、SHA256SUMS 三平台同名互相覆盖（publish 统一生成）、`mimeapps.list` 值为分号优先级列表（只移除本应用项、保留用户顺序）、MIME 映射不能用 IANA（shared-mime-info + 启用前确认）。
- v1.1（整体重写）：2 P0 + 12 P1 全部落实，P2 择要采纳（快捷键提示含按键与引导、Linux 开机自启禁用态 + 说明、alert / confirm 一律页内、README 四条口径等），其余登记；lead 自核放行。

## 四、IPC 契约冻结（lead，`8d0d237`，仅 `src/types.d.ts`）

- `getFileAssociationGroups` 返回 `{ id, name, description, exts, enabled, linuxUnsupportedExts? }`；新增 `clearFileAssociations()` 与 `getRuntimeStatus()`（`platform` / `shortcutRegistrationFailed` / `shortcutAccelerator` / `supportsLoginItem` / `fileAssociationSupported`）。
- 首版把 `name` / `description` 改可选被 tsc 拦下（设置页 state 要求必填）→ 定案：**主进程英文兜底、渲染层按 id 优先本地化**。`tsc --noEmit` / check:arch / 2293 tests 全过后快进合入。

## 五、三路实施

### 5.1 B 打包线（4 提交，基于 `8d0d237`）

- `release.yml`：build-linux / build-win / build-mac 三独立 job（各 `contents: read`、Node 24），门禁链 build → test → locales → arch → size:gate → electron-builder，上传前清理 `*-unpacked` 与 builder 调试文件；publish（ubuntu，`contents: write`，`needs: [build-linux, build-win]`，`if: inputs.tag != ''`）download 后 `ls -R` 留痕 → Node 脚本统一生成一份 SHA256SUMS → action-gh-release 固定 commit `3bb12739`（= v2.6.2）、`tag_name: inputs.tag`、draft；publish-mac 独立追加同一 release 并出 `SHA256SUMS-mac`；push tag 事件因 inputs 为空只构建不发布。
- `v2.0.0`；顶层 `desktopName: "OncePad.desktop"` + `linux.syncDesktopName: true` + `linux.mimeTypes` 5 项 + 各 target `artifactName`。
- lock 重解析：npmmirror 47 → 0——保留原依赖树、仅重写 47 条 `resolved` host 为 npmjs，47 条 integrity 与官方 manifest 逐条核对一致，diff 恰 49 处。
- README / README_CN：徽章 2.0.0、新产物名、SmartScreen 指引、修正「注册 40+ 种文件类型」、Linux chmod / Wayland / 部分类型不支持、macOS 未签名。
- 验证：YAML `safe_load` + 结构断言双通过；容器门禁 exit 0。偏差：build job 上传前清理暂存目录；mac 校验和独立 `SHA256SUMS-mac`；本机 npm 12 对 `npm test -- --testTimeout` 报 EUNKNOWNCONFIG（CI 用 Node 24 捆绑 npm 不受影响）。

### 5.2 P 主进程线（6 提交，基于 `8d0d237`）

- 关联模块：抽取 `file-association/win32.ts`（行为不变 + 单测）+ 共享分组定义 + IPC 分派器 `ipc-file-association.ts` + 快捷键守卫 `shortcut-guard.ts`（查 `register` 返回值，返回 false 也触发回退 / 失败态）；新增 `linux.ts`：`mimeapps.list` + `.desktop`——`Exec` 取 `APPIMAGE ?? execPath` 按规范转义加引号，启用置首保留用户顺序、停用只移除本应用项，原子写 + `.bak`，开发模式跳过，清除先 mimeapps 后 `.desktop`。
- 分组 → MIME 映射（freedesktop shared-mime-info）：webCode（html / htm / xml / svg / css）、sourceCode（js / ts / py / rb / php / java / c / cpp / h / hpp / cs / go / rs / swift / scala）、configExt（toml）、data（csv / tsv / sql）、script（sh）；Linux 不支持后缀 18 个（sass / less / vue / svelte / jsx / tsx / kt / clj / ex / exs / ini / conf / cfg / properties / bash / zsh / fish / ps1）经 `linuxUnsupportedExts` 下发。
- 原生文案：`electron/native-dialogs.json` 11 语 19 键 = 209 值 + `native-i18n.ts` 回落链（config.language → en → 键名 + warn）+ `check-locales` 扩展；`electron/main.ts` 中文基线 **0**；错误 detail 枚举化（暂定义本地 `M7ResultCode`：`E_WINDOW_NOT_FOUND` / `E_INTERNAL_ERROR`）；开机自启守卫（非 win32 / darwin no-op，返回枚举码）；print 拦截计数实例级（A-P2-5）；基线收缩为 sequence 24 / format 1。
- 测试 145 文件 / 2339（+4 文件 +46），先红后绿三处；P 单独在 main 上时 `npm test` / `check:arch` 红 **属预期**（渲染层 17 行中文待 R 线清零），合流后转绿。
- 偏差：ProgID 显示名改英文「`${name} File`」；托盘菜单为创建时文案快照（语言切换需重启刷新）；win32 清除范围 = 动态分组（静态 8 后缀归安装器）。

### 5.3 R 渲染层线（5 提交，基于 `8d0d237`）

- `InlineNotice` 三态组件（status / error / confirm）+ `runtime-status` 容错 helper；App.tsx 7 处原生 `confirm` → 单源页内确认条、4 处快捷键冲突 `alert` → 页内提示、保存 / 另存为 / 文件关联失败 → toast 或 IPC 结果（中文 5 → 0）。
- 设置页：分组按 id 本地化、Linux 说明、`linuxUnsupportedExts` 标注、启用前页内确认、清除按钮两步确认 + 错误码文案、Linux 开机自启禁用态、快捷键失败置顶提示含按键与「去设置页修改」引导（中文 6 → 0）。
- katex / mermaid `DEFAULT_LABELS` 兜底文案英文化；11 语新增 34 键 / 份（纯新增 594 行 0 删除），含 `common.confirm/cancel`、`settings.debug*`、`settings.fileAssoc.*`、`settings.shortcut.*`、`settings.loginItem.linuxUnsupported`、`settings.errors.*`（含 `E_WINDOW_NOT_FOUND` / `E_INTERNAL_ERROR` / 兜底 `UNKNOWN`）；中途检出整文件重写的 2 处格式副作用后回退为文本级插入。

## 六、合流与门禁

- 合流：P worktree `git rebase main`（6 提交无冲突，HEAD `961ef80`）→ ff 合入（arch 暂红 = 渲染层 17 行）→ R worktree 变基（5 提交无冲突，HEAD `55519e6`）→ 变基后全量：`npm test` **2362 全过**、`check:locales` **11×520**、`check:arch` **通过**、tsc 通过 → ff 合入 `main=55519e6`。
- lead 提升错误码（`ac67666`）：`core/model/result-codes.ts` 增 `WINDOW_NOT_FOUND` / `INTERNAL_ERROR`，删除本地 `M7ResultCode`、4 处引用改 `ResultCode.*`；渲染层 tsc / 主进程口径 tsc / check:arch / 11×520 / 2362 tests 全过。
- 合并后容器完整门禁（`ac67666`，`verify-docker -Install`）：**ALL_GATES_OK**——`npm ci`（镜像条目 0）✓、build ✓、148 文件 / 2362 tests、11×520、check:arch ✓（基线仅 sequence 24 / format 1）、**首屏 gzip 371.06 KB ≤ 450 KB**（余量 78.94 KB，较 M6 的 368.89 增 2.17 KB：`InlineNotice` 与页内确认进首屏）、`KATEX_DATA_URI_COUNT=20`。

## 七、译文复核与修订（三批全量）

- lead 生成三批全量对照表（每批 520 键 × en / zh-CN 基准 + 3 语），GLM 5.4 ×3 批只读复核，分语计数（错误 / 别扭 / 建议）：

| 批 | 语言 | 计数（错误 / 别扭 / 建议） |
|---|---|---|
| 1 | zh-TW 27/11/6 · ja 30/19/16 · ko 29/8/14 | **错误 86 / 别扭 38 / 建议 36** |
| 2 | de 40/7/10 · fr 41/2/7 · es 39/6/16 | **错误 120 / 别扭 15 / 建议 33** |
| 3 | it 33/34/33 · ru 33/31/23 · pt-BR 30/36/28 | **错误 96 / 别扭 101 / 建议 84**（其中 26 条误导性「别扭」升格，合计必修 122） |

- **历史债务**：27 个键在 9 语里从未翻译——22 键是简体原文（源码 `t(key, '简体')` 的 fallback 被当成译文；`file.externalChange.*` ×7、`recentFiles.*` ×9、`navbarRecentFiles`、`recentFilesShortcut` / `Hint`、`titlebar.fileRecent` / `recentFiles` / `recentFilesWithShortcut`），5 键是英文原文（`editor.pathCopied`、`settings.navbarCopyPath`、`titlebar.copyPath` / `copyPathNoFile`、`fileCopyPath`）；门禁查不出（键在、非空、占位符一致）。三批合计错误 **302**，未译块约占 78%。另有 `about.description` 三语同漏后半句；称呼偏离各自 majority（de du/Sie、fr tu/vous、es usted/tú、it 混 Lei、pt-BR 混不定式、ru 四种形式混用）；ru 复数语法错与 ассоциация / сопоставление 撞词；zh-TW 大陆用语（跳轉 / 新建 / 快捷鍵）。
- lead 裁决：zh-TW 统一「快速鍵」、de 统一 Sie、fr vous、es tú、it tu、pt-BR você；ru **不上复数规则**（复数后缀键会致 11 份键集合不一致、破坏门禁）改中性结构，「文件关联」统一 **ассоциация файлов**。
- 修订：GLM 5.3 Flash ×3 并行，每席只改自己批次 3 份语言文件（文件集零重叠）；错误级清零、别扭级采纳、建议级择要；27 未译键补齐、`about.description` 补后半句——`96f21ad`（batch 2，163 行）、`aed14c1`（batch 1，186 行）、`9caa355`（batch 3，286 行），合计 635 行，纯改值。

## 八、登记项（未解决不写成已解决）

- GNOME 实机（portal 快捷键 / Wayland / mimeapps 行为）UNVERIFIED。
- ts / scss / toml / sql 的 MIME 类型依赖较新 shared-mime-info（≥ 2.1 / 2.3），老发行版未验。
- Windows 安装版全流程靠用户人工安装验证；lead 便携版冒烟限 7za 解包版，SFX 自解压路径未测。
- NSIS 升级 1.3.x → 2.0.0 的 userData / 配置兼容未自动化验证。
- 首次 CI 的 artifact 目录结构需按 publish 内 `ls -R` 核对并调整 `files` 通配。
- 托盘菜单为创建时文案快照，语言切换需重启刷新（右键菜单实时）。
- AppImage 免安装，无卸载钩子。
- XDG autostart 登记为后续项（Linux 开机自启现为禁用态 + 说明）。
- `format.ts` 日期格式仅 zh-CN / en，其余 9 语落 en 格式（领域字面量例外，已知限制）。

## 九、待办与状态

- 编排（D-M7-15）：两席终审（GLM 5.3 Flash）→ 用户授权推送 → `gh workflow run release.yml`（无 tag，只留 artifacts）→ Linux AppImage 容器冒烟（D-M7-14，含 `xdg-mime` 关联闭环）+ Windows 便携版解包冒烟（D-M7-13）→ 用户人工安装清单 → 用户打 tag `v2.0.0` → 带 tag dispatch（publish 建 draft）→ 用户发布。
- 状态：本地 `main=9caa355`（领先 fork/main 20 提交），**未推送**；推送须用户明确授权（仅 `fork`）。

## 十、终审与收口（2026-12-22）

### 10.1 两席终审（均 GLM 5.3 Flash high）

- 席 A `m7-final-a`（技术）：**通过，无 P0 / P1**。核实：lock 仅 47 条 resolved + 2 version 且 integrity 未变；`desktopName` / `syncDesktopName` / `mimeTypes` 为 builder 26 合法字段；pinned SHA 经 GitHub API 确认；`win32.ts` 与原逻辑逐行等价；`main.ts` 错误码全枚举化。P2 ×3：A-P2-1 publish 与 publish-mac 竞态可双 draft；A-P2-2 运行期 `.desktop` 缺 `Icon` / `StartupWMClass` / `Categories`；A-P2-3 `applyLoginItem` 实现为 no-op 与 D-M7-11 文本「返回枚举码」漂移——功能等价，以实现口径为准。P3 ×4 见 §10.4 登记。
- 席 B `m7-final-b`（安全 / 隐私 / 体验）：**有条件通过，无 P0**。**B-P1-1** mimeapps 新键 push 到文件尾、落入最后一个段而非 `[Default Applications]`（Default 段在前 + `[Added Associations]` 在后的常见布局下默认关联静默失效）；**B-P1-2** 保存失败提示由阻断 alert 降级为 3 秒 toast。P2 ×6：页内确认焦点不回触发点 / `aria-labelledby` 与 `describedby` 同 id；win32 注销子串匹配、Linux tmp 可预测且无 `wx`、读改写无锁；运行态获取失败回填全 false 致能力自相矛盾、保存快捷键后不重拉；启用确认文案未点名分组；注册表文件类型描述中文；ru 修订数格错误、zh-TW 一处宾语悬空。修正发布说明升级口径（1.3.x 用户已启用的动态分组关联在覆盖安装后保留）并补三条已知限制（托盘菜单语言快照、注册表描述、`.bak` 不自动删除）。
- 两席共同无问题：Linux 写入安全、CI 供应链与权限、隐私、README / 发布说明一致性。

### 10.2 终审修复（`fix/m7-final-r1-20261222`，10 提交，全部先红后绿；提交链 `git log --oneline 82707f4..88654ba` 照录）

| 项 | 提交 | 主题（照录） | 内容 |
|---|---|---|---|
| P1-1 | `88c6797` | fix(association): insert missing mimeapps keys inside [Default Applications] | mimeapps 按段插入：记录 Default 段结束索引，补两布局用例 |
| P1-2 | `ed3a358` | fix(app): keep save-failure notices until manually dismissed | `reportSaveFailure` 单源 → 常驻可关闭 `InlineNotice(kind=error)` |
| P2-a | `64aac4a` | ci(release): sequence publish-mac after publish to avoid two drafts | publish-mac `needs: [build-mac, publish]` + `if: always() && inputs.tag != '' && !cancelled()` |
| P2-b | `f244455` | fix(association): complete the runtime .desktop entry with icon install | `.desktop` 补三键 + 图标复制到 `~/.local/share/icons/hicolor/32x32/apps/oncepad.png`（源缺失跳过） |
| P2-c | `288dc74` | fix(app): a11y finish for the inline confirm/close notices | 焦点还原 / 去重复 describedby / document 级 Escape |
| P2-d | `235ab92` | fix(association): harden registry unregister and atomic writes | win32 精确等值、随机 tmp + `wx` + 重试、`updateMimeApps` Promise 队列 |
| P2-e | `8db3d24` | fix(settings): retry runtime status and surface an explicit unknown state | 运行态重试一次 → 显式未知态 + 面板提示（新键 `settings.runtimeStatus.unavailable`）、快捷键保存后重拉 |
| P2-f | `5745835` | fix(settings): name the group in the enable-confirmation copy | 11 语 `enableConfirmBody` 加 `{{name}}` |
| P2-g | `2aa70b3` | chore(package): use English file association descriptions | 三处 `fileAssociations[].description` 英文化 |
| P2-h | `88654ba` | fix(locales): neutral ru notice wording and complete zh-TW minimap copy | ru 6 键中性冒号结构、zh-TW `showMinimapDesc` 补全 |

- 测试 2362 → **2384**（+22）；键数 520 → **521**。

### 10.3 合入与最终门禁

- lead 用独立配置（覆盖 `electron/**` + `file-association/*` + `print.ts`）复跑主进程口径 tsc 通过 → `merge --ff-only` → **本地 `main=88654ba`**（`88654ba8fb0c1396490e63e8dba3034fb8205073`，领先 fork/main 31 提交，**未推送**）。
- 容器门禁 **ALL_GATES_OK**：148 文件 / 2384 tests、11×521、check:arch 通过、首屏 gzip **371.40 KB**、KaTeX 字体 20。

### 10.4 登记项（未解决不写成已解决）

- 席 A P3 ×4：右键删除「默认工作区」确认文案显示英文存储名；快捷键回退成功日志记 fallback 键；渲染层 `t()` / `defaultValue` 中文兜底未全英文化——缺键风险已被键集合门禁封死；`linux.ts` 重复 MIME 键只处理首个。
- 环境与验证：GNOME / Wayland 实机 UNVERIFIED；旧发行版 shared-mime-info < 2.1；Windows 安装版全流程靠用户人工；便携版 SFX 自解压路径未测；NSIS 升级 1.3.x → 2.0.0 配置兼容未自动化验证；首次 CI 的 artifact 目录布局需按 `ls -R` 核对；macOS 只产不验。
- 其他：`format.ts` 日期格式 9 语落 en 格式；托盘菜单语言快照；XDG autostart 登记后续；A-P2-3 文本漂移以实现为准。

### 10.5 待办（D-M7-15 编排）

- 用户授权推送 → `workflow_dispatch`（无 tag）→ 下载 artifacts → Linux AppImage 容器冒烟（含 `xdg-mime` 关联闭环）+ Windows 便携版 7za 解包冒烟 → 校验和 → 用户人工安装清单 → 用户打 tag `v2.0.0` → 带 tag dispatch → draft release → 用户发布。
- 状态：本地 `main=88654ba` 未推送。
