/**
 * v0.3.8 / T101 纯函数测试：Chat 方案声明（r-plan）解析 / 前提校验输入映射 / 方案编号 / 指令文本。
 */
import { describe, it, expect, vi } from 'vitest'
import {
  parseChatPlan,
  planToPreconditionInput,
  createPlanId,
  getChatPlanInstruction,
  CHAT_PLAN_BLOCK_LANGUAGE,
  CHAT_PLAN_INSTRUCTION_EN,
  CHAT_PLAN_INSTRUCTION_ZH,
  CHAT_PLAN_UNKNOWN_METHOD,
  type ChatPlan
} from '../chatPlan'
import { checkPreconditions } from '../preconditions'
import { METHODS } from '../../data/methodRegistry'
import type { ParseResult } from '../dataService'

const FENCE = '```'

/** 生成一个 fenced 代码块（默认 ```r-plan）。 */
function block(json: string, info = 'r-plan', fence = FENCE): string {
  return `${fence}${info}\n${json}\n${fence}`
}

/** 与真实数据列同名的两组合格数据（用于把映射结果直接喂给 checkPreconditions）。 */
function makeDataset(): Pick<ParseResult, 'columnInfo' | 'rows'> {
  const rows = [
    { 数学成绩: 80, 性别: '男', stress: 1, support: 2, anxiety: 3 },
    { 数学成绩: 85, 性别: '男', stress: 2, support: 3, anxiety: 4 },
    { 数学成绩: 90, 性别: '男', stress: 3, support: 4, anxiety: 5 },
    { 数学成绩: 75, 性别: '女', stress: 2, support: 3, anxiety: 4 },
    { 数学成绩: 88, 性别: '女', stress: 3, support: 4, anxiety: 5 },
    { 数学成绩: 92, 性别: '女', stress: 4, support: 5, anxiety: 6 }
  ]
  const columnInfo: ParseResult['columnInfo'] = [
    { name: '数学成绩', type: 'numeric', missing: 0, total: rows.length },
    { name: '性别', type: 'string', missing: 0, total: rows.length },
    { name: 'stress', type: 'numeric', missing: 0, total: rows.length },
    { name: 'support', type: 'numeric', missing: 0, total: rows.length },
    { name: 'anxiety', type: 'numeric', missing: 0, total: rows.length }
  ]
  return { columnInfo, rows }
}

const ttestPlan: ChatPlan = {
  method: 'ttest_independent',
  methodKnown: true,
  variables: ['数学成绩'],
  groupVar: '性别'
}

