// ============================================================================
// ipc-assets.test.ts —— assets IPC 三个处理函数（M3-a，方案 §1.3 / 任务书 §3.4）
//
// 测抽出的纯处理函数（handleAssetSave / handleAssetList / handleAssetDelete）
// + registerAssetsIpc 的通道注册（假 registerIpc 捕获），覆盖：
//   - 归属规则：noteId 优先内部图库；仅 docPath 走 <docDir>/assets/；都空 INVALID_ARG
//   - 重名加序号（-1、-2…）
//   - baseName 清洗（去分隔符 / 只留安全字符 / 空则 image）
//   - 只读目录降级：docOps 抛错且 errno 非 ENOSPC（含 ENOENT——Node v24
//     recursive mkdir 在只读文件系统上抛 ENOENT 而非 EROFS）→ 内部图库 +
//     fallback:'READONLY_DIR'，内部 key = 'ext-' + sha256(docPath).slice(0,16)；
//     ENOSPC（磁盘满）不降级
//   - 大小上限 20 MB → TOO_LARGE（不进任何写路径）
//   - 参数校验：data 类型 / ext 白名单 / noteId 格式；失败一律 success:false + code 不抛
//   - 通道注册：assets:save / assets:list / assets:delete
//   - defaultDocOps.writeFileAtomic：rename 失败时清理临时文件残留（P3-3）
//   - preload 与 types.d.ts 的契约面（源码断言）
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  registerAssetsIpc,
  handleAssetSave,
  handleAssetList,
  handleAssetDelete,
  defaultDocOps,
  MAX_ASSET_BYTES,
  type DocWriteOps,
} from './ipc-assets'
import type { AssetStorePort } from '../../../core/kernel/ports/assets'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..', '..') // 仓库根（wt/）

// ============================================================================
// 假 store / 假 docOps
// ============================================================================

function fakeStore(overrides: Partial<AssetStorePort> = {}): AssetStorePort {
  return {
    saveAsset: vi.fn(async () => ({ success: true as const, uri: 'oncepad-img://note/fake/1734612345678-a1b2c3d4.png' })),
    loadAsset: vi.fn(async () => null),
    listAssets: vi.fn(async () => [] as string[]),
    deleteAsset: vi.fn(async () => false),
    ...overrides,
  }
}

function throwingDocOps(code: string, which: 'mkdirp' | 'writeFileAtomic' = 'mkdirp'): DocWriteOps {
  const err = Object.assign(new Error(code), { code })
  return {
    mkdirp: which === 'mkdirp' ? vi.fn(async () => { throw err }) : vi.fn(async () => {}),
    exists: vi.fn(async () => false),
    writeFileAtomic: which === 'writeFileAtomic' ? vi.fn(async () => { throw err }) : vi.fn(async () => {}),
  }
}

let tmp: string
beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-ipc-assets-'))
})
afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true })
})

// ============================================================================
// 归属规则
// ============================================================================

