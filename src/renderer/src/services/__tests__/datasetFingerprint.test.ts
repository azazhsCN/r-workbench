/**
 * v0.3.8 / T101 纯函数测试：数据集指纹 / 步骤过期判断 / 上下文过滤 / 短标识。
 */
import { describe, it, expect } from 'vitest'
import {
  computeDatasetFingerprint,
  isStepStale,
  filterContextSteps,
  shortFingerprint,
  DATASET_FINGERPRINT_PATTERN,
  DATASET_FINGERPRINT_PREFIX
} from '../datasetFingerprint'
import { createAnalysisStep, type AnalysisStep } from '../analysisSteps'
import type { ParseResult } from '../dataService'

type FingerprintInput = Pick<ParseResult, 'headers' | 'columnInfo' | 'rows'>
type ColInfo = ParseResult['columnInfo'][number]

function col(name: string, type: ColInfo['type'] = 'numeric', total = 3): ColInfo {
  return { name, type, missing: 0, total }
}

/** 默认数据集：3 列 × 3 行，含数值 / 字符串 / 数值。 */
function makeDataset(over: Partial<FingerprintInput> = {}): FingerprintInput {
  const headers = over.headers ?? ['id', 'group', 'score']
  const rows = over.rows ?? [
    { id: 1, group: 'control', score: 12.5 },
    { id: 2, group: 'treat', score: 15.25 },
    { id: 3, group: 'control', score: 11 }
  ]
  const columnInfo =
    over.columnInfo ??
    headers.map((name) => col(name, name === 'group' ? 'string' : 'numeric', rows.length))
  return { headers, rows, columnInfo }
}

const fp = (ds: FingerprintInput): string => computeDatasetFingerprint(ds)

