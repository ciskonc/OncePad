// ============================================================================
// platform/electron/assets/ipc-assets.ts —— assets 域 IPC（M3-a，方案 §1.3）
//
// 三个通道：assets:save / assets:list / assets:delete（preload 暴露为
// window.electronAPI.assets，类型在 src/types.d.ts）。
//
// 归属规则（方案 §1.3 / 设计书 §9.2）：
//   1. noteId 非空 → 内部图库（store.saveAsset），返回 uri 且 ref = uri；
//   2. 否则 docPath 非空 → 写 <dirname(docPath)>/assets/<baseName>.<ext>，
//      重名加序号 -1、-2…；返回 relPath = 'assets/<name>' 且 ref = relPath；
//      mkdir / exists / 写失败且 errno 非 ENOSPC → 降级内部图库，
//      内部 key = 'ext-' + sha256(docPath).slice(0,16)，返回 uri + ref + fallback；
//      ENOSPC（磁盘满）不降级，直接 success:false + code；
//      ★ 路 F1：docPath 非绝对 / UNC → 不写盘，直接降级内部图库（同 key 规则，
//        不带 READONLY_DIR 标签）—— 避免相对路径在 cwd 建 assets/、UNC 触发 SMB 出站；
//   3. 两者都空 → INVALID_ARG。
//
// 校验（方案 §1.3）：单张 ≤ 20 MB（TOO_LARGE）；扩展名白名单（UNSUPPORTED_TYPE）；
// noteId [A-Za-z0-9_-]{1,64}（INVALID_ARG）；data 必须 Uint8Array/Buffer；
// baseName 清洗（去分隔符、只留 [A-Za-z0-9._-]、≤64、空则 image）。
// 失败一律返回 { success:false, code }，**不向渲染层抛异常**。
//
// 处理函数（handleAssetSave/List/Delete）为纯函数（store / docOps 依赖注入），
// 可在 vitest 下用假 store / 假 docOps 单测；registerAssetsIpc 只负责通道注册。
// ============================================================================

import path from 'node:path'
import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import type { AssetStorePort } from '../../../core/kernel/ports/assets'
import type { AssetSaveRequest, AssetSaveResult } from '../../../types'
import { normalizeExt, isImageExt, parseImgUri } from '../protocol/img-uri'
import { MAX_ASSET_BYTES } from './asset-store'

// 单张图片大小上限：20 MB（方案 §1.3）。单一来源 = asset-store 的 MAX_ASSET_BYTES
// （协议读取护栏 img-handler 亦复用该常量），此处仅 re-export 保持既有导入面。
export { MAX_ASSET_BYTES }

/** noteId 合法形态（方案 §1.3）。 */
const NOTE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/**
 * doc 目录写入操作（依赖注入以便单测）。默认实现见 defaultDocOps（真实 fs）。
 * writeFileAtomic 必须原子（临时文件 + rename），避免半截文件。
 */
export interface DocWriteOps {
  mkdirp(dir: string): Promise<void>
  exists(p: string): Promise<boolean>
  writeFileAtomic(p: string, data: Uint8Array): Promise<void>
}

/** 默认 docOps：node:fs/promises 真实实现。 */
export const defaultDocOps: DocWriteOps = {
  async mkdirp(dir: string): Promise<void> {
    await fsp.mkdir(dir, { recursive: true })
  },
  async exists(p: string): Promise<boolean> {
    try {
      await fsp.access(p)
      return true
    } catch {
      return false
    }
  },
  async writeFileAtomic(p: string, data: Uint8Array): Promise<void> {
    const tmp = `${p}.oncepad-tmp-${crypto.randomBytes(6).toString('hex')}`
    await fsp.writeFile(tmp, data)
    try {
      await fsp.rename(tmp, p)
    } catch (e) {
      // rename 失败（如目标为已存在目录 → Windows EPERM / Linux EISDIR）：
      // 先清理临时残留再抛（与 asset-store.saveAsset 的清理口径一致），
      // 避免失败路径在目标目录堆积 .oncepad-tmp-* 文件（P3-3）。
      await fsp.rm(tmp, { force: true }).catch(() => {})
      throw e
    }
  },
}

