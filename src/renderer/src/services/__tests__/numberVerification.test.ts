/**
 * T55 AI 数字校验单测（numberVerification.ts）
 *
 * 目标：AI 解读里**正确引用**的统计量不被误报；**写错/截断/编造**的数字必须被标出；
 * 小整数、年份、常见阈值不触发误报；舍入、百分比、科学计数、负号、千分位、
 * p 展示串（p < .001 / p = .026）都有正反用例。
 * v0.3.8 / T112：带 %/％ 的 token 额外接受 |fact| ≤ 1 的 0–1 事实 ×100（单向，
 * 如 0.7400 → 74.0% 通过）；整数百分比仍跳过、反向不换算、相对容差仍只给科学计数法。
 *
 * 样本策略：
 *   - 主路径用**真实 parseROutput 输出**（字段契约与 parser-fields.test.ts /
 *     r-contract.test.ts 的 R 输出样例同源），而不是手搓 ParsedAnalysis——保证事实集合的
 *     形态与线上一致（p 展示串、百分比字符串、科学计数、95% CI 区间、diagnostics…）。
 *   - 边界规则（舍入、白名单、有效数字等）用小型 FactSource 精确夹逼，断言到具体 token。
 *
 * 计数约定（与实现注释一致）：`checked` 与 `mismatches` 都按 token **出现次数**计，
 * 同一数字出现两次 → checked +2；若写错则 mismatches 里两条（各自 index/context）。
 */

import { describe, it, expect } from 'vitest'
import { parseROutput } from '../resultParser'
import {
  collectFactNumbers,
  verifyInterpretationNumbers,
  type FactSource,
  type NumberVerificationResult
} from '../numberVerification'

/* ══════════════════════════════════════════════════════════════════
 * 真实 R 输出样本
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 独立样本 t 检验：取自 r-contract.test.ts 的 ttest_independent 样例
 * （parser-fields.test.ts 的同源样例；额外带 RESULT_POOLED 与 ASSUMPTION 两行）。
 * 关键事实：t=-3.7671、df=18.33、p 展示 "p = 0.001"、p 原始 0.0014、
 * 均值差=-7.2449、CI=[-11.2805, -3.2093]、Cohen's d=1.2；
 * 诊断：Fligner "p = 0.045"；表注：p < 0.05。
 */
const T_TEST_OUTPUT = [
  '=== 独立样本 t 检验 ===',
  'GRP|0|19|17.1474|3.8340',
  'GRP|1|19|20.6633|2.9097',
  'ASSUMPTION|Fligner|p = 0.045|0.045',
  'METHOD|Welch Two Sample t-test',
  'RESULT_IND|-3.7671|18.33|p = 0.001|0.0014|-7.2449|-11.2805|-3.2093|1.2|0.0606',
  'RESULT_POOLED|-3.7671|58.00|p = 0.001|0.0004',
  'CONCL|两组差异具有统计学意义'
].join('\n')

/** 单因素方差分析：r-contract.test.ts 的 anova 样例 */
const ANOVA_OUTPUT = [
  '=== 单因素方差分析 ===',
  'LEVELS|3|L1,L2,L3',
  'GRP|L1|50|5.0060|0.3525',
  'GRP|L2|50|5.9360|0.5162',
  'GRP|L3|50|6.5880|0.6359',
  'ANOVA_ROW|组间|2|63.2121|31.6061|119.2645|p < 0.001|1.6696692e-31',
  'ANOVA_ROW|组内|147|38.9562|0.2650|NA|NA|NA',
  'ANOVA_ROW|总计|149|102.1683|NA|NA|NA|NA',
  'EFFECT|eta2|0.6187',
  'EFFECT|omega2|0.6139',
  'ASSUMPTION|Levene|p = 0.123|0.123',
  'POSTHOC|L2-L1|0.9300|0.6539|1.2061|p < 0.001|1e-10',
  'CONCL|各组均值差异具有统计学意义'
].join('\n')

/** 探索性因子分析：r-contract.test.ts 的 efa 样例（含百分比与 2.0876321e-309） */
const EFA_OUTPUT = [
  '=== 探索性因子分析 (EFA) ===',
  'BARTLETT|549.4197|28|p < 0.001|2.0876321e-309',
  'KMO|0.8475',
  'KMO_ITEM|q1|0.8202',
  'NFACTOR|2',
  'EIGEN|1|3.2651|40.81|40.81',
  'EIGEN|2|2.9818|37.27|78.09',
  'LOAD_HEAD|item|F1|F2|communality',
  'LOAD|q1|0.0454|0.8822|0.7803',
  'LOAD|q2|0.0322|0.8739|0.7647',
  'LOAD|q5|0.9137|-0.0156|0.8350',
  'PRIMARY|q1|2',
  'PRIMARY|q2|2',
  'PRIMARY|q5|1',
  'CONCL|KMO = 0.848（适合），Bartlett 检验显著（p < 0.001），数据适合做因子分析'
].join('\n')

/** 频数统计：r-contract.test.ts 的 frequency 样例（百分比列是数值 33.3，不是字符串） */
const FREQUENCY_OUTPUT = [
  '=== 频数统计 ===',
  'FREQ_HEAD|Species|150|0',
  'FREQ|Species|setosa|50|33.3|33.3',
  'FREQ|Species|versicolor|50|33.3|33.3',
  'FREQ|Species|virginica|50|33.3|33.3'
].join('\n')

/** 相关分析：r-contract.test.ts 的 correlation 样例（负相关 + 负 CI 下限/上限） */
const CORRELATION_OUTPUT = [
  '=== 相关分析 (pearson) ===',
  'VARS|mpg|wt|pearson',
  'DESC_COR|32|20.0906|6.0269|3.2173|0.9785',
  'RESULT_COR|-0.8677|p < 0.001|1.293959e-10|32',
  'CI_COR|-0.9338|-0.7441',
  'CONCL|存在极显著相关'
].join('\n')

/**
 * 信度分析：按 rService 字段契约构造（ITEMS|项目数|有效样本、ALPHA|α|标准化 α、
 * ALPHA_CI|下限|上限），与 r-contract.test.ts 的 reliability 样例同构；
 * 取 300 份有效样本以覆盖“≥100 的整数仍要核对”的场景。
 */
const RELIABILITY_OUTPUT = [
  "=== 信度分析 (Cronbach's α) ===",
  'REVERSED|item4r',
  'ITEMS|5|300',
  'ALPHA|0.8434|0.8501',
  'ALPHA_CI|0.7800|0.8900',
  'ITEM|q1|3.4121|0.8123|0.6521|0.8100',
  'CONCL|信度良好'
].join('\n')

/* ══════════════════════════════════════════════════════════════════
 * 测试小工具
 * ══════════════════════════════════════════════════════════════════ */

/** 只带三个事实字段的 FactSource；未给出的字段为空 */
function source(over: Partial<FactSource> = {}): FactSource {
  return {
    tables: over.tables ?? [],
    keyValues: over.keyValues ?? {},
    diagnostics: over.diagnostics ?? []
  }
}

/** 以单个数字作为全部事实，核对一段文本 */
function verifyAgainst(text: string, fact: number): NumberVerificationResult {
  return verifyInterpretationNumbers(text, source({ keyValues: { fact } }))
}

/** mismatch 的 token 列表（让断言读起来更像“哪些数字被标了”） */
function badTokens(result: NumberVerificationResult): string[] {
  return result.mismatches.map((m) => m.token)
}

/**
 * 测试模板里的“人类式四舍五入”（十进制移位），避免 `(1.005).toFixed(2) === '1.00'`
 * 这种二进制坑；模板化解读要用它生成与手算一致的展示串。
 */
function humanRound(value: number, decimals: number): string {
  const shifted = Math.round(Number(`${value}e${decimals}`))
  return (shifted / 10 ** decimals).toFixed(decimals)
}

/* ══════════════════════════════════════════════════════════════════
 * 一、collectFactNumbers：事实集合
 * ══════════════════════════════════════════════════════════════════ */

