// ============================================================================
// components/SyntaxPacksPanel.tsx —— M5 L0 语法包管理面板（方案 v2.1 §7.1）
//
// 受控单源面板：runtime（packages + storeError）由父层传入（App 调 syntax.state()
// 拉取），面板**不**自持第二份 packages、**不**直接调用 syntax.state()；写操作直接
// 经 window.electronAPI.syntax.*（upsert/update/remove/reset/importDialog/
// exportDialog/report），任何写成功后调用 props.onRefresh() 让父层重新拉取。
//
// 经 SettingsPanel 的 React.lazy 懒加载（仅选中「语法包」子页签才加载本面板、
// 校验器、safe-regex、syntax.css；方案 §7 首屏预算）。
//
// 校验：lib/syntax-validate 的 validateSyntaxPackText（渲染层懒 chunk，safe-regex
// 经 dynamic import；执行时机仅编辑器「校验」/保存前，B-P1-4）。
//
// 错误文案：35 个 E_SYNTAX_* + E_SYNTAX_VALIDATION 信封 → settings.syntax.errXxx
// 显式映射（SYNTAX_ERROR_KEY，不做字符串拼接，方案 §7.2）。
//
// A11y：确认框 role="alertdialog" + aria-labelledby/describedby + 焦点管理；
// 列表 ul/li；开关 label 关联；错误区 role="alert"；状态不只靠颜色（文字+符号）。
//
// 无硬编码色值：复用现有 CSS 类（settings-item / switch / btn-secondary 等）+
// 内联布局 style + var(--…) 变量（check:arch ②c 色值门禁）。
// ============================================================================

import { useState, useRef, useEffect, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  SyntaxEntry,
  SyntaxPackageSource,
  SyntaxSettingValues,
  SettingDecl,
} from '../core/syntax/types'
import type { SyntaxIssue } from '../core/syntax/errors'
import type { SyntaxPort } from '../core/syntax/port'
import { describeActionTargets } from '../core/syntax/rules-order'
import { validateSyntaxPackText } from '../lib/syntax-validate'

// ---------------------------------------------------------------------------
// 错误码 → i18n key 显式映射（方案 §7.2：CODE→key，不做字符串拼接）
// 35 个 E_SYNTAX_*（core/syntax/errors.ts SyntaxErrorCode）+ E_SYNTAX_VALIDATION 信封
// ---------------------------------------------------------------------------
const SYNTAX_ERROR_KEY: Record<string, string> = {
  E_SYNTAX_JSON_PARSE: 'settings.syntax.errJsonParse',
  E_SYNTAX_TOO_LARGE: 'settings.syntax.errTooLarge',
  E_SYNTAX_TOO_DEEP: 'settings.syntax.errTooDeep',
  E_SYNTAX_FORBIDDEN_KEY: 'settings.syntax.errForbiddenKey',
  E_SYNTAX_SCHEMA_VERSION: 'settings.syntax.errSchemaVersion',
  E_SYNTAX_EMPTY_PACK: 'settings.syntax.errEmptyPack',
  E_SYNTAX_MISSING_FIELD: 'settings.syntax.errMissingField',
  E_SYNTAX_UNKNOWN_FIELD: 'settings.syntax.errUnknownField',
  E_SYNTAX_TYPE: 'settings.syntax.errType',
  E_SYNTAX_RANGE: 'settings.syntax.errRange',
  E_SYNTAX_ENUM: 'settings.syntax.errEnum',
  E_SYNTAX_INVALID_ID: 'settings.syntax.errInvalidId',
  E_SYNTAX_INVALID_VERSION: 'settings.syntax.errInvalidVersion',
  E_SYNTAX_INVALID_TONE: 'settings.syntax.errInvalidTone',
  E_SYNTAX_NON_EMPTY_DEFAULT: 'settings.syntax.errNonEmptyDefault',
  E_SYNTAX_DUPLICATE: 'settings.syntax.errDuplicate',
  E_SYNTAX_UNSUPPORTED_RULE: 'settings.syntax.errUnsupportedRule',
  E_SYNTAX_SETTING_REF: 'settings.syntax.errSettingRef',
  E_SYNTAX_TEMPLATE_SYNTAX: 'settings.syntax.errTemplateSyntax',
  E_SYNTAX_TEMPLATE_SCHEME: 'settings.syntax.errTemplateScheme',
  E_SYNTAX_REGEX_SYNTAX: 'settings.syntax.errRegexSyntax',
  E_SYNTAX_REGEX_FLAGS: 'settings.syntax.errRegexFlags',
  E_SYNTAX_REGEX_UNSAFE: 'settings.syntax.errRegexUnsafe',
  E_SYNTAX_INLINE_TERMINATOR: 'settings.syntax.errInlineTerminator',
  E_SYNTAX_CONFLICT_ID: 'settings.syntax.errConflictId',
  E_SYNTAX_CONFLICT_NAME: 'settings.syntax.errConflictName',
  E_SYNTAX_ENABLE_LIMIT: 'settings.syntax.errEnableLimit',
  E_SYNTAX_SETTING_VALUE: 'settings.syntax.errSettingValue',
  E_SYNTAX_NOT_FOUND: 'settings.syntax.errNotFound',
  E_SYNTAX_STORE_CORRUPT: 'settings.syntax.errStoreCorrupt',
  E_SYNTAX_STORE_TOO_LARGE: 'settings.syntax.errStoreTooLarge',
  E_SYNTAX_STORE_VERSION: 'settings.syntax.errStoreVersion',
  E_SYNTAX_STORE_WRITE: 'settings.syntax.errStoreWrite',
  E_SYNTAX_IO: 'settings.syntax.errIo',
  E_SYNTAX_FORBIDDEN_SENDER: 'settings.syntax.errForbiddenSender',
  E_SYNTAX_VALIDATION: 'settings.syntax.errValidation',
}

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** 受控运行态（父层调 syntax.state() 拉取后传入；面板不复制） */
export interface SyntaxPacksRuntime {
  packages: SyntaxEntry[]
  storeError?: string
}

