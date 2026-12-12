// ============================================================================
// core/feature/sequence.test.ts —— 序号补全 9 模式迁移回归（设计书 §3.4）
//
// sequence.ts 从 lib/ 原样迁至 core/feature/（纯函数，无平台依赖）。
// 本测试锁定 9 种模式的 parseListPrefix / nextListPrefix 行为，保证迁移零回归
// （§16 M0a「既有功能不回归」）。M0b 起经 IEditorKernel.onLinePrefixSuggestion 接入。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { parseListPrefix, nextListPrefix } from './sequence'

describe('parseListPrefix —— 9 种模式识别', () => {
  it('1. 阿拉伯数字 + 点', () => {
    expect(parseListPrefix('1. item')).toBe('1. ')
    expect(parseListPrefix('12. item')).toBe('12. ')
  })
  it('1b. 阿拉伯数字 + 点 + 无空格（排除小数）', () => {
    expect(parseListPrefix('2.内容')).toBe('2. ')
    expect(parseListPrefix('2.5')).toBeNull() // 小数不匹配
  })
  it('2. 阿拉伯数字 + 括号', () => {
    expect(parseListPrefix('1) item')).toBe('1) ')
  })
  it('3. 圆圈数字', () => {
    expect(parseListPrefix('① item')).toBe('① ')
    expect(parseListPrefix('⑳ item')).toBe('⑳ ')
  })
  it('4. 中文数字 + 分隔符', () => {
    expect(parseListPrefix('一、item')).toBe('一、 ')
    expect(parseListPrefix('二，item')).toBe('二， ')
    expect(parseListPrefix('十. item')).toBe('十. ')
  })
  it('5. "第" + 中文数字', () => {
    expect(parseListPrefix('第一、item')).toBe('第一、 ')
  })
  it('6. "其" + 中文数字', () => {
    expect(parseListPrefix('其一、item')).toBe('其一、 ')
  })
  it('7. 字母 + 点', () => {
    expect(parseListPrefix('a. item')).toBe('a. ')
    expect(parseListPrefix('A. item')).toBe('A. ')
  })
  it('8. 字母 + 括号', () => {
    expect(parseListPrefix('a) item')).toBe('a) ')
  })
  it('9. 项目符号', () => {
    expect(parseListPrefix('- item')).toBe('- ')
    expect(parseListPrefix('* item')).toBe('* ')
    expect(parseListPrefix('+ item')).toBe('+ ')
  })
  it('前导空白容忍（trimStart 后匹配，返回不含前导空白的前缀）', () => {
    // 实现先 trimStart 再匹配，故返回 '1. '（不含前导空格）；能识别即满足行首建议需求
    expect(parseListPrefix('   1. item')).toBe('1. ')
  })
  it('非列表行 → null', () => {
    expect(parseListPrefix('plain text')).toBeNull()
    expect(parseListPrefix('')).toBeNull()
    expect(parseListPrefix('   ')).toBeNull()
  })
})

describe('nextListPrefix —— 下一行序号生成', () => {
  it('阿拉伯数字递增', () => {
    expect(nextListPrefix('1. ')).toBe('2. ')
    expect(nextListPrefix('9. ')).toBe('10. ')
    expect(nextListPrefix('1) ')).toBe('2) ')
  })
  it('圆圈数字递增 + 跨段降级', () => {
    expect(nextListPrefix('① ')).toBe('② ')
    expect(nextListPrefix('⑳ ')).toBe('㉑ ') // U+2473 → U+3251
    expect(nextListPrefix('㊿ ')).toBe('51. ') // 超过 ㊿ 降级阿拉伯
  })
  it('中文数字递增', () => {
    expect(nextListPrefix('一、 ')).toBe('二、 ')
    expect(nextListPrefix('九、 ')).toBe('十、 ')
    expect(nextListPrefix('十、 ')).toBe('十一、 ')
    expect(nextListPrefix('十九、 ')).toBe('二十、 ')
    expect(nextListPrefix('九十八、 ')).toBe('九十九、 ')
    expect(nextListPrefix('九十九、 ')).toBeNull() // 超出 99
  })
  it('"第"/"其" + 中文数字', () => {
    expect(nextListPrefix('第一、 ')).toBe('第二、 ')
    expect(nextListPrefix('其一、 ')).toBe('其二、 ')
  })
  it('字母递增 + 终止', () => {
    expect(nextListPrefix('a. ')).toBe('b. ')
    expect(nextListPrefix('A) ')).toBe('B) ')
    expect(nextListPrefix('z. ')).toBeNull()
    expect(nextListPrefix('Z. ')).toBeNull()
  })
  it('项目符号保持不变', () => {
    expect(nextListPrefix('- ')).toBe('- ')
    expect(nextListPrefix('* ')).toBe('* ')
  })
  it('未知前缀 → null', () => {
    expect(nextListPrefix('??? ')).toBeNull()
  })
})

describe('parse → next 联动（行首建议闭环）', () => {
  const cases = ['1. a', '① a', '一、a', '第一、a', 'a. a', '- a']
  for (const line of cases) {
    it(`"${line}" 可解析并生成下一行`, () => {
      const prefix = parseListPrefix(line)
      expect(prefix).toBeTruthy()
      expect(nextListPrefix(prefix!)).toBeTruthy()
    })
  }
})