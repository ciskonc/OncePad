// ============================================================================
// EditorArea.tsx —— 编辑区组件（v2 · CM6 版，设计书 §4 / §16 M0b）
//
// M0b 重构：textarea → CodeMirrorEditor（CM6）。
//   - 行号：CM6 lineNumbers（逻辑行号）；视觉行号降级（M1）；
//   - minimap：降级移除（M0b 降级窗口，见 M0B-IMPLEMENTATION.md）；
//   - 搜索高亮：CM6 Decoration（CodeMirrorEditor.searchMatches），删手写 overlay + mark.js；
//   - IME / 撤销 / 选区 / 滚动：CM6 原生（删 mirror 测量）；
//   - 序号补全：core/kernel/cm6/sequence-cm6.ts（幽灵预览 + 空项退出，P1-5）。
// 保留：MD 预览区 + 链接点击、大纲面板、状态栏、toast、模式切换按钮、拖拽打开。
//
// ★ 对抗审查修复：
//   - P0-2：透传 documentId / fileMeta 给 CodeMirrorEditor（内核 history 隔离）；
//   - P1-6：透传 indentType（配合 indentSize 经 kernel.setIndent 生效）；
//   - P1-7：恢复 Ctrl/Cmd+滚轮缩放字号（editor-container 上 non-passive wheel 监听，
//     preventDefault 阻止 CM6 原生滚动与浏览器默认缩放）。
// ============================================================================