/** 重新检测状态（ruleKey → 尝试次数 + 上次时间），用于冷却/上限禁用态 */
export interface SyntaxRecheckInfo {
  attempts: number
  lastAttemptAt: number
}

export interface SyntaxPacksPanelProps {
  runtime: SyntaxPacksRuntime
  /** 本会话熔断状态（ruleKey → reason）；父层从 analyzer/preview 收集 */
  fused?: Record<string, string>
  /** 重新检测状态（冷却/上限禁用态用） */
  recheckInfo?: Record<string, SyntaxRecheckInfo>
  /** 写成功后回调：父层重新拉取 state() 并刷新 runtime */
  onRefresh?: () => void | Promise<void>
  /** 「重新检测」回调（ruleKey）；父层触发 analyzer 重检 */
  onRecheck?: (ruleKey: string) => void
  /** 时钟注入（测试用）；默认 Date.now */
  now?: () => number
  /** 重新检测冷却（ms）；默认 30000（与主进程 RETRY_COOLDOWN_MS 同口径） */
  cooldownMs?: number
  /** 每会话重新检测上限；默认 3（与 RETRY_MAX_ATTEMPTS_PER_RULE 同口径） */
  maxRecheck?: number
}

/** 包状态徽标 */
type PackStatus = 'enabled' | 'disabled' | 'fused' | 'unavailable' | 'invalid'

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

function getSyntaxPort (): SyntaxPort | undefined {
  const w = window as unknown as { electronAPI?: { syntax?: SyntaxPort } }
  return w.electronAPI?.syntax
}

/** 错误码 → 本地化文案（显式映射；未知码回退为码本身，不拼句子） */
function errText (t: (key: string) => string, code: string): string {
  const key = SYNTAX_ERROR_KEY[code]
  return key ? t(key) : code
}

/** 规则摘要计数 */
function ruleCounts (source: SyntaxPackageSource): { blocks: number; inline: number; settings: number } {
  return {
    blocks: (source.blocks ?? []).length,
    inline: (source.inline ?? []).length,
    settings: source.settings ? Object.keys(source.settings).length : 0,
  }
}

/** 包状态徽标：invalid > fused > enabled/disabled */
function packStatus (entry: SyntaxEntry, fused: Record<string, string>): PackStatus {
  if (entry.invalid) return 'invalid'
  if (entry.enabled) {
    // 任一启用规则被熔断 → fused 徽标
    const inline = entry.source.inline ?? []
    for (const r of inline) {
      // ruleKey 形如 pkgId/ruleId/patternHash；fused 键匹配任意以 pkgId/ruleId/ 开头
      for (const key of Object.keys(fused)) {
        if (key.startsWith(`${entry.source.id}/${r.id}/`)) return 'fused'
      }
    }
    return 'enabled'
  }
  return 'disabled'
}

const STATUS_LABEL_KEY: Record<PackStatus, string> = {
  enabled: 'settings.syntax.statusEnabled',
  disabled: 'settings.syntax.statusDisabled',
  fused: 'settings.syntax.statusFused',
  unavailable: 'settings.syntax.statusUnavailable',
  invalid: 'settings.syntax.statusInvalid',
}

/** 示例包（「填入示例」仅填入编辑器，不保存不启用；name/description/title 走 i18n） */
function buildExampleSource (t: (key: string) => string): SyntaxPackageSource {
  return {
    schemaVersion: 1,
    id: 'example.callouts',
    name: t('settings.syntax.exampleName'),
    version: '1.0.0',
    description: t('settings.syntax.exampleDescription'),
    settings: {
      issueBase: { type: 'string', default: '', maxLength: 256 },
    },
    blocks: [
      { kind: 'container', name: 'note', title: t('settings.syntax.exampleBlockTitle'), tone: 'info' },
    ],
    inline: [
      {
        id: 'issue',
        pattern: '#(\\d+)',
        flags: 'u',
        action: { type: 'openUrl', url: '{settings.issueBase}$1' },
      },
    ],
  }
}

/**
 * N-6：比较新旧参数值下各 openUrl 规则的生效 origin，返回首个变化（key + 新 origin）。
 * 仅 origin 变化（null↔origin、originA→originB）返回；仅路径/查询变化或 fixed/unknown 返回 null。
 */