describe('parseChatPlan（T101 r-plan 解析）', () => {
  it('解析正文中 r-plan 声明的 t 检验方案（可带紧随的 r-execute 块）', () => {
    const reply = [
      '我用独立样本 t 检验比较不同性别的数学成绩。',
      '',
      '```r-plan',
      '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}',
      '```',
      '',
      '```r-execute',
      't.test(数学成绩 ~ 性别, data = data)',
      '```',
      '',
      '运行后我会解释结果。'
    ].join('\n')
    expect(parseChatPlan(reply)).toEqual(ttestPlan)
  })

  it('解析 variables / groupVar / roles / options / texts 全部字段', () => {
    const json = JSON.stringify({
      method: 'regression',
      variables: ['stress', 'support'],
      groupVar: '性别',
      roles: { x: 'stress', m: 'support', y: 'anxiety' },
      options: { correlationMethod: 'spearman' },
      texts: { pathSpec: 'x -> m\nm -> y' }
    })
    expect(parseChatPlan(block(json))).toEqual({
      method: 'regression',
      methodKnown: true,
      variables: ['stress', 'support'],
      groupVar: '性别',
      roles: { x: 'stress', m: 'support', y: 'anxiety' },
      options: { correlationMethod: 'spearman' },
      texts: { pathSpec: 'x -> m\nm -> y' }
    })
  })

  it('未注册方法：method=unknown、methodKnown=false、rawMethod 保留原值；其它字段仍清洗保留', () => {
    const json = JSON.stringify({
      method: 'ttest_three_groups',
      variables: ['score'],
      groupVar: 'group'
    })
    expect(parseChatPlan(block(json))).toEqual({
      method: 'unknown',
      methodKnown: false,
      rawMethod: 'ttest_three_groups',
      variables: ['score'],
      groupVar: 'group'
    })
  })

  it('字面量 "unknown"：methodKnown=false，rawMethod="unknown"', () => {
    expect(parseChatPlan(block('{"method":"unknown"}'))).toEqual({
      method: 'unknown',
      methodKnown: false,
      rawMethod: 'unknown'
    })
  })

  it('注册方法 id 大小写不敏感归一为规范 id，并在 rawMethod 保留原写法', () => {
    const json =
      '{"method":"TTest_Independent","variables":["数学成绩"],"groupVar":"性别"}'
    expect(parseChatPlan(block(json))).toEqual({
      method: 'ttest_independent',
      methodKnown: true,
      rawMethod: 'TTest_Independent',
      variables: ['数学成绩'],
      groupVar: '性别'
    })
    // 完全一致的写法不写 rawMethod
    const exact = parseChatPlan(block('{"method":"ttest_independent"}'))
    expect(exact).toEqual({ method: 'ttest_independent', methodKnown: true })
    expect(exact).not.toHaveProperty('rawMethod')
  })

  it('注册表中所有方法 id 都能识别', () => {
    for (const m of METHODS) {
      const plan = parseChatPlan(block(JSON.stringify({ method: m.id })))
      expect(plan, m.id).not.toBeNull()
      expect(plan?.method).toBe(m.id)
      expect(plan?.methodKnown).toBe(true)
    }
  })

  it('非法 JSON / 顶层非对象 / 缺 method / method 非字符串或空白 → null', () => {
    const invalidBodies = [
      '{not json}',
      '{"method":"ttest_independent",}', // 尾逗号
      '{"method":"ttest_independent"} // 注释',
      '[]',
      '"ttest_independent"',
      'null',
      '123',
      'true',
      '{"variables":["x"]}', // 缺 method
      '{"method":123}',
      '{"method":["ttest_independent"]}',
      '{"method":{"id":"ttest_independent"}}',
      '{"method":""}',
      '{"method":"   "}'
    ]
    for (const body of invalidBodies) {
      expect(parseChatPlan(block(body)), body).toBeNull()
    }
  })

  it('没有 r-plan 块 / 只有 r-execute / 只有裸 JSON / 行内提及 → null（不从代码猜方法）', () => {
    const onlyProse = '这段回复没有声明分析方案，只解释概念。'
    expect(parseChatPlan(onlyProse)).toBeNull()
    const onlyExecute = [
      '```r-execute',
      't.test(score ~ group, data = data)',
      '```'
    ].join('\n')
    expect(parseChatPlan(onlyExecute)).toBeNull()
    // 裸 JSON 没有被 r-plan 围栏包裹 → 不认
    expect(
      parseChatPlan('{"method":"ttest_independent","variables":["x"],"groupVar":"g"}')
    ).toBeNull()
    // 行内提及 r-plan（没有围栏块）→ 不认
    expect(parseChatPlan('请输出一个 r-plan 块，内容为 {"method":"anova"}。')).toBeNull()
    expect(parseChatPlan('')).toBeNull()
  })

  it('未闭合的 r-plan 块（流式截断）→ null', () => {
    const unclosed = [
      '```r-plan',
      '{"method":"ttest_independent","variables":["数学成绩"]}'
    ].join('\n')
    expect(parseChatPlan(unclosed)).toBeNull()
    // 后续 r-execute 的围栏不会把未闭合的 r-plan 误救回来
    const unclosedThenExecute = [
      '```r-plan',
      '{"method":"ttest_independent","variables":["数学成绩"]}',
      '```r-execute',
      't.test(数学成绩 ~ 性别, data = data)',
      '```'
    ].join('\n')
    expect(parseChatPlan(unclosedThenExecute)).toBeNull()
  })

  it.each([
    [
      '大写语言标记',
      '```R-PLAN\n{"method":"anova","variables":["score"],"groupVar":"group"}\n```'
    ],
    [
      '语言标记前后空格',
      '```   r-plan   \n{"method":"anova","variables":["score"],"groupVar":"group"}\n```'
    ],
    [
      '语言标记带 json 后缀',
      '```r-plan json\n{"method":"anova","variables":["score"],"groupVar":"group"}\n```'
    ],
    [
      '围栏缩进',
      '  ```r-plan\n{"method":"anova","variables":["score"],"groupVar":"group"}\n  ```'
    ],
    [
      '波浪线围栏',
      '~~~r-plan\n{"method":"anova","variables":["score"],"groupVar":"group"}\n~~~'
    ],
    [
      '四个反引号围栏',
      '````r-plan\n{"method":"anova","variables":["score"],"groupVar":"group"}\n````'
    ],
    [
      'CRLF 换行',
      '说明\r\n```r-plan\r\n{"method":"anova","variables":["score"],"groupVar":"group"}\r\n```\r\n结束'
    ],
    [
      '闭合围栏后带空格',
      '```r-plan\n{"method":"anova","variables":["score"],"groupVar":"group"}\n```   \n结束'
    ],
    [
      '块内 JSON 前后有空行',
      '```r-plan\n\n\n{"method":"anova","variables":["score"],"groupVar":"group"}\n\n\n```'
    ]
  ])('围栏写法兼容：%s', (_name, content) => {
    expect(parseChatPlan(content)).toEqual({
      method: 'anova',
      methodKnown: true,
      variables: ['score'],
      groupVar: 'group'
    })
  })

  it('忽略其它代码块（如 markdown 教程）里的 r-plan 示例，取真正的 r-plan 块', () => {
    const content = [
      '参考格式如下（只是示例）：',
      '````markdown',
      '```r-plan',
      '{"method":"descriptive","variables":["错误示例"]}',
      '```',
      '````',
      '',
      '正式方案：',
      '```r-plan',
      '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}',
      '```',
      '',
      '```r-execute',
      't.test(数学成绩 ~ 性别, data = data)',
      '```'
    ].join('\n')
    expect(parseChatPlan(content)).toEqual(ttestPlan)
  })

  it('只有教程示例、没有真正的 r-plan 块 → null', () => {
    const content = [
      '参考格式如下：',
      '````markdown',
      '```r-plan',
      '{"method":"descriptive","variables":["错误示例"]}',
      '```',
      '````'
    ].join('\n')
    expect(parseChatPlan(content)).toBeNull()
  })

  it('多个 r-plan 块：跳过解析失败的，取第一个能解析成功的', () => {
    const content = [
      '```r-plan',
      '{坏掉的 JSON',
      '```',
      '',
      '```r-execute',
      'x <- 1',
      '```',
      '',
      '```r-plan',
      '{"method":"anova","variables":["score"],"groupVar":"group"}',
      '```'
    ].join('\n')
    expect(parseChatPlan(content)).toEqual({
      method: 'anova',
      methodKnown: true,
      variables: ['score'],
      groupVar: 'group'
    })
  })

  it('多个合法 r-plan 块：取第一个（对应随后的第一个 r-execute）', () => {
    const content = [
      '```r-plan',
      '{"method":"anova","variables":["score"],"groupVar":"group"}',
      '```',
      '```r-plan',
      '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}',
      '```'
    ].join('\n')
    expect(parseChatPlan(content)?.method).toBe('anova')
  })

  it('字段清洗：标量转字符串、空值/非标量丢弃、单字符串 variables 归一为数组、未知字段忽略', () => {
    const json = JSON.stringify({
      method: 'mediation',
      variables: ['x', 1, null, '  ', { a: 1 }, ['y']],
      groupVar: '  ',
      roles: { x: 'stress', m: 2, y: null, '  ': 'z', w: { a: 1 } },
      options: { correlationMethod: 'spearman', mu: 50, flag: true, bad: {} },
      texts: { pathSpec: 'x -> m\nm -> y', n: 3, bad: [] },
      extra: 'ignored'
    })
    expect(parseChatPlan(block(json))).toEqual({
      method: 'mediation',
      methodKnown: true,
      variables: ['x', '1'],
      roles: { x: 'stress', m: '2' },
      options: { correlationMethod: 'spearman', mu: '50', flag: 'true' },
      texts: { pathSpec: 'x -> m\nm -> y', n: '3' }
    })
  })

  it('字段清洗：variables 为单个字符串时归一为单元素数组；类型不符的容器字段被忽略', () => {
    const single = JSON.stringify({ method: 'descriptive', variables: ' 数学成绩 ' })
    expect(parseChatPlan(block(single))).toEqual({
      method: 'descriptive',
      methodKnown: true,
      variables: ['数学成绩']
    })
    const wrongTypes = JSON.stringify({
      method: 'descriptive',
      variables: { a: 'x' },
      groupVar: ['g'],
      roles: ['x'],
      options: 'not-an-object',
      texts: 42
    })
    expect(parseChatPlan(block(wrongTypes))).toEqual({
      method: 'descriptive',
      methodKnown: true
    })
    const empties = JSON.stringify({
      method: 'descriptive',
      variables: [],
      groupVar: '',
      roles: {},
      options: {},
      texts: {}
    })
    expect(parseChatPlan(block(empties))).toEqual({
      method: 'descriptive',
      methodKnown: true
    })
  })
})