import { useEffect, useMemo, useRef } from 'react'
import type { RefObject, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { NoteFormat } from '../types'
import type { FileMeta } from '../core/kernel/ports/fs'
import type { Match } from '../hooks/useSearchReplace'
import { CodeMirrorEditor, type EditorHandle } from './CodeMirrorEditor'
import type { FeatureSet } from '../core/kernel/contracts'
// ★ M2-b：懒加载能力状态 / 文案类型（App → EditorArea → CodeMirrorEditor → kernel 透传）
// ★ M3-e：图片解析上下文 / 点击回调（同透传链路）
// ★ M4-c：块级主题类型（同透传链路：App → EditorArea → CodeMirrorEditor → kernel）
import type {
  LazyFeatureStates,
  LazyLabels,
  ImageOpener,
  ImageContext,
  BlockTheme,
} from '../core/kernel/cm6/live-preview'
// ★ M4：mermaid 降级文案类型（type-only；App i18n 生成后经本层透传至渲染器创建处）
import type { MermaidRendererLabels } from '../lib/mermaid-renderer'
// ★ KaTeX Batch 1：KaTeX 降级文案类型（type-only；与 mermaid 同透传链路）
import type { KatexRendererLabels } from '../lib/katex-renderer'
// ★ M5 L0：语法包预览提示类型（type-only；App 经预览协调器产出后透传至本层提示条）
import type { SyntaxNotice } from '../core/syntax/types'

// 大纲项：标题级别 + 文本 + 所在行号（App.tsx 引用此类型）
export type OutlineItem = { level: number; text: string; line: number }

interface EditorAreaProps {
  // refs（父组件持有）
  editorRef: Ref<EditorHandle>
  previewRef: RefObject<HTMLDivElement>
  // 编辑器状态
  text: string
  editorMode: 'code' | 'preview'
  editorFormat: NoteFormat
  hasMarkdownSyntax: boolean
  renderedHtml: string
  // ★ M5 L0：语法包预览提示（App 经协调器产出；可选——无启用包时不传或为空）
  syntaxNotices?: SyntaxNotice[]
  syntaxLoading?: boolean
  indentType: 'space' | 'tab'
  indentSize: number
  highlightBandY: number
  editorHighlightY: number
  outlineItems: OutlineItem[]
  showOutline: boolean
  // 行号显示开关 + 模式（★ M1 ③：visual=视觉行号已恢复，软换行展开计数）
  showLineNumbers: boolean
  lineNumberMode: 'logical' | 'visual'
  // ★ M1 ①：live preview 开关（true=装饰渲染所见即所得 / false=纯源码，§4.3）
  livePreview: boolean
  // ★ M1 ④：Typora 式空行（普通段落 Enter 插空行；默认关，D11 / §5.2）
  typoraBlankLine: boolean
  // 序号补全
  enableSequenceSuggestion: boolean
  seqAcceptOnEnter: boolean
  /** Tab 是否接受序号补全建议（设置面板开关，v1 既有设置项；M0b 曾硬编码 true 导致开关失效） */
  seqAcceptOnTab: boolean
  // ★ P1-10：文档标识 + 保真元数据（透传给 CodeMirrorEditor → kernel.open）
  documentId: string
  fileMeta: FileMeta | null
  // 事件回调
  onTextChange: (text: string) => void
  onToggleOutline: () => void
  onCloseOutline: () => void
  onDrop: (e: React.DragEvent) => void
  onDragOver: (e: React.DragEvent) => void
  onEditorScroll: () => void
  onUpdateCursorLine: () => void
  onToggleEditorMode: () => void
  onJumpToLine: (line: number) => void
  // ★ P1-7：Ctrl/Cmd+滚轮缩放（delta > 0 放大，< 0 缩小）
  onZoom: (delta: number) => void
  // ★ M1 ⑤：切换 live/source（Ctrl+/ 命令；状态由 App 持有）
  onToggleLivePreview: () => void
  // ★ M1 ⑥：特性探测回调（静默懒加载入口，§7.1）
  onFeaturesDetected: (features: FeatureSet) => void
  // ★ M2-b：懒加载能力状态 + UI 文案（透传给 CodeMirrorEditor → kernel，§7.1 三态显示）
  lazyFeatureStates?: LazyFeatureStates
  lazyLabels?: LazyLabels
  // ★ M3-e：图片解析上下文 + 点击回调（透传给 CodeMirrorEditor → kernel，§9.1 图片）
  imageContext?: ImageContext
  imageOpener?: ImageOpener
  // ★ M4-c：块级主题（透传给 CodeMirrorEditor → kernel.setBlockTheme；mermaid 渲染器消费）
  blockTheme?: BlockTheme
  // ★ M4：mermaid 降级文案（透传给 CodeMirrorEditor；渲染器创建时注入）
  mermaidLabels?: MermaidRendererLabels
  // ★ KaTeX Batch 1：KaTeX 降级文案 + 公式数量门禁超限标志（透传给 CodeMirrorEditor；
  // 渲染器创建时注入文案 / kernel.setMathBudgetExceeded 注入门禁，方案 §1.4.1）
  katexLabels?: KatexRendererLabels
  mathBudgetExceeded?: boolean
  // Toast 反馈
  toastMessage: string | null
  // 链接点击行为（direct=系统浏览器，ask=弹窗询问）
  linkClickBehavior: 'direct' | 'ask'
  // 搜索替换（v1 useSearchReplace 状态；高亮渲染改 CM6 Decoration）
  searchMatches: Match[]
  searchCurrentIndex: number
  searchIsActive: boolean
  // ★ M3-c：图片粘贴 / 拖拽回调（透传 CodeMirrorEditor；App 落盘并插入引用）
  onImagePaste?: (file: File) => void
  onImageDrop?: (files: File[]) => void
}

export function EditorArea(props: EditorAreaProps) {
  const { t } = useTranslation()
  const {
    editorRef,
    previewRef,
    text,
    editorMode,
    editorFormat,
    hasMarkdownSyntax,
    renderedHtml,
    syntaxNotices,
    syntaxLoading,
    indentType,
    indentSize,
    highlightBandY,
    editorHighlightY,
    outlineItems,
    showOutline,
    showLineNumbers,
    lineNumberMode,
    livePreview,
    typoraBlankLine,
    enableSequenceSuggestion,
    seqAcceptOnEnter,
    seqAcceptOnTab,
    documentId,
    fileMeta,
    onTextChange,
    onToggleOutline,
    onCloseOutline,
    onDrop,
    onDragOver,
    onEditorScroll,
    onUpdateCursorLine,
    onToggleEditorMode,
    onJumpToLine,
    onZoom,
    onToggleLivePreview,
    onFeaturesDetected,
    lazyFeatureStates,
    lazyLabels,
    imageContext,
    imageOpener,
    blockTheme,
    mermaidLabels,
    katexLabels,
    mathBudgetExceeded,
    toastMessage,
    linkClickBehavior,
    searchMatches,
    searchCurrentIndex,
    searchIsActive,
    onImagePaste,
    onImageDrop,
  } = props

  // 状态栏统计：字数 / 字符数 / 行数
  const stats = useMemo(() => {
    const chars = text.length
    const lines = text === '' ? 0 : text.split('\n').length
    const trimmed = text.trim()
    // v1 口径：去空白后的字符数（中文每字计 1）；M0b 曾改为词数，中文整句只计 1 → 数字剧变
    const words = text.replace(/\s/g, '').length
    return { words, chars, lines }
  }, [text])

  // v1 Match{start,end} → CM6 Decoration{from,to}
  const cmSearchMatches = useMemo(
    () => (searchIsActive ? searchMatches.map((m) => ({ from: m.start, to: m.end })) : []),
    [searchIsActive, searchMatches],
  )

  // ★ P1-7：Ctrl/Cmd+滚轮缩放字号。用 non-passive 监听（React onWheel 在 root 上
  //   是 passive，preventDefault 无效）；preventDefault 同时阻止 CM6 原生滚动与
  //   浏览器默认页面缩放。onZoom 的最新值经 ref 读取，避免重复绑定。
  const containerRef = useRef<HTMLDivElement>(null)
  const onZoomRef = useRef(onZoom)
  onZoomRef.current = onZoom
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const handler = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        // deltaY < 0（向上滚）放大，> 0 缩小；步长 1 档（与键盘缩放一致）
        onZoomRef.current(e.deltaY < 0 ? 1 : -1)
      }
    }
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])

  return (
    <>
      {/* 编辑器容器：CM6 编辑区 + MD 预览，支持拖拽打开文件。
          ★ M0b：CM6 自带行号栏（lineNumbers），不再需要 v1 的 with-gutter grid 布局 */}
      <div
        ref={containerRef}
        className="editor-container cm-container"
        onDrop={onDrop}
        onDragOver={onDragOver}
      >
        {/* CM6 编辑区（替换 v1 textarea + 手写 gutter + mirror + overlay + minimap） */}
        <CodeMirrorEditor
          ref={editorRef}
          text={text}
          onChange={onTextChange}
          visible={editorMode === 'code'}
          documentId={documentId}
          fileMeta={fileMeta}
          indentType={indentType}
          indentSize={indentSize}
          showLineNumbers={showLineNumbers}
          lineNumberMode={lineNumberMode}
          livePreview={livePreview}
          typoraBlankLine={typoraBlankLine}
          placeholder={t('editor.placeholder')}
          onCursorLine={() => onUpdateCursorLine()}
          onScroll={onEditorScroll}
          enableSequenceSuggestion={enableSequenceSuggestion}
          seqAcceptOnEnter={seqAcceptOnEnter}
          seqAcceptOnTab={seqAcceptOnTab}
          searchMatches={cmSearchMatches}
          searchCurrentIndex={searchCurrentIndex}
          onToggleLivePreview={onToggleLivePreview}
          onFeaturesDetected={onFeaturesDetected}
          lazyFeatureStates={lazyFeatureStates}
          lazyLabels={lazyLabels}
          onImagePaste={onImagePaste}
          onImageDrop={onImageDrop}
          imageContext={imageContext}
          imageOpener={imageOpener}
          blockTheme={blockTheme}
          mermaidLabels={mermaidLabels}
          katexLabels={katexLabels}
          mathBudgetExceeded={mathBudgetExceeded}
        />

        {/* ★ M5 L0：语法包预览提示条（.md-preview 的 React 兄弟前置节点，稳定 key）。
            notices/fallback 文案在 role=status aria-live=polite live region 内；
            loading 指示 aria-hidden（>120ms 才出现，不占 live region，不打扰屏幕阅读器）。
            样式 .op-syntax-notice / .op-syntax-loading 来自 syntax.css（随协调器懒加载）。
            文案 kind→settings.syntax.noticeXxx 显式映射（不做字符串拼接，方案 §7.2）。 */}
        {editorMode === 'preview' && (syntaxLoading || (syntaxNotices !== undefined && syntaxNotices.length > 0)) && (
          <div className="op-syntax-notice-bar" aria-busy={syntaxLoading || undefined}>
            {syntaxLoading && <span className="op-syntax-loading" role="presentation" aria-hidden="true" />}
            <div role="status" aria-live="polite">
              {(syntaxNotices ?? []).map((n) => (
                // 席 B P2-5：key 由通知标识（kind+pkgId+ruleId+reason）派生而非序号——
                // 列表换序时 React 复用同一 DOM 节点，aria-live 不重复播报（方案 §6.4.5）。
                // analyzer 通知按 ruleKey 去重，四元组唯一；聚合提示无 pkg/rule 亦各一。
                <div key={`op-syntax-notice-${n.kind}-${n.pkgId ?? ''}-${n.ruleId ?? ''}-${n.reason ?? ''}`} className="op-syntax-notice">
                  {n.kind === 'rule-fused' || n.kind === 'rule-worker-error'
                    ? t('settings.syntax.noticeRuleFused', { pkg: n.pkgId ?? '', rule: n.ruleId ?? '' })
                    : n.kind === 'worker-unavailable'
                      ? t('settings.syntax.noticeUnavailable')
                      : n.kind === 'budget-exhausted'
                        ? (n.reason === 'decoration-cap' ? t('settings.syntax.noticeDecorationCap') : t('settings.syntax.noticeBudgetExhausted'))
                        : n.kind === 'doc-too-large'
                          ? t('settings.syntax.noticeDocTooLarge')
                          : t('settings.syntax.noticeRenderFallback')}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* MD 预览区：阅读模式下显示渲染后的 HTML。
            拦截 <a> 点击走系统浏览器（Electron 默认窗口内导航会卡死）。 */}
        {editorMode === 'preview' && (
          <div
            ref={previewRef}
            className="editor md-preview"
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
            onClick={(e) => {
              const target = e.target as HTMLElement
              const anchor = target.closest('a')
              if (!anchor) return
              const href = anchor.getAttribute('href')
              if (!href) return
              e.preventDefault()
              e.stopPropagation()
              if (linkClickBehavior === 'ask') {
                const confirmed = window.confirm(
                  `${t('editor.linkOpenConfirm', '是否使用系统浏览器打开此链接？')}\n${href}`,
                )
                if (!confirmed) return
              }
              window.electronAPI.openExternal(href)
            }}
          />
        )}

        {/* 预览区高亮带：切换到预览模式时短暂显示位置指示 */}
        {editorMode === 'preview' && highlightBandY >= 0 && (
          <div className="md-highlight-band" style={{ top: `${highlightBandY}px` }} />
        )}

        {/* 编辑区行高亮：预览→编辑切换时高亮目标行 */}
        {editorMode === 'code' && editorHighlightY >= 0 && (
          <div className="editor-line-highlight" style={{ top: `${editorHighlightY}px` }} />
        )}

        {/* 状态栏：字数/字符数/行数 */}
        <div className="editor-statusbar">
          <span>{t('editor.words', { count: stats.words })}</span>
          <span>{t('editor.chars', { count: stats.chars })}</span>
          <span>{t('editor.lines', { count: stats.lines })}</span>
        </div>

        {/* Toast 反馈 */}
        {toastMessage && <div className="editor-toast">{toastMessage}</div>}
      </div>

      {/* 模式切换按钮：笔记标记为 MD 或检测到 Markdown 语法时显示 */}
      {(editorFormat === 'md' || hasMarkdownSyntax) && (
        <button
          className="mode-toggle-btn"
          onClick={onToggleEditorMode}
          title={editorMode === 'code' ? t('editor.switchToPreview') : t('editor.switchToCode')}
        >
          {editorMode === 'code' ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 16" />
            </svg>
          )}
        </button>
      )}

      {/* 大纲按钮 + 悬浮面板 */}
      {outlineItems.length > 0 && (
        <>
          <button
            className="outline-toggle-btn"
            onClick={onToggleOutline}
            title={t('editor.outline', '大纲')}
            aria-label={t('editor.outline', '大纲')}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="7" y1="12" x2="21" y2="12" />
              <line x1="11" y1="18" x2="21" y2="18" />
            </svg>
          </button>
          {showOutline && (
            <>
              <div className="popover-backdrop" onClick={onCloseOutline} />
              <div className="outline-panel">
                <div className="outline-header">{t('editor.outline', '大纲')}</div>
                <div className="outline-list">
                  {outlineItems.map((item, idx) => (
                    <button
                      key={idx}
                      className="outline-item"
                      style={{ paddingLeft: `${12 + (item.level - 1) * 16}px` }}
                      onClick={() => onJumpToLine(item.line)}
                      title={item.text}
                    >
                      <span className="outline-level-h">{'H'.repeat(item.level)}</span>
                      <span className="outline-text">{item.text}</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </>
  )
}
