// ============================================================================
// core/syntax/inline-start.test.ts —— 席 B P1-3 终止符起始判定契约
//
// 危险集（可能静默失效 → 校验期警告）：纯字母/中文/数字起始、字符类全普通、
// 可空量词后仍普通起始、组包裹普通起始、交替各分支皆普通。
// 合法集（不得误伤）：# 起始、标准 lookbehind、N-3 leadGuard 回退、反引号/
// 星号起始、`.`、\w/\s 及否定类、否定字符类、含终止符分支的交替、^/\b 前导。
// ============================================================================

import { describe, it, expect } from 'vitest'
import { inlinePatternMayBeInert, mayMatchStartSafe } from './inline-start'

describe('inlinePatternMayBeInert —— 危险集（应警告）', () => {
  const inert: Array<[string, string]> = [
    ['TODO', '纯字母起始（席 B 点名）'],
    ['BUG-123', '字母+连字符起始（席 B 点名）'],
    ['CVE-\\d{4}-\\d{4,}', 'CVE 编号起始（席 B 点名）'],
    ['待办事项', '中文起始（席 B 点名）'],
    ['修复:bug', '中文+终止符混排但核心首字符中文'],
    ['\\d+', '数字类起始（正文 run 中部不命中）'],
    ['[a-z]+', '普通字符类起始'],
    ['[0-9]+', '数字范围类起始'],
    ['123', '数字字面起始'],
    ['a*TODO', '可空量词后仍普通起始（T 亦不安全）'],
    ['(?:TODO)', '组包裹普通起始'],
    ['TODO|FIXME', '交替各分支皆普通'],
  ]
  it.each(inert)('%s（%s）→ inert=true', (p) => {
    expect(inlinePatternMayBeInert(p)).toBe(true)
  })
})

describe('inlinePatternMayBeInert —— 合法集（不得误伤）', () => {
  const safe: Array<[string, string]> = [
    ['#123', '# 起始（L2 S3 向量）'],
    ['#(\\d+)', '#+捕获组（示例包核心）'],
    ['(?<![\\w/&#])#(\\d+)\\b', '标准 lookbehind（示例包模式，P0-B 第一回归向量）'],
    ['(?:^|[^\\w/&#])(#(\\d+))\\b', 'N-3 leadGuard 回退（核心首字符 #）'],
    ['`([^`]+)`', '反引号起始（行内代码字符）'],
    ['\\*(\\w+)\\*', '转义星号起始'],
    ['*(\\w+)', '星号字面起始'],
    ['.', '点号（任意字符含终止符）'],
    ['[\\s\\S]', '任意字符类'],
    ['\\w+', '单词类（含 _ 终止符）'],
    ['\\s+', '空白类（含 \\n 终止符）'],
    ['[^a-z]+', '否定字符类（补集含终止符）'],
    ['[^\\d]+', '否定数字类'],
    ['#issue|TODO', '交替含终止符分支'],
    ['[#@]\\w+', '字符类含终止符'],
    ['^#123', '^ 锚点前导不改变核心 # 起始'],
    ['\\b#123', '\\b 零宽断言前导'],
    ['[A-Za-z_]+', '类含 _（终止符）→ 安全'],
    ['\\u0023x', '转义 #（\\u0023 = #）'],
  ]
  it.each(safe)('%s（%s）→ inert=false', (p) => {
    expect(inlinePatternMayBeInert(p)).toBe(false)
  })
})

describe('mayMatchStartSafe —— 导出原语与边缘', () => {
  it('仅锚点/空 → 保守安全（不误伤）', () => {
    expect(mayMatchStartSafe('^')).toBe(true)
    expect(mayMatchStartSafe('')).toBe(true)
  })
  it('lookahead 前导透明（首字符在 lookahead 之后）', () => {
    expect(mayMatchStartSafe('(?=#)TODO')).toBe(false) // 核心仍 T 起始
    expect(mayMatchStartSafe('(?=x)#123')).toBe(true)
  })
  it('嵌套组与量词组合', () => {
    expect(mayMatchStartSafe('(?:(?:#)+)x')).toBe(true)
    expect(mayMatchStartSafe('(?:a|b){2,3}')).toBe(false)
    expect(mayMatchStartSafe('(?:#|a){2,3}')).toBe(true)
  })
  it('与 deriveLeadGuard 口径一致（回退形态识别核心组）', () => {
    // leadGuard 形态核心 # 起始 → 安全；非 leadGuard 的类似前缀按普通解析
    expect(mayMatchStartSafe('(?:^|,)(a)b')).toBe(false) // deriveLeadGuard true，核心 a 起始
  })
})