describe('handleAssetSave — 归属规则', () => {
  it('noteId 非空 → 内部图库，返回 uri 且 ref = uri，不碰 docOps', async () => {
    const store = fakeStore()
    const docOps = throwingDocOps('EACCES') // 若被调用会抛错，反证未走 doc 分支
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: null, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.uri).toBe('oncepad-img://note/fake/1734612345678-a1b2c3d4.png')
    expect(r.ref).toBe(r.uri)
    expect(store.saveAsset).toHaveBeenCalledWith('note1', PNG_BYTES, 'png')
    expect(docOps.mkdirp).not.toHaveBeenCalled()
  })

  it('noteId 与 docPath 都非空 → noteId 优先（内部图库）', async () => {
    const store = fakeStore()
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: path.join(tmp, 'doc.md'), data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store },
    )
    expect(r.success).toBe(true)
    expect(store.saveAsset).toHaveBeenCalledWith('note1', PNG_BYTES, 'png')
  })

  it('仅 docPath → 写 <docDir>/assets/<base>.<ext>，返回 relPath 且 ref = relPath', async () => {
    const docDir = path.join(tmp, 'doc', 'notes')
    await fsp.mkdir(docDir, { recursive: true })
    const docPath = path.join(docDir, 'a.md')
    const store = fakeStore()
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'photo' },
      { store },
    )
    expect(r.success).toBe(true)
    expect(r.relPath).toMatch(/^assets\/[^/]+\.png$/)
    expect(r.ref).toBe(r.relPath)
    expect(r.uri).toBeUndefined()
    // 文件真实落在 <docDir>/assets/（relPath 已含 'assets/' 前缀，不再重复拼）
    const file = path.join(docDir, r.relPath as string)
    expect(new Uint8Array(await fsp.readFile(file))).toEqual(PNG_BYTES)
    expect(store.saveAsset).not.toHaveBeenCalled()
  })

  it('两者都空（null）→ INVALID_ARG', async () => {
    const store = fakeStore()
    const r = await handleAssetSave(
      { noteId: null, docPath: null, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store },
    )
    expect(r).toEqual({ success: false, code: 'INVALID_ARG' })
    expect(store.saveAsset).not.toHaveBeenCalled()
  })

  it('两者都空（空串）→ INVALID_ARG', async () => {
    const r = await handleAssetSave(
      { noteId: '', docPath: '', data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store: fakeStore() },
    )
    expect(r).toEqual({ success: false, code: 'INVALID_ARG' })
  })

  it('req 非对象 → INVALID_ARG 不抛', async () => {
    for (const bad of [null, undefined, 'string', 42]) {
      const r = await handleAssetSave(bad, { store: fakeStore() })
      expect(r).toEqual({ success: false, code: 'INVALID_ARG' })
    }
  })
})

// ============================================================================
// doc 分支：重名序号与 baseName 清洗
// ============================================================================

describe('handleAssetSave — doc 分支细节', () => {
  it('重名加序号：已存在 image.png → 新文件 image-1.png，再存 image-2.png', async () => {
    const docDir = path.join(tmp, 'doc')
    await fsp.mkdir(path.join(docDir, 'assets'), { recursive: true })
    await fsp.writeFile(path.join(docDir, 'assets', 'image.png'), 'existing')
    const docPath = path.join(docDir, 'a.md')
    const store = fakeStore()
    const req = { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'image' }

    const r1 = await handleAssetSave(req, { store })
    expect(r1.relPath).toBe('assets/image-1.png')
    const r2 = await handleAssetSave(req, { store })
    expect(r2.relPath).toBe('assets/image-2.png')
    // 原文件未被覆盖
    expect(await fsp.readFile(path.join(docDir, 'assets', 'image.png'), 'utf-8')).toBe('existing')
  })

  it('baseName 清洗：去路径分隔符，只留 [A-Za-z0-9._-]，不逃逸 assets/', async () => {
    const docDir = path.join(tmp, 'doc')
    await fsp.mkdir(docDir, { recursive: true })
    const docPath = path.join(docDir, 'a.md')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: '../../evil name/x' },
      { store: fakeStore() },
    )
    expect(r.success).toBe(true)
    const rel = r.relPath as string
    // 清洗后无路径分隔符（无法逃逸 assets/）；'..' 子串作为文件名一部分是安全的。
    expect(rel).toMatch(/^assets\/[^/\\]+$/)
    const file = path.join(docDir, rel)
    expect(file.startsWith(path.join(docDir, 'assets') + path.sep)).toBe(true)
    expect(await fsp.access(file).then(() => true, () => false)).toBe(true)
  })

  it('baseName 空 / 纯分隔符 → 回退 image', async () => {
    const docDir = path.join(tmp, 'doc')
    await fsp.mkdir(docDir, { recursive: true })
    const docPath = path.join(docDir, 'a.md')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: '///' },
      { store: fakeStore() },
    )
    expect(r.relPath).toMatch(/^assets\/image(-\d+)?\.png$/)
  })

  it('baseName 超 64 字符 → 截断到 64', async () => {
    const docDir = path.join(tmp, 'doc')
    await fsp.mkdir(docDir, { recursive: true })
    const docPath = path.join(docDir, 'a.md')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'a'.repeat(100) },
      { store: fakeStore() },
    )
    const rel = r.relPath as string
    const stem = rel.replace(/^assets\//, '').replace(/(-\d+)?\.png$/, '')
    expect(stem.length).toBeLessThanOrEqual(64)
  })
})