describe('computeDatasetFingerprint（T101 数据指纹）', () => {
  it('输出格式为 fp- + 16 位小写十六进制；同一数据每次相同', () => {
    const ds = makeDataset()
    const a = fp(ds)
    expect(a).toMatch(/^fp-[0-9a-f]{16}$/)
    expect(a).toMatch(DATASET_FINGERPRINT_PATTERN)
    expect(a.startsWith(DATASET_FINGERPRINT_PREFIX)).toBe(true)
    expect(fp(ds)).toBe(a)
  })

  it('与对象身份无关：重建对象 / 深拷贝 / 行对象键顺序不同 → 指纹相同', () => {
    const ds = makeDataset()
    const a = fp(ds)
    const clone = JSON.parse(JSON.stringify(ds)) as FingerprintInput
    expect(fp(clone)).toBe(a)
    // 行对象的键序颠倒（值不变）
    const reorderedRows = ds.rows.map((r) => ({
      score: r.score,
      group: r.group,
      id: r.id
    }))
    expect(fp({ ...ds, rows: reorderedRows })).toBe(a)
    // 每次新建 columnInfo 对象
    expect(fp({ ...ds, columnInfo: ds.columnInfo.map((c) => ({ ...c })) })).toBe(a)
  })

  it('单元格值变化 → 指纹不同（数值 / 字符串 / 缺失）', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // 数值变化
    const numChanged = makeDataset({
      rows: base.rows.map((r, i) => (i === 1 ? { ...r, score: 15.26 } : r))
    })
    expect(fp(numChanged)).not.toBe(baseFp)
    // 字符串值变化（仅大小写）
    const strChanged = makeDataset({
      rows: base.rows.map((r, i) => (i === 0 ? { ...r, group: 'Control' } : r))
    })
    expect(fp(strChanged)).not.toBe(baseFp)
    // 非空 → 缺失（缺键 / null / undefined）
    const missingKey = makeDataset({
      rows: base.rows.map((r, i) => {
        if (i !== 2) return r
        const copy = { ...r }
        delete copy.score
        return copy
      })
    })
    expect(fp(missingKey)).not.toBe(baseFp)
    // 缺失类型不同（0 vs null）也视为值变化
    const zeroInsteadOfNull = computeDatasetFingerprint({
      headers: ['x'],
      columnInfo: [col('x')],
      rows: [{ x: 0 }]
    })
    expect(zeroInsteadOfNull).not.toBe(
      computeDatasetFingerprint({
        headers: ['x'],
        columnInfo: [col('x')],
        rows: [{ x: null }]
      })
    )
  })

  it('行增删 / 行序变化 → 指纹不同', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // 追加一行
    const appended = makeDataset({
      rows: [...base.rows, { id: 4, group: 'treat', score: 14 }]
    })
    expect(fp(appended)).not.toBe(baseFp)
    // 删除一行
    const removed = makeDataset({ rows: base.rows.slice(0, 2) })
    expect(fp(removed)).not.toBe(baseFp)
    // 交换两行顺序（行内容完全相同，仅顺序不同）
    const swapped = makeDataset({ rows: [base.rows[1], base.rows[0], base.rows[2]] })
    expect(fp(swapped)).not.toBe(baseFp)
  })

  it('列名 / 列顺序 / 列数变化 → 指纹不同', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // 改列名（headers / columnInfo / 行键同步改名）
    const renamed: FingerprintInput = {
      headers: ['id', 'group', 'score2'],
      columnInfo: [col('id'), col('group', 'string'), col('score2')],
      rows: base.rows.map((r) => ({ id: r.id, group: r.group, score2: r.score }))
    }
    expect(fp(renamed)).not.toBe(baseFp)
    // 列顺序变化（值跟着 header 走；headers 顺序纳入哈希）
    const reordered: FingerprintInput = {
      headers: ['score', 'group', 'id'],
      columnInfo: [col('score'), col('group', 'string'), col('id')],
      rows: base.rows
    }
    expect(fp(reordered)).not.toBe(baseFp)
    // 增加一列
    const addedCol = makeDataset({
      headers: ['id', 'group', 'score', 'age'],
      columnInfo: [col('id'), col('group', 'string'), col('score'), col('age')],
      rows: base.rows.map((r) => ({ ...r, age: 20 }))
    })
    expect(fp(addedCol)).not.toBe(baseFp)
  })

  it('columnInfo 的类型变化 → 指纹不同（即使单元格值相同）', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // score 列 numeric → string（数据值不变）
    const asString = makeDataset({
      columnInfo: [col('id', 'numeric'), col('group', 'string'), col('score', 'string')]
    })
    expect(fp(asString)).not.toBe(baseFp)
    // 把 type 改成 unknown 也算变化
    const asUnknown = makeDataset({
      columnInfo: [col('id', 'unknown'), col('group', 'string'), col('score', 'numeric')]
    })
    expect(fp(asUnknown)).not.toBe(baseFp)
  })

  it('columnInfo 按 header 顺序匹配：重排 columnInfo 不变；改 name / 增删条目会变', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // 仅重排 columnInfo 数组顺序（headers 顺序不变）→ 应视为同一份数据
    const reordered = makeDataset({ columnInfo: [...base.columnInfo].reverse() })
    expect(fp(reordered)).toBe(baseFp)
    // 某列的 columnInfo name 与 header 对不上 → 该列没有类型信息，指纹不同
    const renamedMeta = makeDataset({
      columnInfo: [col('id'), col('group', 'string'), col('score_renamed', 'numeric')]
    })
    expect(fp(renamedMeta)).not.toBe(baseFp)
    // 少一条 columnInfo
    expect(fp(makeDataset({ columnInfo: base.columnInfo.slice(0, 2) }))).not.toBe(baseFp)
    // 多一条 columnInfo（数据列未变，但元信息不一致）
    expect(
      fp(makeDataset({ columnInfo: [...base.columnInfo, col('ghost', 'numeric')] }))
    ).not.toBe(baseFp)
  })

  it('columnInfo 的派生计数（missing / total）变化不影响指纹；行里的额外键被忽略', () => {
    const base = makeDataset()
    const baseFp = fp(base)
    // 仅改 missing / total：数据本身与 name/type 未变
    const countChanged = makeDataset({
      columnInfo: base.columnInfo.map((c, i) => ({ ...c, missing: i + 1, total: 999 }))
    })
    expect(fp(countChanged)).toBe(baseFp)
    // 行对象里挂上不在 headers 中的额外键：不是数据列，不影响指纹
    const extraKeyRows = base.rows.map((r) => ({ ...r, notAColumn: 'ignore-me' }))
    expect(fp(makeDataset({ rows: extraKeyRows }))).toBe(baseFp)
  })

  it('类型敏感：number 1 / string "1" / boolean / null 互不碰撞；null 与 undefined 归一', () => {
    const oneCol = (value: unknown): string =>
      computeDatasetFingerprint({
        headers: ['x'],
        columnInfo: [col('x', 'string')],
        rows: [{ x: value }]
      })
    const f1 = oneCol(1)
    const fStr1 = oneCol('1')
    const fTrue = oneCol(true)
    const fStrTrue = oneCol('true')
    const fNull = oneCol(null)
    const fStrNull = oneCol('null')
    const fUndef = oneCol(undefined)
    const fMissingKey = computeDatasetFingerprint({
      headers: ['x'],
      columnInfo: [col('x', 'string')],
      rows: [{}]
    })
    expect(new Set([f1, fStr1, fTrue, fStrTrue, fNull, fStrNull]).size).toBe(6)
    // null / undefined / 缺键 都规范化为「缺失」
    expect(fUndef).toBe(fNull)
    expect(fMissingKey).toBe(fNull)
  })

  it('数字归一：-0 与 0 相同；NaN 与 NaN 相同且不同于字符串 "NaN"', () => {
    const oneCol = (value: unknown): string =>
      computeDatasetFingerprint({
        headers: ['x'],
        columnInfo: [col('x')],
        rows: [{ x: value }]
      })
    expect(oneCol(-0)).toBe(oneCol(0))
    const nan = oneCol(NaN)
    expect(nan).toBe(oneCol(NaN))
    expect(nan).not.toBe(oneCol('NaN'))
    expect(oneCol(Infinity)).not.toBe(oneCol(-Infinity))
  })

  it('字符串长度与分隔有明确编码：值长度变化、跨列拆分不同 → 指纹不同', () => {
    const pair = (a: string, b: string): string =>
      computeDatasetFingerprint({
        headers: ['a', 'b'],
        columnInfo: [col('a', 'string'), col('b', 'string')],
        rows: [{ a, b }]
      })
    expect(pair('ab', 'c')).not.toBe(pair('a', 'bc'))
    expect(pair('a', 'b')).not.toBe(pair('aa', 'b'))
    expect(pair('a', 'b')).not.toBe(pair('a', 'bb'))
  })

  it('空数据集：确定性固定值、格式合法，且不同于「只有列没有行」', () => {
    const empty = computeDatasetFingerprint({ headers: [], columnInfo: [], rows: [] })
    expect(empty).toMatch(DATASET_FINGERPRINT_PATTERN)
    expect(computeDatasetFingerprint({ headers: [], columnInfo: [], rows: [] })).toBe(
      empty
    )
    const noRows = computeDatasetFingerprint({
      headers: ['x'],
      columnInfo: [col('x', 'numeric', 0)],
      rows: []
    })
    expect(noRows).toMatch(DATASET_FINGERPRINT_PATTERN)
    expect(noRows).not.toBe(empty)
  })

  it('单行数据；中文列名与中文/Unicode 值稳定且可区分', () => {
    const single = (name: string, score: number): string =>
      computeDatasetFingerprint({
        headers: ['姓名', '成绩'],
        columnInfo: [col('姓名', 'string', 1), col('成绩', 'numeric', 1)],
        rows: [{ 姓名: name, 成绩: score }]
      })
    const zhang = single('张三', 90)
    expect(zhang).toMatch(DATASET_FINGERPRINT_PATTERN)
    expect(single('张三', 90)).toBe(zhang)
    expect(single('李四', 90)).not.toBe(zhang)
    expect(single('张三', 91)).not.toBe(zhang)
    // 代理对（emoji）也稳定
    expect(single('😀', 1)).toBe(single('😀', 1))
    expect(single('😀', 1)).not.toBe(single('😁', 1))
  })

  it('较大数据（2000 行 × 10 列）结果稳定，并检测末尾单元格变化', () => {
    const headers = Array.from({ length: 10 }, (_, i) => `c${i}`)
    const columnInfo = headers.map((h) => col(h, 'numeric', 2000))
    const rows = Array.from({ length: 2000 }, (_, r) =>
      Object.fromEntries(headers.map((h, c) => [h, r * 10 + c]))
    )
    const ds: FingerprintInput = { headers, columnInfo, rows }
    const a = fp(ds)
    expect(a).toMatch(DATASET_FINGERPRINT_PATTERN)
    expect(fp(ds)).toBe(a)
    const lastRow = rows[1999]
    const changed = [...rows.slice(0, 1999), { ...lastRow, c9: 999999 }]
    expect(fp({ ...ds, rows: changed })).not.toBe(a)
  })
})

