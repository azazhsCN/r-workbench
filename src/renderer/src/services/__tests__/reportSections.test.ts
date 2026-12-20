/**
 * v0.3.7 / T53：steps → Word 报告节 的纯映射测试（3 方法 → 3 表 + 2 图）。
 */
import { describe, it, expect } from 'vitest'
import { buildReportSections, type ReportTranslator } from '../reportSections'
import { createAnalysisStep, type AnalysisStep } from '../analysisSteps'

const dict: Record<string, string> = {
  'step.methodUnknown': '未知方法',
  'wizard.method.descriptive': '描述性统计',
  'wizard.method.correlation': '相关分析',
  'wizard.method.normality': '正态性检验',
  'report.sectionHeading': '{index}. {method}',
  'report.figureCaption': '图 {step}-{n}：{label}'
}
const t: ReportTranslator = (key, params) => {
  let s = dict[key] ?? (params?.defaultValue !== undefined ? String(params.defaultValue) : key)
  for (const [k, v] of Object.entries(params ?? {})) {
    if (k === 'defaultValue') continue
    s = s.replaceAll(`{${k}}`, String(v))
  }
  return s
}

const table = (title: string) => ({
  title,
  headers: ['变量', 'N', 'M'],
  rows: [
    ['q1', 300, 3.412],
    ['q2', 298, 2.95]
  ],
  note: '注：M = 均值。'
})

function mk(over: Partial<Parameters<typeof createAnalysisStep>[0]>): AnalysisStep {
  return createAnalysisStep({ source: 'wizard', method: 'descriptive', ...over })
}

describe('buildReportSections（T53）', () => {
  const steps: AnalysisStep[] = [
    mk({
      method: 'descriptive',
      params: { variables: ['q1', 'q2'] },
      tables: [table('表1 描述性统计')],
      plots: [{ type: 'histogram', label: '直方图', base64: 'iVBORw0KGgoAAAANSUhEUg==' }],
      interpretation: 'q1 的均值为 3.412。'
    }),
    mk({
      method: 'correlation',
      tables: [table('表1 相关分析')],
      plots: [{ type: 'scatter', label: '散点图', base64: 'iVBORw0KGgoBBB==' }],
      interpretation: 'r = 0.52，p < .001。'
    }),
    mk({ method: 'normality', tables: [table('表1 正态性检验')], plots: [], interpretation: '' })
  ]

  it('3 个步骤 → 3 节；合计 3 张表 + 2 张图', () => {
    const sections = buildReportSections(steps, t)
    expect(sections).toHaveLength(3)
    expect(sections.reduce((n, s) => n + (s.tables?.length ?? 0), 0)).toBe(3)
    expect(sections.reduce((n, s) => n + (s.images?.length ?? 0), 0)).toBe(2)
    expect(sections[0].heading).toBe('1. 描述性统计')
    expect(sections[1].heading).toBe('2. 相关分析')
    expect(sections[2].heading).toBe('3. 正态性检验')
  })

  it('表格字段（title / headers / rows / note）原样带入，不改动 step', () => {
    const before = JSON.stringify(steps)
    const sections = buildReportSections(steps, t)
    const tb = sections[0].tables?.[0]
    expect(tb).toEqual({
      title: '表1 描述性统计',
      headers: ['变量', 'N', 'M'],
      rows: [
        ['q1', 300, 3.412],
        ['q2', 298, 2.95]
      ],
      note: '注：M = 均值。'
    })
    expect(JSON.stringify(steps)).toBe(before)
  })

  it('图 → PNG data URL + 图注（图 {step}-{n}：{label}）', () => {
    const sections = buildReportSections(steps, t)
    const imgs0 = sections[0].images ?? []
    const imgs1 = sections[1].images ?? []
    expect(imgs0).toEqual([
      { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', caption: '图 1-1：直方图' }
    ])
    expect(imgs1).toEqual([
      { dataUrl: 'data:image/png;base64,iVBORw0KGgoBBB==', caption: '图 2-1：散点图' }
    ])
    expect(sections[2].images).toEqual([])
    // 图注中的编号对应用户勾选后的节序号（第 2 步就是第 2 节）
    expect(imgs1[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('解读原样带入；无解读的步骤为空格（主进程不会为其生成段落）', () => {
    const sections = buildReportSections(steps, t)
    expect(sections[0].interpretation).toBe('q1 的均值为 3.412。')
    expect(sections[1].interpretation).toBe('r = 0.52，p < .001。')
    expect(sections[2].interpretation).toBe('')
  })

  it('未知方法用本地化占位名而不是把 method id 暴露为标题', () => {
    const sections = buildReportSections([mk({ source: 'chat', method: 'unknown', tables: [], plots: [] })], t)
    expect(sections[0].heading).toBe('1. 未知方法')
  })

  it('空列表 → 空节列表；chat 步骤也按同一规则映射', () => {
    expect(buildReportSections([], t)).toEqual([])
    const chatStep = mk({
      source: 'chat',
      method: 'ttest_independent',
      params: undefined,
      tables: [table('表1 t 检验')],
      plots: [],
      interpretation: 't = 2.14，p = .035。'
    })
    const sections = buildReportSections([chatStep], t)
    expect(sections).toHaveLength(1)
    expect(sections[0].heading).toBe('1. ttest_independent')
    expect(sections[0].tables).toHaveLength(1)
    expect(sections[0].images).toEqual([])
    expect(sections[0].interpretation).toBe('t = 2.14，p = .035。')
  })
})
