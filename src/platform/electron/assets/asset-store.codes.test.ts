// ============================================================================
// asset-store.codes.test.ts —— AssetSaveResult.code 封闭集守护（Batch 4 路 F2 / M3 遗留 §五）
//
// 背景：core/kernel/ports/assets.ts 的 AssetSaveResult.code 原以 `| string` 收尾，
// 整个联合退化为 string —— 任何字符串都能赋值，失去类型约束（与 F1 已收紧的
// src/types.d.ts 同型问题）。本路收紧为封闭联合，与 ipc-assets 的 ASSET_FAIL_CODES
// 及 types.d.ts 同口径：'EACCES' | 'READONLY_DIR' | 'TOO_LARGE' | 'UNSUPPORTED_TYPE'
// | 'INVALID_ARG' | 'ENOSPC'。asset-store.ts 的 fail() 参数随之收紧。
//
// 两层守护：
//   ① 编译期（tsc）：下方双向条件类型断言 —— 若 code 退化回 `| string`，
//      CodeIsClosed 判为 false，`const _codeClosedGuard: CodeIsClosed = true` 报错。
//      （vitest 用 esbuild 转译不做类型检查，本断言由 tsc 门禁执行；与 F1 同口径。）
//   ② 运行时（vitest）：真实临时目录驱动各失败路径，断言返回 code ∈ 封闭白名单，
//      防止实现侧引入白名单外的新码。
// ============================================================================

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fsp from 'node:fs/promises'
import { createAssetStore, MAX_ASSET_BYTES } from './asset-store'
import type { AssetSaveResult } from '../../../core/kernel/ports/assets'

// ---------------------------------------------------------------------------
// ① 编译期类型断言（tsc 校验；见文件头说明）
// ---------------------------------------------------------------------------

/** 封闭集期望（与 ipc-assets ASSET_FAIL_CODES / types.d.ts AssetSaveResult.code 同口径） */
type ExpectedCode =
  | 'EACCES'
  | 'READONLY_DIR'
  | 'TOO_LARGE'
  | 'UNSUPPORTED_TYPE'
  | 'INVALID_ARG'
  | 'ENOSPC'

/**
 * 双向包含判定 code 是否为封闭联合：若 AssetSaveResult['code'] 以 `| string`
 * 收尾（退化为 string），`ExpectedCode | undefined extends string | undefined`
 * 虽为 true，但反方向 `string | undefined extends ExpectedCode | undefined` 为
 * false，且第一个分支 `string | undefined extends ExpectedCode | undefined` 亦为
 * false → 整体 false → 下方赋值在 strict tsc 下报错。
 */
type CodeIsClosed =
  AssetSaveResult['code'] extends ExpectedCode | undefined
    ? ExpectedCode | undefined extends AssetSaveResult['code']
      ? true
      : false
    : false

// tsc 守护锚点：收紧时为 true（通过）；退化回 `| string` 时为 false（赋值报错）。
const _codeClosedGuard: CodeIsClosed = true
// 显式引用，避免 isolatedModules / 工具链把纯类型锚点判为可删除（无运行时语义）。
void _codeClosedGuard

// ---------------------------------------------------------------------------
// ② 运行时白名单断言（真实临时目录）
// ---------------------------------------------------------------------------

/** 封闭白名单（与 ports/assets.ts 收紧后的联合逐项一致） */
const CLOSED_CODES: readonly string[] = [
  'EACCES',
  'READONLY_DIR',
  'TOO_LARGE',
  'UNSUPPORTED_TYPE',
  'INVALID_ARG',
  'ENOSPC',
]

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])

let userDataDir: string
let store: ReturnType<typeof createAssetStore>

beforeEach(async () => {
  userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'oncepad-codes-'))
  store = createAssetStore(userDataDir)
})

afterEach(async () => {
  await fsp.rm(userDataDir, { recursive: true, force: true })
})

describe('saveAsset 失败码封闭集（运行时白名单）', () => {
  it('所有可构造失败路径的 code 都落在封闭集内', async () => {
    const cases: Array<[string, () => Promise<AssetSaveResult>]> = [
      ['非法 noteId', () => store.saveAsset('bad.id', PNG_BYTES, 'png')],
      ['data 非 Uint8Array', () => store.saveAsset('n1', 'not-bytes' as unknown as Uint8Array, 'png')],
      ['非法 ext', () => store.saveAsset('n1', PNG_BYTES, 'exe')],
      ['超过 20 MB', () => store.saveAsset('n1', new Uint8Array(MAX_ASSET_BYTES + 1), 'png')],
    ]
    for (const [label, run] of cases) {
      const r = await run()
      expect(r.success, `${label}：应失败`).toBe(false)
      expect(
        CLOSED_CODES,
        `${label}：code=${r.code} 应在封闭集内`,
      ).toContain(r.code)
    }
  })

  it('各失败路径的 code 与既有契约逐项一致', async () => {
    expect(await store.saveAsset('bad.id', PNG_BYTES, 'png')).toEqual({ success: false, code: 'INVALID_ARG' })
    expect(await store.saveAsset('n1', PNG_BYTES, 'exe')).toEqual({ success: false, code: 'UNSUPPORTED_TYPE' })
    expect(await store.saveAsset('n1', new Uint8Array(MAX_ASSET_BYTES + 1), 'png')).toEqual({
      success: false,
      code: 'TOO_LARGE',
    })
  })

  it('成功路径不带 code', async () => {
    const r = await store.saveAsset('ok-note', PNG_BYTES, 'png')
    expect(r.success).toBe(true)
    expect(r.code).toBeUndefined()
  })
})