// ============================================================================
// 只读目录降级
// ============================================================================

describe('handleAssetSave — 只读目录降级', () => {
  it('mkdir EACCES → 降级内部图库 + fallback READONLY_DIR，内部 key = ext-<sha256前16>', async () => {
    const docPath = path.join(tmp, 'readonly', 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('EACCES', 'mkdirp')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.fallback).toBe('READONLY_DIR')
    expect(r.uri).toBe('oncepad-img://note/fake/1734612345678-a1b2c3d4.png')
    expect(r.ref).toBe(r.uri)
    const expectedKey = 'ext-' + crypto.createHash('sha256').update(docPath).digest('hex').slice(0, 16)
    expect(store.saveAsset).toHaveBeenCalledWith(expectedKey, PNG_BYTES, 'png')
  })

  it('writeFile EPERM → 同样降级', async () => {
    const docPath = path.join(tmp, 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('EPERM', 'writeFileAtomic')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.fallback).toBe('READONLY_DIR')
    expect(r.success).toBe(true)
  })

  it('EROFS → 同样降级', async () => {
    const docPath = path.join(tmp, 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('EROFS', 'mkdirp')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.fallback).toBe('READONLY_DIR')
  })

  // L2-6 回归：Node v24 的 recursive mkdir 在只读文件系统上抛 ENOENT（而非 EROFS），
  // 必须同样降级内部图库，不得 fail('ENOENT') 绕过降级分支。
  it('mkdir ENOENT（recursive mkdir 在只读文件系统上的实测错误码）→ 同样降级', async () => {
    const docPath = path.join(tmp, 'readonly', 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('ENOENT', 'mkdirp')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.fallback).toBe('READONLY_DIR')
    expect(r.uri).toBe('oncepad-img://note/fake/1734612345678-a1b2c3d4.png')
    expect(r.ref).toBe(r.uri)
    const expectedKey = 'ext-' + crypto.createHash('sha256').update(docPath).digest('hex').slice(0, 16)
    expect(store.saveAsset).toHaveBeenCalledWith(expectedKey, PNG_BYTES, 'png')
  })

  it('writeFile ENOENT → 同样降级', async () => {
    const docPath = path.join(tmp, 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('ENOENT', 'writeFileAtomic')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.fallback).toBe('READONLY_DIR')
    expect(r.success).toBe(true)
  })

  it('ENOSPC → 不降级，success:false + code，store 未被调', async () => {
    const docPath = path.join(tmp, 'doc.md')
    const store = fakeStore()
    const docOps = throwingDocOps('ENOSPC', 'mkdirp')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r).toEqual({ success: false, code: 'ENOSPC' })
    expect(store.saveAsset).not.toHaveBeenCalled()
  })

  it('降级时内部图库也失败 → success:false + 降级的 code', async () => {
    const docPath = path.join(tmp, 'doc.md')
    const store = fakeStore({
      // ★ Batch 4 路 F2：as const 防 code 被 TS 推断为 string（兼容收紧后的封闭联合
      //   AssetSaveFailCode；纯类型层面，断言与运行时行为零变化）。
      saveAsset: vi.fn(async () => ({ success: false as const, code: 'EACCES' as const })),
    })
    const docOps = throwingDocOps('EACCES', 'mkdirp')
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r).toEqual({ success: false, code: 'EACCES' })
  })
})

// ============================================================================
// ★ Batch 4 路 F1（M3 遗留 §五「相对 docPath 会在 cwd 建 assets」）：
//   docPath 形态闸 —— 非绝对 / UNC 降级内部图库，不进入写盘路径
// ============================================================================