describe('给 AI 的 r-plan 指令（常量与示例自洽）', () => {
  it('语言标记与 unknown 常量', () => {
    expect(CHAT_PLAN_BLOCK_LANGUAGE).toBe('r-plan')
    expect(CHAT_PLAN_UNKNOWN_METHOD).toBe('unknown')
  })

  it('中文指令包含约定字段、t 检验完整示例与 unknown 示例', () => {
    const zh = CHAT_PLAN_INSTRUCTION_ZH
    expect(zh).toContain('```r-plan')
    expect(zh).toContain('```r-execute')
    expect(zh).toContain('- method：')
    expect(zh).toContain('- variables：')
    expect(zh).toContain('- groupVar：')
    expect(zh).toContain('- roles：')
    expect(zh).toContain('- options：')
    expect(zh).toContain('- texts：')
    expect(zh).toContain(
      '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}'
    )
    expect(zh).toContain('{"method":"unknown"}')
    expect(zh).toContain('r-plan 在前')
  })

  it('英文指令包含约定字段、t 检验完整示例与 unknown 示例', () => {
    const en = CHAT_PLAN_INSTRUCTION_EN
    expect(en).toContain('```r-plan')
    expect(en).toContain('```r-execute')
    expect(en).toContain('- method:')
    expect(en).toContain('- variables:')
    expect(en).toContain('- groupVar:')
    expect(en).toContain('- roles:')
    expect(en).toContain('- options:')
    expect(en).toContain('- texts:')
    expect(en).toContain(
      '{"method":"ttest_independent","variables":["math_score"],"groupVar":"gender"}'
    )
    expect(en).toContain('{"method":"unknown"}')
  })

  it('getChatPlanInstruction 按语言选择：zh* → 中文，其它 → 英文', () => {
    expect(getChatPlanInstruction('zh-CN')).toBe(CHAT_PLAN_INSTRUCTION_ZH)
    expect(getChatPlanInstruction('zh')).toBe(CHAT_PLAN_INSTRUCTION_ZH)
    expect(getChatPlanInstruction('en-US')).toBe(CHAT_PLAN_INSTRUCTION_EN)
    expect(getChatPlanInstruction('ja-JP')).toBe(CHAT_PLAN_INSTRUCTION_EN)
    expect(getChatPlanInstruction(undefined)).toBe(CHAT_PLAN_INSTRUCTION_EN)
  })

  it('指令里的示例块本身能被 parseChatPlan 解析（中 / 英）', () => {
    expect(parseChatPlan(CHAT_PLAN_INSTRUCTION_ZH)).toEqual(ttestPlan)
    expect(parseChatPlan(CHAT_PLAN_INSTRUCTION_EN)).toEqual({
      method: 'ttest_independent',
      methodKnown: true,
      variables: ['math_score'],
      groupVar: 'gender'
    })
  })
})

