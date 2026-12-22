// ============================================================================
// core/export/fonts.test.ts —— CJK 文本判定 / 字体名匹配 / 导出检查
// （方案 v1 D-M6-14；§11.1 fonts 行：中日韩 / 非CJK / 混合 / emoji；
//   Noto Sans CJK / Source Han / 文泉驿 / Microsoft YaHei / PingFang /
//   Yu Gothic / Malgun / SimSun 等；大小写无关）
// ============================================================================

import { describe, it, expect } from 'vitest'
import { checkCjkFont, hasCjkFont, hasCjkText } from './fonts'

describe('hasCjkText', () => {
  it('中文 / 日文 / 韩文 → true', () => {
    expect(hasCjkText('中文')).toBe(true)
    expect(hasCjkText('ひらがな カタカナ')).toBe(true)
    expect(hasCjkText('한국어')).toBe(true)
    expect(hasCjkText('。、「」')).toBe(true) // CJK 标点
    expect(hasCjkText('，！？')).toBe(true) // 全角标点
  })
  it('扩展 A / 兼容表意 / 增补平面 B → true', () => {
    expect(hasCjkText('\u3400')).toBe(true) // Ext A
    expect(hasCjkText('\uF900')).toBe(true) // Compatibility Ideographs
    expect(hasCjkText('\u{20000}')).toBe(true) // Ext B（代理对）
  })
  it('纯 ASCII / 拉丁重音 / 西里尔 / emoji / 空串 → false', () => {
    expect(hasCjkText('hello world')).toBe(false)
    expect(hasCjkText('café naïve')).toBe(false)
    expect(hasCjkText('Привет')).toBe(false)
    expect(hasCjkText('emoji 😀🎉')).toBe(false) // 增补平面但非 CJK
    expect(hasCjkText('')).toBe(false)
  })
  it('混合文本：任意 CJK 字符即 true', () => {
    expect(hasCjkText('abc 中文 def')).toBe(true)
    expect(hasCjkText('中文abc')).toBe(true)
    expect(hasCjkText('a😀b')).toBe(false)
  })
})

describe('hasCjkFont', () => {
  it('§11.1 要求的家族全部命中（数组输入）', () => {
    const families = [
      'Noto Sans CJK SC',
      'Source Han Sans CN',
      'WenQuanYi Micro Hei',
      'Microsoft YaHei',
      'PingFang SC',
      'Yu Gothic',
      'Malgun Gothic',
      'SimSun',
      'SimHei',
      'Hiragino Sans',
      'Meiryo',
      'NanumGothic',
    ]
    for (const f of families) {
      expect(hasCjkFont([f]), f).toBe(true)
    }
  })
  it('单个字符串输入同样命中', () => {
    expect(hasCjkFont('Microsoft YaHei')).toBe(true)
    expect(hasCjkFont('noto sans cjk sc')).toBe(true)
  })
  it('大小写无关、空白折叠', () => {
    expect(hasCjkFont(['MICROSOFT YAHEI'])).toBe(true)
    expect(hasCjkFont(['microsoft   yahei'])).toBe(true)
    expect(hasCjkFont(['PingFang sc'])).toBe(true)
  })
  it('非 CJK 字体 → false', () => {
    expect(hasCjkFont(['Arial', 'Helvetica', 'Consolas'])).toBe(false)
    expect(hasCjkFont('Segoe UI')).toBe(false)
    expect(hasCjkFont([])).toBe(false)
  })
  it('易混淆词不误判：Century Gothic / Droid Sans（非 Fallback）→ false', () => {
    expect(hasCjkFont(['Century Gothic'])).toBe(false) // gothic 裸词不进特征表
    expect(hasCjkFont(['Droid Sans'])).toBe(false)
  })
  it('已知边界：中文本地名（ASCII 特征表外）→ false（保守方向，多提示）', () => {
    // 源码不得含中文字符串字面量（门禁③），本地名匹配登记为已知边界
    expect(hasCjkFont(['Arial Unicode MS'])).toBe(false)
  })
})

describe('checkCjkFont（D-M6-14 判定）', () => {
  it('正文无 CJK → 恒 true（无需提示，与字体列表无关）', () => {
    expect(checkCjkFont('hello', ['Arial'])).toBe(true)
    expect(checkCjkFont('hello', [])).toBe(true)
  })
  it('正文含 CJK 且检出 CJK 字体 → true', () => {
    expect(checkCjkFont('中文内容', ['Microsoft YaHei'])).toBe(true)
    expect(checkCjkFont('中文内容', ['Arial', 'Noto Sans CJK SC'])).toBe(true)
  })
  it('正文含 CJK 且无任何 CJK 字体 → false（非阻断提示）', () => {
    expect(checkCjkFont('中文内容', ['Arial', 'Consolas'])).toBe(false)
    expect(checkCjkFont('テスト', [])).toBe(false)
  })
})