describe('collectFactNumbers：从真实 parser 输出收集事实数字', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)
  const facts = collectFactNumbers(parsed)

  it('表格单元格、表头、表注、keyValues、diagnostics 里的数字全部入集', () => {
    expect(facts).toEqual(
      expect.arrayContaining([
        // 表1 各组描述统计（单元格）
        0, 19, 17.1474, 3.834, 1, 20.6633, 2.9097,
        // 表2 统计量（单元格）：p 展示串 "p = 0.001" 抽出 0.001
        -3.7671, 18.33, 0.001, -7.2449, -11.2805, -3.2093, 1.2,
        // 表头 "95% CI 下限 / 上限" → 95；表注 "p < 0.05" → 0.05
        95, 0.05,
        // keyValues：p 原始值 0.0014、合并方差 p 0.0004
        0.0014, 0.0004,
        // diagnostics：Fligner "p = 0.045"
        0.045
      ])
    )
  })

  it('事实集合不做解读侧过滤：小整数、阈值、年份都照收（过滤只发生在解读 token 上）', () => {
    expect(facts).toContain(0.05)
    expect(facts).toContain(0.001)
    expect(facts).toContain(1)
    expect(facts).toContain(19)

    const withYear = source({ diagnostics: [{ kind: 'note', label: 'x', value: '2024 年调查' }] })
    expect(collectFactNumbers(withYear)).toContain(2024)
  })

  it('逐值去重：同一数字（0.001 来自表单元格与 pDisplay）只出现一次', () => {
    expect(facts.filter((v) => v === 0.001)).toHaveLength(1)
    expect(facts.length).toBe(new Set(facts).size)
  })

  it('只收结构化字段：rawOutput 里的 58（合并方差 df）不在事实集内', () => {
    // 这是 FactSource 的刻意边界：rawOutput 不参与。模型若引用只在原始输出里的
    // 中间量（如 t(58)），校验会报未匹配——UI 文案应写“未在结果中找到/请人工核对”。
    expect(parsed.rawOutput).toContain('58.00')
    expect(facts).not.toContain(58)
  })
})

describe('collectFactNumbers：各种数字写法的抽取', () => {
  const src = source({
    tables: [
      {
        // 表题只是排版序号（"表 777"），不作为事实来源
        title: '表 777  数字写法样例',
        headers: ['p', '95% CI', 'N'],
        rows: [
          ['p < 0.001', 'p = .026', '12.3%'],
          ['0.05 (0.02)', '−3.5', '1.2e-5'],
          ['2.3E-20', '1,234.5', 'p > .05']
        ],
        note: '注：N = 300；区间 [0.02, 0.25]；p ≤ 0.01。'
      }
    ],
    keyValues: { pRaw: 0.0247, summary: '提升 0.1167，共 5000 次', x999: '无数字' },
    diagnostics: [
      { kind: 'assumption', label: 'S999 标签不算', value: 'p = 0.045' },
      { kind: 'note', label: 'KMO 999', value: '剔除 12 行，有效样本 288' }
    ]
  })
  const facts = collectFactNumbers(src)

  it('比较符 / 阈值：p < 0.001 → 0.001；p = .026 → 0.026；p ≤ 0.01、p > .05 → 0.01、0.05', () => {
    expect(facts).toEqual(expect.arrayContaining([0.001, 0.026, 0.01, 0.05]))
  })

  it('百分比按百分点收数：12.3% → 12.3', () => {
    expect(facts).toContain(12.3)
  })

  it('负号：ASCII 与 Unicode 负号（−3.5）都收成负数；区间里的 - 不会变成负号', () => {
    expect(facts).toContain(-3.5)
    expect(facts).not.toContain(3.5)
  })

  it('科学计数：1.2e-5 与 2.3E-20 收成对应数值', () => {
    expect(facts).toContain(1.2e-5)
    expect(facts).toContain(2.3e-20)
  })

  it('千分位：1,234.5 → 1234.5', () => {
    expect(facts).toContain(1234.5)
  })

  it('括号 / 区间 / 列表里的数字都收：0.05 (0.02) → 0.05、0.02；[0.02, 0.25] → 0.02、0.25；"[0.02, 0.25]" 与 0.05 去重', () => {
    expect(facts).toEqual(expect.arrayContaining([0.05, 0.02, 0.25]))
    expect(facts.filter((v) => v === 0.05)).toHaveLength(1)
    expect(facts.filter((v) => v === 0.02)).toHaveLength(1)
  })

  it('keyValues 收“值”不收“键名”；diagnostics 收 value 不收 label', () => {
    expect(facts).toEqual(expect.arrayContaining([0.0247, 0.1167, 5000, 0.045, 12, 288]))
    // 表题 777、键名 x999、diagnostics label 里的 999 都不应出现
    expect(facts).not.toContain(777)
    expect(facts).not.toContain(999)
  })

  it('空来源返回空数组', () => {
    expect(collectFactNumbers(source())).toEqual([])
    expect(collectFactNumbers(source({ keyValues: { 结论: '无数字' } }))).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 二、正确解读：真实 parser 输出上不误报
 * ══════════════════════════════════════════════════════════════════ */

describe('正确解读（真实 parser 输出）：ok 且 checked 精确', () => {
  it('独立样本 t 检验：t / df / p 展示串 / 均值差 / CI / d / 两组 M、SD / Fligner p 全部通过', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    const interpretation =
      '独立样本 t 检验结果显示，两组得分差异具有统计学意义（t(18.33) = −3.77，p = 0.001，' +
      '均值差 = -7.24，95% CI [-11.28, -3.21]，Cohen\'s d = 1.20）。' +
      '两组均值分别为 17.15（SD = 3.83）与 20.66（SD = 2.91）；' +
      'Welch 检验 p = 0.0014，方差齐性检验 p = 0.045。'
    const result = verifyInterpretationNumbers(interpretation, parsed)
    // checked=12：18.33、−3.77、-7.24、-11.28、-3.21、1.20、17.15、3.83、20.66、2.91、0.0014、0.045
    // 跳过：0.001 / 95（阈值常数）；其余小整数不出现
    expect(result).toEqual({ ok: true, checked: 12, mismatches: [] })
  })

  it('探索性因子分析：KMO 0.848（0.8475 四舍五入）/ χ² 549.42 / 78.09% / 40.81% / 37.27% / 2.09e-309 通过', () => {
    const parsed = parseROutput(EFA_OUTPUT)
    const interpretation =
      'KMO = 0.848，Bartlett 球形检验 χ²(28) = 549.42，p < 0.001，适合做因子分析。' +
      '特征值大于 1 的因子有 2 个，累计方差解释率为 78.09%（因子 1 为 40.81%，因子 2 为 37.27%），' +
      'Bartlett 检验 p = 2.09e-309。'
    // checked=6：0.848、549.42、78.09、40.81、37.27、2.09e-309；28 / 1 / 2 / 0.001 均被跳过
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 6,
      mismatches: []
    })
  })

  it('单因素方差分析：F(2, 147)=119.26、η²=0.62、ω²=0.61、Levene p=0.123、Tukey 0.93 [0.654, 1.206]、p=1.67e-31 通过', () => {
    const parsed = parseROutput(ANOVA_OUTPUT)
    const interpretation =
      '单因素方差分析显示三组均值差异具有统计学意义，F(2, 147) = 119.26，p < 0.001，' +
      'η² = 0.62（ω² = 0.61）。Levene 检验 p = 0.123，满足方差齐性。' +
      'Tukey 事后比较中 L2 与 L1 的均值差为 0.93（95% CI [0.654, 1.206]），F 检验精确 p = 1.67e-31。'
    // checked=9：147、119.26、0.62、0.61、0.123、0.93、0.654、1.206、1.67e-31
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 9,
      mismatches: []
    })
  })

  it('频数统计：总数 150 与百分比 33.3% 通过；小整数 50、0 不参与核对', () => {
    const parsed = parseROutput(FREQUENCY_OUTPUT)
    const interpretation = '共 150 个有效样本，三个类别各 50 个（33.3%），缺失 0 个。'
    // checked=2：150、33.3；三个 / 50 / 0 被跳过
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
  })

  it('相关分析：负相关 r=-0.87、负 CI [-0.93, -0.74] 通过', () => {
    const parsed = parseROutput(CORRELATION_OUTPUT)
    const interpretation =
      'Pearson 相关分析显示两变量呈显著负相关（r(32) = -0.87，p < 0.001，95% CI [-0.93, -0.74]）。'
    // checked=3：-0.87、-0.93、-0.74；32 / 95 / 0.001 被跳过
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 3,
      mismatches: []
    })
  })

  it('英文解读（APA 风格）：p < .001、95% CI、小数、19 名被试照常处理', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    const interpretation =
      'An independent-samples t test showed a significant difference between the two groups, ' +
      't(18.33) = -3.77, p < .001, mean difference = -7.24, 95% CI [-11.28, -3.21], Cohen\'s d = 1.20. ' +
      'The two groups each included 19 participants (M = 17.15, SD = 3.83 vs. M = 20.66, SD = 2.91).'
    // checked=10：18.33、-3.77、-7.24、-11.28、-3.21、1.20、17.15、3.83、20.66、2.91；.001 / 95 / 19 跳过
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 10,
      mismatches: []
    })
  })

  it('信度分析：α=0.843、标准化 α=0.850、95% CI [0.780, 0.890]、样本量 300 通过', () => {
    const parsed = parseROutput(RELIABILITY_OUTPUT)
    const interpretation =
      "Cronbach's α = 0.843（标准化 α = 0.850，95% CI [0.780, 0.890]），" +
      '共 5 个题项、有效样本 300 份，信度良好。'
    // checked=5：0.843、0.850、0.780、0.890、300；5 / 95 被跳过
    expect(verifyInterpretationNumbers(interpretation, parsed)).toEqual({
      ok: true,
      checked: 5,
      mismatches: []
    })
  })
})

