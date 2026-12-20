// ============================================================================
// platform/electron/assets/asset-store.ts —— AssetStorePort 的内部图库实现
//
// M3-a（设计书 §9.1 / 方案 §1.1 / §1.3）：内部便签图片存
// `userData/assets/<noteId>/`，文档内写 oncepad-img://note/<noteId>/<fileName>。
// 本模块实现 core/kernel/ports/assets.ts 的 AssetStorePort（端口定义只读不改）。
//
// 约束（方案 §1.3）：
//   - 单张上限 20 MB（MAX_ASSET_BYTES），超限 code:'TOO_LARGE'；
//   - 扩展名白名单同协议层（img-uri 的 IMAGE_EXT_WHITELIST）；
//   - noteId 须匹配 [A-Za-z0-9_-]{1,64}；
//   - 写入原子：临时文件 + rename（同目录，保证原子性）；
//   - loadAsset / deleteAsset 只接受 note URI，复用 parseImgUri + 前缀校验。
//
// 本文件位于 platform/ —— 允许 import node:*（check-arch 门禁只限 core/）。
// ============================================================================

import path from 'node:path'
import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import type { AssetStorePort, AssetSaveResult, AssetSaveFailCode } from '../../../core/kernel/ports/assets'
import { parseImgUri, normalizeExt, isImageExt, extOf } from '../protocol/img-uri'

/** 单张图片大小上限：20 MB（方案 §1.3）。 */
export const MAX_ASSET_BYTES = 20 * 1024 * 1024

/** noteId 合法形态（方案 §1.3）：字母数字下划线连字符，1–64 位。 */
const NOTE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** 原子写临时文件后缀（同目录，保证 rename 原子性；与 fs-port 的约定一致）。 */
const TMP_SUFFIX = '.oncepad-tmp'

// ★ Batch 4 路 F2（M3 遗留 §五）：code 参数收紧为封闭联合 AssetSaveFailCode，与
// core/kernel/ports/assets.ts 的 AssetSaveResult.code 同源 —— 白名单外的失败码
// 无法通过编译（原 `code: string` 使端口契约失去类型约束）。
function fail(code: AssetSaveFailCode): AssetSaveResult {
  return { success: false, code }
}

/**
 * 创建内部图库（AssetStorePort 实现）。
 * @param userDataDir 应用 userData 目录；图库根 = <userDataDir>/assets。
 */
export function createAssetStore(userDataDir: string): AssetStorePort {
  const assetsRoot = path.resolve(userDataDir, 'assets')
  const assetsPrefix = assetsRoot + path.sep

  /** note URI 解析 + 前缀校验（越界 / 非 note → null）。 */
  function resolveNoteAsset(uri: string): string | null {
    const parsed = parseImgUri(uri)
    if (parsed.kind !== 'note') return null
    const abs = path.resolve(assetsRoot, parsed.noteId, parsed.fileName)
    if (!abs.startsWith(assetsPrefix)) return null
    return abs
  }

  return {
    async saveAsset(noteId: string, data: Uint8Array, ext: string): Promise<AssetSaveResult> {
      if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) return fail('INVALID_ARG')
      if (!(data instanceof Uint8Array)) return fail('INVALID_ARG')
      const normExt = normalizeExt(ext)
      if (!isImageExt(normExt)) return fail('UNSUPPORTED_TYPE')
      if (data.length > MAX_ASSET_BYTES) return fail('TOO_LARGE')

      const dir = path.resolve(assetsRoot, noteId)
      const fileName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${normExt}`
      const target = path.resolve(dir, fileName)
      // 双保险：目标必须落在图库根内（noteId 已校验无分隔符，理论不可越界）。
      if (!target.startsWith(assetsPrefix)) return fail('INVALID_ARG')

      const tmp = target + TMP_SUFFIX
      try {
        await fsp.mkdir(dir, { recursive: true })
        await fsp.writeFile(tmp, data)
        await fsp.rename(tmp, target)
      } catch {
        // 清理可能的临时残留后报告失败（EACCES 等写权限问题）。
        await fsp.rm(tmp, { force: true }).catch(() => {})
        return fail('EACCES')
      }
      return { success: true, uri: `oncepad-img://note/${noteId}/${fileName}` }
    },

    async loadAsset(uri: string): Promise<Uint8Array | null> {
      const abs = resolveNoteAsset(uri)
      if (abs === null) return null
      try {
        const stat = await fsp.stat(abs)
        if (!stat.isFile()) return null
        return new Uint8Array(await fsp.readFile(abs))
      } catch {
        return null
      }
    },

    async listAssets(noteId: string): Promise<string[]> {
      if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) return []
      const dir = path.resolve(assetsRoot, noteId)
      if (!dir.startsWith(assetsPrefix)) return []
      try {
        const entries = await fsp.readdir(dir, { withFileTypes: true })
        return entries
          // 只列图片 URI：图库目录内可能出现非图片文件（外部工具 / 误放），
          // 按扩展名白名单过滤（大小写不敏感），与协议层白名单同源（P3-4）。
          .filter((e) => e.isFile() && isImageExt(extOf(e.name)))
          .map((e) => `oncepad-img://note/${noteId}/${e.name}`)
          .sort()
      } catch {
        return []
      }
    },

    async deleteAsset(uri: string): Promise<boolean> {
      const abs = resolveNoteAsset(uri)
      if (abs === null) return false
      try {
        await fsp.unlink(abs)
        return true
      } catch {
        return false
      }
    },
  }
}
