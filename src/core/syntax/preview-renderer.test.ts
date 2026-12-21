// @vitest-environment jsdom
// ============================================================================
// core/syntax/preview-renderer.test.ts —— M5-2a 预览渲染入口契约（方案 §9.1）
//
// M5-2a 块同步分支：无启用包 → baseline（与 renderMarkdown 逐字节一致）；
// 仅块容器 → 同步语法渲染；含行内规则的包此阶段行内不生效（M5-2b 接入）。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { renderWithSyntaxPacks, type SyntaxRuntime } from './preview-renderer'
import { renderMarkdown } from '../markdown/index'
import type { SyntaxEntry, SyntaxPackageSource, ContainerDecl, InlineRuleDecl } from './types'

const noteDecl: ContainerDecl = { kind: 'container', name: 'note', title: 'Note', tone: 'info', maxNesting: 3 }
const issueDecl: InlineRuleDecl = { id: 'issue', pattern: 'TODO', flags: 'u' }

function entry (
  id: string,
  opts: { enabled?: boolean; invalid?: string; blocks?: ContainerDecl[]; inline?: InlineRuleDecl[] } = {},
): SyntaxEntry {
  const source = {
    schemaVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    ...(opts.blocks ? { blocks: opts.blocks } : {}),
    ...(opts.inline ? { inline: opts.inline } : {}),
  } as SyntaxPackageSource
  return {
    source,
    enabled: opts.enabled ?? false,
    values: {},
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(opts.invalid ? { invalid: opts.invalid } : {}),
  }
}

function runtime (packages: SyntaxEntry[], loaded = true): SyntaxRuntime {
  return { loaded, revision: 1, packages }
}

describe('renderWithSyntaxPacks —— 无包/未加载 baseline', () => {
  it('无启用包 → 与 renderMarkdown 逐字节一致，无 op-* 类', async () => {
    const text = '# hi\n\n**bold**\n\n`code`\n'
    const rt = runtime([entry('p', { enabled: false, blocks: [noteDecl] })])
    const r = await renderWithSyntaxPacks(text, {}, rt)
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.html).not.toContain('op-container')
    expect(r.html).not.toContain('op-syn-inline')
    expect(r.status).toBe('ok')
    expect(r.notices).toHaveLength(0)
    expect(r.fingerprint).toBe('')
  })

  it('loaded=false → baseline', async () => {
    const text = ':::note\nx\n:::'
    const rt = runtime([entry('p', { enabled: true, blocks: [noteDecl] })], false)
    const r = await renderWithSyntaxPacks(text, {}, rt)
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.html).not.toContain('op-container')
  })

  it('invalid 条目被过滤（即使 enabled）→ baseline', async () => {
    const text = ':::note\nx\n:::'
    const rt = runtime([entry('p', { enabled: true, invalid: 'E_SYNTAX_TYPE', blocks: [noteDecl] })])
    const r = await renderWithSyntaxPacks(text, {}, rt)
    expect(r.html).toBe(renderMarkdown(text, {}))
    expect(r.html).not.toContain('op-container')
  })
})

describe('renderWithSyntaxPacks —— 块容器同步渲染', () => {
  it('仅块容器启用 → 同步语法渲染（容器生效，fingerprint 非空）', async () => {
    const rt = runtime([entry('p', { enabled: true, blocks: [noteDecl] })])
    const r = await renderWithSyntaxPacks(':::note\nhello\n:::', {}, rt)
    expect(r.html).toContain('op-container op-tone-info op-block-note')
    expect(r.html).toContain('hello')
    expect(r.status).toBe('ok')
    expect(r.fingerprint).not.toBe('')
    expect(r.metrics.actualDecorations).toBe(0)
  })

  it('含行内规则的包：M5-2a 仅块生效，行内匹配按原文纯文本', async () => {
    const rt = runtime([entry('p', { enabled: true, blocks: [noteDecl], inline: [issueDecl] })])
    // :::note 必须在独立行（容器开行规则要求行首）；TODO 在容器内
    const text = 'para TODO\n\n:::note\nTODO inside\n:::'
    const r = await renderWithSyntaxPacks(text, {}, rt)
    expect(r.html).toContain('op-block-note')
    // M5-2a 行内装饰未接入：无 op-syn-inline，TODO 按原文
    expect(r.html).not.toContain('op-syn-inline')
    expect(r.html).toContain('TODO')
    expect(r.html).toContain('TODO inside')
  })

  it('breaks=false 透传', async () => {
    const rt = runtime([entry('p', { enabled: true, blocks: [noteDecl] })])
    const r = await renderWithSyntaxPacks(':::note\na\nb\n:::', { breaks: false }, rt)
    expect(r.html).toContain('op-block-note')
  })

  it('多次调用结果稳定（实例缓存）', async () => {
    const rt = runtime([entry('p', { enabled: true, blocks: [noteDecl] })])
    const text = ':::note\nstable\n:::'
    const r1 = await renderWithSyntaxPacks(text, {}, rt)
    const r2 = await renderWithSyntaxPacks(text, {}, rt)
    expect(r1.html).toBe(r2.html)
    expect(r1.fingerprint).toBe(r2.fingerprint)
  })
})