describe('handleAssetSave — ★ 路 F1：docPath 形态闸（相对路径 / UNC 降级）', () => {
  it('相对 docPath → 降级内部图库（docOps 零调用），无 READONLY_DIR 标签', async () => {
    const store = fakeStore()
    // 若误入写盘路径会抛错，反证未触盘
    const docOps = throwingDocOps('EACCES')
    const r = await handleAssetSave(
      { noteId: null, docPath: 'relative/doc.md', data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.uri).toBe('oncepad-img://note/fake/1734612345678-a1b2c3d4.png')
    expect(r.ref).toBe(r.uri)
    // 路径形态降级 ≠ 目录只读降级：不打 fallback 标签（渲染层无提示静默插入）
    expect(r.fallback).toBeUndefined()
    const expectedKey =
      'ext-' + crypto.createHash('sha256').update('relative/doc.md').digest('hex').slice(0, 16)
    expect(store.saveAsset).toHaveBeenCalledWith(expectedKey, PNG_BYTES, 'png')
    expect(docOps.mkdirp).not.toHaveBeenCalled()
    expect(docOps.writeFileAtomic).not.toHaveBeenCalled()
  })

  it('UNC docPath（Windows \\\\server\\share 形态）→ 降级，不触盘（防 SMB 出站）', async () => {
    const store = fakeStore()
    const docOps = throwingDocOps('EACCES')
    const r = await handleAssetSave(
      { noteId: null, docPath: '\\\\server\\share\\doc.md', data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.fallback).toBeUndefined()
    expect(docOps.mkdirp).not.toHaveBeenCalled()
    expect(store.saveAsset).toHaveBeenCalled()
  })

  it('UNC docPath（//server/share 形态，POSIX 下 isAbsolute 亦 true）→ 同样降级', async () => {
    const store = fakeStore()
    const docOps = throwingDocOps('EACCES')
    const r = await handleAssetSave(
      { noteId: null, docPath: '//server/share/doc.md', data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r.success).toBe(true)
    expect(r.fallback).toBeUndefined()
    expect(docOps.mkdirp).not.toHaveBeenCalled()
  })

  it('真实绝对路径（tmp 目录，平台无关）→ 正常走 doc 写盘路径（不误伤）', async () => {
    const docDir = path.join(tmp, 'doc')
    await fsp.mkdir(docDir, { recursive: true })
    const docPath = path.join(docDir, 'a.md')
    expect(path.isAbsolute(docPath)).toBe(true) // 前提：tmp 是绝对路径
    const r = await handleAssetSave(
      { noteId: null, docPath, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store: fakeStore() },
    )
    expect(r.success).toBe(true)
    expect(r.relPath).toMatch(/^assets\/x\.png$/)
    expect(r.uri).toBeUndefined()
  })

  it('路径形态降级时内部图库也失败 → success:false + code', async () => {
    const store = fakeStore({
      // ★ Batch 4 路 F2：as const 防 code 被 TS 推断为 string（兼容收紧后的封闭联合
      //   AssetSaveFailCode；纯类型层面，断言与运行时行为零变化）。
      saveAsset: vi.fn(async () => ({ success: false as const, code: 'EACCES' as const })),
    })
    const r = await handleAssetSave(
      { noteId: null, docPath: 'rel/a.md', data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store },
    )
    expect(r).toEqual({ success: false, code: 'EACCES' })
  })
})

// ============================================================================
// defaultDocOps.writeFileAtomic —— 真实 fs 原子写与残留清理（P3-3）
// ============================================================================

describe('defaultDocOps.writeFileAtomic — 残留清理（P3-3）', () => {
  it('rename 失败（目标为已存在目录）→ 抛错且无 .oncepad-tmp-* 残留', async () => {
    const dir = path.join(tmp, 'atomic')
    await fsp.mkdir(dir, { recursive: true })
    const target = path.join(dir, 'a.png')
    // 目标位置是已存在目录 → rename 必失败（Windows EPERM / Linux EISDIR）。
    await fsp.mkdir(target)
    await expect(defaultDocOps.writeFileAtomic(target, PNG_BYTES)).rejects.toThrow()
    const entries = await fsp.readdir(dir)
    expect(entries.filter((n) => n.includes('.oncepad-tmp-'))).toEqual([])
    expect(entries).toEqual(['a.png'])
  })

  it('正常路径 → 写入成功且无残留', async () => {
    const target = path.join(tmp, 'ok.png')
    await defaultDocOps.writeFileAtomic(target, PNG_BYTES)
    expect(new Uint8Array(await fsp.readFile(target))).toEqual(PNG_BYTES)
    expect(await fsp.readdir(tmp)).toEqual(['ok.png'])
  })
})

// ============================================================================
// 大小上限与参数校验
// ============================================================================

describe('handleAssetSave — 大小上限与参数校验', () => {
  it('超过 20 MB → TOO_LARGE，不进任何写路径', async () => {
    const store = fakeStore()
    const docOps = throwingDocOps('EACCES')
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: null, data: new Uint8Array(MAX_ASSET_BYTES + 1), ext: 'png', baseName: 'x' },
      { store, docOps },
    )
    expect(r).toEqual({ success: false, code: 'TOO_LARGE' })
    expect(store.saveAsset).not.toHaveBeenCalled()
    expect(docOps.mkdirp).not.toHaveBeenCalled()
  })

  it('data 非 Uint8Array（字符串 / 普通对象）→ INVALID_ARG', async () => {
    const store = fakeStore()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const bad of ['not-bytes', { length: 4 }, 123]) {
      const r = await handleAssetSave(
        { noteId: 'note1', docPath: null, data: bad as any, ext: 'png', baseName: 'x' },
        { store },
      )
      expect(r).toEqual({ success: false, code: 'INVALID_ARG' })
    }
    expect(store.saveAsset).not.toHaveBeenCalled()
  })

  it('data 为 Buffer（Uint8Array 子类）→ 放行', async () => {
    const store = fakeStore()
    const buf = Buffer.from(PNG_BYTES)
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: null, data: buf, ext: 'png', baseName: 'x' },
      { store },
    )
    expect(r.success).toBe(true)
    expect(store.saveAsset).toHaveBeenCalled()
  })

  it('非法 ext → UNSUPPORTED_TYPE', async () => {
    const store = fakeStore()
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: null, data: PNG_BYTES, ext: 'exe', baseName: 'x' },
      { store },
    )
    expect(r).toEqual({ success: false, code: 'UNSUPPORTED_TYPE' })
  })

  it('非法 noteId（含空格 / 斜杠 / 含点 / 超长）→ INVALID_ARG', async () => {
    const store = fakeStore()
    for (const noteId of ['a b', 'a/b', 'a.b', 'a'.repeat(65)]) {
      const r = await handleAssetSave(
        { noteId, docPath: null, data: PNG_BYTES, ext: 'png', baseName: 'x' },
        { store },
      )
      expect(r, `noteId=${noteId}`).toEqual({ success: false, code: 'INVALID_ARG' })
    }
    expect(store.saveAsset).not.toHaveBeenCalled()
  })

  it('内部图库 save 失败 → 透传 code，不抛', async () => {
    const store = fakeStore({
      // ★ Batch 4 路 F2：as const 防 code 被 TS 推断为 string（兼容收紧后的封闭联合
      //   AssetSaveFailCode；纯类型层面，断言与运行时行为零变化）。
      saveAsset: vi.fn(async () => ({ success: false as const, code: 'EACCES' as const })),
    })
    const r = await handleAssetSave(
      { noteId: 'note1', docPath: null, data: PNG_BYTES, ext: 'png', baseName: 'x' },
      { store },
    )
    expect(r).toEqual({ success: false, code: 'EACCES' })
  })
})