/** baseName 清洗：去路径分隔符 → 只留 [A-Za-z0-9._-] → ≤64 → 空则 image。 */
function sanitizeBaseName(baseName: unknown): string {
  if (typeof baseName !== 'string') return 'image'
  let s = baseName.replace(/[\\/]/g, '')
  s = s.replace(/[^A-Za-z0-9._-]/g, '')
  if (s.length > 64) s = s.slice(0, 64)
  if (s === '' || s === '.' || s === '..') return 'image'
  return s
}

/**
 * ★ 路 F1（M3 遗留 §五）：docPath 形态闸 —— 仅接受绝对路径。
 * UNC（`\\server\share` 或 `//server/share`；path.isAbsolute 对两者均为 true）
 * 同样拒绝：与 parseDoc 的 doc-unc 拒绝口径一致，防主进程向网络共享出站 SMB。
 * 非绝对 / UNC → handleAssetSave 降级内部图库（不丢用户图片，且避免相对路径
 * 在进程 cwd 下建 assets/ 污染工作目录）。
 */
function isUsableDocPath(docPath: string): boolean {
  if (!path.isAbsolute(docPath)) return false
  if (docPath.startsWith('\\\\') || docPath.startsWith('//')) return false
  return true
}

/**
 * ★ 路 F1（M3 遗留 §五「types.d.ts code 联合退化」）：assets:save 失败码封闭集，
 * 与 src/types.d.ts AssetSaveResult.code 联合一致（该联合原以 `| string` 收尾而
 * 退化，收紧后新增失败码须同时登记于此与 types.d.ts）。
 */
const ASSET_FAIL_CODES = [
  'EACCES',
  'READONLY_DIR',
  'TOO_LARGE',
  'UNSUPPORTED_TYPE',
  'INVALID_ARG',
  'ENOSPC',
] as const

type AssetFailCode = (typeof ASSET_FAIL_CODES)[number]

function fail(code: AssetFailCode): AssetSaveResult {
  return { success: false, code }
}

/** store 透传的 code 收窄到封闭集；未知 / 缺失归一 'EACCES'（与原 `?? 'EACCES'` 口径一致）。 */
function toFailCode(code: unknown): AssetFailCode {
  return (ASSET_FAIL_CODES as readonly string[]).includes(code as string)
    ? (code as AssetFailCode)
    : 'EACCES'
}

export interface AssetSaveDeps {
  store: AssetStorePort
  /** doc 目录写入实现（缺省用真实 fs；单测可注入假实现）。 */
  docOps?: DocWriteOps
}

/**
 * assets:save 处理函数（纯函数，依赖注入）。任何输入都不抛异常，
 * 一律返回 AssetSaveResult（失败带 code）。
 */
