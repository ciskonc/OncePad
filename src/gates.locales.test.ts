// ============================================================================
// gates.locales.test.ts —— check-locales.mjs 值非空门禁双向验证（M5 §7.2 / §9.1）
//
// CLI 子进程双向验证（不 import 脚本内部）：
//   - 现网 11 份 → 必须 PASS（exit 0）；
//   - 空串/纯空白/非字符串值夹具 → 必须 FAIL（exit 1，报出空值 key）。
// 经 CHECK_LOCALES_DIR 环境变量指向临时夹具目录（check-locales.mjs 支持）。
// ============================================================================

import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { vi, afterEach } from 'vitest'
import { createNativeT, NATIVE_DIALOG_LANGS, NATIVE_DIALOG_KEYS, lookupNativeValue } from '../electron/native-i18n'
import dialogs from '../electron/native-dialogs.json'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(__dirname, '..')
const SCRIPT = join(REPO, 'scripts', 'check-locales.mjs')

const fixtureRoots: string[] = []
afterAll(() => {
  for (const r of fixtureRoots) rmSync(r, { recursive: true, force: true })
})

function makeLocaleFixture (locales: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'oncepad-locales-'))
  fixtureRoots.push(root)
  for (const [name, data] of Object.entries(locales)) {
    writeFileSync(join(root, `${name}.json`), JSON.stringify(data))
  }
  return root
}

