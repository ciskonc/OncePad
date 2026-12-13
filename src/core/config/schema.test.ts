// ============================================================================
// schema.test.ts -- boundary tests for the core config/note validators
// (design doc 3.3 "external input goes through a schema validator").
//
// validateAppConfig is the gate in front of every StorePort config read/write
// (see platform/electron/settings/config-store.ts). These tests pin its exact
// acceptance/rejection rules so the gate behavior cannot drift unnoticed, and
// cover validateNote for completeness. Pure functions -- no IO, no Electron.
// ============================================================================

import { describe, it, expect } from 'vitest'
import { validateAppConfig, validateNote } from './schema'

describe('validateAppConfig', () => {
  it('accepts an empty object (all fields optional at the shape level)', () => {
    const r = validateAppConfig({})
    expect(r.ok).toBe(true)
    expect(r.issues).toEqual([])
  })

  it('accepts a fully-populated valid config', () => {
    const r = validateAppConfig({
      shortcut: 'Alt+Q', newShortcut: '', copyShortcut: '', recentFilesShortcut: 'Control+Shift+O',
      alwaysOnTop: false, indentType: 'space', indentSize: 4, fontEn: 'SF Mono', fontCn: 'Microsoft YaHei',
      fontSize: 14, fontSplit: false, uiScale: 100, language: 'zh-CN',
      closeLastWindowBehavior: 'hide', lineNumberMode: 'logical', linkClickBehavior: 'direct',
    })
    expect(r.ok).toBe(true)
  })

  const nonObjects: unknown[] = [null, undefined, 42, 'str', true, [1, 2, 3]]
  for (const bad of nonObjects) {
    it(`rejects non-object input (${JSON.stringify(bad) ?? String(bad)})`, () => {
      const r = validateAppConfig(bad)
      expect(r.ok).toBe(false)
      expect(r.value).toBeNull()
      expect(r.issues.length).toBeGreaterThan(0)
    })
  }

  it('rejects a non-string where a string field is required', () => {
    expect(validateAppConfig({ shortcut: 123 }).ok).toBe(false)
    expect(validateAppConfig({ fontEn: 7 }).ok).toBe(false)
    expect(validateAppConfig({ language: 5 }).ok).toBe(false)
  })

  it('allows string fields to be absent', () => {
    expect(validateAppConfig({ shortcut: undefined, fontEn: undefined }).ok).toBe(true)
  })

  it('enforces indentType membership', () => {
    expect(validateAppConfig({ indentType: 'space' }).ok).toBe(true)
    expect(validateAppConfig({ indentType: 'tab' }).ok).toBe(true)
    expect(validateAppConfig({ indentType: 'diamonds' }).ok).toBe(false)
  })

  it('enforces language membership', () => {
    expect(validateAppConfig({ language: 'en' }).ok).toBe(true)
    expect(validateAppConfig({ language: 'pt-BR' }).ok).toBe(true)
    expect(validateAppConfig({ language: 'kl-kl' }).ok).toBe(false)
  })

  it('enforces closeLastWindowBehavior / lineNumberMode / linkClickBehavior membership', () => {
    expect(validateAppConfig({ closeLastWindowBehavior: 'quit' }).ok).toBe(true)
    expect(validateAppConfig({ closeLastWindowBehavior: 'nope' }).ok).toBe(false)
    expect(validateAppConfig({ lineNumberMode: 'visual' }).ok).toBe(true)
    expect(validateAppConfig({ lineNumberMode: 'nope' }).ok).toBe(false)
    expect(validateAppConfig({ linkClickBehavior: 'ask' }).ok).toBe(true)
    expect(validateAppConfig({ linkClickBehavior: 'nope' }).ok).toBe(false)
  })

  it('enforces indentSize membership {2,4,6,8} via numeric coercion', () => {
    expect(validateAppConfig({ indentSize: 2 }).ok).toBe(true)
    expect(validateAppConfig({ indentSize: 8 }).ok).toBe(true)
    expect(validateAppConfig({ indentSize: 3 }).ok).toBe(false)
    expect(validateAppConfig({ indentSize: 5 }).ok).toBe(false)
    // Current behavior: numeric strings are coerced with Number() and accepted.
    expect(validateAppConfig({ indentSize: '4' }).ok).toBe(true)
  })

  it('tolerates unknown extra fields (shape check only)', () => {
    const r = validateAppConfig({ someFutureField: 'x', another: 1 })
    expect(r.ok).toBe(true)
  })

  it('reports structured issues with path and message', () => {
    const r = validateAppConfig({ indentType: 'bad', indentSize: 3 })
    expect(r.ok).toBe(false)
    const paths = r.issues.map((i) => i.path)
    expect(paths).toContain('indentType')
    expect(paths).toContain('indentSize')
    for (const i of r.issues) expect(typeof i.message).toBe('string')
  })
})

describe('validateNote', () => {
  const validNote = {
    id: 'n1',
    title: 't',
    content: 'c',
    type: 'draft',
    tags: [] as string[],
    color: 'default',
    workspace: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: null,
    format: 'plain',
  }

  it('accepts a well-formed note', () => {
    expect(validateNote(validNote).ok).toBe(true)
  })

  it('rejects non-object input', () => {
    expect(validateNote(null).ok).toBe(false)
    expect(validateNote('note').ok).toBe(false)
    expect(validateNote([]).ok).toBe(false)
  })

  it('requires id/title/content and rejects wrong types', () => {
    expect(validateNote({ ...validNote, id: '' }).ok).toBe(false)
    expect(validateNote({ ...validNote, title: 1 }).ok).toBe(false)
    expect(validateNote({ ...validNote, content: null }).ok).toBe(false)
  })

  it('enforces type / color / format enums', () => {
    expect(validateNote({ ...validNote, type: 'pin' }).ok).toBe(true)
    expect(validateNote({ ...validNote, type: 'bogus' }).ok).toBe(false)
    expect(validateNote({ ...validNote, color: 'red' }).ok).toBe(true)
    expect(validateNote({ ...validNote, color: 'magenta' }).ok).toBe(false)
    expect(validateNote({ ...validNote, format: 'md' }).ok).toBe(true)
    expect(validateNote({ ...validNote, format: 'rtf' }).ok).toBe(false)
  })

  it('requires tags to be a string array', () => {
    expect(validateNote({ ...validNote, tags: ['a', 'b'] }).ok).toBe(true)
    expect(validateNote({ ...validNote, tags: 'not-array' }).ok).toBe(false)
    expect(validateNote({ ...validNote, tags: [1, 2] }).ok).toBe(false)
  })

  it('allows expiresAt to be string or null only', () => {
    expect(validateNote({ ...validNote, expiresAt: '2026-02-01T00:00:00.000Z' }).ok).toBe(true)
    expect(validateNote({ ...validNote, expiresAt: null }).ok).toBe(true)
    expect(validateNote({ ...validNote, expiresAt: 123 }).ok).toBe(false)
  })

  it('rejects a present-but-non-boolean pinned', () => {
    expect(validateNote({ ...validNote, pinned: true }).ok).toBe(true)
    expect(validateNote({ ...validNote, pinned: 'yes' }).ok).toBe(false)
  })
})