// ============================================================================
// config-store-hardening.test.ts -- StorePort 设置存储层的加固回归（M1 收尾，
// 第二轮对抗审查问题 1 / 2 / 5 的集成级锁定）。
//
// 与 config-store.test.ts（既有，只读）的分工：既有文件锁定收敛轮的行为契约
// （默认分支形态、单字段白名单、schema 闸拒绝、2 空格缩进、legacy 兼容）；
// 本文件锁定加固后的新口径：
//   1. 坏配置容错：磁盘 shortcut: 42 / fontSize: 999 等坏值，readConfig 规范化
//      回落，后续任何设置写入照常落盘（恢复不低于重构前 a87c8df 的容错面）；
//   2. 整对象写夹带拦截：set('config', {...base, evilKey, 越界值}) 先
//      normalizeConfig 再过严格闸，未知键 / 越界值不得落盘；
//   3. 原子写：临时文件 -> fsync -> rename；失败时旧文件完好、目录无 .tmp 残留。
//
// 磁盘 oracle 与既有测试一致：断言直接读 config.json 的字节，不信 store 回声。
// 反自证：shortcut 坏值系列、夹带拦截、原子写失败路径在加固前的实现
// （2f4f425：裸 writeFileSync、无 strict 闸、顶层 shortcut 透传）上会变红。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConfigStore, type ConfigStore } from './config-store'
import { DEFAULT_SHORTCUT } from './config-normalize'
import { validateAppConfig } from '../../../core/config/schema'

let tmpDir: string
let configPath: string
let store: ConfigStore

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oncepad-hardening-'))
  configPath = path.join(tmpDir, 'config.json')
  store = createConfigStore({ configPath })
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function diskExists(): boolean {
  return fs.existsSync(configPath)
}

function readDisk(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
}

function writeDiskRaw(obj: unknown): void {
  fs.writeFileSync(configPath, JSON.stringify(obj, null, 2))
}

/** 目录里除 config.json 之外的残留文件（原子写失败后必须为空） */
function strayFiles(): string[] {
  return fs.readdirSync(tmpDir).filter((f) => f !== 'config.json')
}