describe('planToPreconditionInput（ChatPlan → checkPreconditions 输入）', () => {
  it('已知方法映射到 PreconditionInput：columns/rows 原样、variables→depVars、groupVar→groupVar', () => {
    const plan = parseChatPlan(
      block('{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}')
    )
    expect(plan).not.toBeNull()
    const ds = makeDataset()
    const input = planToPreconditionInput(plan!, ds)
    expect(input).not.toBeNull()
    expect(input).toEqual({
      methodId: 'ttest_independent',
      columns: ds.columnInfo,
      rows: ds.rows,
      depVars: ['数学成绩'],
      groupVar: '性别'
    })
    expect(input!.columns).toBe(ds.columnInfo)
    expect(input!.rows).toBe(ds.rows)
  })

  it('roles → roleVars、options → options、texts → textValues；返回副本，不污染 plan', () => {
    const plan: ChatPlan = {
      method: 'mediation',
      methodKnown: true,
      variables: ['x'],
      groupVar: 'g',
      roles: { x: 'stress', m: 'support', y: 'anxiety' },
      options: { correlationMethod: 'spearman' },
      texts: { pathSpec: 'x -> m\nm -> y' }
    }
    const ds = makeDataset()
    const input = planToPreconditionInput(plan, ds)
    expect(input).toEqual({
      methodId: 'mediation',
      columns: ds.columnInfo,
      rows: ds.rows,
      depVars: ['x'],
      groupVar: 'g',
      roleVars: { x: 'stress', m: 'support', y: 'anxiety' },
      options: { correlationMethod: 'spearman' },
      textValues: { pathSpec: 'x -> m\nm -> y' }
    })
    // 修改输入副本不影响 ChatPlan
    input!.roleVars!.x = 'changed'
    input!.options!.correlationMethod = 'pearson'
    input!.textValues!.pathSpec = 'changed'
    input!.depVars.push('extra')
    expect(plan.roles).toEqual({ x: 'stress', m: 'support', y: 'anxiety' })
    expect(plan.options).toEqual({ correlationMethod: 'spearman' })
    expect(plan.texts).toEqual({ pathSpec: 'x -> m\nm -> y' })
    expect(plan.variables).toEqual(['x'])
  })

  it('未知方法 / 常量 unknown → null（不得当成通过预检）', () => {
    const unknown = parseChatPlan(
      block('{"method":"ttest_three_groups","variables":["数学成绩"],"groupVar":"性别"}')
    )
    expect(unknown?.methodKnown).toBe(false)
    expect(planToPreconditionInput(unknown!, makeDataset())).toBeNull()
    const literal = parseChatPlan(block('{"method":"unknown"}'))
    expect(planToPreconditionInput(literal!, makeDataset())).toBeNull()
  })

  it('防御：手工构造 methodKnown=true 但方法不在注册表 → null', () => {
    expect(
      planToPreconditionInput(
        { method: 'not_a_registered_method', methodKnown: true },
        makeDataset()
      )
    ).toBeNull()
  })

  it('已知方法但 variables / groupVar 缺失：仍返回输入（depVars=[]），由 checkPreconditions 给 issues', () => {
    const plan = parseChatPlan(block('{"method":"ttest_independent"}'))
    const ds = makeDataset()
    const input = planToPreconditionInput(plan!, ds)
    expect(input).not.toBeNull()
    expect(input!.methodId).toBe('ttest_independent')
    expect(input!.depVars).toEqual([])
    expect(input).not.toHaveProperty('groupVar')
    expect(input).not.toHaveProperty('roleVars')
    expect(input).not.toHaveProperty('options')
    expect(input).not.toHaveProperty('textValues')
    const keys = checkPreconditions(input!).map((i) => i.key)
    expect(keys).toContain('precondition.tooFewVariables')
    expect(keys).toContain('precondition.groupVariableRequired')
  })

  it('映射结果直接用于 checkPreconditions：合格方案通过，分组不足被拦', () => {
    const ds = makeDataset()
    const okPlan = parseChatPlan(
      block('{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}')
    )!
    expect(checkPreconditions(planToPreconditionInput(okPlan, ds)!)).toEqual([])

    // 三组数据（组别水平多于 2）→ 独立样本 t 检验被拦，并带 ANOVA 替代建议
    const threeGroups: Pick<ParseResult, 'columnInfo' | 'rows'> = {
      columnInfo: ds.columnInfo,
      rows: ds.rows.map((r, i) => ({ ...r, 性别: i < 2 ? '男' : i < 4 ? '女' : '其他' }))
    }
    const blockedPlan = parseChatPlan(
      block('{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}')
    )!
    const issues = checkPreconditions(planToPreconditionInput(blockedPlan, threeGroups)!)
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.map((i) => i.key)).toContain('precondition.ttestGroupLevelsTooMany')
  })
})