// ============================================================================
// list / delete
// ============================================================================

describe('handleAssetList / handleAssetDelete', () => {
  it('list：合法 noteId → 透传 store.listAssets', async () => {
    const store = fakeStore({ listAssets: vi.fn(async () => ['oncepad-img://note/n1/a.png']) })
    const r = await handleAssetList('n1', { store })
    expect(r).toEqual(['oncepad-img://note/n1/a.png'])
    expect(store.listAssets).toHaveBeenCalledWith('n1')
  })

  it('list：非法 noteId → [] 且 store 未被调', async () => {
    const store = fakeStore()
    expect(await handleAssetList('a b', { store })).toEqual([])
    expect(await handleAssetList('', { store })).toEqual([])
    expect(await handleAssetList(undefined, { store })).toEqual([])
    expect(store.listAssets).not.toHaveBeenCalled()
  })

  it('delete：透传 store.deleteAsset 结果', async () => {
    const ok = fakeStore({ deleteAsset: vi.fn(async () => true) })
    expect(await handleAssetDelete('oncepad-img://note/n1/a.png', { store: ok })).toBe(true)
    expect(ok.deleteAsset).toHaveBeenCalledWith('oncepad-img://note/n1/a.png')
  })

  it('delete：store 返回 false（doc URI / 不存在）→ false', async () => {
    expect(await handleAssetDelete('oncepad-img://doc/x', { store: fakeStore() })).toBe(false)
  })

  it('delete：非字符串 → false 不抛', async () => {
    expect(await handleAssetDelete(undefined, { store: fakeStore() })).toBe(false)
    expect(await handleAssetDelete('', { store: fakeStore() })).toBe(false)
  })
})

