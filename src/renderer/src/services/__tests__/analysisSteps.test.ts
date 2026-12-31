/**
 * v0.3.7 / T50 + T52 纯函数测试：AnalysisStep 构造 / 参数格式化 / 摘要 / 上下文注入 / 数据上下文。
 */
import { describe, it, expect } from 'vitest'
import {
  createAnalysisStep,
  formatStepParams,
  buildStepSummary,
  buildStepsContext,
  type AnalysisStep,
  type StepParams
} from '../analysisSteps'
import { buildDataContextSummary } from '../dataContext'
import { profileDataset } from '../columnProfile'

const table = {
  title: '表1  描述性统计结果',
  headers: ['变量', 'N', 'M', 'SD'],
  rows: [
    ['q1', 300, 3.412, 0.812],
    ['q2', 298, 2.95, 0.77]
  ],
  note: '注：M = 均值，SD = 标准差。'
}

function mkStep(over: Partial<AnalysisStep> = {}): AnalysisStep {
  return createAnalysisStep({
    source: 'wizard',
    method: 'descriptive',
    params: { variables: ['q1', 'q2'], groupVar: undefined },
    rCode: 'print(1)',
    result: 'DESC|q1|300|3.412|0.812',
    success: true,
    tables: [table],
    diagnostics: [{ kind: 'assumption', label: '正态性检验', value: 'p = .120' }],
    keyValues: { 样本量: 300, 均值: '3.412' },
    plots: [{ type: 'histogram', label: '直方图', base64: 'AAAA' }],
    interpretation: 'q1 的均值为 3.412。',
    ...over
  })
}

describe('createAnalysisStep（T50 产物模型）', () => {
  it('缺省字段有安全默认值，id 唯一且 timestamp 为数字', () => {
    const a = createAnalysisStep({ source: 'chat', method: 'ttest_independent' })
    const b = createAnalysisStep({ source: 'chat', method: 'ttest_independent' })
    expect(a.id).not.toBe(b.id)
    expect(typeof a.timestamp).toBe('number')
    expect(a.success).toBe(true)
    expect(a.tables).toEqual([])
    expect(a.plots).toEqual([])
    expect(a.diagnostics).toEqual([])
    expect(a.warnings).toEqual([])
    expect(a.keyValues).toEqual({})
    expect(a.params).toBeUndefined()
    expect(a.rCode).toBe('')
  })

  it('保留传入的全部字段（tables / diagnostics / keyValues / plots / interpretation）', () => {
    const s = mkStep()
    expect(s.tables).toHaveLength(1)
    expect(s.tables[0].rows[0][0]).toBe('q1')
    expect(s.diagnostics[0].label).toBe('正态性检验')
    expect(s.keyValues['样本量']).toBe(300)
    expect(s.plots[0].label).toBe('直方图')
    expect(s.interpretation).toContain('3.412')
  })

  it('失败步骤可携带 errors 且不丢 rCode', () => {
    const s = createAnalysisStep({ source: 'chat', method: 'unknown', rCode: 'stop("x")', success: false, errors: ['boom'] })
    expect(s.success).toBe(false)
    expect(s.errors).toEqual(['boom'])
    expect(s.rCode).toBe('stop("x")')
  })
})

describe('formatStepParams', () => {
  it('格式化 variables / groupVar / roles / options / texts', () => {
    const p: StepParams = {
      variables: ['x1', 'x2'],
      groupVar: 'gender',
      roles: { x: 'stress', m: 'support', y: 'anxiety' },
      options: { correlationMethod: 'spearman' },
      texts: { pathSpec: 'x -> m\nm -> y' }
    }
    const s = formatStepParams(p)
    expect(s).toContain('变量=x1, x2')
    expect(s).toContain('分组变量=gender')
    expect(s).toContain('角色=x:stress, m:support, y:anxiety')
    expect(s).toContain('选项=correlationMethod:spearman')
    expect(s).toContain('文本参数=pathSpec:x -> m m -> y')
  })

  it('空对象 / undefined 返回空串', () => {
    expect(formatStepParams(undefined)).toBe('')
    expect(formatStepParams({})).toBe('')
  })
})