describe('createPlanId（方案编号）', () => {
  it('格式：plan-<methodSlug>-<timestamp36>-<random4>，方法名只作可读前缀', () => {
    const id = createPlanId('ttest_independent')
    expect(id).toMatch(/^plan-ttest_independent-[a-z0-9]+-[a-z0-9]{4}$/)
    expect(createPlanId('TTest_Independent')).toMatch(
      /^plan-ttest_independent-[a-z0-9]+-[a-z0-9]{4}$/
    )
    expect(createPlanId('custom method!')).toMatch(
      /^plan-custom_method-[a-z0-9]+-[a-z0-9]{4}$/
    )
    expect(createPlanId('unknown')).toMatch(/^plan-unknown-[a-z0-9]+-[a-z0-9]{4}$/)
    // 空方法 / 纯非 ASCII 方法 → slug 回落为 unknown
    expect(createPlanId('')).toMatch(/^plan-unknown-[a-z0-9]+-[a-z0-9]{4}$/)
    expect(createPlanId('自定义方法')).toMatch(/^plan-unknown-[a-z0-9]+-[a-z0-9]{4}$/)
  })

  it('大量连续生成仍唯一', () => {
    const ids = Array.from({ length: 300 }, (_, i) =>
      createPlanId(i % 2 === 0 ? 'anova' : 'unknown')
    )
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^plan-[a-z0-9_]+-[a-z0-9]+-[a-z0-9]{4}$/)
  })

  it('同一毫秒 + 相同随机数下也保证唯一（Set + 序号兜底）', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000000)
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.123456789)
    try {
      const ids = [createPlanId('anova'), createPlanId('anova'), createPlanId('anova')]
      expect(new Set(ids).size).toBe(3)
      for (const id of ids) expect(id).toMatch(/^plan-anova-[a-z0-9]+-[a-z0-9]{4}$/)
    } finally {
      nowSpy.mockRestore()
      randomSpy.mockRestore()
    }
  })
})