// ============================================================================
// 通道注册
// ============================================================================

describe('registerAssetsIpc — 通道注册', () => {
  it('注册 assets:save / assets:list / assets:delete 三通道', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerAssetsIpc({
      store: fakeStore(),
      registerIpc: (channel, handler) => {
        handlers.set(channel, handler)
      },
    })
    expect([...handlers.keys()].sort()).toEqual(['assets:delete', 'assets:list', 'assets:save'])
  })

  it('save 通道 handler 透传到归属规则（异步返回 AssetSaveResult）', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const store = fakeStore()
    registerAssetsIpc({
      store,
      registerIpc: (channel, handler) => {
        handlers.set(channel, handler)
      },
    })
    const save = handlers.get('assets:save') as (e: unknown, req: unknown) => Promise<unknown>
    const r = (await save({}, { noteId: 'note1', docPath: null, data: PNG_BYTES, ext: 'png', baseName: 'x' })) as {
      success: boolean
    }
    expect(r.success).toBe(true)
    expect(store.saveAsset).toHaveBeenCalled()
  })
})

// ============================================================================
// preload 与 types.d.ts 契约面（源码断言）
// ============================================================================

describe('preload / types.d.ts 契约面', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.ts'), 'utf-8')
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'types.d.ts'), 'utf-8')

  it('preload 暴露 assets.save / assets.list / assets.delete 并打到对应通道', () => {
    expect(preloadSrc).toMatch(/assets\s*:\s*\{/)
    expect(preloadSrc).toContain("'assets:save'")
    expect(preloadSrc).toContain("'assets:list'")
    expect(preloadSrc).toContain("'assets:delete'")
  })

  it('types.d.ts 声明 AssetSaveRequest / AssetSaveResult / assets 端口', () => {
    expect(typesSrc).toMatch(/interface\s+AssetSaveRequest\b/)
    expect(typesSrc).toMatch(/interface\s+AssetSaveResult\b/)
    expect(typesSrc).toMatch(/assets\s*:\s*AssetsPort/)
  })

  it('AssetSaveResult 含契约字段 ref / uri / relPath / fallback / code', () => {
    expect(typesSrc).toMatch(/ref\?:\s*string/)
    expect(typesSrc).toMatch(/uri\?:\s*string/)
    expect(typesSrc).toMatch(/relPath\?:\s*string/)
    expect(typesSrc).toMatch(/fallback\?:\s*'READONLY_DIR'/)
    expect(typesSrc).toMatch(/'READONLY_DIR'/)
    expect(typesSrc).toMatch(/'TOO_LARGE'/)
    expect(typesSrc).toMatch(/'UNSUPPORTED_TYPE'/)
    expect(typesSrc).toMatch(/'INVALID_ARG'/)
  })
})