describe('hardening: 坏配置读回（readConfig 规范化，不透传坏值）', () => {
  it('disk fontSize: 999 reads back as 14 (range fallback pinned)', () => {
    writeDiskRaw({ fontSize: 999 })
    expect(store.readConfig().fontSize).toBe(14)
  })

  it('disk shortcut: 42 reads back as the default shortcut (was passed through)', () => {
    writeDiskRaw({ shortcut: 42 })
    expect(store.readConfig().shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('disk shortcut: true / {} read back as the default shortcut', () => {
    writeDiskRaw({ shortcut: true })
    expect(store.readConfig().shortcut).toBe(DEFAULT_SHORTCUT)
    writeDiskRaw({ shortcut: {} })
    expect(store.readConfig().shortcut).toBe(DEFAULT_SHORTCUT)
  })

  it('readConfig() output passes the STRICT gate (no unknown keys, all fields valid)', () => {
    // 坏 shape 磁盘内容 -> readConfig -> 输出必须过严格模式闸门。
    writeDiskRaw({ evilKey: 'x', shortcut: 42, fontSize: 999 })
    const gate = validateAppConfig(store.readConfig(), { strict: true })
    expect(gate.ok, JSON.stringify(gate.issues)).toBe(true)
  })
})

describe('hardening: 坏配置下的后续写入不失效（问题 1 的回归）', () => {
  it('with a corrupt shortcut on disk, single-field writes still persist', async () => {
    // 加固前：readConfig 透传 shortcut: 42 -> writeConfig 闸门拒（shortcut 必须
    // 字符串）-> set 返回 false，尺寸等设置静默丢失。加固后：坏值先被规范化，
    // 写入照常落盘。
    writeDiskRaw({ shortcut: 42, indentSize: 4 })
    const ok = await store.set('config.indentSize', 6)
    expect(ok).toBe(true)
    expect(readDisk().indentSize).toBe(6)
    expect(readDisk().shortcut).toBe(DEFAULT_SHORTCUT) // 42 已规范化为默认
  })

  it('with a corrupt shortcut on disk, the debounced whole-config save path does not throw', () => {
    // 模拟窗口尺寸防抖保存：readConfig -> 改 windowBounds -> writeConfig。
    writeDiskRaw({ shortcut: 42 })
    const cfg = store.readConfig()
    cfg.windowBounds = { x: 0, y: 0, width: 1280, height: 720 }
    expect(() => store.writeConfig(cfg)).not.toThrow()
    expect(readDisk().windowBounds).toEqual({ x: 0, y: 0, width: 1280, height: 720 })
  })

  it('read -> write round-trip on a corrupt file never throws', () => {
    writeDiskRaw({ shortcut: 42, fontSize: 'abc', uiScale: -5, fileAssociationGroups: 7 })
    expect(() => store.writeConfig(store.readConfig())).not.toThrow()
    expect(readDisk().fontSize).toBe(14)
    expect(readDisk().uiScale).toBe(100)
    expect(readDisk().fileAssociationGroups).toEqual([])
  })
})

describe('hardening: set("config", whole) cannot smuggle unknown keys or out-of-range values', () => {
  it('strips unknown keys and normalizes out-of-range values before landing on disk', async () => {
    const base = store.readConfig()
    const ok = await store.set('config', {
      ...base,
      evilKey: 'x',
      anotherEvil: { nested: true },
      fontSize: 1e9,
      uiScale: -5,
    } as never)
    // normalizeConfig 先行消化：未知键被剥、越界值回落 -> 写入成功
    expect(ok).toBe(true)
    const disk = readDisk()
    expect(disk.evilKey).toBeUndefined()
    expect(disk.anotherEvil).toBeUndefined()
    expect(disk.fontSize).toBe(14)
    expect(disk.uiScale).toBe(100)
  })

  it('writeConfig itself rejects an unknown key in strict mode (bypass attempt)', () => {
    // store.set('config') 走 normalize 先行；直接调 writeConfig 的旁路必须被
    // 严格闸拦下（注释「no way to bypass」的实质兑现）。
    const cfg = { ...store.readConfig(), evilKey: 'x' } as never
    expect(() => store.writeConfig(cfg)).toThrow(/schema gate/)
    expect(diskExists()).toBe(false)
  })

  it('writeConfig rejects out-of-range fontSize in strict mode', () => {
    const cfg = { ...store.readConfig(), fontSize: 999 } as never
    expect(() => store.writeConfig(cfg)).toThrow(/schema gate/)
    expect(diskExists()).toBe(false)
  })

  it('set("config", null) is refused and leaves no file', async () => {
    const ok = await store.set('config', null as never)
    expect(ok).toBe(false)
    expect(diskExists()).toBe(false)
  })
})

describe('hardening: atomic write (temp -> fsync -> rename)', () => {
  it('successful write leaves no stray temp files and 2-space JSON format', async () => {
    await store.set('config.indentSize', 8)
    expect(strayFiles()).toEqual([])
    const raw = fs.readFileSync(configPath, 'utf-8')
    expect(raw).toContain('\n  "indentSize": 8')
  })

  it('rename failure: throws, keeps the old file intact, cleans up the temp file', () => {
    // 先落一份已知良好的配置作「旧文件」
    writeDiskRaw({ indentSize: 4, language: 'en' })
    const before = fs.readFileSync(configPath, 'utf-8')

    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EPERM: simulated rename failure')
    })
    const cfg = store.readConfig()
    cfg.indentSize = 8
    expect(() => store.writeConfig(cfg)).toThrow(/simulated rename failure/)
    expect(spy).toHaveBeenCalled()
    // 旧文件完好 + 无 .tmp 残留
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(before)
    expect(strayFiles()).toEqual([])
  })

  it('fsync failure: throws, keeps the old file intact, cleans up the temp file', () => {
    writeDiskRaw({ indentSize: 4, language: 'en' })
    const before = fs.readFileSync(configPath, 'utf-8')

    const spy = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('EIO: simulated fsync failure')
    })
    const cfg = store.readConfig()
    cfg.indentSize = 6
    expect(() => store.writeConfig(cfg)).toThrow(/simulated fsync failure/)
    expect(spy).toHaveBeenCalled()
    expect(fs.readFileSync(configPath, 'utf-8')).toBe(before)
    expect(strayFiles()).toEqual([])
  })

  it('write failure midway (target is a directory): throws, no stray temp files', () => {
    // 不依赖 spy 的真实失败路径：rename 的目标是一个已存在的目录 -> EPERM/EISDIR
    const dirStore = createConfigStore({ configPath: tmpDir })
    expect(() => dirStore.writeConfig(dirStore.readConfig())).toThrow()
    expect(strayFiles()).toEqual([])
  })
})