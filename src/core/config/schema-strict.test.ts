// ============================================================================
// schema-strict.test.ts -- validateAppConfig 的全字段覆盖 + 严格模式（M1 收尾
// 对抗审查加固：闸门覆盖面窄 / 注释失实问题的回归锁定）。
//
// 与 schema.test.ts（既有，只读）的分工：schema.test.ts 锁定闸门的历史口径
// （空对象放行、未知键容忍、indentSize 的 Number 强制转换）；本文件锁定加固后
// 的新口径：
//   1. 全部 34 个持久化字段都有类型 / 枚举 / 数值范围 / 嵌套结构校验
//      （坏值 → ok=false，structured issue）；
//   2. 严格模式（options.strict）拒绝未知顶层键与嵌套对象内的未知键，
//      默认模式保持向后兼容（仍容忍未知键，schema.test.ts:81 锁定）。
//
// 反自证：这些「拒绝」用例在加固前的实现（2f4f425，闸门只校验约 11 个字段、
// 无 strict 参数）上必然变红 —— 旧闸门对 fontSize: 1e9、uiScale: -5、
// evilKey 等一律放行。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { validateAppConfig } from './schema'

/** 全 34 字段、全部取合法值的基线配置（每个坏值用例都基于它做单字段替换） */
function goodConfig(): Record<string, unknown> {
  return {
    shortcut: 'Alt+Q',
    newShortcut: '',
    copyShortcut: '',
    recentFilesShortcut: 'Control+Shift+O',
    alwaysOnTop: false,
    indentType: 'space',
    indentSize: 2,
    fontEn: 'SF Mono',
    fontCn: 'Microsoft YaHei',
    fontSize: 14,
    fontSplit: false,
    uiScale: 100,
    language: 'zh-CN',
    windowBounds: { x: 0, y: 0, width: 800, height: 600 },
    closeLastWindowBehavior: 'hide',
    draftTtlDays: 3,
    autoLaunch: false,
    autoLaunchHidden: false,
    showSystemWindow: false,
    blurToHide: false,
    defaultWorkspaceId: '',
    showLineNumbers: false,
    lineNumberMode: 'logical',
    typoraBlankLine: false,
    editorLineHeight: 1.7,
    editorPadding: 24,
    showMinimap: false,
    navbarButtons: {
      pin: true, color: true, newBtn: true, copy: true,
      notes: true, settings: true, recentFiles: true, copyPath: false,
    },
    showDebugTab: false,
    enableSequenceSuggestion: false,
    seqAcceptOnTab: true,
    seqAcceptOnEnter: false,
    linkClickBehavior: 'direct',
    fileAssociationGroups: [],
  }
}

describe('validateAppConfig: 全字段合法性基线', () => {
  it('接受全 34 字段合法的配置（默认模式）', () => {
    const r = validateAppConfig(goodConfig())
    expect(r.ok).toBe(true)
    expect(r.issues).toEqual([])
  })

  it('接受全 34 字段合法的配置（严格模式）', () => {
    const r = validateAppConfig(goodConfig(), { strict: true })
    expect(r.ok).toBe(true)
    expect(r.issues).toEqual([])
  })

  it('接受 defaultConfig 形态（缺省分支的 28 键子集，可选键缺失不算非法）', () => {
    // 与 platform defaultConfig() 同形：无 recentFilesShortcut / windowBounds /
    // showDebugTab / enableSequenceSuggestion / seqAcceptOnTab / seqAcceptOnEnter，
    // navbarButtons 只有 6 键。历史缺省分支的字段集，闸门必须放行。
    const r = validateAppConfig({
      shortcut: 'Alt+Q', newShortcut: '', copyShortcut: '', alwaysOnTop: false,
      indentType: 'space', indentSize: 2, fontEn: 'SF Mono', fontCn: 'Microsoft YaHei',
      fontSize: 14, fontSplit: false, uiScale: 100, language: 'zh-CN',
      closeLastWindowBehavior: 'hide', draftTtlDays: 3, autoLaunch: false,
      autoLaunchHidden: false, showSystemWindow: false, blurToHide: false,
      defaultWorkspaceId: '', showLineNumbers: false, lineNumberMode: 'logical',
      typoraBlankLine: false, editorLineHeight: 1.7, editorPadding: 24,
      showMinimap: false,
      navbarButtons: { pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true },
      linkClickBehavior: 'direct', fileAssociationGroups: [],
    })
    expect(r.ok).toBe(true)
  })
})