describe('p 值展示串：p < .001 / p = .026 / p > .05 不误报', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)

  it('事实为 "p = 0.001"（pDisplay）与 0.0014（原始 p）时，各种阈值/APA 写法都通过', () => {
    const forms = [
      'p < .001',
      'p < 0.001',
      'p<.001',
      'p = .001',
      'p = 0.001',
      'p=.001',
      'p = 0.0014',
      'p=.0014',
      'p < .01',
      'p < 0.01',
      'p > .05',
      'p > 0.05',
      'p>.05',
      'p ≥ 0.05',
      'p < .0001'
    ]
    for (const pForm of forms) {
      const result = verifyInterpretationNumbers(`差异具有统计学意义（t = -3.77，${pForm}）。`, parsed)
      expect(result.ok, pForm).toBe(true)
      expect(result.checked, pForm).toBeGreaterThanOrEqual(1)
      expect(badTokens(result), pForm).toEqual([])
    }
  })

  it('无空格紧凑写法（t=-3.77,p<.001,95%CI[-11.28,-3.21]）也能逐 token 抽出', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    expect(verifyInterpretationNumbers('t=-3.77,p<.001,95%CI[-11.28,-3.21]', parsed)).toEqual({
      ok: true,
      checked: 3,
      mismatches: []
    })
  })

  it('事实含 "p = .026" 与 0.0247 时：.026 / 0.025 / .001 / .05 通过；0.027 被标出', () => {
    const pSrc = source({
      tables: [
        {
          title: 't',
          headers: ['p'],
          rows: [['p = 0.0247'], ['p = .026']]
        }
      ]
    })

    const ok = verifyInterpretationNumbers('p = 0.025，另一处 p=.026，p<.001，p>.05。', pSrc)
    // checked=2：0.025（对齐 0.0247）、.026（精确）；.001 与 .05 是阈值常数被跳过
    expect(ok).toEqual({ ok: true, checked: 2, mismatches: [] })

    const bad = verifyInterpretationNumbers('p = .026 不能写成 0.027，也不能写成 0.02。', pSrc)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(3)
    expect(badTokens(bad)).toEqual(['0.027', '0.02'])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 三、篡改的统计量必须被标出（真实 parser 输出）
 * ══════════════════════════════════════════════════════════════════ */

describe('篡改统计量：每个被改动的数字都被标出', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)
  const cases: Array<{ name: string; sentence: string; wrong: string[] }> = [
    { name: 't 值写错', sentence: 't(18.33) = -2.77，p = 0.001', wrong: ['-2.77'] },
    { name: 't 值丢负号', sentence: 't(18.33) = 3.77，p = 0.001', wrong: ['3.77'] },
    { name: 'p 值写错', sentence: 't = -3.77，p = 0.013', wrong: ['0.013'] },
    { name: '均值差写错', sentence: '均值差为 -7.42，95% CI 为 [-11.28, -3.21]', wrong: ['-7.42'] },
    { name: '均值差丢负号', sentence: '均值差为 7.24', wrong: ['7.24'] },
    { name: 'CI 下限写错', sentence: '95% CI 为 [-11.82, -3.21]', wrong: ['-11.82'] },
    { name: 'CI 上限写错', sentence: '95% CI 为 [-11.28, -3.12]', wrong: ['-3.12'] },
    { name: "Cohen's d 写错", sentence: "效应量 Cohen's d = 1.80", wrong: ['1.80'] },
    { name: '组均值写错', sentence: '组 0 的均值 M = 17.51（SD = 3.83）', wrong: ['17.51'] },
    { name: '标准差写错', sentence: '组 0 的均值 M = 17.15（SD = 3.38）', wrong: ['3.38'] },
    { name: 'df 写错', sentence: 't(18.53) = -3.77', wrong: ['18.53'] }
  ]

  for (const c of cases) {
    it(`${c.name} → ${c.wrong.join(', ')}`, () => {
      const result = verifyInterpretationNumbers(c.sentence, parsed)
      expect(result.ok).toBe(false)
      expect(result.mismatches.map((m) => m.token)).toEqual(c.wrong)
      expect(result.checked).toBeGreaterThanOrEqual(c.wrong.length)
    })
  }

  it('百分比篡改：频数 33.3% → 33.5% 被标出（token 原文带 %）', () => {
    const freq = parseROutput(FREQUENCY_OUTPUT)
    const good = verifyInterpretationNumbers('各类别占比均为 33.3%。', freq)
    expect(good).toEqual({ ok: true, checked: 1, mismatches: [] })

    const bad = verifyInterpretationNumbers('各类别占比均为 33.5%。', freq)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(1)
    expect(badTokens(bad)).toEqual(['33.5%'])
    expect(bad.mismatches[0].index).toBe('各类别占比均为 33.5%。'.indexOf('33.5%'))
  })

  it('百分比篡改：EFA 累计方差解释率 78.09% → 87.09% 或写错成 78.2% 被标出；78.0% 因 0–1 事实 0.7803 跨尺度匹配而通过', () => {
    const efa = parseROutput(EFA_OUTPUT)
    const bad1 = verifyInterpretationNumbers('累计方差解释率为 87.09%。', efa)
    expect(bad1.ok).toBe(false)
    expect(bad1.checked).toBe(1)
    expect(badTokens(bad1)).toEqual(['87.09%'])

    // 78.2%：既不是 78.09 的正确舍入，也对不上任何 0–1 事实的 ×100 → 被标出
    const bad2 = verifyInterpretationNumbers('累计方差解释率为 78.2%。', efa)
    expect(bad2.ok).toBe(false)
    expect(bad2.checked).toBe(1)
    expect(badTokens(bad2)).toEqual(['78.2%'])

    // 78.1% 是正确舍入 → 通过
    expect(verifyInterpretationNumbers('累计方差解释率为 78.1%。', efa).ok).toBe(true)

    // T112 已知取舍（行为变化）：事实集里有 0–1 的 q1 共同度 0.7803；×100 得 78.03，
    // half-up 保留 1 位小数 = 78.0，因此「78.0%」会被当作 0.7803 的百分比而通过。
    // 跨尺度换算会放大这类数值误配口子（只核对数值，不看标签 / 语义）。
    const crossScale = verifyInterpretationNumbers('累计方差解释率为 78.0%。', efa)
    expect(crossScale).toEqual({ ok: true, checked: 1, mismatches: [] })
  })

  it('科学计数篡改：ANOVA p=1.67e-31 → 1.76e-31 被标出；精确写法 1.6696692e-31 通过', () => {
    const anova = parseROutput(ANOVA_OUTPUT)
    expect(verifyInterpretationNumbers('F 检验 p = 1.6696692e-31。', anova).ok).toBe(true)
    expect(verifyInterpretationNumbers('F 检验 p = 1.67e-31。', anova).ok).toBe(true)

    const bad = verifyInterpretationNumbers('F 检验 p = 1.76e-31。', anova)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(1)
    expect(badTokens(bad)).toEqual(['1.76e-31'])
  })

  it('科学计数篡改：EFA Bartlett p=2.09e-309 → 2.29e-309 被标出', () => {
    const efa = parseROutput(EFA_OUTPUT)
    expect(verifyInterpretationNumbers('Bartlett 检验 p = 2.0876321e-309。', efa).ok).toBe(true)
    const bad = verifyInterpretationNumbers('Bartlett 检验 p = 2.29e-309。', efa)
    expect(bad.ok).toBe(false)
    expect(badTokens(bad)).toEqual(['2.29e-309'])
  })

  it('样本量篡改：信度分析 300 → 200 被标出（≥100 的整数必须核对）', () => {
    const rel = parseROutput(RELIABILITY_OUTPUT)
    const ok = verifyInterpretationNumbers('有效样本 300 份，共 5 个题项，α = 0.843。', rel)
    expect(ok).toEqual({ ok: true, checked: 2, mismatches: [] }) // 300、0.843；5 跳过

    const bad = verifyInterpretationNumbers('有效样本 200 份，共 5 个题项，α = 0.843。', rel)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['200'])
  })

  it('一段话里多处写错：全部标出，按出现顺序排列，checked 包含通过与未通过的全部 token', () => {
    const bad = verifyInterpretationNumbers(
      't(18.53) = -2.77，p = 0.001，均值差为 -7.42，95% CI [-11.28, -3.12]，d = 1.20。',
      parsed
    )
    expect(bad.ok).toBe(false)
    // checked：18.53、-2.77、-7.42、-11.28、-3.12、1.20 = 6（p 与 CI 的 95 被跳过）
    expect(bad.checked).toBe(6)
    expect(badTokens(bad)).toEqual(['18.53', '-2.77', '-7.42', '-3.12'])
    // 通过的 -11.28、1.20 不在列表里
    expect(badTokens(bad)).not.toContain('-11.28')
    expect(badTokens(bad)).not.toContain('1.20')
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 四、舍入 / 截断 / 有效数字
 * ══════════════════════════════════════════════════════════════════ */

describe('舍入对齐：事实 0.0247 的各写法', () => {
  const fact = 0.0247
  const cases: Array<[token: string, pass: boolean, why: string]> = [
    ['0.0247', true, '精确相等'],
    ['.0247', true, '省略整数位写法'],
    ['0.02470', true, '补尾零：数值与精度声明都不变'],
    ['0.025', true, '保留 3 位小数：正确四舍五入'],
    ['.025', true, '小数点开头 + 正确舍入'],
    ['0.02', false, '只剩 1 位有效数字的粗略舍入（需求明确不通过）'],
    ['0.03', false, '1 位有效数字且方向也不对'],
    ['0.024', false, '截断（不是四舍五入）'],
    ['0.026', false, '写错'],
    ['0.0246', false, '写错'],
    ['0.0248', false, '写错'],
    ['0.0250', false, '自己声明了 4 位小数精度：0.0247 保留 4 位应仍是 0.0247']
  ]

  for (const [token, pass, why] of cases) {
    it(`p = ${token} → ${pass ? '通过' : '被标出'}（${why}）`, () => {
      const result = verifyAgainst(`p = ${token}。`, fact)
      expect(result.checked).toBe(1)
      if (pass) {
        expect(result).toEqual({ ok: true, checked: 1, mismatches: [] })
      } else {
        expect(result.ok).toBe(false)
        expect(result.mismatches).toHaveLength(1)
        expect(result.mismatches[0].token).toBe(token)
      }
    })
  }
})

describe('舍入对齐：百分比、负值、边界与“大数”', () => {
  it('事实 12.3456：12.3 / 12.35 通过；12.34（截断）/ 12.4（写错）被标出', () => {
    const ok = verifyAgainst('解释率 12.3%，更精确为 12.35%，原始值 12.3456%。', 12.3456)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })

    const bad = verifyAgainst('截断成 12.34%，或写成 12.4%。', 12.3456)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['12.34%', '12.4%'])
  })

  it('十进制上正好是 5 的边界按四舍五入（half-up）：0.8475 → 0.848 / 0.85 通过，0.847 被标出', () => {
    const result = verifyAgainst('KMO = 0.848，约 0.85，写成 0.847 不行。', 0.8475)
    expect(result.checked).toBe(3)
    expect(badTokens(result)).toEqual(['0.847'])
  })

  it('JS toFixed 的二进制坑不影响判定：0.615 → 0.62 通过、0.61 被标出；2.675 → 2.68 通过、2.67 被标出', () => {
    // 注：(0.615).toFixed(2) === '0.61'、(2.675).toFixed(2) === '2.67'，但手算四舍五入是 0.62 / 2.68
    expect(verifyAgainst('0.62', 0.615)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('0.61', 0.615).ok).toBe(false)
    expect(verifyAgainst('2.68', 2.675)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('2.67', 2.675).ok).toBe(false)
  })

  it('负值舍入：-3.7671 → -3.77 / -3.767 通过；-3.76（截断）与 3.77（丢负号）被标出', () => {
    const ok = verifyAgainst('t = -3.77，或 -3.767，或精确值 -3.7671。', -3.7671)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })

    const bad = verifyAgainst('t = -3.76，或 3.77。', -3.7671)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['-3.76', '3.77'])
  })

  it('整数 token 按 0 位小数对齐：119.2645 → 119 / 119.3 / 119.26 / 119.2645 通过；120 被标出', () => {
    const ok = verifyAgainst('F = 119，约 119.26，精确 119.2645。', 119.2645)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })
    expect(verifyAgainst('F = 119.3', 119.2645).ok).toBe(true)

    const bad = verifyAgainst('F = 120。', 119.2645)
    expect(bad.ok).toBe(false)
    expect(badTokens(bad)).toEqual(['120'])
  })

  it('“大数”不开相对容差：549.4197 → 549 / 549.4 / 549.42 通过；550 与 549.5 被标出', () => {
    const ok = verifyAgainst('χ² = 549，约 549.4，精确 549.42。', 549.4197)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })

    const bad = verifyAgainst('χ² = 550，或 549.5。', 549.4197)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['550', '549.5'])
  })

  it('大数小数：123456.78 → 123457 / 123,457 / 123456.8 通过；123456.7 被标出', () => {
    const ok = verifyAgainst('合计 123457，即 123,457，精确到一位小数 123456.8。', 123456.78)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })
    expect(verifyAgainst('123456.7', 123456.78).ok).toBe(false)
  })

  it('计数/样本量按精确或同量级舍入：5000 → 5,000 / 5000 / 5.0e3 通过；5,001 与 5.1e3 被标出', () => {
    const ok = verifyAgainst('共 5,000 次（5000 次，约 5.0e3 次）。', 5000)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })

    const bad = verifyAgainst('共 5,001 次，约 5.1e3 次。', 5000)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['5,001', '5.1e3'])
  })

  it('至少 2 位有效数字：0.032 → 0.03 被标出、0.032 / 0.0320 通过；0.5123 → 0.51 / 0.512 通过、0.5 被标出', () => {
    expect(verifyAgainst('p = 0.03', 0.032).ok).toBe(false)
    expect(verifyAgainst('p = 0.032', 0.032).ok).toBe(true)
    expect(verifyAgainst('p = 0.0320', 0.032).ok).toBe(true)
    expect(verifyAgainst('β = 0.51', 0.5123).ok).toBe(true)
    expect(verifyAgainst('β = 0.512', 0.5123).ok).toBe(true)
    expect(verifyAgainst('β = 0.5', 0.5123).ok).toBe(false)
  })

  it('精确相等不受“2 位有效数字”限制：事实本身就是 0.02 时，写 0.02 通过', () => {
    expect(verifyAgainst('p = 0.02，p = .02', 0.02)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 五、百分比、科学计数、负号、千分位
 * ══════════════════════════════════════════════════════════════════ */

describe('百分比：按百分点比较，% 与全角 ％ 都认', () => {
  it('事实 33.3（百分比列里的数值）：33.3% 通过；33.5% 被标出；全角 33.3％ 也通过', () => {
    const freq = parseROutput(FREQUENCY_OUTPUT)
    expect(verifyInterpretationNumbers('占比 33.3%。', freq)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyInterpretationNumbers('占比 33.3％。', freq).ok).toBe(true)
    expect(badTokens(verifyInterpretationNumbers('占比 33.5%。', freq))).toEqual(['33.5%'])
  })

  it('事实是带 % 的字符串（"78.09%"）：token 原文保留 %，数值 78.09 对齐', () => {
    const efa = parseROutput(EFA_OUTPUT)
    expect(verifyInterpretationNumbers('累计方差解释率 78.09%，因子 1 为 40.81%。', efa)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
  })
})

describe('百分比跨尺度（v0.3.8 / T112）：带 % 的 token 额外接受 |fact| ≤ 1 的 ×100 事实（单向）', () => {
  it('0.7400 / 0.74 → 74.0% 通过；0.7400 → 74.1% 仍被标出；编造 91.0% 仍被标出', () => {
    expect(verifyAgainst('准确率 74.0%。', 0.7400)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('准确率 74.0%。', 0.74)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('准确率 74.00%。', 0.74)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    // 全角 ％、数字与 % 之间带空格都识别为百分比 token
    expect(verifyAgainst('准确率 74.0％。', 0.74).ok).toBe(true)
    expect(verifyAgainst('准确率 74.0 %。', 0.74).ok).toBe(true)

    const wrong = verifyAgainst('准确率 74.1%。', 0.7400)
    expect(wrong.ok).toBe(false)
    expect(wrong.checked).toBe(1)
    expect(wrong.mismatches).toEqual([
      { token: '74.1%', index: 4, context: '准确率 74.1%。' }
    ])

    const fabricated = verifyAgainst('准确率 91.0%。', 0.7400)
    expect(fabricated.ok).toBe(false)
    expect(fabricated.checked).toBe(1)
    expect(badTokens(fabricated)).toEqual(['91.0%'])
    // 91.0% 只对 0.91 类事实成立
    expect(verifyAgainst('准确率 91.0%。', 0.91)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
  })

  it('沿用 half-up 与 ≥2 位有效数字：0.8475 → 84.8% 通过、84.7% 被标出；0.0074 → 0.74% 通过、0.7% 被标出', () => {
    expect(verifyAgainst('提升 84.8%。', 0.8475)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(badTokens(verifyAgainst('提升 84.7%。', 0.8475))).toEqual(['84.7%'])
    // 0.8475 × 100 = 84.75，half-up 保留 1 位 = 84.8（与既有 0.8475 → 0.848 同一舍入规则）
    expect(verifyAgainst('提升 84.75%。', 0.8475).ok).toBe(true)

    // 0.0074 × 100 = 0.74：写 0.74%（2 位有效数字）通过；0.7% 只有 1 位有效数字，仍被拒
    expect(verifyAgainst('占 0.74%。', 0.0074)).toEqual({ ok: true, checked: 1, mismatches: [] })
    const oneSig = verifyAgainst('占 0.7%。', 0.0074)
    expect(oneSig.ok).toBe(false)
    expect(oneSig.checked).toBe(1)
    expect(badTokens(oneSig)).toEqual(['0.7%'])

    // 0.005 × 100 = 0.5：0.50%（舍入对齐）与 0.5%（scaled 0.5 精确相等，精确相等不受
    // 「≥2 位有效数字」限制）都通过；而上例 0.7% 是对 0.74 的 1 位小数舍入 → 仍被拒
    expect(verifyAgainst('占 0.50%。', 0.005)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('占 0.5%。', 0.005)).toEqual({ ok: true, checked: 1, mismatches: [] })
  })

  it('普通 token 仍无相对容差：0.8268 → 82.68% / 82.7% 通过、82.6% 与 82.69% 被标出', () => {
    expect(verifyAgainst('解释了 82.68% 的方差。', 0.8268)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('解释了 82.7% 的方差。', 0.8268)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(badTokens(verifyAgainst('解释了 82.6% 的方差。', 0.8268))).toEqual(['82.6%'])
    // 82.69% 与 82.68 的相对误差仅约 0.012%，但普通写法的相对容差仍只给科学计数法
    expect(badTokens(verifyAgainst('解释了 82.69% 的方差。', 0.8268))).toEqual(['82.69%'])
  })

  it('科学计数规则沿用：0.00074 → 7.4e-2% 与 0.074% 通过、7.5e-2% 被标出；0.8268 → 8.27e1% 通过、8.4e1% 被标出', () => {
    expect(verifyAgainst('占 7.4e-2%。', 0.00074)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('占 0.074%。', 0.00074)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    // 0.07%：scaled 0.074 按 2 位小数舍入得 0.07，但只剩 1 位有效数字 → 拒
    expect(badTokens(verifyAgainst('占 0.07%。', 0.00074))).toEqual(['0.07%'])
    expect(badTokens(verifyAgainst('占 7.5e-2%。', 0.00074))).toEqual(['7.5e-2%'])
    expect(verifyAgainst('占 8.27e1%。', 0.8268)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(badTokens(verifyAgainst('占 8.4e1%。', 0.8268))).toEqual(['8.4e1%'])
  })

  it('边界：fact 0 → 0.0% 通过、0% 被小整数跳过；fact 1 → 100.0% 被阈值白名单跳过；0.999 → 99.9% 通过', () => {
    expect(verifyAgainst('比例 0.0%。', 0)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('比例 0.00%。', 0)).toEqual({ ok: true, checked: 1, mismatches: [] })
    // 整数 0% 仍按小整数跳过（checked 不含）
    expect(verifyAgainst('比例 0%。', 0)).toEqual({ ok: true, checked: 0, mismatches: [] })
    const nonzero = verifyAgainst('比例 0.2%。', 0)
    expect(nonzero.ok).toBe(false)
    expect(nonzero.checked).toBe(1)
    expect(badTokens(nonzero)).toEqual(['0.2%'])

    // 上边界 fact = 1：×100 = 100，但 100%（整数）与 100.0%（值 100）都在阈值白名单里 → 跳过
    expect(verifyAgainst('准确率 100%，精确 100.0%。', 1)).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
    // 非白名单的 99.0% 仍要核对，且不能被 fact 1 当作 100 通过
    const near = verifyAgainst('准确率 99.0%。', 1)
    expect(near.ok).toBe(false)
    expect(near.checked).toBe(1)
    expect(badTokens(near)).toEqual(['99.0%'])
    // 接近上边界的 0–1 事实 0.999 × 100 = 99.9（不在白名单）→ 通过
    expect(verifyAgainst('准确率 99.9%。', 0.999)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
  })

  it('负值：-0.25 → -25.0% 通过、25.0% 被标出；-0.25% 仍按百分点精确匹配', () => {
    expect(verifyAgainst('变化 -25.0%。', -0.25)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('变化 -0.25%。', -0.25)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    const signFlipped = verifyAgainst('变化 25.0%。', -0.25)
    expect(signFlipped.ok).toBe(false)
    expect(signFlipped.checked).toBe(1)
    expect(badTokens(signFlipped)).toEqual(['25.0%'])
    expect(badTokens(verifyAgainst('变化 -25.0%。', 0.25))).toEqual(['-25.0%'])
    // 下边界 fact = -1 → -100.0%；-100 不在阈值白名单里（白名单只有 +100），照常参与核对
    expect(verifyAgainst('变化 -100.0%。', -1)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
  })

  it('单向：非百分比 token 不换算；事实 >1 不反向缩放；0.74 对 74.0 / 7.4% 不成立', () => {
    // 0.74 不能匹配不带 % 的 74.0（哪怕 74.0 正是 0.74 × 100）
    expect(badTokens(verifyAgainst('准确率 74.0。', 0.74))).toEqual(['74.0'])
    // 事实 74.0 时：74.0% 仍按原百分点比较通过；0.74% 不反向换算 → 被标出
    expect(verifyAgainst('准确率 74.0%。', 74.0)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(badTokens(verifyAgainst('准确率 0.74%。', 74.0))).toEqual(['0.74%'])
    // 0.74 对 7.4% 也不成立（×100 后是 74，不是 7.4）
    expect(badTokens(verifyAgainst('准确率 7.4%。', 0.74))).toEqual(['7.4%'])
  })

  it('|fact| > 1 不参与缩放：1.01 → 101.0% 被标出，1.01% 仍通过（百分点比较）', () => {
    expect(badTokens(verifyAgainst('占比 101.0%。', 1.01))).toEqual(['101.0%'])
    expect(verifyAgainst('占比 1.01%。', 1.01)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
  })

  it('checked 计数语义不变：通过 / 未通过逐次计，整数百分比 74% 不计入', () => {
    const mixed = verifyAgainst(
      '准确率 74.0%，复核 74.0%，整数写法 74% 跳过，误写 74.1%。',
      0.74
    )
    expect(mixed.ok).toBe(false)
    expect(mixed.checked).toBe(3) // 74.0% ×2 + 74.1%；74% 不算
    expect(badTokens(mixed)).toEqual(['74.1%'])
    const allOk = verifyAgainst('准确率 74.0%，复核 74.0%。', 0.74)
    expect(allOk).toEqual({ ok: true, checked: 2, mismatches: [] })
    expect(allOk.ok).toBe(allOk.mismatches.length === 0)
  })

  it('原有百分点比较保持不变（78.09% ↔ 78.09 与 78.09% ↔ 0.7809 都通过）；事实集不因换算而改变', () => {
    expect(verifyAgainst('累计方差解释率 78.09%。', 78.09)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('累计方差解释率 78.09%。', 0.7809)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('占比 33.3%。', 33.3)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    // 事实集原样保留：0.7400 收成 0.74，不会多出 74
    expect(collectFactNumbers(source({ keyValues: { acc: 0.74 } }))).toEqual([0.74])
  })
})

describe('科学计数法：尾数对齐 + 0.1% 相对容差', () => {
  it('1.2e-5 / 1.2E-5 / 0.000012 都等于事实 1.2e-5；1.3e-5 与 1.2e-6 被标出', () => {
    const ok = verifyAgainst('p = 1.2e-5，另一处写作 1.2E-5 与 0.000012。', 1.2e-5)
    expect(ok).toEqual({ ok: true, checked: 3, mismatches: [] })

    const bad = verifyAgainst('p = 1.3e-5，另一处 1.2e-6。', 1.2e-5)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['1.3e-5', '1.2e-6'])
  })

  it('2.3E-20 与 2.30e-20 通过事实 2.3e-20；尾数 2 位有效数字的 1.2e-5 对 1.234e-5 通过，1e-5 被标出', () => {
    expect(verifyAgainst('p = 2.3E-20，p = 2.30e-20。', 2.3e-20)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
    expect(verifyAgainst('p = 1.2e-5', 1.234e-5).ok).toBe(true)
    expect(verifyAgainst('p = 1e-5', 1.234e-5).ok).toBe(false)
  })

  it('负的科学计数：-1.2e-5 通过，+1.2e-5 被标出', () => {
    expect(verifyAgainst('t = -1.2e-5', -1.2e-5)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('t = 1.2e-5', -1.2e-5).ok).toBe(false)
  })

  it('0.1% 相对容差只给科学计数法：1.201e-38 对 1.2e-38 通过；1.21e-38（0.83%）与 1.3e-38（8.3%）被标出', () => {
    const ok = verifyAgainst('AIC = 1.201e-38，或 1.2001e-38。', 1.2e-38)
    expect(ok).toEqual({ ok: true, checked: 2, mismatches: [] })

    const bad = verifyAgainst('AIC = 1.21e-38，或 1.3e-38。', 1.2e-38)
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['1.21e-38', '1.3e-38'])
  })
})

describe('负号、千分位、括号与连字符', () => {
  it('Unicode 负号（−，U+2212）与 en dash（–）都按负号处理；丢负号或凭空加负号都被标出', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    expect(verifyInterpretationNumbers('t = −3.77，均值差 = −7.24。', parsed)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
    expect(verifyInterpretationNumbers('t = –3.77，均值差 = –7.24。', parsed)).toEqual({
      ok: true,
      checked: 2,
      mismatches: []
    })
    const bad = verifyInterpretationNumbers('t = −3.77，均值差 = 7.24。', parsed)
    expect(bad.ok).toBe(false)
    expect(badTokens(bad)).toEqual(['7.24'])
    expect(verifyInterpretationNumbers('t = 3.77', parsed).ok).toBe(false)

    // 空事实集下，Unicode 负号 token 的原文与 index 都指向负号处
    const raw = verifyInterpretationNumbers('甲−3.77乙', source())
    expect(raw.mismatches).toEqual([{ token: '−3.77', index: 1, context: '甲−3.77乙' }])
  })

  it('范围/连字符不是负号：2020-2024、2020–2024、5-10、L2-L1 不产生负数 token', () => {
    const r = verifyInterpretationNumbers(
      '研究于 2020-2024 年及 2020–2024 年开展，量表 5-10 题，比较 L2-L1。',
      source()
    )
    expect(r).toEqual({ ok: true, checked: 0, mismatches: [] })
  })

  it('负区间 [-11.28, -3.21] 与带括号的列表都能抽出负号', () => {
    const r = verifyAgainst('CI 为 (-12.5，-3.2)，下限 -12.5。', -12.5)
    // -12.5 精确通过两次；-3.2 未匹配（事实只有 -12.5）
    expect(r.ok).toBe(false)
    expect(r.checked).toBe(3)
    expect(badTokens(r)).toEqual(['-3.2'])
  })

  it('千分位：5,000 与 1,234.5 按 5000 / 1234.5 比较', () => {
    expect(verifyAgainst('共 5,000 次。', 5000)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('合计 1,234.5 元。', 1234.5)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(badTokens(verifyAgainst('共 5,100 次。', 5000))).toEqual(['5,100'])
  })

  it('标识符里的序号不当数字：F1、L2、q1、t(28) 的 1/2/28 不入 token 或不核对', () => {
    const r = verifyInterpretationNumbers('F1 与 F2、L2 与 q1，df = 28。', source())
    // F1/F2/L2/q1 里紧跟字母的数字不单独成 token；28 是 ≤99 的整数被跳过
    expect(r).toEqual({ ok: true, checked: 0, mismatches: [] })
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 六、过滤规则：小整数 / 年份 / 阈值常数
 * ══════════════════════════════════════════════════════════════════ */

describe('小整数与年份：不触发误报', () => {
  it('组数、量表点数、变量数、题项序号、年份、阈值混排 → 全部跳过，checked 为 0', () => {
    const text =
      '共 2 组，采用 5 点量表，包含 3 个变量（F1、F2、L1、L2、q1、q2），调查于 2024 年 3 月开展，' +
      '0 人缺失、-1 分，99 次；显著性水平 α = 0.05，p > .05 不显著，p < 0.01 与 p < .001，' +
      '95% CI，OR > 1，0.9 与 0.95，满分 100 分。'
    expect(verifyInterpretationNumbers(text, source())).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
  })

  it('年份区间 [1900, 2100] 的纯整数跳过；1899 / 2101 被核对；2020-2024 是范围不是负数', () => {
    expect(verifyInterpretationNumbers('1900 年、2024 年、2100 年。', source())).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
    const bad = verifyInterpretationNumbers('1899 年与 2101 年。', source())
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(2)
    expect(badTokens(bad)).toEqual(['1899', '2101'])
  })

  it('边界：99 跳过、101 与 1000 被核对；100 是白名单常数；2000 会按年份跳过（已知取舍）', () => {
    const skipped = verifyInterpretationNumbers('99、100、2000。', source())
    expect(skipped).toEqual({ ok: true, checked: 0, mismatches: [] })

    const checked = verifyInterpretationNumbers('101 与 1000。', source())
    expect(checked.ok).toBe(false)
    expect(checked.checked).toBe(2)
    expect(badTokens(checked)).toEqual(['101', '1000'])
  })

  it('带小数的不按年份/小整数处理：2024.5 被核对（不是年份整数）', () => {
    const r = verifyInterpretationNumbers('2024.5', source())
    expect(r.ok).toBe(false)
    expect(r.checked).toBe(1)
    expect(badTokens(r)).toEqual(['2024.5'])
  })

  it('≥100 的整数默认要核对：空事实集下 300 被标出；有事实 300 时通过', () => {
    const bad = verifyInterpretationNumbers('样本量 300。', source())
    expect(bad.ok).toBe(false)
    expect(bad.checked).toBe(1)
    expect(badTokens(bad)).toEqual(['300'])

    expect(verifyAgainst('样本量 300。', 300)).toEqual({ ok: true, checked: 1, mismatches: [] })
  })
})

describe('常见阈值 / 常数白名单：不触发误报，但保持克制', () => {
  const constants = [
    '0.05',
    '0.01',
    '0.001',
    '0.0001',
    '0.1',
    '0.9',
    '0.95',
    '0.99',
    '1',
    '2',
    '5',
    '10',
    '20',
    '50',
    '95',
    '100'
  ]

  for (const c of constants) {
    it(`阈值常数 ${c} 在空事实集下不报（checked 0）`, () => {
      expect(verifyInterpretationNumbers(`临界值为 ${c}。`, source())).toEqual({
        ok: true,
        checked: 0,
        mismatches: []
      })
    })
  }

  it('按数值比较：.05 / 0.050 / 5e-2 / 0.10 / 0.950 / 1.00 / 100.0 / 1e2 / 9.5e1 与对应常数等价', () => {
    for (const literal of ['.05', '0.050', '5e-2', '0.10', '0.950', '1.00', '100.0', '1e2', '9.5e1']) {
      const r = verifyInterpretationNumbers(`临界值为 ${literal}。`, source())
      expect(r, literal).toEqual({ ok: true, checked: 0, mismatches: [] })
    }
  })

  it('白名单有意保持克制：0.2 / 0.5 / 0.8（Cohen 基准）不在其中——空事实集下会被标出', () => {
    const r = verifyInterpretationNumbers('效应量基准为 0.2、0.5、0.8。', source())
    expect(r.ok).toBe(false)
    expect(r.checked).toBe(3)
    expect(badTokens(r)).toEqual(['0.2', '0.5', '0.8'])
  })

  it('基准值若本身出现在事实集里（如表注）则照常通过', () => {
    const src = source({
      tables: [{ title: 't', headers: ['基准'], rows: [['0.2'], ['0.5'], ['0.8']] }]
    })
    expect(verifyInterpretationNumbers('效应量基准为 0.2、0.5、0.8。', src)).toEqual({
      ok: true,
      checked: 3,
      mismatches: []
    })
  })

  it('白名单按数值而非上下文：真实 p 值恰好等于 0.05 时会被跳过（已知取舍）；负的 -0.05 不豁免', () => {
    // 0.05 是白名单常数 → 即使事实是 p = 0.045，写 p = 0.05 也不会被标出（漏报口子，可接受）
    expect(verifyAgainst('p = 0.05', 0.045)).toEqual({ ok: true, checked: 0, mismatches: [] })

    // 负号写法不是阈值 → 正常核对
    const neg = verifyAgainst('差值区间下限为 -0.05。', 0.045)
    expect(neg.ok).toBe(false)
    expect(neg.checked).toBe(1)
    expect(badTokens(neg)).toEqual(['-0.05'])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 七、mismatches 的结构、重复计数、空输入
 * ══════════════════════════════════════════════════════════════════ */

describe('mismatches 结构：token 原文 / index / context', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)

  it('token 是解读原文（保留负号与 %），index 是起始下标，context 含 token 与前后文', () => {
    const text = '开头：t = -3.77，p = 0.001，均值差为 -7.42；结尾再写一次 -7.42。'
    const result = verifyInterpretationNumbers(text, parsed)
    expect(result.ok).toBe(false)
    // checked：-3.77、-7.42、-7.42；p = 0.001 被跳过
    expect(result.checked).toBe(3)
    expect(result.mismatches).toHaveLength(2)

    // 两次出现的位置不同：第一次在“均值差为”之后，第二次在“结尾再写一次”之后
    expect(result.mismatches.map((m) => m.index)).toEqual([
      text.indexOf('-7.42'),
      text.lastIndexOf('-7.42')
    ])
    expect(result.mismatches[0].index).toBeLessThan(result.mismatches[1].index)
    for (const m of result.mismatches) {
      expect(m.token).toBe('-7.42')
      expect(text.slice(m.index, m.index + m.token.length)).toBe(m.token)
      const expected = text.slice(
        Math.max(0, m.index - 20),
        Math.min(text.length, m.index + m.token.length + 20)
      )
      expect(m.context).toBe(expected)
      expect(m.context).toContain('-7.42')
    }
    expect(result.mismatches[0].context).toContain('均值差为')
    expect(result.mismatches[1].context).toContain('结尾再写一次')
    expect(result.mismatches[0].context).not.toBe(result.mismatches[1].context)
  })

  it('context 恰好取前后各 20 个字符（中部有足够上下文时）', () => {
    const before = '前'.repeat(30)
    const after = '后'.repeat(30)
    const text = `${before}-7.42，${after}`
    const result = verifyInterpretationNumbers(text, parsed)
    expect(result.mismatches).toHaveLength(1)
    const m = result.mismatches[0]
    expect(m.index).toBe(30)
    expect(m.token).toBe('-7.42')
    // 前 20 个“前” + token + 后 20 个字符（“，” + 19 个“后”）
    expect(m.context).toBe(`${'前'.repeat(20)}-7.42，${'后'.repeat(19)}`)
    expect(m.context).toHaveLength(20 + 5 + 20)
  })

  it('context 在文本首尾自动截断：开头 token 的 context 从 0 开始，结尾 token 的 context 到文本末尾', () => {
    const atStart = verifyInterpretationNumbers('-7.42 是最前面的错误数字。', parsed)
    expect(atStart.mismatches[0].index).toBe(0)
    expect(atStart.mismatches[0].context).toBe('-7.42 是最前面的错误数字。')

    const before = '一二三四五六七八九十'.repeat(3) // 30 个字符
    const atEnd = verifyInterpretationNumbers(`${before}-7.42`, parsed)
    expect(atEnd.mismatches[0].index).toBe(30)
    expect(atEnd.mismatches[0].context).toBe(`${before.slice(10)}-7.42`)
    expect(atEnd.mismatches[0].context).toHaveLength(25)
  })
})

describe('重复数字：逐次出现计数', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)

  it('同一正确数字出现两次：checked 计 2 次，ok 仍为 true', () => {
    const r = verifyInterpretationNumbers('p = 0.0247，复核 p = 0.0247。', source({ keyValues: { p: 0.0247 } }))
    expect(r).toEqual({ ok: true, checked: 2, mismatches: [] })

    const r2 = verifyInterpretationNumbers('t = -3.77，再次确认 t = -3.77。', parsed)
    expect(r2).toEqual({ ok: true, checked: 2, mismatches: [] })
  })

  it('同一数值不同写法：0.025 与 .025 各计一次、都通过', () => {
    const r = verifyAgainst('0.025 与 .025', 0.0247)
    expect(r).toEqual({ ok: true, checked: 2, mismatches: [] })
  })

  it('同一错误数字出现两次：mismatches 记两条（各自 index/context），checked 计 2 次', () => {
    const text = 't = -2.77，再次 t = -2.77。'
    const r = verifyInterpretationNumbers(text, parsed)
    expect(r.ok).toBe(false)
    expect(r.checked).toBe(2)
    expect(r.mismatches.map((m) => m.token)).toEqual(['-2.77', '-2.77'])
    expect(r.mismatches.map((m) => m.index)).toEqual([
      text.indexOf('-2.77'),
      text.lastIndexOf('-2.77')
    ])
    expect(r.mismatches[0].index).not.toBe(r.mismatches[1].index)
    expect(r.mismatches[1].context).toBe(text.slice(Math.max(0, text.lastIndexOf('-2.77') - 20)))
  })
})

describe('空输入与边界', () => {
  const parsed = parseROutput(T_TEST_OUTPUT)

  it('空解读 → { ok: true, checked: 0, mismatches: [] }', () => {
    expect(verifyInterpretationNumbers('', parsed)).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
  })

  it('纯空白 / 无数字解读 → 同样为空结果', () => {
    expect(verifyInterpretationNumbers('   \n\t ', parsed)).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
    expect(verifyInterpretationNumbers('两组差异具有统计学意义，结论稳健。', parsed)).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
  })

  it('只有被跳过的 token → ok true 且 checked 0', () => {
    expect(verifyInterpretationNumbers('两组各 19 人，p < .05，共 2 个变量。', parsed)).toEqual({
      ok: true,
      checked: 0,
      mismatches: []
    })
  })

  it('空事实集：任何需要核对的数字都被标出，context 为原文切片', () => {
    expect(verifyInterpretationNumbers('样本量 300。', source())).toEqual({
      ok: false,
      checked: 1,
      mismatches: [{ token: '300', index: 4, context: '样本量 300。' }]
    })
  })

  it('ok 恒等于 mismatches.length === 0，checked 恒 ≥ mismatches.length', () => {
    const samples = [
      '',
      'p = 0.025',
      't = -2.77 与 p = 0.001',
      '共 2 组，p < .001',
      '样本量 300，M = 17.15，t = -3.77'
    ]
    for (const text of samples) {
      const r = verifyInterpretationNumbers(text, parsed)
      expect(r.ok, text).toBe(r.mismatches.length === 0)
      expect(r.checked, text).toBeGreaterThanOrEqual(r.mismatches.length)
    }
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 八、集成：真实 parser 输出 + 模板化解读
 * 模板完全由 parseROutput 的结果生成（不手写统计量），模拟“AI 照表读数并舍入”，
 * 覆盖 t 检验 / ANOVA / 频率 / EFA 四种形态；校验必须全部通过。
 * ══════════════════════════════════════════════════════════════════ */

describe('集成：真实 parser 输出 + 模板化解读', () => {
  it('独立样本 t 检验模板：由表与 keyValues 生成解读 → 通过且 checked > 0', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    const descTable = parsed.tables.find((t) => t.title.includes('描述统计'))!
    const testTable = parsed.tables.find((t) => t.title.includes('t 检验结果'))!
    const [g0, g1] = descTable.rows
    const [tVal, dfVal, pDisplay, meanDiff, ciLow, ciHigh, dVal] = testTable.rows[0]

    const interpretation = [
      `独立样本 t 检验结果显示，两组得分差异具有统计学意义，t(${dfVal}) = ${humanRound(Number(tVal), 2)}，`,
      `${String(pDisplay)}，均值差为 ${humanRound(Number(meanDiff), 2)}，`,
      `95% CI 为 [${humanRound(Number(ciLow), 2)}, ${humanRound(Number(ciHigh), 2)}]，`,
      `Cohen's d = ${humanRound(Number(dVal), 2)}。`,
      `组 ${g0[0]}（M = ${humanRound(Number(g0[2]), 2)}，SD = ${humanRound(Number(g0[3]), 2)}）与 `,
      `组 ${g1[0]}（M = ${humanRound(Number(g1[2]), 2)}，SD = ${humanRound(Number(g1[3]), 2)}）差异显著。`
    ].join('')

    const result = verifyInterpretationNumbers(interpretation, parsed)
    expect(badTokens(result)).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checked).toBe(10) // 18.33、-3.77、-7.24、-11.28、-3.21、1.20、17.15、3.83、20.66、2.91
  })

  it('单因素方差分析模板：F / df / η² / ω² / Levene / Tukey 事后比较 → 通过且 checked > 0', () => {
    const parsed = parseROutput(ANOVA_OUTPUT)
    const anovaTable = parsed.tables.find((t) => t.title.includes('方差分析'))!
    const between = anovaTable.rows.find((r) => String(r[0]).includes('组间'))!
    const within = anovaTable.rows.find((r) => String(r[0]).includes('组内'))!
    const postTable = parsed.tables.find((t) => t.title.includes('事后'))!
    const post = postTable.rows[0]
    const effects = parsed.diagnostics.filter((d) => d.kind === 'effect')
    const eta2 = Number(effects.find((d) => d.label.includes('η'))!.value)
    const omega2 = Number(effects.find((d) => d.label.includes('ω'))!.value)
    const levene = parsed.diagnostics.find((d) => d.label.includes('Levene'))!

    const interpretation =
      `单因素方差分析显示三组均值差异具有统计学意义，F(${between[1]}, ${within[1]}) = ${humanRound(Number(between[4]), 2)}，p < 0.001，` +
      `η² = ${humanRound(eta2, 2)}（ω² = ${humanRound(omega2, 2)}）。Levene 方差齐性检验（${levene.value}）。` +
      `Tukey 事后比较中 ${post[0]} 的均值差为 ${humanRound(Number(post[1]), 2)}` +
      `（95% CI [${humanRound(Number(post[2]), 3)}, ${humanRound(Number(post[3]), 3)}]）。`

    const result = verifyInterpretationNumbers(interpretation, parsed)
    expect(badTokens(result)).toEqual([])
    expect(result).toEqual({ ok: true, checked: 8, mismatches: [] })
    // 8 = 147、119.26、0.62、0.61、0.123、0.93、0.654、1.206；F(2, …) 的 2 与 95 被跳过
  })

  it('频数统计模板：总数取自表注、百分比取自单元格 → 通过且 checked > 0', () => {
    const parsed = parseROutput(FREQUENCY_OUTPUT)
    const table = parsed.tables[0]
    const total = /有效值 N = (\d+)/.exec(table.note ?? '')![1]
    const count = table.rows[0][1]
    const pct = table.rows[0][2]

    const interpretation =
      `共 ${total} 个有效样本，${table.rows.length} 个类别各 ${count} 个（${pct}%），缺失 0 个。`
    const result = verifyInterpretationNumbers(interpretation, parsed)
    expect(badTokens(result)).toEqual([])
    expect(result).toEqual({ ok: true, checked: 2, mismatches: [] }) // 150 与 33.3%
  })

  it('探索性因子分析模板：KMO / Bartlett / 特征值 / 方差解释率 → 通过且 checked > 0', () => {
    const parsed = parseROutput(EFA_OUTPUT)
    const kmoTable = parsed.tables.find((t) => t.title.includes('KMO'))!
    const kmo = Number(kmoTable.rows[0][1])
    const bartlett = Number(kmoTable.rows[1][1])
    const df = Number(kmoTable.rows[2][1])
    const eigenTable = parsed.tables.find((t) => t.title.includes('方差解释'))!
    const [f1, f2] = eigenTable.rows

    // 注意 KMO = 0.8475，humanRound(…, 3) = "0.848"（(0.8475).toFixed 在此环境恰好也是 0.848，
    // 但模板统一用 humanRound 避免 1.005 这类数在别的引擎上出现二进制差异）。
    const interpretation =
      `KMO = ${humanRound(kmo, 3)}，Bartlett 球形检验 χ²(${df}) = ${humanRound(bartlett, 2)}，p < 0.001，适合做因子分析。` +
      `特征值大于 1 的因子有 ${String(f2[0]).replace(/\D/g, '')} 个，累计方差解释率为 ${f2[3]}（因子 1 为 ${f1[2]}，因子 2 为 ${f2[2]}）。`

    const result = verifyInterpretationNumbers(interpretation, parsed)
    expect(badTokens(result)).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checked).toBeGreaterThan(0)
    // 0.848、549.42、78.09、40.81、37.27 → 5（特征值 3.2651 / 2.9818 未写；28/1/2/0.001 跳过）
    expect(result.checked).toBe(5)
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 九、已知取舍（把边界行为钉成文档，防止日后被当成 bug“顺手改宽”）
 * ══════════════════════════════════════════════════════════════════ */

describe('已知取舍（文档化行为）', () => {
  it('0–1 比例 ↔ 百分比 token 单向互通（v0.3.8 / T112）：0.8268 → 82.68% 与 0.7400 → 74.0% 通过；反向不换算', () => {
    // 新行为：0–1 事实按 ×100 对齐带 % 的 token（R²=0.8268 → 82.68%；准确率 0.7400 → 74.0%）
    expect(verifyAgainst('模型解释了 82.68% 的方差。', 0.8268)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
    expect(verifyAgainst('模型解释了 82.7% 的方差。', 0.8268).ok).toBe(true)
    // 写错（截断 / 舍入不对）仍被标出
    expect(badTokens(verifyAgainst('模型解释了 82.6% 的方差。', 0.8268))).toEqual(['82.6%'])
    // 直接引用 R² 本身（精确或舍入）也通过
    expect(verifyAgainst('R² = 0.83', 0.8268).ok).toBe(true)
    expect(verifyAgainst('准确率 74.0%', 0.74)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('准确率 0.74', 0.74)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('准确率 74.1%', 0.74).ok).toBe(false)

    // 反向不换算：非百分比 token 74.0 不被 0.74 匹配；事实 74.0 时 0.74% 也不被匹配
    expect(badTokens(verifyAgainst('准确率 74.0', 0.74))).toEqual(['74.0'])
    expect(badTokens(verifyAgainst('准确率 0.74%', 74.0))).toEqual(['0.74%'])

    // 编造的百分比仍被标出；其他派生运算（如 1 - R²）仍不在事实集
    expect(badTokens(verifyAgainst('准确率 91.0%', 0.74))).toEqual(['91.0%'])
    expect(badTokens(verifyAgainst('模型解释了 17.32% 的方差。', 0.8268))).toEqual(['17.32%'])
  })

  it('只核对“数字在不在事实集”，不核对标签与数字的对应：把均值差 -7.24 写成 t 值仍通过', () => {
    const parsed = parseROutput(T_TEST_OUTPUT)
    // -7.24 确实是事实（均值差 -7.2449 的舍入），只是被安到了 t 的标签上——本模块不检查语义归属
    expect(verifyInterpretationNumbers('t = -7.24，p = 0.001。', parsed)).toEqual({
      ok: true,
      checked: 1,
      mismatches: []
    })
  })

  it('精度守卫的代价：只有 1 位有效数字的粗略舍入会被标出（-0.0318 → -0.03、0.0606 → 0.06、0.8268 → 0.8）', () => {
    // 这是「事实 0.0247 写成 0.02 不通过」这条需求的直接代价：保留至少 2 位有效数字才被视为有效引用。
    expect(verifyAgainst('B = -0.03', -0.0318).ok).toBe(false)
    expect(verifyAgainst('B = -0.032', -0.0318)).toEqual({ ok: true, checked: 1, mismatches: [] })
    expect(verifyAgainst('p = 0.06', 0.0606).ok).toBe(false)
    expect(verifyAgainst('p = 0.061', 0.0606).ok).toBe(true)
    expect(verifyAgainst('R² = 0.8', 0.8268).ok).toBe(false)
    expect(verifyAgainst('R² = 0.83', 0.8268).ok).toBe(true)
  })

  it('非 e 记法的科学计数（1.2 × 10^-5）不识别为单个 token：1.2 被当成普通数字核对而标出', () => {
    const r = verifyAgainst('p = 1.2 × 10^-5', 1.2e-5)
    // token：1.2（被核对，不在事实集）、10（小整数跳过）、-5（小整数跳过）
    expect(r.ok).toBe(false)
    expect(r.checked).toBe(1)
    expect(badTokens(r)).toEqual(['1.2'])
  })
})