describe('shortFingerprint（短标识）', () => {
  it('取 fp- 之后的前 8 位；兼容无前缀输入并 trim', () => {
    expect(shortFingerprint('fp-0123456789abcdef')).toBe('01234567')
    expect(shortFingerprint('0123456789abcdef')).toBe('01234567')
    expect(shortFingerprint('  fp-abcdef0123456789  ')).toBe('abcdef01')
    // 不足 8 位时原样返回
    expect(shortFingerprint('fp-abc')).toBe('abc')
  })

  it('空值返回空串', () => {
    expect(shortFingerprint('')).toBe('')
    expect(shortFingerprint(null)).toBe('')
    expect(shortFingerprint(undefined)).toBe('')
  })
})

describe('isStepStale / filterContextSteps（T101 步骤过期判断）', () => {
  const fpA = 'fp-aaaaaaaaaaaaaaaa'
  const fpB = 'fp-bbbbbbbbbbbbbbbb'

  type StaleInput = Pick<AnalysisStep, 'datasetFingerprint'>

  it('旧 step（无 datasetFingerprint）：仅当前无数据时 stale；有数据时按可用处理', () => {
    const legacy: StaleInput = {}
    expect(isStepStale(legacy, null)).toBe(true)
    expect(isStepStale({ datasetFingerprint: undefined }, null)).toBe(true)
    expect(isStepStale(legacy, fpA)).toBe(false)
    expect(isStepStale({ datasetFingerprint: undefined }, fpB)).toBe(false)
  })

  it('有 fingerprint：与当前相等不过期；不同或当前无数据 → 过期', () => {
    const step: StaleInput = { datasetFingerprint: fpA }
    expect(isStepStale(step, fpA)).toBe(false)
    expect(isStepStale(step, fpB)).toBe(true)
    expect(isStepStale(step, null)).toBe(true)
  })

  it('filterContextSteps：保留旧 step 与指纹匹配的 step，过滤指纹不同的 step', () => {
    const mk = (over: Partial<AnalysisStep> = {}): AnalysisStep =>
      createAnalysisStep({ source: 'chat', method: 'ttest_independent', ...over })
    const legacy = mk()
    const matching = mk({ datasetFingerprint: fpA })
    const stale = mk({ datasetFingerprint: fpB })
    const steps = [legacy, matching, stale]
    const kept = filterContextSteps(steps, fpA)
    expect(kept.map((s) => s.id)).toEqual([legacy.id, matching.id])
    // 不修改入参数组
    expect(steps).toHaveLength(3)
  })

  it('filterContextSteps：当前无数据（null）时全部视为 stale；空数组返回空数组', () => {
    const mk = (fp?: string): AnalysisStep =>
      createAnalysisStep({
        source: 'wizard',
        method: 'descriptive',
        datasetFingerprint: fp
      })
    expect(filterContextSteps([mk(), mk(fpA)], null)).toEqual([])
    expect(filterContextSteps([], fpA)).toEqual([])
    expect(filterContextSteps([], null)).toEqual([])
  })

  it('filterContextSteps：只做过期判断，不过滤失败 / 取消 / 未校验的步骤', () => {
    const failed = createAnalysisStep({
      source: 'chat',
      method: 'unknown',
      success: false,
      errors: ['x']
    })
    const cancelled = createAnalysisStep({
      source: 'chat',
      method: 'ttest_independent',
      success: false,
      cancelled: true
    })
    expect(filterContextSteps([failed, cancelled], fpA).map((s) => s.id)).toEqual([
      failed.id,
      cancelled.id
    ])
  })
})
