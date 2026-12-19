// ============================================================================
// core/kernel/cm6/live-preview/image-widget.ts —— M3-e：live 模式内联图片 widget
//   （设计书 §4.3 decoration, never transformation / §9.1 图片）
//
// live 模式下 Lezer 的 Image 节点（![alt](url "title")）整段被
// Decoration.replace({ widget }) 替换为本 widget（识别与装饰见 image-deco.ts）。
// src 经 core/image/resolve.ts 的 resolveImageSrc 解析（外部文档相对/绝对路径 →
// oncepad-img://doc/...；远程 http(s) 与内部 oncepad-img: 原样透传）。
//
// 安全（与 widgets.ts 同一守护口径）：
//   - toDOM 只用 document.createElement + 属性赋值（setAttribute），**不 innerHTML**；
//   - alt / title 来自用户文档（不可信），只以属性字面文本保留，不产生任何子元素；
//   - widget 不夺焦点（ignoreEvent() = true），编辑经 source 模式 / 光标 reveal。
//
// 点击：调 options.imageOpener（resolved src + alt）；未注入 opener 时点击无动作。
// 缺省 imageContext 时按空 context 解析（相对路径原样、远程 / 内部 URI 透传）。
//
// 依赖方向：core/，只 import @codemirror/* 与 core/image/resolve，
//   不 import electron / node:* / platform / ui（架构门禁①）。
// ============================================================================

import { WidgetType } from '@codemirror/view'
import { resolveImageSrc, type ImageContext } from '../../../image/resolve'
import type { ImageOpener } from './options'

/**
 * 缺省图片解析上下文（模块级常量，引用稳定）：docPath / noteId 皆 null。
 * resolveImageSrc 对此 context：相对路径原样返回、远程与 oncepad-img: 透传。
 */
const EMPTY_IMAGE_CONTEXT: ImageContext = { docPath: null, noteId: null }

/**
 * live 模式内联图片 widget。
 *
 * 字段语义：
 * - url：文档内图片引用的**原文**（未解析；toDOM 时经 resolveImageSrc 解析）；
 * - alt / title：来自 Lezer Image 节点的 alt 文本与 LinkTitle（已去引号）；
 * - ctx：解析上下文（options.imageContext 注入；undefined 按空 context 解析）；
 * - opener：点击回调（options.imageOpener 注入；undefined 点击无动作）。
 *
 * eq 比较 url / alt / title 的值与 ctx / opener 的**引用** —— options 经
 * kernel.setImageContext / setImageOpener 注入时产生新引用（快照副本 / 新函数），
 * 触发 widget 重建（deco 的 rebuildForOptions 路径）。
 */
export class ImagePreviewWidget extends WidgetType {
  constructor(
    private readonly url: string,
    private readonly alt: string,
    private readonly title: string | undefined,
    private readonly ctx: ImageContext | undefined,
    private readonly opener: ImageOpener | undefined,
  ) {
    super()
  }

  eq(other: ImagePreviewWidget): boolean {
    return (
      other.url === this.url &&
      other.alt === this.alt &&
      other.title === this.title &&
      other.ctx === this.ctx &&
      other.opener === this.opener
    )
  }

  toDOM(): HTMLElement {
    // src 解析在 toDOM 时进行（点击回调与 src 属性共用同一 resolved 值）
    const resolved = resolveImageSrc(this.url, this.ctx ?? EMPTY_IMAGE_CONTEXT)
    const img = document.createElement('img')
    img.className = 'cm-live-image'
    // 全部走属性赋值（setAttribute）：alt / title 为不可信文档内容，只以字面文本保留
    img.setAttribute('src', resolved)
    img.setAttribute('alt', this.alt)
    if (this.title) {
      img.setAttribute('title', this.title)
    }
    img.setAttribute('loading', 'lazy')
    img.setAttribute('draggable', 'false')
    const opener = this.opener
    const alt = this.alt
    img.addEventListener('click', () => {
      opener?.(resolved, alt)
    })
    return img
  }

  /** widget 不夺焦点（编辑经 source 模式 / 光标 reveal；与其余原子块 widget 一致） */
  ignoreEvent(): boolean {
    return true
  }
}