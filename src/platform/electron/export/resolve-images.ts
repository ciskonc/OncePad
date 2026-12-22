// ============================================================================
// platform/electron/export/resolve-images.ts —— M6 导出图片落地与替换
// （方案 v1 §6.1 / §6.3 / A-P2-1）
//
// 主进程侧图片解析编排（core/export/images 纯函数之上的落地决策）：
//   - single / pdf：别名 → data:<mime>;base64（内嵌，单文件无外部依赖）；
//   - html-bundle：别名 → BUNDLE_FILES_PLACEHOLDER + img-<hash8>.<ext>（占位
//     前缀与建议名无关，L2 D2：主进程拿到保存路径后由 ipc-export 替换为
//     `<实际 base>_files/`，改名场景引用不断链），files 供 writeBundle 落盘
//     （同内容哈希同名复用，files 按文件名去重）；
//   - 替换由 core/export/images.replaceAliases 完成（某别名 0 次出现 /
//     替换后残留别名前缀 → E_EXPORT_IMG_ALIAS）；
//   - 单文件产物预估超限先拒绝（A-P2-1：在内嵌之前拒绝）。
//
// 返回的 html 为「别名已全部替换后的正文」：调用方（ipc-export）须以
// images: [] 传入 buildExportDocument 组装骨架（骨架层的 replaceAliases 对
// 空清单为直通，仅保留零残留断言）。base64 与 hash8 由依赖注入（main 接线
// node:crypto / Buffer），本模块零 electron / node:* / DOM 依赖。
// ============================================================================

import {
  ALIAS_PREFIX,
  BUNDLE_FILES_PLACEHOLDER,
  ExportError,
  assignBundleNames,
  effectiveMime,
  replaceAliases,
} from '../../../core/export/images'
import { checkSingleFileLimit } from '../../../core/export/limits'
import type { ExportImage, ExportIntent, ExportTargetKind } from '../../../core/export/types'

/** 解析依赖：编码与哈希由接线层注入（node:crypto / Buffer） */
export interface ResolveImagesDeps {
  encodeBase64: (bytes: Uint8Array) => string
  hash8: (bytes: Uint8Array) => string
}

/** 目标形态：kind + bundle 形态所需的去扩展名基础名（已 sanitize） */
export interface ResolveImagesTarget {
  kind: ExportTargetKind
  bundleBaseName?: string
}

/** 解析产物：替换后正文 + bundle 落盘清单 + 非致命提示 */
export interface ResolvedExportImages {
  html: string
  files: Array<{ name: string; bytes: Uint8Array }>
  warnings: string[]
}

/** mime 兜底仍未知（octet-stream）时的非致命提示（不进日志，回 UI warnings） */
export const IMG_MIME_UNKNOWN_WARNING = 'img-mime-unknown'

/** data: URL 解析（single / pdf 形态） */
function dataUrl(image: ExportImage, deps: ResolveImagesDeps): string {
  return `data:${effectiveMime(image)};base64,${deps.encodeBase64(image.bytes)}`
}

/**
 * 按目标形态解析并替换全部图片别名。失败（超单文件上限 / 别名缺失或残留 /
 * bundle 缺 baseName）抛 ExportError。
 */
export function resolveExportImages(
  intent: ExportIntent,
  deps: ResolveImagesDeps,
  target: ResolveImagesTarget,
): ResolvedExportImages {
  // A-P2-1：内嵌之前拒绝（预估公式含 base64 膨胀，见 core/export/limits）。
  // 仅内嵌形态（html-single / pdf）检查；html-bundle 不内嵌图片，豁免单文件
  // 上限（超限出路即文件夹包，§10）；意图序列化字节上限（MAX_EXPORT_INTENT_BYTES）
  // 对所有形态另行生效，不受本豁免影响。
  if (target.kind !== 'html-bundle') {
    const tooLarge = checkSingleFileLimit(intent)
    if (tooLarge !== null) throw new ExportError(tooLarge)
  }

  if (target.kind === 'html-bundle' && typeof target.bundleBaseName !== 'string') {
    throw new ExportError('E_EXPORT_BAD_REQUEST', 'bundle base name')
  }

  let resolve: (image: ExportImage) => string
  let files: Array<{ name: string; bytes: Uint8Array }> = []
  if (target.kind === 'html-bundle') {
    const names = assignBundleNames(intent.images, deps.hash8)
    const byName = new Map<string, Uint8Array>()
    for (const image of intent.images) {
      const name = names.get(image.alias) as string
      if (!byName.has(name)) byName.set(name, image.bytes)
    }
    // D2（L2，2026-12-22）：本函数在保存对话框之前运行，baseName 是渲染层
    // 建议名而非用户最终确认名；直接拼 `<base>_files/` 会在改名后断链。
    // 引用一律写成唯一占位前缀（与建议名无关），由 ipc-export 在拿到保存
    // 路径后整体替换为 `<实际 base>_files/`（见 applyBundleFilesPrefix）。
    // bundleBaseName 保留为必填防御参数（校验入口完整性），不再进入 HTML。
    files = Array.from(byName.entries(), ([name, bytes]) => ({ name, bytes }))
    resolve = (image) => BUNDLE_FILES_PLACEHOLDER + (names.get(image.alias) as string)
  } else {
    resolve = (image) => dataUrl(image, deps)
  }

  const warnings: string[] = []
  for (const image of intent.images) {
    if (effectiveMime(image) === 'application/octet-stream') {
      warnings.push(IMG_MIME_UNKNOWN_WARNING)
    }
  }

  const replaced = replaceAliases(intent.bodyHtml, intent.images, resolve)
  if (!replaced.ok) throw new ExportError(replaced.code)
  // 结果断言：零别名残留（§4.3；replaceAliases 已断言，此处防御注入产物）
  if (replaced.html.includes(ALIAS_PREFIX)) throw new ExportError('E_EXPORT_IMG_ALIAS')

  return { html: replaced.html, files, warnings }
}