function findOriginChange (
  source: SyntaxPackageSource,
  oldValues: SyntaxSettingValues,
  newValues: SyntaxSettingValues,
): { key: string; origin: string | null } | null {
  const oldTargets = describeActionTargets(source, oldValues)
  const newTargets = describeActionTargets(source, newValues)
  for (let i = 0; i < newTargets.length; i++) {
    const o = oldTargets[i]
    const n = newTargets[i]
    if (!o || !n) continue
    if (o.kind === 'unknown' || n.kind === 'unknown') continue
    const oldOrigin = o.kind === 'fixed' ? (o.origin ?? null) : (o.settingValueOrigin ?? null)
    const newOrigin = n.kind === 'fixed' ? (n.origin ?? null) : (n.settingValueOrigin ?? null)
    if (oldOrigin !== newOrigin) {
      return { key: n.kind === 'from-setting' ? (n.settingKey ?? '') : '', origin: newOrigin }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 内联布局 style（仅布局/间距，颜色一律 var(--…)；check:arch ②c 色值门禁）
// ---------------------------------------------------------------------------
const S = {
  toolbar: { display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center', marginBottom: 12 },
  section: { marginTop: 12 },
  banner: {
    border: '1px solid var(--danger)',
    borderRadius: 4,
    padding: '8px 12px',
    marginBottom: 12,
    color: 'var(--text-primary)',
  },
  dialogBackdrop: {
    position: 'fixed' as const,
    inset: 0,
    background: 'var(--shadow-3)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
  dialog: {
    background: 'var(--bg-primary)',
    border: '1px solid var(--border)',
    borderRadius: 6,
    padding: 16,
    maxWidth: 480,
    width: '90%',
    color: 'var(--text-primary)',
  },
  dialogActions: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 },
  badge: {
    display: 'inline-block',
    fontSize: 11,
    padding: '1px 6px',
    borderRadius: 3,
    border: '1px solid var(--border)',
    color: 'var(--text-secondary)',
    marginLeft: 8,
  },
  errorList: { margin: '8px 0 0', paddingLeft: 18, color: 'var(--danger)' },
  textarea: {
    width: '100%',
    minHeight: 160,
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: 12,
    resize: 'vertical' as const,
  },
  muted: { color: 'var(--text-muted)', fontSize: 12 },
  notice: {
    border: '1px solid var(--border)',
    borderRadius: 4,
    padding: '6px 10px',
    marginTop: 8,
    fontSize: 12,
    color: 'var(--text-secondary)',
  },
  paramRow: { display: 'flex', flexDirection: 'column' as const, gap: 4, marginTop: 8 },
  itemActions: { display: 'flex', gap: 6, flexWrap: 'wrap' as const },
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

export function SyntaxPacksPanel (props: SyntaxPacksPanelProps) {
  const { t } = useTranslation()
  const { runtime, fused = {}, recheckInfo = {}, onRefresh, onRecheck } = props
  const now = props.now ?? (() => Date.now())
  const cooldownMs = props.cooldownMs ?? 30000
  const maxRecheck = props.maxRecheck ?? 3

  const packages = runtime.packages
  const storeError = runtime.storeError

  // --- 编辑器状态 ---
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorText, setEditorText] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [issues, setIssues] = useState<SyntaxIssue[] | null>(null)
  // 席 B P1-3：非阻断警告（行内规则终止符起始等）；校验 ok 时随编辑器展示，不阻断保存
  const [warnings, setWarnings] = useState<SyntaxIssue[] | null>(null)
  const [validText, setValidText] = useState<string | null>(null) // 校验通过的规范化 JSON
  const [busy, setBusy] = useState(false)
  const [overwritePending, setOverwritePending] = useState(false)

  // --- 确认框状态 ---
  const [enableTarget, setEnableTarget] = useState<SyntaxEntry | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SyntaxEntry | null>(null)
  const [resetOpen, setResetOpen] = useState(false)

  // --- 参数编辑状态 ---
  const [paramTargetId, setParamTargetId] = useState<string | null>(null)
  const [paramDraft, setParamDraft] = useState<SyntaxSettingValues>({})
  const [originNotice, setOriginNotice] = useState<{ key: string; origin: string | null } | null>(null)

  // --- 操作反馈 ---
  const [actionMsg, setActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  // 确认框打开时焦点移入，关闭后返回触发控件（简化：焦点移入对话框首按钮）
  useEffect(() => {
    const anyDialog = enableTarget || deleteTarget || resetOpen
    if (anyDialog && dialogRef.current) {
      const btn = dialogRef.current.querySelector<HTMLButtonElement>('button')
      btn?.focus()
    }
  }, [enableTarget, deleteTarget, resetOpen])

  const refresh = useCallback(async () => {
    if (onRefresh) await onRefresh()
  }, [onRefresh])

  const showMsg = (type: 'success' | 'error', text: string) => setActionMsg({ type, text })

  // P2-3a：冷却倒计时标签走动——面板内存在冷却中的规则时每秒触发一次重渲，
  // 让 recheckState() 的剩余秒数随时间递减；全部冷却结束（或组件卸载）时清除定时器。
  const [, setCooldownTick] = useState(0)
  const nowRef = useRef(now)
  nowRef.current = now
  const hasCoolingRule = Object.values(recheckInfo).some((info) => {
    if (info.attempts >= maxRecheck) return false
    return nowRef.current() - info.lastAttemptAt < cooldownMs
  })
  useEffect(() => {
    if (!hasCoolingRule) return
    const id = window.setInterval(() => setCooldownTick((v) => v + 1), 1000)
    return () => window.clearInterval(id)
  }, [hasCoolingRule])

  // -------------------------------------------------------------------------
  // 编辑器：打开 / 填入示例 / 校验 / 保存 / 取消
  // -------------------------------------------------------------------------
  const openNewEditor = () => {
    setEditingId(null)
    setEditorText('')
    setIssues(null)
    setWarnings(null)
    setValidText(null)
    setOverwritePending(false)
    setEditorOpen(true)
    // 焦点移入 textarea
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  const openEditEditor = (entry: SyntaxEntry) => {
    setEditingId(entry.source.id)
    setEditorText(JSON.stringify(entry.source, null, 2))
    setIssues(null)
    setWarnings(null)
    setValidText(null)
    setOverwritePending(false)
    setEditorOpen(true)
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  const fillExample = () => {
    setEditingId(null)
    setEditorText(JSON.stringify(buildExampleSource(t), null, 2))
    setIssues(null)
    setWarnings(null)
    setValidText(null)
    setOverwritePending(false)
    setEditorOpen(true)
    setTimeout(() => textareaRef.current?.focus(), 0)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setEditingId(null)
    setIssues(null)
    setWarnings(null)
    setValidText(null)
    setOverwritePending(false)
  }

  /** 校验编辑器文本（懒 chunk 校验器）；通过存 validText，失败存 issues */
  const validateEditor = async (): Promise<boolean> => {
    setBusy(true)
    try {
      const result = await validateSyntaxPackText(editorText)
      if (result.ok && result.source) {
        setIssues(null)
        // 席 B P1-3：非阻断警告（如行内规则终止符起始）随编辑器展示（不阻断保存）
        setWarnings(result.warnings && result.warnings.length > 0 ? result.warnings : null)
        setValidText(JSON.stringify(result.source, null, 2))
        return true
      }
      setIssues(result.issues)
      setWarnings(null)
      setValidText(null)
      return false
    } catch {
      setIssues([{ code: 'E_SYNTAX_IO' }])
      setWarnings(null)
      setValidText(null)
      return false
    } finally {
      setBusy(false)
    }
  }

  /** 保存：先校验；同 id 已存在则需覆盖确认（overwritePending） */
  const saveEditor = async () => {
    const ok = await validateEditor()
    if (!ok) return
    // 同 id 覆盖确认
    if (editingId === null || packages.some((e) => e.source.id === editingId)) {
      // 新建（editingId null）不会冲突；编辑已有 id 直接替换（replace:true）
      if (editingId !== null && packages.some((e) => e.source.id === editingId)) {
        // 编辑已有：主进程 upsert(replace) 保留 enabled/values；无需二次确认（用户已在编辑）
      }
    }
    await doUpsert(true)
  }

  /** 粘贴导入：解析文本 → 校验 → 若同 id 存在提示覆盖；否则填入编辑器待保存 */
  const doUpsert = async (replace: boolean) => {
    const api = getSyntaxPort()
    if (!api) { showMsg('error', errText(t, 'E_SYNTAX_IO')); return }
    setBusy(true)
    try {
      let parsed: unknown
      try {
        parsed = JSON.parse(editorText)
      } catch {
        setIssues([{ code: 'E_SYNTAX_JSON_PARSE' }])
        return
      }
      const result = await api.upsert(parsed, replace)
      if (result.ok) {
        showMsg('success', t('settings.syntax.save'))
        closeEditor()
        await refresh()
      } else if ('issues' in result) {
        // SyntaxUpsertValidationErr（含 issues 列表）
        setIssues(result.issues)
      } else if (result.code === 'E_SYNTAX_CONFLICT_ID') {
        setOverwritePending(true)
      } else {
        // P2-4：replace 被主进程启用校验拒绝（容器名冲突 / 启用上限）——通用码文案之外
        // 追加可操作提示（先停用本包或冲突包后重试）；其它码只显示通用文案
        const base = errText(t, result.code)
        const replaceBlocked =
          replace && (result.code === 'E_SYNTAX_CONFLICT_NAME' || result.code === 'E_SYNTAX_ENABLE_LIMIT')
        showMsg('error', replaceBlocked ? `${base} ${t('settings.syntax.replaceBlockedHint')}` : base)
      }
    } finally {
      setBusy(false)
    }
  }

  /** 覆盖确认：带 replace:true 重发 */
  const confirmOverwrite = async () => {
    setOverwritePending(false)
    await doUpsert(true)
  }

  // -------------------------------------------------------------------------
  // 导入 / 导出
  // -------------------------------------------------------------------------
  const importFile = async () => {
    const api = getSyntaxPort()
    if (!api) return
    setBusy(true)
    try {
      const result = await api.importDialog()
      if (result.ok && !result.canceled) {
        // 文本放入编辑器待校验（不自动保存，方案 §5.2）
        setEditingId(null)
        setEditorText(result.text)
        setIssues(null)
        setWarnings(null)
        setValidText(null)
        setOverwritePending(false)
        setEditorOpen(true)
        setTimeout(() => textareaRef.current?.focus(), 0)
      }
    } finally {
      setBusy(false)
    }
  }

  const exportPack = async (entry: SyntaxEntry) => {
    const api = getSyntaxPort()
    if (!api) return
    setBusy(true)
    try {
      const result = await api.exportDialog(entry.source.id)
      if (result.ok && !result.canceled) {
        showMsg('success', t('settings.syntax.exportSuccess', { name: result.fileName }))
      }
      // 取消：无提示（方案 §7.1）
    } finally {
      setBusy(false)
    }
  }

  // -------------------------------------------------------------------------
  // 启用 / 停用 / 删除 / 重置
  // -------------------------------------------------------------------------
  const toggleEnable = (entry: SyntaxEntry) => {
    if (entry.invalid) return // 损坏条目不可启用
    if (!entry.enabled) {
      // false→true：页内确认（显示外链域名摘要），取消不写
      setEnableTarget(entry)
    } else {
      // true→false：直接停用（恒允许，无需确认）
      void doUpdate(entry.source.id, { enabled: false })
    }
  }

  const confirmEnable = async () => {
    if (!enableTarget) return
    const id = enableTarget.source.id
    setEnableTarget(null)
    await doUpdate(id, { enabled: true })
  }

  const doUpdate = async (id: string, patch: { enabled?: boolean; values?: SyntaxSettingValues }) => {
    const api = getSyntaxPort()
    if (!api) { showMsg('error', errText(t, 'E_SYNTAX_IO')); return }
    setBusy(true)
    try {
      const result = await api.update(id, patch)
      if (result.ok) {
        await refresh()
      } else {
        showMsg('error', errText(t, result.code))
      }
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    const id = deleteTarget.source.id
    setDeleteTarget(null)
    const api = getSyntaxPort()
    if (!api) return
    setBusy(true)
    try {
      const result = await api.remove(id)
      if (result.ok) {
        await refresh()
      } else {
        showMsg('error', errText(t, result.code))
      }
    } finally {
      setBusy(false)
    }
  }

  const confirmReset = async () => {
    setResetOpen(false)
    const api = getSyntaxPort()
    if (!api) return
    setBusy(true)
    try {
      await api.reset()
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  // -------------------------------------------------------------------------
  // 参数编辑（string/boolean/enum）+ N-6 origin 变化提示
  // -------------------------------------------------------------------------
  const openParams = (entry: SyntaxEntry) => {
    setParamTargetId(entry.source.id)
    // 草稿以声明默认值初始化，再覆盖已存值
    const draft: SyntaxSettingValues = {}
    const settings = entry.source.settings ?? {}
    for (const [key, decl] of Object.entries(settings)) {
      if (decl.type === 'string') draft[key] = typeof entry.values[key] === 'string' ? (entry.values[key] as string) : ''
      else if (decl.type === 'boolean') draft[key] = typeof entry.values[key] === 'boolean' ? (entry.values[key] as boolean) : false
      else draft[key] = typeof entry.values[key] === 'string' ? (entry.values[key] as string) : ''
    }
    setParamDraft(draft)
    setOriginNotice(null)
  }

  const saveParams = async (entry: SyntaxEntry) => {
    const change = findOriginChange(entry.source, entry.values, paramDraft)
    await doUpdate(entry.source.id, { values: paramDraft })
    if (change) {
      setOriginNotice(change)
    } else {
      setOriginNotice(null)
    }
    setParamTargetId(null)
  }

  // -------------------------------------------------------------------------
  // 重新检测（冷却 / 上限禁用态）
  // -------------------------------------------------------------------------
  const recheckState = (ruleKey: string): { disabled: boolean; label: string } => {
    const info = recheckInfo[ruleKey]
    if (info) {
      if (info.attempts >= maxRecheck) {
        return { disabled: true, label: t('settings.syntax.recheckLimitReached') }
      }
      const elapsed = now() - info.lastAttemptAt
      if (elapsed < cooldownMs) {
        const seconds = Math.ceil((cooldownMs - elapsed) / 1000)
        return { disabled: true, label: t('settings.syntax.recheckCooldown', { seconds }) }
      }
    }
    return { disabled: false, label: t('settings.syntax.recheck') }
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------
  const renderIssues = () => {
    if (!issues) return null
    return (
      <div role="alert" className="syntax-panel-errors">
        <ul style={S.errorList}>
          {issues.map((issue, i) => (
            <li key={i}>
              {errText(t, issue.code)}
              {issue.path ? ` (${issue.path})` : ''}
              {issue.line !== undefined && issue.col !== undefined
                ? ` — ${t('settings.syntax.issueLineCol', { line: issue.line, col: issue.col })}`
                : ''}
            </li>
          ))}
        </ul>
      </div>
    )
  }

  /** 非阻断警告（席 B P1-3）：role=status 不打断屏幕阅读器，与错误区（role=alert）区分 */
  const renderWarnings = () => {
    if (!warnings || warnings.length === 0) return null
    return (
      <div role="status" className="syntax-panel-warnings" style={{ marginTop: 8, fontSize: 12, color: 'var(--warning)' }}>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {warnings.map((issue, i) => (
            <li key={i}>
              {errText(t, issue.code)}
              {issue.path ? ` (${issue.path})` : ''}
            </li>
          ))}
        </ul>
      </div>
    )
  }

  const renderEnableTargets = (entry: SyntaxEntry) => {
    const targets = describeActionTargets(entry.source, entry.values)
    if (targets.length === 0) return null
    return (
      <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12 }}>
        {targets.map((tg) => {
          let text: string
          if (tg.kind === 'fixed' && tg.origin) {
            text = t('settings.syntax.enableTargetFixed', { origin: tg.origin })
          } else if (tg.kind === 'from-setting') {
            if (tg.settingValueOrigin) {
              text = t('settings.syntax.enableTargetFromSetting', { key: tg.settingKey ?? '', origin: tg.settingValueOrigin })
            } else if (tg.placeholder) {
              // 区分未填 vs 非法：placeholder 且当前值为空 → 未填；否则非法
              const cur = entry.values[tg.settingKey ?? '']
              text = (typeof cur === 'string' && cur.length === 0)
                ? t('settings.syntax.enableTargetUnset', { key: tg.settingKey ?? '' })
                : t('settings.syntax.enableTargetInvalid', { key: tg.settingKey ?? '' })
            } else {
              text = t('settings.syntax.enableTargetUnknown')
            }
          } else {
            text = t('settings.syntax.enableTargetUnknown')
          }
          return <li key={tg.ruleId}>{text}</li>
        })}
      </ul>
    )
  }

  const renderParams = (entry: SyntaxEntry) => {
    const settings = entry.source.settings ?? {}
    const keys = Object.keys(settings)
    if (keys.length === 0) return null
    return (
      <div style={S.section}>
        <div className="settings-label">{t('settings.syntax.paramsTitle')}</div>
        <div style={S.notice}>{t('settings.syntax.paramsPlaintextNotice')}</div>
        {keys.map((key) => {
          const decl: SettingDecl = settings[key]
          const value = paramDraft[key]
          if (decl.type === 'string') {
            return (
              <div key={key} style={S.paramRow}>
                <label className="settings-label" htmlFor={`syntax-param-${entry.source.id}-${key}`}>{key}</label>
                <input
                  id={`syntax-param-${entry.source.id}-${key}`}
                  type="text"
                  className="settings-select settings-select-full"
                  maxLength={decl.maxLength ?? 256}
                  value={typeof value === 'string' ? value : ''}
                  onChange={(e) => setParamDraft((d) => ({ ...d, [key]: e.target.value }))}
                />
              </div>
            )
          }
          if (decl.type === 'boolean') {
            return (
              <div key={key} className="settings-row">
                <div className="settings-label">{key}</div>
                <label className="switch">
                  <input
                    type="checkbox"
                    aria-label={key}
                    checked={value === true}
                    onChange={(e) => setParamDraft((d) => ({ ...d, [key]: e.target.checked }))}
                  />
                  <span className="switch-slider" />
                </label>
              </div>
            )
          }
          // enum
          return (
            <div key={key} style={S.paramRow}>
              <label className="settings-label" htmlFor={`syntax-param-${entry.source.id}-${key}`}>{key}</label>
              <select
                id={`syntax-param-${entry.source.id}-${key}`}
                className="settings-select settings-select-full"
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => setParamDraft((d) => ({ ...d, [key]: e.target.value }))}
              >
                <option value="">{t('settings.syntax.enableTargetUnset', { key })}</option>
                {decl.options.map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
          )
        })}
        <div style={S.dialogActions}>
          <button className="btn-secondary" onClick={() => setParamTargetId(null)} disabled={busy}>
            {t('settings.syntax.cancel')}
          </button>
          <button className="btn-secondary" onClick={() => void saveParams(entry)} disabled={busy}>
            {t('settings.syntax.saveParams')}
          </button>
        </div>
        {originNotice && (
          <div role="status" style={S.notice}>
            {originNotice.origin
              ? t('settings.syntax.paramOriginChanged', { origin: originNotice.origin, key: originNotice.key })
              : t('settings.syntax.paramOriginCleared')}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="syntax-packs-panel" style={S.section}>
      {/* storeError 横幅 */}
      {storeError && (
        <div role="alert" style={S.banner}>
          {errText(t, storeError)}
          <div style={S.dialogActions}>
            <button className="btn-secondary" onClick={() => setResetOpen(true)} disabled={busy}>
              {t('settings.syntax.resetAllBtn')}
            </button>
          </div>
        </div>
      )}

      {/* 操作反馈 */}
      {actionMsg && (
        <div role="status" style={S.notice}>
          {actionMsg.text}
        </div>
      )}

      {/* 工具栏 */}
      <div style={S.toolbar}>
        <button className="btn-secondary" onClick={() => void importFile()} disabled={busy}>
          {t('settings.syntax.importFile')}
        </button>
        <button className="btn-secondary" onClick={openNewEditor} disabled={busy}>
          {t('settings.syntax.pasteNew')}
        </button>
        {packages.length > 0 && (
          <button className="btn-secondary" onClick={() => setResetOpen(true)} disabled={busy}>
            {t('settings.syntax.resetAllBtn')}
          </button>
        )}
        <span style={S.muted}>{t('settings.syntax.packCount', { count: packages.length })}</span>
      </div>

      {/* 编辑器区 */}
      {editorOpen && (
        <div style={S.section} className="syntax-editor">
          <label className="settings-label" htmlFor="syntax-editor-textarea">
            {t('settings.syntax.editorLabel')}
          </label>
          <div style={S.muted}>{t('settings.syntax.editorHint')}</div>
          <textarea
            id="syntax-editor-textarea"
            ref={textareaRef}
            className="settings-select settings-select-full"
            style={S.textarea}
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            spellCheck={false}
          />
          {renderIssues()}
          {renderWarnings()}
          <div style={S.dialogActions}>
            <button className="btn-secondary" onClick={closeEditor} disabled={busy}>
              {t('settings.syntax.cancel')}
            </button>
            <button className="btn-secondary" onClick={() => void validateEditor()} disabled={busy}>
              {t('settings.syntax.validate')}
            </button>
            <button className="btn-secondary" onClick={() => void saveEditor()} disabled={busy}>
              {t('settings.syntax.save')}
            </button>
          </div>
          {/* 同 id 覆盖确认 */}
          {overwritePending && (
            <div role="alertdialog" aria-labelledby="syntax-overwrite-title" aria-describedby="syntax-overwrite-desc" style={S.notice}>
              <div id="syntax-overwrite-title" className="settings-label">{t('settings.syntax.overwriteTitle')}</div>
              <div id="syntax-overwrite-desc">{t('settings.syntax.overwriteDesc')}</div>
              <div style={S.dialogActions}>
                <button className="btn-secondary" onClick={() => setOverwritePending(false)} disabled={busy}>
                  {t('settings.syntax.cancel')}
                </button>
                <button className="btn-secondary" onClick={() => void confirmOverwrite()} disabled={busy}>
                  {t('settings.syntax.overwriteBtn')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 空态 */}
      {packages.length === 0 && !editorOpen && !storeError && (
        <div style={S.section}>
          <div className="settings-label">{t('settings.syntax.emptyTitle')}</div>
          <div style={S.muted}>{t('settings.syntax.emptyDescription')}</div>
          <div style={S.muted}>{t('settings.syntax.previewOnlyHint')}</div>
          <div style={S.toolbar}>
            <button className="btn-secondary" onClick={fillExample} disabled={busy}>
              {t('settings.syntax.fillExample')}
            </button>
            <button className="btn-secondary" onClick={() => void importFile()} disabled={busy}>
              {t('settings.syntax.importFile')}
            </button>
          </div>
        </div>
      )}

      {/* 包列表 */}
      {packages.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {packages.map((entry) => {
            const status = packStatus(entry, fused)
            const counts = ruleCounts(entry.source)
            const paramEditing = paramTargetId === entry.source.id
            return (
              <li key={entry.source.id} className="settings-item syntax-pack-item">
                <div className="settings-row">
                  <div>
                    <div className="settings-label">
                      {entry.source.name}
                      <span style={S.badge}>{t(STATUS_LABEL_KEY[status])}</span>
                      {entry.invalid && <span style={S.badge}>{errText(t, entry.invalid)}</span>}
                    </div>
                    <div style={S.muted}>{entry.source.id}@{entry.source.version}</div>
                    <div style={S.muted}>
                      {t('settings.syntax.listRuleSummary', { blocks: counts.blocks, inline: counts.inline, settings: counts.settings })}
                    </div>
                    {entry.source.description && <div style={S.muted}>{entry.source.description}</div>}
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label={`${entry.source.name} — ${t(STATUS_LABEL_KEY[status])}`}
                      checked={entry.enabled && !entry.invalid}
                      disabled={busy || Boolean(entry.invalid)}
                      onChange={() => toggleEnable(entry)}
                    />
                    <span className="switch-slider" />
                  </label>
                </div>
                <div style={S.itemActions}>
                  {/* P2-2：invalid 占位条目无可用 source——编辑 / 导出禁用（删除保留） */}
                  <button
                    className="btn-secondary"
                    onClick={() => openEditEditor(entry)}
                    disabled={busy || Boolean(entry.invalid)}
                    title={entry.invalid ? t('settings.syntax.invalidEntryHint') : undefined}
                  >
                    {t('settings.syntax.edit')}
                  </button>
                  <button
                    className="btn-secondary"
                    onClick={() => void exportPack(entry)}
                    disabled={busy || Boolean(entry.invalid)}
                    title={entry.invalid ? t('settings.syntax.invalidEntryHint') : undefined}
                  >
                    {t('settings.syntax.exportBtn')}
                  </button>
                  <button className="btn-secondary" onClick={() => setDeleteTarget(entry)} disabled={busy}>
                    {t('settings.syntax.deleteBtn')}
                  </button>
                  {(entry.source.settings ? Object.keys(entry.source.settings).length > 0 : false) && (
                    <button className="btn-secondary" onClick={() => (paramEditing ? setParamTargetId(null) : openParams(entry))} disabled={busy}>
                      {t('settings.syntax.paramsTitle')}
                    </button>
                  )}
                  {status === 'fused' && onRecheck && (
                    <RecheckButton entry={entry} fused={fused} recheckState={recheckState} onRecheck={onRecheck} />
                  )}
                </div>
                {entry.invalid && (
                  <div style={S.muted} role="note">
                    {t('settings.syntax.invalidEntryHint')}
                  </div>
                )}
                {paramEditing && renderParams(entry)}
              </li>
            )
          })}
        </ul>
      )}

      {/* 启用确认 */}
      {enableTarget && (
        <div style={S.dialogBackdrop}>
          <div ref={dialogRef} role="alertdialog" aria-labelledby="syntax-enable-title" aria-describedby="syntax-enable-desc" style={S.dialog}>
            <div id="syntax-enable-title" className="settings-label">{t('settings.syntax.enableConfirmTitle')}</div>
            <div id="syntax-enable-desc" style={S.muted}>{t('settings.syntax.enableConfirmDesc')}</div>
            {renderEnableTargets(enableTarget)}
            <div style={S.dialogActions}>
              <button className="btn-secondary" onClick={() => setEnableTarget(null)} disabled={busy}>
                {t('settings.syntax.cancel')}
              </button>
              <button className="btn-secondary" onClick={() => void confirmEnable()} disabled={busy}>
                {t('settings.syntax.enableBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认 */}
      {deleteTarget && (
        <div style={S.dialogBackdrop}>
          <div ref={dialogRef} role="alertdialog" aria-labelledby="syntax-delete-title" aria-describedby="syntax-delete-desc" style={S.dialog}>
            <div id="syntax-delete-title" className="settings-label">{t('settings.syntax.deleteTitle')}</div>
            <div id="syntax-delete-desc" style={S.muted}>{t('settings.syntax.deleteDesc')}</div>
            <div style={S.dialogActions}>
              <button className="btn-secondary" onClick={() => setDeleteTarget(null)} disabled={busy}>
                {t('settings.syntax.cancel')}
              </button>
              <button className="btn-secondary" onClick={() => void confirmDelete()} disabled={busy}>
                {t('settings.syntax.deleteConfirmBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 重置确认 */}
      {resetOpen && (
        <div style={S.dialogBackdrop}>
          <div ref={dialogRef} role="alertdialog" aria-labelledby="syntax-reset-title" aria-describedby="syntax-reset-desc" style={S.dialog}>
            <div id="syntax-reset-title" className="settings-label">{t('settings.syntax.resetTitle')}</div>
            <div id="syntax-reset-desc" style={S.muted}>{t('settings.syntax.resetDesc', { count: packages.length })}</div>
            <div style={S.dialogActions}>
              <button className="btn-secondary" onClick={() => setResetOpen(false)} disabled={busy}>
                {t('settings.syntax.cancel')}
              </button>
              <button className="btn-secondary" onClick={() => void confirmReset()} disabled={busy}>
                {t('settings.syntax.resetConfirmBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** 重新检测按钮（冷却/上限禁用态） */
function RecheckButton (props: {
  entry: SyntaxEntry
  fused: Record<string, string>
  recheckState: (ruleKey: string) => { disabled: boolean; label: string }
  onRecheck: (ruleKey: string) => void
}) {
  const { entry, fused, recheckState, onRecheck } = props
  // 找到该包被熔断的 ruleKey（首个）
  const fusedKey = Object.keys(fused).find((k) => k.startsWith(`${entry.source.id}/`))
  if (!fusedKey) return null
  const state = recheckState(fusedKey)
  return (
    <button
      className="btn-secondary"
      onClick={() => onRecheck(fusedKey)}
      disabled={state.disabled}
      aria-describedby={state.disabled ? 'syntax-recheck-disabled' : undefined}
    >
      {state.label}
    </button>
  )
}

// ---------------------------------------------------------------------------
// SyntaxPacksContainer —— 默认容器（SettingsPanel 懒加载入口）
//
// 受控 / 默认双模式（方案 §7 单源要求的渐进落地）：
//   - 受控：父层（下轮 App 接线）传入 runtime + onRefresh → 本容器仅透传，
//     自身**不**调 syntax.state()（单源在 App）；
//   - 默认（App 尚未接线，本轮）：父层不传 runtime → 容器内部自调 syntax.state()
//     管理运行态，写成功后重新拉取。这是 SettingsPanel 内部的过渡适配器，不破坏
//     后续单源要求——下轮 App 接线后传 runtime + onSyntaxRefresh 即切换为受控。
// ---------------------------------------------------------------------------
export interface SyntaxPacksContainerProps {
  /** 父层受控运行态；undefined → 容器默认自管（过渡） */
  runtime?: SyntaxPacksRuntime
  fused?: Record<string, string>
  recheckInfo?: Record<string, SyntaxRecheckInfo>
  onRefresh?: () => void | Promise<void>
  onRecheck?: (ruleKey: string) => void
  /** P1-1：与 analyzer 同时钟（透传面板冷却倒计时；缺省 Date.now） */
  now?: () => number
}

export function SyntaxPacksContainer (props: SyntaxPacksContainerProps) {
  const controlled = props.runtime !== undefined
  const [internal, setInternal] = useState<SyntaxPacksRuntime>({ packages: [] })

  const load = useCallback(async () => {
    const api = getSyntaxPort()
    if (!api) return
    try {
      const result = await api.state()
      if (result.ok) {
        setInternal({ packages: result.state.packages, storeError: result.storeError })
      } else {
        setInternal({ packages: [], storeError: result.code })
      }
    } catch {
      setInternal({ packages: [], storeError: 'E_SYNTAX_IO' })
    }
  }, [])

  useEffect(() => {
    if (!controlled) void load()
  }, [controlled, load])

  return (
    <SyntaxPacksPanel
      runtime={controlled ? (props.runtime as SyntaxPacksRuntime) : internal}
      fused={props.fused}
      recheckInfo={props.recheckInfo}
      onRefresh={controlled ? props.onRefresh : load}
      onRecheck={props.onRecheck}
      now={props.now}
    />
  )
}