describe('validateAppConfig: 34 字段坏值拒绝（默认模式即生效）', () => {
  // [字段, 坏值, 说明]
  const badCases: Array<[string, unknown, unknown]> = [
    // 字符串字段（7 个纯字符串）
    ['shortcut', 42, 'number'],
    ['newShortcut', true, 'boolean'],
    ['copyShortcut', {}, 'object'],
    ['recentFilesShortcut', 7, 'number'],
    ['fontEn', 7, 'number'],
    ['fontCn', null, 'null'],
    ['defaultWorkspaceId', 42, 'number'],
    // 布尔字段（13 个）
    ['alwaysOnTop', 'yes', 'string'],
    ['fontSplit', 1, 'number'],
    ['autoLaunch', 'true', 'string'],
    ['autoLaunchHidden', null, 'null'],
    ['showSystemWindow', 0, 'number'],
    ['blurToHide', 'false', 'string'],
    ['showLineNumbers', 1, 'number'],
    ['typoraBlankLine', {}, 'object'],
    ['showMinimap', 'yes', 'string'],
    ['showDebugTab', null, 'null'],
    ['enableSequenceSuggestion', 1, 'number'],
    ['seqAcceptOnTab', 'yes', 'string'],
    ['seqAcceptOnEnter', null, 'null'],
    // 枚举字段（5 个；schema.test.ts 已锁定部分，这里补全成员外的坏类型）
    ['indentType', 42, 'number'],
    ['language', true, 'boolean'],
    ['closeLastWindowBehavior', 42, 'number'],
    ['lineNumberMode', null, 'null'],
    ['linkClickBehavior', 7, 'number'],
    // 数值字段（6 个）
    ['fontSize', 999, 'above range'],
    ['fontSize', -5, 'below range'],
    ['uiScale', -5, 'below range'],
    ['uiScale', 1e9, 'above range'],
    ['draftTtlDays', 999, 'not in {1,2,3,7,30,365}'],
    ['editorLineHeight', 9, 'above range'],
    ['editorPadding', 999, 'above range'],
    // 嵌套结构（3 个）
    ['windowBounds', 42, 'non-object'],
    ['windowBounds', { x: 'a', y: 0, width: 800, height: 600 }, 'non-finite x'],
    ['windowBounds', { x: 0, y: 0, width: 800 }, 'missing height'],
    ['navbarButtons', 42, 'non-object'],
    ['navbarButtons', { pin: 'yes', color: true, newBtn: true, copy: true, notes: true, settings: true, recentFiles: true, copyPath: false }, 'non-boolean pin'],
    ['navbarButtons', { pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true, recentFiles: true, copyPath: false, evil: 1 }, 'strict-only unknown sub-key (checked in strict suite)'],
    ['fileAssociationGroups', 'x', 'non-array'],
    ['fileAssociationGroups', [1, 2], 'non-string element'],
  ]
  for (const [field, bad, desc] of badCases) {
    if (field === 'navbarButtons' && typeof desc === 'string' && desc.startsWith('strict-only')) {
      continue // 未知子键只在严格模式拒，移到下面的 strict 套件
    }
    it(`rejects ${field} = ${JSON.stringify(bad) ?? String(bad)} (${desc})`, () => {
      const r = validateAppConfig({ ...goodConfig(), [field]: bad })
      expect(r.ok, `${field}: expected rejection`).toBe(false)
      expect(r.value).toBeNull()
      expect(r.issues.some((i) => i.path === field || i.path.startsWith(`${field}.`) || i.path.startsWith(`${field}[`))).toBe(true)
    })
  }

  it('accepts numeric strings coerced with Number() for numeric fields (legacy indentSize口径)', () => {
    // 与 schema.test.ts:78（indentSize: '4' 放行）同口径：数值字段用 Number()
    // 强制转换后做范围判定，数字字符串 '16' / '150' / '7' 放行。
    expect(validateAppConfig({ ...goodConfig(), fontSize: '16' }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), uiScale: '150' }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), draftTtlDays: '7' }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorLineHeight: '2' }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorPadding: '40' }).ok).toBe(true)
  })

  it('accepts boundary values of every numeric range', () => {
    expect(validateAppConfig({ ...goodConfig(), fontSize: 12 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), fontSize: 24 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), uiScale: 80 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), uiScale: 200 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorLineHeight: 1.2 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorLineHeight: 2.4 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorPadding: 8 }).ok).toBe(true)
    expect(validateAppConfig({ ...goodConfig(), editorPadding: 48 }).ok).toBe(true)
    for (const d of [1, 2, 3, 7, 30, 365]) {
      expect(validateAppConfig({ ...goodConfig(), draftTtlDays: d }).ok, `draftTtlDays ${d}`).toBe(true)
    }
  })

  it('accepts windowBounds with finite numeric x/y/width/height (no range gate on x/y)', () => {
    // x/y 是屏幕坐标，可为负 / 非整数；闸门只要求有限数值（与 normalizeConfig 同口径）。
    expect(validateAppConfig({ ...goodConfig(), windowBounds: { x: -1920, y: -10.5, width: 300, height: 200 } }).ok).toBe(true)
  })
})

