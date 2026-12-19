// ============================================================================
// platform/electron/protocol/img-handler.ts —— oncepad-img:// 协议 handler
//
// M3-a（设计书 §9.1 / 方案 §1.1）：Electron `protocol.handle('oncepad-img', …)`
// 的数据入口。handler 只做两件事：parseImgUri 解析 + 读文件（依赖注入，可单测）。
//
// 状态码口径（方案 §1.1）：
//   - 解析 invalid（穿越 / 非图片扩展名 / 非法 host）→ 403
//   - 文件不存在 / 是目录 → 404
//   - 超过单张大小上限（EBIGFILE；stat.size 检查，不读文件体）→ 413
//   - 读取抛非 ENOENT 类错误（如 EACCES）→ 500
//
// 响应头（方案 §1.1）：
//   - Content-Type 按扩展名、X-Content-Type-Options: nosniff、Cache-Control: no-store
//   - SVG 额外 Content-Security-Policy: sandbox（防被顶层导航时执行脚本）
//   - **不返回** Access-Control-Allow-Origin（ACAO）：跨源 fetch 读响应体会被
//     CORS 拦（当前渲染层无 fetch/canvas 读协议图片，无功能影响）
//
// note 分支双保险：parseImgUri 已做字符集 / 穿越校验，这里再 path.resolve +
// 前缀校验（noteRoot + 分隔符前缀），杜绝任何编码变体逃逸基目录。
// ============================================================================

import path from 'node:path'
import fsp from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { parseImgUri, extOf, isImageExt, normalizeExt, contentTypeForExt } from './img-uri'
// 大小上限与图库写入共享同一常量（asset-store 的 MAX_ASSET_BYTES），避免魔法数漂移。
import { MAX_ASSET_BYTES } from '../assets/asset-store'

/** 读字节函数：返回 null 表示不存在 / 是目录；抛异常表示 IO 错误。 */
export type ImgReadBytes = (absPath: string) => Promise<Uint8Array | null>

/**
 * 默认读字节实现：stat 判文件 → 大小检查 → readFile。
 * ENOENT / ENOTDIR（路径中有非目录段）返回 null（→ 404）；其余错误抛出（→ 500）。
 * stat.size 超过 maxBytes 时抛 code:'EBIGFILE' 且不读文件体（→ handler 413）：
 * 恶意笔记可引用白名单扩展名的超大本地文件，全量读入会内存暴涨 / OOM（P2-1）。
 */
export async function fsReadBytes(
  absPath: string,
  maxBytes: number = MAX_ASSET_BYTES,
): Promise<Uint8Array | null> {
  let stat: Stats
  try {
    stat = await fsp.stat(absPath)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw e
  }
  if (!stat.isFile()) return null
  if (stat.size > maxBytes) {
    // 大文件 DoS 护栏：超限直接拒绝，不读文件体（handler 据此回 413）。
    throw Object.assign(new Error(`file exceeds ${maxBytes} bytes`), { code: 'EBIGFILE' })
  }
  try {
    const buf = await fsp.readFile(absPath)
    return new Uint8Array(buf)
  } catch (e) {
    // stat 与 readFile 之间文件被删 / 段变非目录（竞态）：与 stat 阶段同口径。
    const code = (e as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw e
  }
}

export interface ImgHandlerDeps {
  /** 内部图库根目录（userData/assets）；note URI 的解析基目录。 */
  noteRoot: string
  /** 读字节实现（默认 fsReadBytes；单测注入假实现）。 */
  readBytes?: ImgReadBytes
  /** 单张图片字节上限（缺省 MAX_ASSET_BYTES = 20 MB）；仅约束默认 fsReadBytes 路径，
   *  stat.size 超限 → EBIGFILE → 413。单测可注入小值用普通小文件触发。 */
  maxBytes?: number
}

/** 错误响应统一头（不泄漏细节；nosniff / no-store 与成功响应一致）。 */
function errorResponse(status: number): Response {
  return new Response(null, {
    status,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  })
}

/** 成功响应：按扩展名 Content-Type + nosniff + no-store；SVG 加 sandbox CSP。 */
function imageResponse(bytes: Uint8Array, ext: string): Response {
  const headers = new Headers()
  headers.set('Content-Type', contentTypeForExt(ext))
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Cache-Control', 'no-store')
  if (normalizeExt(ext) === 'svg') {
    headers.set('Content-Security-Policy', 'sandbox')
  }
  // 拷入独立 ArrayBuffer 再交给 Response：TS 5.7+ 起 Uint8Array 泛型化，
  // Uint8Array<ArrayBufferLike> 与渲染层 DOM lib 的 BodyInit 不直接兼容；
  // 显式转 ArrayBuffer 对渲染层与主进程两套类型上下文都成立，且避免把
  // 更大 buffer 的视图整体传出（bytes 可能只是某个大 buffer 的视图）。
  const body = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(body).set(bytes)
  return new Response(body, { status: 200, headers })
}

/**
 * 创建 oncepad-img 协议 handler（传给 protocol.handle）。
 * 依赖注入（noteRoot / readBytes）以便单测；返回标准 Response。
 */
export function createImgHandler(deps: ImgHandlerDeps) {
  const noteRoot = path.resolve(deps.noteRoot)
  const notePrefix = noteRoot + path.sep
  const maxBytes = deps.maxBytes ?? MAX_ASSET_BYTES
  const readBytes: ImgReadBytes = deps.readBytes ?? ((p) => fsReadBytes(p, maxBytes))

  return async function handleImgRequest(request: Request): Promise<Response> {
    const parsed = parseImgUri(request.url)
    if (parsed.kind === 'invalid') return errorResponse(403)

    let absPath: string
    if (parsed.kind === 'note') {
      // 纵深防御（P3-1）：parseImgUri 的 safeSegment 已封死越界（字符集排除分隔符
      // 与 ..），此 path.resolve + 前缀校验当前不可达，保留防未来 parseImgUri 改动。
      absPath = path.resolve(noteRoot, parsed.noteId, parsed.fileName)
      if (!absPath.startsWith(notePrefix)) return errorResponse(403)
    } else {
      absPath = parsed.absPath
    }

    // 扩展名白名单（doc 分支 parseImgUri 已校验，此处对 note 分支兜底；重复校验无害）。
    if (!isImageExt(extOf(absPath))) return errorResponse(403)

    let bytes: Uint8Array | null
    try {
      bytes = await readBytes(absPath)
    } catch (e) {
      // EBIGFILE：stat.size 超过上限（文件体未读）→ 413；其余 IO 错误仍 500。
      if ((e as NodeJS.ErrnoException)?.code === 'EBIGFILE') return errorResponse(413)
      return errorResponse(500)
    }
    if (bytes === null) return errorResponse(404)
    return imageResponse(bytes, extOf(absPath))
  }
}
