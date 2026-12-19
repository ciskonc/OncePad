// ============================================================================
// asset-store.test.ts —— 内部图库 AssetStorePort 实现（M3-a，方案 §1.1 / §1.3）
//
// 真实临时目录驱动（userDataDir = mkdtemp），覆盖：
//   - save → 落盘（字节一致）+ 返回 URI 可被 loadAsset 读回（契约闭环）
//   - 文件名形态 <时间戳>-<短随机>.<ext>，且匹配 parseImgUri 的安全字符集
//   - 原子写：save 后目录内不留任何临时文件
//   - 超限 20 MB → TOO_LARGE；非法 ext → UNSUPPORTED_TYPE；非法 noteId → INVALID_ARG
//   - ext 规范化（大小写 / 前导点）
//   - list：全部 URI / 空 / 目录不存在 / 非图片文件不列出（P3-4 扩展名过滤）
//   - delete：成功 / 重复删 / doc URI / 穿越 URI → false
//   - loadAsset：doc URI / 穿越 URI / 不存在 → null
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fsp from 'node:fs/promises'
import { createAssetStore, MAX_ASSET_BYTES } from './asset-store'
import { parseImgUri } from '../protocol/img-uri'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])

let userDataDir: string
let store: ReturnType<typeof createAssetStore>

beforeEach(async () => {
  userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-assets-'))
  store = createAssetStore(userDataDir)
})

afterEach(async () => {
  await fsp.rm(userDataDir, { recursive: true, force: true })
})

// ============================================================================
// save → 落盘 + 读回
// ============================================================================

describe('saveAsset → 落盘与读回', () => {
  it('save 成功 → uri 形如 oncepad-img://note/<noteId>/<file>，且文件真实落盘', async () => {
    const r = await store.saveAsset('note1', PNG_BYTES, 'png')
    expect(r.success).toBe(true)
    expect(r.uri).toMatch(/^oncepad-img:\/\/note\/note1\/[^/]+$/)
    // URI 可被 parseImgUri 解析为 note
    const parsed = parseImgUri(r.uri as string)
    expect(parsed.kind).toBe('note')
    if (parsed.kind !== 'note') return
    expect(parsed.noteId).toBe('note1')
    // 文件真实存在于 userData/assets/note1/<fileName>
    const file = path.join(userDataDir, 'assets', 'note1', parsed.fileName)
    expect(await fsExists(file)).toBe(true)
    expect(new Uint8Array(await fsp.readFile(file))).toEqual(PNG_BYTES)
  })

  it('save 后的 URI 可被 loadAsset 读回（字节一致）', async () => {
    const r = await store.saveAsset('note2', PNG_BYTES, 'jpg')
    expect(r.success).toBe(true)
    const bytes = await store.loadAsset(r.uri as string)
    expect(bytes).toEqual(PNG_BYTES)
  })

  it('文件名形态 <时间戳>-<短随机>.<ext> 且匹配安全字符集', async () => {
    const r = await store.saveAsset('note3', PNG_BYTES, 'webp')
    const parsed = parseImgUri(r.uri as string)
    expect(parsed.kind).toBe('note')
    if (parsed.kind !== 'note') return
    expect(parsed.fileName).toMatch(/^\d{13}-[0-9a-f]{8}\.webp$/)
    // 安全字符集（parseImgUri 的 note 校验应放行）
    expect(parsed.fileName).toMatch(/^[A-Za-z0-9._-]+$/)
  })

  it('ext 大小写与前导点规范化（PNG / .PNG → 小写落盘）', async () => {
    const r1 = await store.saveAsset('note4', PNG_BYTES, 'PNG')
    const r2 = await store.saveAsset('note4', PNG_BYTES, '.JPG')
    expect(r1.success).toBe(true)
    expect(r2.success).toBe(true)
    const p1 = parseImgUri(r1.uri as string)
    const p2 = parseImgUri(r2.uri as string)
    expect(p1.kind === 'note' && p1.fileName.endsWith('.png')).toBe(true)
    expect(p2.kind === 'note' && p2.fileName.endsWith('.jpg')).toBe(true)
  })

  it('原子写：save 后目录内只有目标文件，无临时文件残留', async () => {
    await store.saveAsset('note5', PNG_BYTES, 'png')
    await store.saveAsset('note5', PNG_BYTES, 'gif')
    const dir = path.join(userDataDir, 'assets', 'note5')
    const entries = await fsp.readdir(dir)
    expect(entries).toHaveLength(2)
    for (const name of entries) {
      expect(name.endsWith('.tmp'), `临时文件残留: ${name}`).toBe(false)
      expect(name.startsWith('.'), `隐藏临时文件残留: ${name}`).toBe(false)
    }
  })
})

// ============================================================================
// save 失败路径
// ============================================================================