function runCheck (dir?: string): { status: number; output: string } {
  try {
    const output = execFileSync('node', [SCRIPT], {
      encoding: 'utf-8',
      env: { ...process.env, ...(dir ? { CHECK_LOCALES_DIR: dir } : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}

describe('check-locales —— 值非空门禁（M5 §7.2）', () => {
  it('现网 11 份语言包通过（exit 0）', () => {
    const r = runCheck()
    expect(r.status).toBe(0)
    expect(r.output).toContain('locale 校验通过')
  })

  it('空串 / 纯空白值夹具 → FAIL（exit 1，报出空值 key）', () => {
    const dir = makeLocaleFixture({
      de: { settings: { good: 'ok', empty: '', blank: '   ' } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(1)
    expect(r.output).toContain('空值')
    expect(r.output).toContain('empty')
    expect(r.output).toContain('blank')
  })

  it('非字符串值夹具 → FAIL', () => {
    const dir = makeLocaleFixture({
      de: { settings: { num: 123 } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(1)
    expect(r.output).toContain('空值')
  })

  it('全非空夹具 → PASS', () => {
    const dir = makeLocaleFixture({
      de: { settings: { a: 'x', b: 'y' } },
      en: { settings: { a: 'x', b: 'y' } },
    })
    const r = runCheck(dir)
    expect(r.status).toBe(0)
  })
})

// ============================================================================
// M7 D-M7-07：electron/native-dialogs.json（单文件 11 语嵌套）门禁
// ============================================================================

const LANGS = ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'zh-CN', 'zh-TW']

function makeNativeFixture (
  bundle: Record<string, unknown>,
  locales: Record<string, unknown> = { en: { a: 'x' }, de: { a: 'x' } },
): string {
  const root = mkdtempSync(join(tmpdir(), 'oncepad-native-'))
  fixtureRoots.push(root)
  writeFileSync(join(root, 'native-dialogs.json'), JSON.stringify(bundle))
  const localesDir = join(root, 'locales')
  mkdirSync(localesDir)
  for (const [name, data] of Object.entries(locales)) {
    writeFileSync(join(localesDir, `${name}.json`), JSON.stringify(data))
  }
  return root
}

function runCheckNative (root: string): { status: number; output: string } {
  try {
    const output = execFileSync('node', [SCRIPT], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        CHECK_LOCALES_DIR: join(root, 'locales'),
        CHECK_NATIVE_DIALOGS: join(root, 'native-dialogs.json'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}

describe('check-locales —— native-dialogs 门禁（M7 D-M7-07）', () => {
  it('现网 electron/native-dialogs.json 通过（11 语 × 键集合一致）', () => {
    const r = runCheck()
    expect(r.status).toBe(0)
    expect(r.output).toContain('native-dialogs 校验通过')
  })

  it('单语缺键 → FAIL', () => {
    const bundle: Record<string, Record<string, string>> = {
      en: { 'native.a': 'x', 'native.b': 'y' },
      de: { 'native.a': 'x' },
    }
    const r = runCheckNative(makeNativeFixture(bundle))
    expect(r.status).toBe(1)
    expect(r.output).toContain('native.b')
  })

  it('空值 → FAIL', () => {
    const bundle: Record<string, Record<string, string>> = {
      en: { 'native.a': 'x' },
      de: { 'native.a': '  ' },
    }
    const r = runCheckNative(makeNativeFixture(bundle))
    expect(r.status).toBe(1)
    expect(r.output).toContain('空值')
  })

  it('占位符不一致 → FAIL', () => {
    const bundle: Record<string, Record<string, string>> = {
      en: { 'native.a': 'hello {{name}}' },
      de: { 'native.a': 'hallo' },
    }
    const r = runCheckNative(makeNativeFixture(bundle))
    expect(r.status).toBe(1)
    expect(r.output).toContain('占位符')
  })

  it('语言集合与 locales 不一致（少一语）→ FAIL', () => {
    const bundle: Record<string, Record<string, string>> = {}
    for (const l of LANGS.slice(0, 10)) bundle[l] = { 'native.a': 'x' }
    const locales: Record<string, unknown> = {}
    for (const l of LANGS) locales[l] = { a: 'x' }
    const r = runCheckNative(makeNativeFixture(bundle, locales))
    expect(r.status).toBe(1)
  })
})

// ============================================================================
// M7 D-M7-07：electron/native-i18n 回落链（zh-CN 缺省 → en → 键名 + warn）
// ============================================================================

afterEach(() => {
  vi.restoreAllMocks()
})

describe('native-i18n —— 主进程原生文案表（M7 D-M7-07）', () => {
  it('单文件暴露 11 语', () => {
    expect(NATIVE_DIALOG_LANGS.sort()).toEqual(
      ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'zh-CN', 'zh-TW'].sort(),
    )
  })

  it('每语提供完整且非空的 native.* 键集（19 键）', () => {
    const langs = Object.keys(dialogs)
    expect(langs.length).toBe(11)
    for (const lang of langs) {
      const bundle = (dialogs as Record<string, Record<string, unknown>>)[lang]
      for (const key of NATIVE_DIALOG_KEYS) {
        const value = lookupNativeValue(bundle, key)
        expect(typeof value).toBe('string')
        expect((value as string).trim().length).toBeGreaterThan(0)
      }
    }
  })

  it('键前缀 native. 且含共享 filters 键', () => {
    for (const key of NATIVE_DIALOG_KEYS) expect(key.startsWith('native.')).toBe(true)
    expect(NATIVE_DIALOG_KEYS).toContain('native.filters.commonText')
    expect(NATIVE_DIALOG_KEYS).toContain('native.filters.allFiles')
    expect(NATIVE_DIALOG_KEYS).toContain('native.closeConfirm.title')
  })

  it('按 config.language 取值；空语言缺省 zh-CN', () => {
    expect(createNativeT(() => 'zh-CN')('native.contextMenu.cut')).toBe('剪切')
    expect(createNativeT(() => '')('native.contextMenu.selectAll')).toBe('全选')
  })

  it('未知语言回落 en；真实译文跨语言存在', () => {
    expect(createNativeT(() => 'xx-YY')('native.filters.allFiles')).toBe('All Files')
    expect(createNativeT(() => 'de')('native.tray.quit')).toBe('Beenden')
    expect(createNativeT(() => 'ru')('native.openDialog.title')).toBe('Открыть файл')
  })

  it('未知键：回显键名 + console.warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = createNativeT(() => 'zh-CN')
    expect(t('native.does.notExist')).toBe('native.does.notExist')
    expect(warn).toHaveBeenCalled()
    expect(String(warn.mock.calls[0][0])).toContain('native.does.notExist')
  })
})
