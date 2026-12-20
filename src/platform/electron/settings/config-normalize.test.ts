// ============================================================================
// config-normalize.test.ts -- normalizeConfig 的全字段规范化分支（M1 收尾加固：
// 「容错面收窄」与「测试盲区」两个审查问题的回归锁定）。
//
// 锁定三件事：
//   1. 每个持久化字段的规范化分支：类型不符 / 越界 / 枚举外 → 回落默认值
//      （与既有「越界回落」同口径）；历史迁移（Control+J -> Alt+Q）、空串语义、
//      Number() 强制转换、字体名 4 种引号剥离都逐一钉死。
//   2. 坏值不再透传：shortcut: 42 / true / {} 一律回落默认（加固前顶层
//      shortcut 是透传的，坏值会带着走穿 readConfig -> writeConfig 闸门）。
//   3. 性质：任意坏 shape 的磁盘输入，normalizeConfig 的输出必然通过
//      validateAppConfig 闸门 —— readConfig() 的输出永不因旧配置坏值而
//      让 writeConfig 抛错（容错恢复到不低于重构前 a87c8df 的水平）。
//
// 反自证：shortcut 坏值、windowBounds 非数值坐标、以及性质测试里的
// 「输出过闸门」在加固前的实现（2f4f425）上会变红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import {
  normalizeConfig,
  defaultConfig,
  normalizeFontName,
  shouldCopyOnHide,
  DEFAULT_SHORTCUT,
  DEFAULT_NEW_SHORTCUT,
  DEFAULT_COPY_SHORTCUT,
  DEFAULT_RECENT_FILES_SHORTCUT,
} from './config-normalize'
import { validateAppConfig } from '../../../core/config/schema'