describe('saveAsset — 失败路径', () => {
  it('超过 20 MB → TOO_LARGE 且不落盘', async () => {
    const big = new Uint8Array(MAX_ASSET_BYTES + 1)
    const r = await store.saveAsset('note6', big, 'png')
    expect(r).toEqual({ success: false, code: 'TOO_LARGE' })
    expect(await fsExists(path.join(userDataDir, 'assets', 'note6'))).toBe(false)
  })

  it('恰 20 MB → 放行', async () => {
    const exact = new Uint8Array(MAX_ASSET_BYTES)
    const r = await store.saveAsset('note6', exact, 'png')
    expect(r.success).toBe(true)
  })

  it('非法 ext → UNSUPPORTED_TYPE', async () => {
    for (const ext of ['exe', 'js', 'html', '', 'php']) {
      const r = await store.saveAsset('note7', PNG_BYTES, ext)
      expect(r, `ext=${ext}`).toEqual({ success: false, code: 'UNSUPPORTED_TYPE' })
    }
  })

  it('非法 noteId → INVALID_ARG（含点 / 斜杠 / 反斜杠 / 空 / 超长 / 空格）', async () => {
    for (const noteId of ['a.b', 'a/b', 'a\\b', '', 'a b', 'a'.repeat(65), '..', '.']) {
      const r = await store.saveAsset(noteId, PNG_BYTES, 'png')
      expect(r, `noteId=${JSON.stringify(noteId)}`).toEqual({ success: false, code: 'INVALID_ARG' })
    }
  })

  it('data 非 Uint8Array → INVALID_ARG', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await store.saveAsset('note8', 'not-bytes' as any, 'png')
    expect(r).toEqual({ success: false, code: 'INVALID_ARG' })
  })

  it('合法 noteId 边界：1 字符与 64 字符均放行', async () => {
    expect((await store.saveAsset('a', PNG_BYTES, 'png')).success).toBe(true)
    expect((await store.saveAsset('A'.repeat(64), PNG_BYTES, 'png')).success).toBe(true)
  })
})

// ============================================================================
// listAssets
// ============================================================================

describe('listAssets', () => {
  it('列出某便签图库的全部 URI（按文件名排序）', async () => {
    const r1 = await store.saveAsset('noteL', PNG_BYTES, 'png')
    const r2 = await store.saveAsset('noteL', PNG_BYTES, 'gif')
    const list = await store.listAssets('noteL')
    expect(list).toHaveLength(2)
    expect(list).toContain(r1.uri)
    expect(list).toContain(r2.uri)
    expect([...list].sort()).toEqual([...list])
  })

  it('空便签 → []；不存在的 noteId → []', async () => {
    expect(await store.listAssets('empty-note')).toEqual([])
  })

  it('非法 noteId → []', async () => {
    expect(await store.listAssets('a/b')).toEqual([])
    expect(await store.listAssets('')).toEqual([])
  })

  it('不含子目录条目（只列文件）', async () => {
    await store.saveAsset('noteM', PNG_BYTES, 'png')
    await fsp.mkdir(path.join(userDataDir, 'assets', 'noteM', 'nested-dir'))
    const list = await store.listAssets('noteM')
    expect(list).toHaveLength(1)
  })

  it('图库内非图片文件不列出（扩展名过滤，P3-4）', async () => {
    const r = await store.saveAsset('noteX', PNG_BYTES, 'png')
    const dir = path.join(userDataDir, 'assets', 'noteX')
    // 外部工具 / 用户误放的非图片文件：list 只应返回图片 URI。
    await fsp.writeFile(path.join(dir, 'manual.txt'), 'text file')
    await fsp.writeFile(path.join(dir, 'notes.md'), '# not an image')
    await fsp.writeFile(path.join(dir, 'photo.JPG'), 'uppercase ext still listed')
    const list = await store.listAssets('noteX')
    expect(list).toHaveLength(2)
    expect(list).toContain(r.uri)
    expect(list.some((u) => u.endsWith('manual.txt'))).toBe(false)
    expect(list.some((u) => u.endsWith('notes.md'))).toBe(false)
    expect(list.some((u) => u.endsWith('photo.JPG'))).toBe(true)
  })
})

// ============================================================================
// deleteAsset
// ============================================================================

describe('deleteAsset', () => {
  it('删除已存在资源 → true，再删 → false', async () => {
    const r = await store.saveAsset('noteD', PNG_BYTES, 'png')
    expect(await store.deleteAsset(r.uri as string)).toBe(true)
    expect(await store.deleteAsset(r.uri as string)).toBe(false)
  })

  it('删除后 loadAsset → null', async () => {
    const r = await store.saveAsset('noteD2', PNG_BYTES, 'png')
    await store.deleteAsset(r.uri as string)
    expect(await store.loadAsset(r.uri as string)).toBeNull()
  })

  it('doc URI → false（只接受 note URI）', async () => {
    const docUri = `oncepad-img://doc/${encodeURIComponent('C:/x/a.png')}`
    expect(await store.deleteAsset(docUri)).toBe(false)
  })

  it('穿越 URI → false', async () => {
    expect(await store.deleteAsset('oncepad-img://note/n1/%2e%2e%2fsecret.png')).toBe(false)
  })

  it('非法 URI / 空串 → false', async () => {
    expect(await store.deleteAsset('not-a-url')).toBe(false)
    expect(await store.deleteAsset('')).toBe(false)
  })
})

// ============================================================================
// loadAsset 拒绝面
// ============================================================================

describe('loadAsset — 拒绝面', () => {
  it('doc URI → null', async () => {
    const docUri = `oncepad-img://doc/${encodeURIComponent('C:/x/a.png')}`
    expect(await store.loadAsset(docUri)).toBeNull()
  })

  it('穿越 URI → null', async () => {
    expect(await store.loadAsset('oncepad-img://note/n1/%2e%2e%2fsecret.png')).toBeNull()
  })

  it('不存在 → null；非图片扩展名 → null', async () => {
    expect(await store.loadAsset('oncepad-img://note/n1/missing.png')).toBeNull()
    expect(await store.loadAsset('oncepad-img://note/n1/a.exe')).toBeNull()
  })

  it('非法 URI → null', async () => {
    expect(await store.loadAsset('garbage')).toBeNull()
  })
})

// ============================================================================
// 辅助
// ============================================================================

async function fsExists(p: string): Promise<boolean> {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}