export async function handleAssetSave(req: unknown, deps: AssetSaveDeps): Promise<AssetSaveResult> {
  const docOps = deps.docOps ?? defaultDocOps
  if (req === null || typeof req !== 'object') return fail('INVALID_ARG')
  const { noteId, docPath, data, ext, baseName } = req as Partial<AssetSaveRequest>

  // —— 通用校验（先于归属，避免超限数据进入任何写路径）——
  if (!(data instanceof Uint8Array)) return fail('INVALID_ARG')
  if (data.length > MAX_ASSET_BYTES) return fail('TOO_LARGE')
  const normExt = normalizeExt(ext)
  if (!isImageExt(normExt)) return fail('UNSUPPORTED_TYPE')

  // —— 归属 1：noteId 非空 → 内部图库 ——
  if (noteId !== null && noteId !== undefined && noteId !== '') {
    if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) return fail('INVALID_ARG')
    const res = await deps.store.saveAsset(noteId, data, normExt)
    if (res.success && res.uri) return { success: true, uri: res.uri, ref: res.uri }
    return fail(toFailCode(res.code))
  }

  // —— 归属 2：docPath 非空 → <docDir>/assets/<base>.<ext> ——
  if (docPath !== null && docPath !== undefined && docPath !== '') {
    if (typeof docPath !== 'string') return fail('INVALID_ARG')
    // ★ 路 F1：非绝对 / UNC docPath → 降级内部图库（不写盘，见 isUsableDocPath）。
    //   与只读降级不同，此处不打 fallback:'READONLY_DIR' 标签（目录并非只读，而是
    //   路径形态不合法）；渲染层无提示静默插入内部图库引用（图片不丢）。
    if (!isUsableDocPath(docPath)) {
      const key = `ext-${crypto.createHash('sha256').update(docPath).digest('hex').slice(0, 16)}`
      const res = await deps.store.saveAsset(key, data, normExt)
      if (res.success && res.uri) return { success: true, uri: res.uri, ref: res.uri }
      return fail(toFailCode(res.code))
    }
    const docDir = path.join(path.dirname(docPath), 'assets')
    const cleanBase = sanitizeBaseName(baseName)
    try {
      await docOps.mkdirp(docDir)
      // 重名加序号：<base>.<ext> → <base>-1.<ext> → <base>-2.<ext> …
      let fileName = `${cleanBase}.${normExt}`
      if (await docOps.exists(path.join(docDir, fileName))) {
        let n = 1
        while (await docOps.exists(path.join(docDir, `${cleanBase}-${n}.${normExt}`))) n++
        fileName = `${cleanBase}-${n}.${normExt}`
      }
      await docOps.writeFileAtomic(path.join(docDir, fileName), data)
      const relPath = `assets/${fileName}`
      return { success: true, relPath, ref: relPath }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      // 目录只读 / 无权限 / 文件系统异常 → 降级内部图库（方案 §1.3）。
      // Node v24 的 recursive mkdir 在只读文件系统上抛 ENOENT（而非 EROFS），
      // 故不枚举错误码，按「非 ENOSPC 即降级」处理；ENOSPC（磁盘满）不降级
      // （内部图库同盘，降级也会失败，直接报错更诚实）。
      if (code !== 'ENOSPC') {
        const key = `ext-${crypto.createHash('sha256').update(docPath).digest('hex').slice(0, 16)}`
        const res = await deps.store.saveAsset(key, data, normExt)
        if (res.success && res.uri) {
          return { success: true, uri: res.uri, ref: res.uri, fallback: 'READONLY_DIR' }
        }
        return fail(toFailCode(res.code))
      }
      return fail(toFailCode(code))
    }
  }

  // —— 归属 3：两者都空 ——
  return fail('INVALID_ARG')
}

export interface AssetListDeps {
  store: AssetStorePort
}

/** assets:list 处理函数：非法 noteId → []（不抛）。 */
export async function handleAssetList(noteId: unknown, deps: AssetListDeps): Promise<string[]> {
  if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) return []
  try {
    return await deps.store.listAssets(noteId)
  } catch {
    return []
  }
}

export interface AssetDeleteDeps {
  store: AssetStorePort
}

/** assets:delete 处理函数：只接受 note URI（doc / 非法 → false；不抛）。 */
export async function handleAssetDelete(uri: unknown, deps: AssetDeleteDeps): Promise<boolean> {
  if (typeof uri !== 'string') return false
  if (parseImgUri(uri).kind !== 'note') return false
  try {
    return await deps.store.deleteAsset(uri)
  } catch {
    return false
  }
}

export interface AssetsIpcDeps {
  store: AssetStorePort
  /** ipcMain.handle 等价；main.ts 注入真实 ipcMain。 */
  registerIpc: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void
  /** doc 写入实现（可选；缺省真实 fs）。 */
  docOps?: DocWriteOps
}

/** 注册 assets 域三个 IPC 通道（main.ts 在 app.whenReady 内调用）。 */
export function registerAssetsIpc(deps: AssetsIpcDeps): void {
  const { store, registerIpc, docOps } = deps
  registerIpc('assets:save', (_event, req: unknown) => handleAssetSave(req, { store, docOps }))
  registerIpc('assets:list', (_event, noteId: unknown) => handleAssetList(noteId, { store }))
  registerIpc('assets:delete', (_event, uri: unknown) => handleAssetDelete(uri, { store }))
}
