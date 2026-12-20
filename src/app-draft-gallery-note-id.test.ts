// ============================================================================
// app-draft-gallery-note-id.test.ts —— 草稿期图片图库 noteId 派生去重（Batch 4 路 F2）
//
// 背景（M3 遗留 §五「草稿期图片存 draft-draft-N」）：App.tsx 草稿期图片归属内部
// 图库时，noteId 原为 `'draft-' + draftDocumentId.replace(...)`，而 draftDocumentId
// 本身已带 `draft:` 前缀（createDraftDocumentId），替换冒号后得到 `draft-N`，再拼
// 字面量 `draft-` 即产生 `draft-draft-N` 双重前缀目录。修复：去掉多余拼接，派生
// 结果形如 `draft-N`（单前缀），且必须满足 asset-store 的 noteId 约束
// [A-Za-z0-9_-]{1,64}。
//
// 本测试锁定 App.tsx 导出的纯函数 draftGalleryNoteId 的派生契约。
// 变异自检：把 App.tsx 恢复为 `'draft-' + ...` 拼接 → 本测试变红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { draftGalleryNoteId } from './App'

/** asset-store.ts 的 noteId 合法形态（与 NOTE_ID_RE 同口径，独立复写避免跨层 import） */
const NOTE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

describe('draftGalleryNoteId —— 草稿期图库 noteId 派生', () => {
  it('draft:N → draft-N（去除 draft- 双重前缀）', () => {
    const noteId = draftGalleryNoteId('draft:1')
    expect(noteId).toBe('draft-1')
    expect(noteId.startsWith('draft-draft-'), '不应再出现 draft-draft- 双重前缀').toBe(false)
  })

  it('派生结果满足 asset-store noteId 约束 [A-Za-z0-9_-]{1,64}', () => {
    for (const id of ['draft:1', 'draft:42', 'draft:9999']) {
      expect(draftGalleryNoteId(id)).toMatch(NOTE_ID_RE)
    }
  })

  it('非法字符（冒号等）替换为连字符', () => {
    const noteId = draftGalleryNoteId('draft:abc-def_123')
    expect(noteId).toMatch(NOTE_ID_RE)
    expect(noteId).not.toContain(':')
  })

  it('超长 id 截断到 40 字符（仍满足 ≤64 约束）', () => {
    const long = `draft:${'x'.repeat(100)}`
    const noteId = draftGalleryNoteId(long)
    expect(noteId.length).toBeLessThanOrEqual(40)
    expect(noteId).toMatch(NOTE_ID_RE)
  })
})