describe('validateAppConfig: strict mode rejects unknown keys', () => {
  it('strict mode rejects an unknown top-level key', () => {
    const r = validateAppConfig({ ...goodConfig(), evilKey: 'x' }, { strict: true })
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'evilKey')).toBe(true)
  })

  it('strict mode rejects an unknown key smuggled alongside a valid config', () => {
    // 对抗审查实测路径：set('config', {...base, evilKey, fontSize: 1e9, uiScale: -5})
    // 旧闸门全部放行；加固后 strict 模式逐键拒。
    const r = validateAppConfig(
      { ...goodConfig(), evilKey: 'x', anotherEvil: { nested: true }, fontSize: 1e9, uiScale: -5 },
      { strict: true },
    )
    expect(r.ok).toBe(false)
    const paths = r.issues.map((i) => i.path)
    expect(paths).toContain('evilKey')
    expect(paths).toContain('anotherEvil')
    expect(paths).toContain('fontSize')
    expect(paths).toContain('uiScale')
  })

  it('strict mode rejects unknown keys inside navbarButtons', () => {
    const r = validateAppConfig(
      { ...goodConfig(), navbarButtons: { pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true, recentFiles: true, copyPath: false, hiddenBackdoor: true } },
      { strict: true },
    )
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'navbarButtons.hiddenBackdoor')).toBe(true)
  })

  it('strict mode rejects unknown keys inside windowBounds', () => {
    const r = validateAppConfig(
      { ...goodConfig(), windowBounds: { x: 0, y: 0, width: 800, height: 600, extra: 1 } },
      { strict: true },
    )
    expect(r.ok).toBe(false)
    expect(r.issues.some((i) => i.path === 'windowBounds.extra')).toBe(true)
  })

  it('default mode still tolerates unknown keys (backward compat, schema.test.ts:81)', () => {
    // 既有口径锁定：默认模式只查已知字段合法性，未知键放行。
    const r = validateAppConfig({ ...goodConfig(), someFutureField: 'x' })
    expect(r.ok).toBe(true)
  })

  it('strict mode is opt-in: calling without options keeps lenient unknown-key behavior', () => {
    expect(validateAppConfig({ anyKey: 1 }).ok).toBe(true)
    expect(validateAppConfig({ anyKey: 1 }, { strict: false }).ok).toBe(true)
  })
})