describe('buildStepSummary / buildStepsContext（T52 增量上下文）', () => {
  it('摘要含方法、来源、参数、关键数值、诊断、表名、图名；不塞整张表', () => {
    const s = buildStepSummary(mkStep())
    expect(s).toContain('方法: descriptive')
    expect(s).toContain('向导式分析')
    expect(s).toContain('变量=q1, q2')
    expect(s).toContain('关键数值: 样本量=300，均值=3.412')
    expect(s).toContain('诊断: 正态性检验: p = .120')
    expect(s).toContain('三线表(1): 表1  描述性统计结果')
    expect(s).toContain('图(1): 直方图')
    // 表格数据行不应整张塞进摘要（token 预算）
    expect(s).not.toContain('q1=3.412')
  })

  it('失败 step 的摘要走错误分支而不是假称成功', () => {
    const s = buildStepSummary(
      createAnalysisStep({ source: 'chat', method: 'unknown', success: false, errors: ['模型不收敛'] })
    )
    expect(s).toContain('执行失败')
    expect(s).toContain('错误: 模型不收敛')
    expect(s).not.toContain('关键数值')
  })

  it('step 多时优先保留最新步骤，并注明较早省略；空列表返回空串', () => {
    expect(buildStepsContext([])).toBe('')
    const mk = (i: number) =>
      mkStep({ keyValues: { 序号: i }, rCode: `run${i}`, result: `x${i}`, tables: [] })
    const steps = [1, 2, 3, 4, 5].map(mk)
    const ctx = buildStepsContext(steps, 250)
    expect(ctx).toContain('步骤 5')
    expect(ctx).toContain('步骤 4')
    expect(ctx).not.toContain('步骤 1]')
    expect(ctx).toContain('较早的')
    // 含「步骤 N」的正文按时间升序出现
    const i4 = ctx.indexOf('[步骤 4]')
    const i5 = ctx.indexOf('[步骤 5]')
    expect(i4).toBeGreaterThanOrEqual(0)
    expect(i5).toBeGreaterThan(i4)
  })

  it('总长度不超过 maxChars（单步超长时截断）', () => {
    const big = mkStep({ rCode: 'x'.repeat(5000), result: 'y'.repeat(5000) })
    const ctx = buildStepsContext([big], 300)
    expect(ctx.length).toBeLessThanOrEqual(300)
  })
})

describe('buildDataContextSummary（T52 数据画像 + 预览）', () => {
  const headers = ['q1', 'q2', 'group', 'age']
  const rows: Record<string, unknown>[] = Array.from({ length: 12 }, (_, i) => ({
    q1: 1 + (i % 5),
    q2: 2 + (i % 4),
    group: i % 2 === 0 ? 'control' : 'treat',
    age: 20 + i
  }))
  const columnInfo = headers.map((h) => ({
    name: h,
    type: (h === 'group' ? 'string' : 'numeric') as 'numeric' | 'string',
    missing: 0,
    total: rows.length
  }))
  const profile = profileDataset(headers, rows, columnInfo)
  const dataset = {
    headers,
    rows,
    columnInfo,
    dataset: { name: 'demo.csv', columns: columnInfo, rowCount: rows.length }
  }

  it('包含数据集概要、列画像（均值/SD/唯一值）、分组线索与预览', () => {
    const out = buildDataContextSummary(dataset, profile)
    expect(out).toContain('数据集: demo.csv')
    expect(out).toContain('行数: 12')
    expect(out).toContain('列数: 4')
    expect(out).toMatch(/q1（numeric；有效 12；缺失 0；唯一值 5；均值 2\.75；SD [\d.]+/)
    expect(out).toContain('可作分组变量的列')
    expect(out).toContain('group(2 水平)')
    expect(out).toContain('数据预览（前 5 行）')
    expect(out).toContain('q1 | q2 | group | age')
    expect(out).toContain('control')
  })

  it('profile 缺失（.sav 路径可能如此）时回退到 columnInfo，不抛错', () => {
    const out = buildDataContextSummary(dataset, null)
    expect(out).toContain('q1（numeric；有效 12；缺失 0；唯一值未知）')
    expect(out).toContain('数据预览')
    expect(out).not.toContain('可作分组变量的列')
  })

  it('遵守 maxChars：超长时先减预览行数', () => {
    const out = buildDataContextSummary(dataset, profile, { maxChars: 450 })
    expect(out.length).toBeLessThanOrEqual(450)
    expect(out).toContain('数据集: demo.csv')
    // 放不下完整 5 行预览时应减少行数，而不是直接丢掉画像
    expect(out).not.toContain('数据预览（前 5 行）')
  })

  it('预览单元格截断长文本（防止单格撑爆上下文）', () => {
    const longRows = [{ q1: 'x'.repeat(500), q2: 1, group: 'a', age: 20 }]
    const ds = {
      headers: ['q1', 'q2', 'group', 'age'],
      rows: longRows,
      columnInfo,
      dataset: { name: 'long.csv', columns: columnInfo, rowCount: 1 }
    }
    const out = buildDataContextSummary(ds, null)
    expect(out).not.toContain('x'.repeat(100))
    expect(out).toContain('…')
  })
})

