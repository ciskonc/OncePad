// @vitest-environment node
// ============================================================================
// core/kernel/cm6/kernel.markSaved.test.ts —— P1-1 保存竞态修复：
//   markSaved(savedText?) 的基线语义（kernel 级）
//
// ★ 背景（三路对抗审查 P1-1）：旧 markSaved() 无参数，把保存基线设为内核「此刻」
//   文本。保存路径在 await saveFile(...) 返回之后才调 markSaved() —— 等待期间用户
//   继续输入时，基线被设成含未落盘新输入的文本 → dirty() 误判 false → 关窗 /
//   切换文档不弹「未保存」→ 静默丢数据。
//
// 修复契约：markSaved(savedText?) —— 传参时基线 = 传参值（发起保存时捕获、实际
//   落盘的文本）；不传参时基线 = 当前文本（与旧行为完全一致，既有调用不受影响）。
//
// 变异自检：把实现改回 markSaved(_savedText?: string) { this.baseline =
//   this.getText() }（忽略参数）→ 本文件「传参」用例必须红。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { createCM6Kernel } from './kernel'
import type { FileMeta } from '../ports/fs'

const META: FileMeta = { encoding: 'utf-8', eol: 'lf', bom: false }

describe('markSaved(savedText?) 基线语义（P1-1 保存竞态修复）', () => {
  it('不传参：基线 = 当前文本（旧行为不变）', () => {
    const k = createCM6Kernel('abc')
    expect(k.dirty()).toBe(false)
    k.applyPatch([{ from: 3, to: 3, text: 'd' }])
    expect(k.getText()).toBe('abcd')
    expect(k.dirty()).toBe(true)
    k.markSaved()
    expect(k.dirty()).toBe(false)
  })

  it('传参：基线 = 传参值（与当前文本不同）—— 保存竞态回归', () => {
    const k = createCM6Kernel('T1')
    // 模拟保存竞态：发起保存时文本是 'T1'，await saveFile 期间用户继续输入
    k.applyPatch([{ from: 0, to: 0, text: 'NEW' }])
    expect(k.getText()).toBe('NEWT1')
    expect(k.dirty()).toBe(true)
    // 保存返回：markSaved 传入实际落盘文本（'T1'）
    k.markSaved('T1')
    // 基线='T1' ≠ 当前 'NEWT1' → dirty 必须为 true（未落盘部分不被吞掉）
    // 修复前（忽略参数）：基线='NEWT1' → dirty=false → 静默丢数据
    expect(k.dirty()).toBe(true)
  })

  it('传参与当前文本一致：dirty() = false（对照）', () => {
    const k = createCM6Kernel('T1')
    k.markSaved('T1')
    expect(k.dirty()).toBe(false)
  })

  it('传参为空串：基线 = 空串（?? 不回退，保存空文件后 dirty 归 false）', () => {
    const k = createCM6Kernel('not empty')
    k.applyPatch([{ from: 0, to: 9, text: '' }])
    expect(k.getText()).toBe('')
    k.markSaved('')
    expect(k.dirty()).toBe(false)
  })

  it('open 仍重置基线（不受本修复影响）', () => {
    const k = createCM6Kernel('a')
    k.applyPatch([{ from: 1, to: 1, text: 'b' }])
    expect(k.dirty()).toBe(true)
    k.open({ text: 'c', meta: META })
    expect(k.dirty()).toBe(false)
  })
})