describe('normalizeConfig: shortcut（顶层快捷键，加固后类型闸）', () => {
  it('migrates the legacy default Control+J to Alt+Q', () => {
    expect(normalizeConfig({ shortcut: 'Control+J' }).shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('keeps a valid user shortcut verbatim', () => {
    expect(normalizeConfig({ shortcut: 'Alt+W' }).shortcut).toBe('Alt+W')
  })

  it('falls back to the default for empty string', () => {
    expect(normalizeConfig({ shortcut: '' }).shortcut).toBe(DEFAULT_SHORTCUT)
  })

  // ---- 加固新增：真值但非字符串 → 回落默认（加固前透传 42/true/{}） ----
  it('falls back to the default when shortcut is a number (was passed through)', () => {
    expect(normalizeConfig({ shortcut: 42 }).shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('falls back to the default when shortcut is a boolean', () => {
    expect(normalizeConfig({ shortcut: true }).shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('falls back to the default when shortcut is an object', () => {
    expect(normalizeConfig({ shortcut: {} }).shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('falls back to the default when shortcut is null / array', () => {
    expect(normalizeConfig({ shortcut: null }).shortcut).toBe(DEFAULT_SHORTCUT)
    expect(normalizeConfig({ shortcut: ['Alt+W'] }).shortcut).toBe(DEFAULT_SHORTCUT)
  })
})

describe('normalizeConfig: new/copy/recentFiles shortcuts（格式闸，既有口径）', () => {
  it('keeps empty new/copy shortcuts (v1.1.0 disable)', () => {
    const cfg = normalizeConfig({ newShortcut: '', copyShortcut: '' })
    expect(cfg.newShortcut).toBe('')
    expect(cfg.copyShortcut).toBe('')
    expect(DEFAULT_NEW_SHORTCUT).toBe('')
    expect(DEFAULT_COPY_SHORTCUT).toBe('')
  })

  it('keeps a validator-passing newShortcut and defaults malformed ones', () => {
    expect(normalizeConfig({ newShortcut: 'Alt+N' }).newShortcut).toBe('Alt+N')
    expect(normalizeConfig({ newShortcut: 'bogus!!' }).newShortcut).toBe(DEFAULT_NEW_SHORTCUT)
    expect(normalizeConfig({ newShortcut: 42 }).newShortcut).toBe(DEFAULT_NEW_SHORTCUT)
  })

  it('keeps a validator-passing copyShortcut and defaults malformed ones', () => {
    expect(normalizeConfig({ copyShortcut: 'Alt+C' }).copyShortcut).toBe('Alt+C')
    expect(normalizeConfig({ copyShortcut: 'no-modifier' }).copyShortcut).toBe(DEFAULT_COPY_SHORTCUT)
    expect(normalizeConfig({ copyShortcut: true }).copyShortcut).toBe(DEFAULT_COPY_SHORTCUT)
  })

  it('keeps an empty recentFilesShortcut (v1.3.2 clear=disable); defaults malformed / non-string ones', () => {
    expect(normalizeConfig({ recentFilesShortcut: 'Control+Shift+P' }).recentFilesShortcut).toBe('Control+Shift+P')
    // v1.3.2 port: explicit '' is kept (user cleared = disabled), aligned with
    // new/copy; previously '' failed the validator and fell back to the default.
    expect(normalizeConfig({ recentFilesShortcut: '' }).recentFilesShortcut).toBe('')
    expect(normalizeConfig({ recentFilesShortcut: 'bogus' }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
    expect(normalizeConfig({ recentFilesShortcut: 42 }).recentFilesShortcut).toBe(DEFAULT_RECENT_FILES_SHORTCUT)
  })
})

describe('normalizeConfig: 字体（4 种引号剥离 + 类型闸）', () => {
  it('strips ASCII double quotes', () => {
    expect(normalizeFontName('"SF Mono"')).toBe('SF Mono')
    expect(normalizeConfig({ fontEn: '"SF Mono"' }).fontEn).toBe('SF Mono')
  })

  it('strips ASCII single quotes', () => {
    expect(normalizeFontName("'SF Mono'")).toBe('SF Mono')
    expect(normalizeConfig({ fontEn: "'SF Mono'" }).fontEn).toBe('SF Mono')
  })

  it('strips curly double quotes (U+201C/U+201D)', () => {
    expect(normalizeFontName('\u201CSF Mono\u201D')).toBe('SF Mono')
    expect(normalizeConfig({ fontEn: '\u201CSF Mono\u201D' }).fontEn).toBe('SF Mono')
  })

  it('strips curly single quotes (U+2018/U+2019)', () => {
    expect(normalizeFontName('\u2018SF Mono\u2019')).toBe('SF Mono')
    expect(normalizeConfig({ fontCn: '\u2018Microsoft YaHei\u2019' }).fontCn).toBe('Microsoft YaHei')
  })

  it('strips nested quote pairs repeatedly', () => {
    expect(normalizeFontName("'''Consolas'''")).toBe('Consolas')
  })

  it('defaults non-string / empty font names', () => {
    expect(normalizeConfig({ fontEn: 42 }).fontEn).toBe('SF Mono')
    expect(normalizeConfig({ fontEn: '' }).fontEn).toBe('SF Mono')
    expect(normalizeConfig({ fontCn: true }).fontCn).toBe('Microsoft YaHei')
    expect(normalizeConfig({ fontCn: null }).fontCn).toBe('Microsoft YaHei')
  })
})

describe('normalizeConfig: 数值字段（范围回落，锁定既有口径）', () => {
  it('fontSize: keeps in-range values, falls back to 14 outside 12-24', () => {
    expect(normalizeConfig({ fontSize: 14 }).fontSize).toBe(14)
    expect(normalizeConfig({ fontSize: 12 }).fontSize).toBe(12)
    expect(normalizeConfig({ fontSize: 24 }).fontSize).toBe(24)
    expect(normalizeConfig({ fontSize: 999 }).fontSize).toBe(14)
    expect(normalizeConfig({ fontSize: -5 }).fontSize).toBe(14)
    expect(normalizeConfig({ fontSize: 11 }).fontSize).toBe(14)
    expect(normalizeConfig({ fontSize: 25 }).fontSize).toBe(14)
    expect(normalizeConfig({ fontSize: 'abc' }).fontSize).toBe(14)
    expect(normalizeConfig({}).fontSize).toBe(14)
  })

  it('fontSize: numeric strings are coerced (legacy Number() tolerance)', () => {
    expect(normalizeConfig({ fontSize: '16' }).fontSize).toBe(16)
  })

  it('uiScale: keeps 80-200, falls back to 100 outside', () => {
    expect(normalizeConfig({ uiScale: 150 }).uiScale).toBe(150)
    expect(normalizeConfig({ uiScale: 80 }).uiScale).toBe(80)
    expect(normalizeConfig({ uiScale: 200 }).uiScale).toBe(200)
    expect(normalizeConfig({ uiScale: -5 }).uiScale).toBe(100)
    expect(normalizeConfig({ uiScale: 1e9 }).uiScale).toBe(100)
    expect(normalizeConfig({ uiScale: 'abc' }).uiScale).toBe(100)
  })

  it('draftTtlDays: keeps the option set, falls back to 3', () => {
    for (const d of [1, 2, 3, 7, 30, 365]) {
      expect(normalizeConfig({ draftTtlDays: d }).draftTtlDays).toBe(d)
    }
    expect(normalizeConfig({ draftTtlDays: 999 }).draftTtlDays).toBe(3)
    expect(normalizeConfig({ draftTtlDays: '30' }).draftTtlDays).toBe(30)
    expect(normalizeConfig({}).draftTtlDays).toBe(3)
  })

  it('indentSize: keeps {2,4,6,8}, falls back to 2', () => {
    expect(normalizeConfig({ indentSize: 6 }).indentSize).toBe(6)
    expect(normalizeConfig({ indentSize: '4' }).indentSize).toBe(4)
    expect(normalizeConfig({ indentSize: 3 }).indentSize).toBe(2)
    expect(normalizeConfig({ indentSize: 'abc' }).indentSize).toBe(2)
    expect(normalizeConfig({}).indentSize).toBe(2)
  })

  it('editorLineHeight: keeps 1.2-2.4, falls back to 1.7', () => {
    expect(normalizeConfig({ editorLineHeight: 2 }).editorLineHeight).toBe(2)
    expect(normalizeConfig({ editorLineHeight: '1.5' }).editorLineHeight).toBe(1.5)
    expect(normalizeConfig({ editorLineHeight: 9 }).editorLineHeight).toBe(1.7)
    expect(normalizeConfig({ editorLineHeight: 0.5 }).editorLineHeight).toBe(1.7)
  })

  it('editorPadding: keeps 8-48, falls back to 24', () => {
    expect(normalizeConfig({ editorPadding: 40 }).editorPadding).toBe(40)
    expect(normalizeConfig({ editorPadding: '30' }).editorPadding).toBe(30)
    expect(normalizeConfig({ editorPadding: 999 }).editorPadding).toBe(24)
    expect(normalizeConfig({ editorPadding: 4 }).editorPadding).toBe(24)
  })
})

describe('normalizeConfig: 布尔字段（=== true / !== false 模式输出必为 boolean）', () => {
  it('strict-true fields default to false for any non-true value', () => {
    for (const field of ['alwaysOnTop', 'fontSplit', 'autoLaunch', 'autoLaunchHidden', 'showSystemWindow', 'blurToHide', 'showLineNumbers', 'typoraBlankLine', 'showMinimap', 'showDebugTab', 'enableSequenceSuggestion', 'seqAcceptOnEnter'] as const) {
      expect(normalizeConfig({ [field]: 'true' })[field], field).toBe(false)
      expect(normalizeConfig({ [field]: 1 })[field], field).toBe(false)
      expect(normalizeConfig({})[field], `${field} missing`).toBe(false)
      expect(normalizeConfig({ [field]: true })[field], `${field} true`).toBe(true)
    }
  })

  it('lenient-true fields default to true for any non-false value', () => {
    // 既有口径：!== false —— 非 false 的一切（含 'false' 字符串、0、null）都给 true。
    expect(normalizeConfig({ seqAcceptOnTab: 'false' }).seqAcceptOnTab).toBe(true)
    expect(normalizeConfig({ seqAcceptOnTab: 0 }).seqAcceptOnTab).toBe(true)
    expect(normalizeConfig({}).seqAcceptOnTab).toBe(true)
    expect(normalizeConfig({ seqAcceptOnTab: false }).seqAcceptOnTab).toBe(false)
  })

  it('copyPath navbar button defaults hidden even for truthy non-true values', () => {
    expect(normalizeConfig({ navbarButtons: { copyPath: 'yes' } }).navbarButtons!.copyPath).toBe(false)
    expect(normalizeConfig({ navbarButtons: { copyPath: 1 } }).navbarButtons!.copyPath).toBe(false)
    expect(normalizeConfig({ navbarButtons: { copyPath: true } }).navbarButtons!.copyPath).toBe(true)
  })
})

describe('normalizeConfig: 枚举字段', () => {
  it('language: keeps supported values, defaults unknown / non-string', () => {
    expect(normalizeConfig({ language: 'en' }).language).toBe('en')
    expect(normalizeConfig({ language: 'pt-BR' }).language).toBe('pt-BR')
    expect(normalizeConfig({ language: 'xx-XX' }).language).toBe('zh-CN')
    expect(normalizeConfig({ language: 42 }).language).toBe('zh-CN')
    expect(normalizeConfig({}).language).toBe('zh-CN')
  })

  it('indentType / lineNumberMode / linkClickBehavior / closeLastWindowBehavior', () => {
    expect(normalizeConfig({ indentType: 'tab' }).indentType).toBe('tab')
    expect(normalizeConfig({ indentType: 'diamonds' }).indentType).toBe('space')
    expect(normalizeConfig({ indentType: 42 }).indentType).toBe('space')
    expect(normalizeConfig({ lineNumberMode: 'visual' }).lineNumberMode).toBe('visual')
    expect(normalizeConfig({ lineNumberMode: 'nope' }).lineNumberMode).toBe('logical')
    expect(normalizeConfig({ linkClickBehavior: 'ask' }).linkClickBehavior).toBe('ask')
    expect(normalizeConfig({ linkClickBehavior: 'nope' }).linkClickBehavior).toBe('direct')
    expect(normalizeConfig({ closeLastWindowBehavior: 'quit' }).closeLastWindowBehavior).toBe('quit')
    expect(normalizeConfig({ closeLastWindowBehavior: 'nope' }).closeLastWindowBehavior).toBe('hide')
  })
})

describe('normalizeConfig: windowBounds（嵌套结构，加固后坐标也过类型闸）', () => {
  it('keeps a valid windowBounds', () => {
    expect(normalizeConfig({ windowBounds: { x: 10, y: 20, width: 800, height: 600 } }).windowBounds)
      .toEqual({ x: 10, y: 20, width: 800, height: 600 })
  })

  it('drops windowBounds that are too small or non-object', () => {
    expect(normalizeConfig({ windowBounds: { x: 0, y: 0, width: 10, height: 10 } }).windowBounds).toBeUndefined()
    expect(normalizeConfig({ windowBounds: 42 }).windowBounds).toBeUndefined()
    expect(normalizeConfig({ windowBounds: 'x' }).windowBounds).toBeUndefined()
    expect(normalizeConfig({}).windowBounds).toBeUndefined()
  })

  // ---- 加固新增：x/y 非有限数值 → 整个 windowBounds 回落（加固前透传 'abc'） ----
  it('drops windowBounds with non-finite x or y (was passed through)', () => {
    expect(normalizeConfig({ windowBounds: { x: '10', y: 0, width: 800, height: 600 } }).windowBounds).toBeUndefined()
    expect(normalizeConfig({ windowBounds: { x: null, y: 0, width: 800, height: 600 } }).windowBounds).toBeUndefined()
    expect(normalizeConfig({ windowBounds: { x: 0, y: {}, width: 800, height: 600 } }).windowBounds).toBeUndefined()
  })

  it('keeps negative / fractional x and y (screen coordinates)', () => {
    expect(normalizeConfig({ windowBounds: { x: -1920, y: -10.5, width: 800, height: 600 } }).windowBounds)
      .toEqual({ x: -1920, y: -10.5, width: 800, height: 600 })
  })
})

describe('normalizeConfig: navbarButtons / fileAssociationGroups / defaultWorkspaceId', () => {
  it('backfills missing navbarButtons keys with their defaults', () => {
    const nb = normalizeConfig({ navbarButtons: { pin: false } }).navbarButtons!
    expect(nb).toEqual({
      pin: false, color: true, newBtn: true, copy: true, notes: true, settings: true,
      recentFiles: true, copyPath: false,
    })
  })

  it('tolerates a non-object navbarButtons (output stays a valid 8-key object)', () => {
    for (const bad of ['x', 42, null, true, [1]]) {
      const nb = normalizeConfig({ navbarButtons: bad }).navbarButtons!
      expect(nb).toEqual({
        pin: true, color: true, newBtn: true, copy: true, notes: true, settings: true,
        recentFiles: true, copyPath: false,
      })
    }
  })

  it('filters non-string fileAssociationGroups entries and defaults non-arrays', () => {
    expect(normalizeConfig({ fileAssociationGroups: ['.md', '.txt'] }).fileAssociationGroups).toEqual(['.md', '.txt'])
    expect(normalizeConfig({ fileAssociationGroups: ['.md', 1, null] }).fileAssociationGroups).toEqual(['.md'])
    expect(normalizeConfig({ fileAssociationGroups: 'x' }).fileAssociationGroups).toEqual([])
    expect(normalizeConfig({ fileAssociationGroups: 42 }).fileAssociationGroups).toEqual([])
    expect(normalizeConfig({}).fileAssociationGroups).toEqual([])
  })

  it('defaults non-string defaultWorkspaceId to empty string', () => {
    expect(normalizeConfig({ defaultWorkspaceId: 'ws-1' }).defaultWorkspaceId).toBe('ws-1')
    expect(normalizeConfig({ defaultWorkspaceId: 42 }).defaultWorkspaceId).toBe('')
    expect(normalizeConfig({}).defaultWorkspaceId).toBe('')
  })
})

describe('normalizeConfig: 性质——任意坏 shape 的输出必过 validateAppConfig 闸门', () => {
  // 这是「readConfig() 输出必然过闸、writeConfig 永不因旧配置坏值抛错」的
  // 单元级锁定：加固前顶层 shortcut 透传坏值（42 等），输出过不了字符串闸。
  const badShapes: unknown[] = [
    {},
    { shortcut: 42 },
    { shortcut: true },
    { shortcut: {} },
    { fontSize: 999, uiScale: -5, draftTtlDays: 999 },
    { windowBounds: { x: 'abc', y: null, width: 800, height: 600 } },
    { navbarButtons: 'x', fileAssociationGroups: 42, defaultWorkspaceId: 7 },
    { alwaysOnTop: 'yes', fontEn: 5, language: 9, indentType: 'diamonds' },
    [1, 2, 3],
    'a string',
    42,
    true,
  ]

  for (const [i, bad] of badShapes.entries()) {
    it(`normalized output of bad shape #${i} (${JSON.stringify(bad) ?? String(bad)}) passes the gate`, () => {
      const out = normalizeConfig(bad as any)
      const gate = validateAppConfig(out)
      expect(gate.ok, JSON.stringify(gate.issues)).toBe(true)
    })
  }

  it('defaultConfig() output passes the gate too', () => {
    expect(validateAppConfig(defaultConfig()).ok).toBe(true)
  })
})

// ============================================================================
// ★ Batch 4 路 F1（M2 遗留 §四.6 口径差锁定，不改行为）：copyOnHide /
//   autoLoadHeavy 读盘端容错 `!== false` 口径 —— 缺键 / undefined / 坏值一律
//   视为开启，仅显式 false 关闭。与写盘端严格 `=== true`（settings-ipc.test.ts
//   锁定）互补构成有意口径差：旧 config / 缺省分支不落该键，读盘端兜底默认开。
// ============================================================================

describe('normalizeConfig: ★ 路 F1 copyOnHide / autoLoadHeavy 读盘容错口径（!== false）', () => {
  it('copyOnHide 缺键 → true（默认开；旧 config / 缺省分支不落该键）', () => {
    expect(normalizeConfig({}).copyOnHide).toBe(true)
  })

  it('copyOnHide 显式 false → false（唯一关闭形态）', () => {
    expect(normalizeConfig({ copyOnHide: false }).copyOnHide).toBe(false)
  })

  it('copyOnHide undefined / 非布尔坏值 → true（容错：仅显式 false 关）', () => {
    expect(normalizeConfig({ copyOnHide: undefined }).copyOnHide).toBe(true)
    expect(normalizeConfig({ copyOnHide: 'no' }).copyOnHide).toBe(true)
    expect(normalizeConfig({ copyOnHide: 0 }).copyOnHide).toBe(true)
  })

  it('autoLoadHeavy 同型容错：缺键 / 坏值 → true，显式 false → false', () => {
    expect(normalizeConfig({}).autoLoadHeavy).toBe(true)
    expect(normalizeConfig({ autoLoadHeavy: false }).autoLoadHeavy).toBe(false)
    expect(normalizeConfig({ autoLoadHeavy: 'no' }).autoLoadHeavy).toBe(true)
  })

  it('shouldCopyOnHide 谓词同口径：缺配置 / 缺键 → true，显式 false → false', () => {
    expect(shouldCopyOnHide(undefined)).toBe(true)
    expect(shouldCopyOnHide(null)).toBe(true)
    expect(shouldCopyOnHide({})).toBe(true)
    expect(shouldCopyOnHide({ copyOnHide: false })).toBe(false)
    expect(shouldCopyOnHide({ copyOnHide: true })).toBe(true)
  })
})