describe('createAnalysisStep / T101 方案与数据身份字段', () => {
  it('datasetFingerprint / datasetName / planId / preconditionOverrides / cancelled / precheck 原样透传', () => {
    const s = createAnalysisStep({
      source: 'chat',
      method: 'chisquare',
      datasetFingerprint: 'fp-0123456789abcdef',
      datasetName: 'demo.csv',
      planId: 'plan-chisquare-m3k9x2ab-7f3q',
      preconditionOverrides: ['precondition.expectedFrequencyLow'],
      cancelled: true,
      precheck: {
        methodKnown: true,
        checked: true,
        passed: false,
        issueKeys: ['precondition.expectedFrequencyLow']
      }
    })
    expect(s.datasetFingerprint).toBe('fp-0123456789abcdef')
    expect(s.datasetName).toBe('demo.csv')
    expect(s.planId).toBe('plan-chisquare-m3k9x2ab-7f3q')
    expect(s.preconditionOverrides).toEqual(['precondition.expectedFrequencyLow'])
    expect(s.cancelled).toBe(true)
    expect(s.precheck).toEqual({
      methodKnown: true,
      checked: true,
      passed: false,
      issueKeys: ['precondition.expectedFrequencyLow']
    })
  })

  it('未传新字段时缺省 undefined：preconditionOverrides 不默认 []，precheck 不默认对象', () => {
    const s = createAnalysisStep({ source: 'wizard', method: 'descriptive' })
    expect(s.datasetFingerprint).toBeUndefined()
    expect(s.datasetName).toBeUndefined()
    expect(s.planId).toBeUndefined()
    expect(s.preconditionOverrides).toBeUndefined()
    expect(s.cancelled).toBeUndefined()
    expect(s.precheck).toBeUndefined()
    // 旧字段默认不变
    expect(s.success).toBe(true)
    expect(s.tables).toEqual([])
    expect(s.params).toBeUndefined()
  })
})

describe('buildStepSummary / buildStepsContext（T101 数据指纹与前提校验行）', () => {
  it('有 datasetFingerprint 时在方法行之后加「数据指纹: <前 8 位>」，不改既有行内容', () => {
    const s = buildStepSummary(
      mkStep({ datasetFingerprint: 'fp-0123456789abcdef', datasetName: 'demo.csv' })
    )
    expect(s).toContain('数据指纹: 01234567')
    // 既有行不受影响
    expect(s).toContain('方法: descriptive')
    expect(s).toContain('向导式分析')
    expect(s).toContain('变量=q1, q2')
    expect(s).toContain('关键数值: 样本量=300，均值=3.412')
    expect(s).toContain('诊断: 正态性检验: p = .120')
    // 顺序：方法行 → 数据指纹行 → 参数行
    const iMethod = s.indexOf('方法:')
    const iFp = s.indexOf('数据指纹:')
    const iParams = s.indexOf('参数:')
    expect(iFp).toBeGreaterThan(iMethod)
    expect(iParams).toBeGreaterThan(iFp)
  })

  it('旧 step（无 datasetFingerprint / 无 precheck）不新增任何行', () => {
    const s = buildStepSummary(mkStep())
    expect(s).not.toContain('数据指纹')
    expect(s).not.toContain('前提校验')
  })

  it('precheck 四态摘要：已通过 / 未通过（含 issueKeys）/ 未声明可识别方法 / 已识别但未执行校验', () => {
    const summary = (precheck: NonNullable<AnalysisStep['precheck']>): string =>
      buildStepSummary(mkStep({ precheck }))
    expect(summary({ methodKnown: true, checked: true, passed: true })).toContain(
      '前提校验: 已通过'
    )
    expect(
      summary({
        methodKnown: true,
        checked: true,
        passed: false,
        issueKeys: ['precondition.expectedFrequencyLow', 'precondition.logisticSmallClass']
      })
    ).toContain(
      '前提校验: 未通过: precondition.expectedFrequencyLow, precondition.logisticSmallClass'
    )
    // 未通过但没有 issueKeys：不输出空冒号
    expect(summary({ methodKnown: true, checked: true, passed: false })).toContain(
      '前提校验: 未通过'
    )
    expect(
      summary({ methodKnown: false, checked: false, passed: false }).includes('前提校验: 未通过')
    ).toBe(false)
    expect(summary({ methodKnown: false, checked: false, passed: false })).toContain(
      '前提校验: 未做（未声明可识别方法）'
    )
    expect(summary({ methodKnown: true, checked: false, passed: false })).toContain(
      '前提校验: 未做（未执行校验）'
    )
  })

  it('带指纹与 precheck 的步骤摘要按「方法 → 数据指纹 → 前提校验 → 参数」排列', () => {
    const s = buildStepSummary(
      mkStep({
        datasetFingerprint: 'fp-0123456789abcdef',
        precheck: { methodKnown: true, checked: true, passed: true }
      })
    )
    const iMethod = s.indexOf('方法:')
    const iFp = s.indexOf('数据指纹:')
    const iPrecheck = s.indexOf('前提校验:')
    const iParams = s.indexOf('参数:')
    expect(iMethod).toBeGreaterThanOrEqual(0)
    expect(iFp).toBeGreaterThan(iMethod)
    expect(iPrecheck).toBeGreaterThan(iFp)
    expect(iParams).toBeGreaterThan(iPrecheck)
  })

  it('带指纹 / precheck 时 buildStepsContext 仍优先保留最新步骤并标注较早省略', () => {
    const mk = (i: number): AnalysisStep =>
      mkStep({
        keyValues: { 序号: i },
        rCode: `run${i}`,
        result: `x${i}`,
        tables: [],
        datasetFingerprint: 'fp-0123456789abcdef',
        precheck: { methodKnown: true, checked: true, passed: true }
      })
    const steps = [1, 2, 3, 4, 5].map(mk)
    const ctx = buildStepsContext(steps, 200)
    expect(ctx).toContain('步骤 5')
    expect(ctx).toContain('数据指纹: 01234567')
    expect(ctx).toContain('前提校验: 已通过')
    expect(ctx).not.toContain('步骤 4]')
    expect(ctx).toContain('较早的')
    // 最新一步在预算内完整保留，不被截断
    expect(ctx).toContain('关键数值: 序号=5')
  })

  it('单步超长且含指纹 / precheck 时仍截断到 maxChars 以内', () => {
    const big = mkStep({
      rCode: 'x'.repeat(5000),
      result: 'y'.repeat(5000),
      datasetFingerprint: 'fp-0123456789abcdef',
      precheck: { methodKnown: true, checked: true, passed: true }
    })
    const ctx = buildStepsContext([big], 300)
    expect(ctx.length).toBeLessThanOrEqual(300)
    expect(ctx).toContain('数据指纹: 01234567')
    expect(ctx).toContain('前提校验: 已通过')
  })

  it('cancelled step 摘要标为「已取消」而不是「执行失败」；未取消的失败步骤照旧', () => {
    const cancelled = buildStepSummary(mkStep({ success: false, errors: [], cancelled: true }))
    expect(cancelled).toContain('已取消')
    expect(cancelled).not.toContain('执行失败')
    const failed = buildStepSummary(mkStep({ success: false, errors: ['boom'] }))
    expect(failed).toContain('执行失败')
    expect(failed).not.toContain('已取消')
  })
})
