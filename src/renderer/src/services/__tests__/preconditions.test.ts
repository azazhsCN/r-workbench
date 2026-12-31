/**
 * T54 统计前提校验（`preconditions.ts`）单元测试。
 *
 * 覆盖口径：
 * - 每个方法的「典型合法数据 → 返回 []」正例（末尾还有 24 个方法的总表）；
 * - 每类阻断规则的负例：样本量不足、分组数 <2 / >2、变量类型不符、角色重复、
 *   常量列、卡方期望频数、EFA/CFA/SEM/Harman 样本与题项、回归 n<k+2、
 *   Logistic 最小类别 <5 等；
 * - 缺失值口径（dataService 哨兵：NA / 空串 / -999 算缺失，99 不算）与
 *   「R 端先剔除结局缺失再数分组」等边界不误拦的情况；
 * - T111 软 / 硬分级（v0.3.8）：仅 `expectedFrequencyLow`（2×2 与更大列联表）与
 *   `logisticSmallClass` 标 `overridable: true`；其余硬阻断不设该字段；
 *   `canOverrideIssues()` 的空数组 / 全软 / 混合语义。
 *
 * 所有数据都是确定性合成数据（无随机数），不依赖 locale。
 */
import { describe, expect, it } from 'vitest'
import {
  canOverrideIssues,
  checkPreconditions,
  type PreconditionColumn,
  type PreconditionInput,
  type PreconditionIssue
} from '../preconditions'
import { METHODS } from '../../data/methodRegistry'

/* ══════════════════════════════════════════════════════════════════════
 * 测试数据构造小工具
 * ══════════════════════════════════════════════════════════════════════ */

type Data = { columns: PreconditionColumn[]; rows: Record<string, unknown>[] }
type Extra = Partial<Omit<PreconditionInput, 'methodId' | 'columns' | 'rows'>>

const num = (name: string, values: unknown[]) => ({
  name,
  type: 'numeric' as const,
  values
})
const str = (name: string, values: unknown[]) => ({
  name,
  type: 'string' as const,
  values
})
const unk = (name: string, values: unknown[]) => ({
  name,
  type: 'unknown' as const,
  values
})

/** 按列值数组拼出一个数据集（列顺序即参数顺序） */
function table(...cols: ReturnType<typeof num | typeof str | typeof unk>[]): Data {
  const n = cols[0]?.values.length ?? 0
  const rows = Array.from({ length: n }, (_, i) => {
    const row: Record<string, unknown> = {}
    for (const col of cols) row[col.name] = col.values[i]
    return row
  })
  return { columns: cols.map(({ name, type }) => ({ name, type })), rows }
}

function makeInput(methodId: string, data: Data, extra: Extra = {}): PreconditionInput {
  return { methodId, columns: data.columns, rows: data.rows, depVars: [], ...extra }
}

function run(methodId: string, data: Data, extra: Extra = {}): PreconditionIssue[] {
  return checkPreconditions(makeInput(methodId, data, extra))
}

const keys = (issues: PreconditionIssue[]): string[] => issues.map((issue) => issue.key)

function expectSampleTooSmall(issues: PreconditionIssue[], n: number, min: number): void {
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({
    key: 'precondition.sampleTooSmall',
    params: { n, min },
    suggestionKey: 'precondition.sampleTooSmall.suggestion'
  })
  // T111：样本量不足是硬阻断，不得标为可覆盖
  expect(issues[0].overridable).toBeUndefined()
  expect(canOverrideIssues(issues)).toBe(false)
}

/**
 * 确定性「每列都有变异、列间不完全相同」的数值数据。
 * value(i, j) = ((i*(j+1) + 3j) mod 19) + 0.017 i + 0.11 j
 * 对于 n ≤ 120 每个列内取值两两不同（0.017 的小数部分不可能被整数模差抵消）。
 */
function diverseFrame(names: string[], n: number): Data {
  return table(
    ...names.map((name, j) =>
      num(
        name,
        Array.from(
          { length: n },
          (_, i) => ((i * (j + 1) + j * 3) % 19) + i * 0.017 + j * 0.11
        )
      )
    )
  )
}

function names(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`)
}

/** 把某一列全部改成同一常量（用于「常量列」反例） */
function overrideColumn(data: Data, name: string, value: unknown): Data {
  return {
    columns: data.columns,
    rows: data.rows.map((row) => ({ ...row, [name]: value }))
  }
}

/** 把指定行号的某列置为缺失（空串），用于 listwise 有效 n 测试 */
function blankRows(data: Data, column: string, rowIndexes: number[]): Data {
  const blank = new Set(rowIndexes)
  return {
    columns: data.columns,
    rows: data.rows.map((row, i) => (blank.has(i) ? { ...row, [column]: '' } : row))
  }
}

function twoGroupFrame(groupA = 3, groupB = 3): Data {
  return table(
    str('group', [
      ...Array.from({ length: groupA }, () => 'A'),
      ...Array.from({ length: groupB }, () => 'B')
    ]),
    num(
      'score',
      Array.from({ length: groupA + groupB }, (_, i) => i + 1)
    )
  )
}

/**
 * 按「行类别 × 列类别 × 单元格计数」构造卡方数据（行类别 = group，列类别 = outcome）。
 * 这样可以直接控制列联表，精确测试期望频数规则。
 */
function contingencyFrame(
  rowLabels: string[],
  colLabels: string[],
  cells: number[][]
): Data {
  const group: string[] = []
  const outcome: string[] = []
  rowLabels.forEach((rowLabel, i) => {
    colLabels.forEach((colLabel, j) => {
      for (let k = 0; k < cells[i][j]; k++) {
        group.push(rowLabel)
        outcome.push(colLabel)
      }
    })
  })
  return table(str('group', group), str('outcome', outcome))
}

/* ══════════════════════════════════════════════════════════════════════
 * 一、通用规则
 * ══════════════════════════════════════════════════════════════════════ */

describe('通用规则：无数据、未知方法、变量存在性 / 类型 / 选择 / 重复角色', () => {
  it('无数据：rows 为空 → noData（先于一切规则）', () => {
    const issues = checkPreconditions({
      methodId: 'descriptive',
      columns: [{ name: 'x', type: 'numeric' }],
      rows: [],
      depVars: ['x']
    })
    expect(keys(issues)).toEqual(['precondition.noData'])
  })

  it('无数据：24 个注册方法（含 roles 方法）都先返回 noData 而不是其它报错', () => {
    for (const method of METHODS) {
      const issues = checkPreconditions({
        methodId: method.id,
        columns: [],
        rows: [],
        depVars: []
      })
      expect(keys(issues), method.id).toEqual(['precondition.noData'])
    }
  })

  it('未知 methodId 不拦（宁可不拦，也不对未知方法做假设）', () => {
    const data = diverseFrame(['x', 'y'], 8)
    expect(run('not_a_registered_method', data, { depVars: ['x'] })).toEqual([])
  })

  it('所选变量不在列中 → variableNotFound，params.var 指向该变量', () => {
    const data = diverseFrame(['x', 'y'], 8)
    const issues = run('descriptive', data, { depVars: ['ghost'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.variableNotFound',
        params: { var: 'ghost' }
      })
    ])
  })

  it('分组变量不在列中 → variableNotFound', () => {
    const data = twoGroupFrame()
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'ghost'
    })
    expect(keys(issues)).toEqual(['precondition.variableNotFound'])
    expect(issues[0].params).toEqual({ var: 'ghost' })
  })

  it('numeric 方法收到字符串列 → numericRequired', () => {
    const data = table(str('label', ['a', 'b', 'c', 'd']), num('x', [1, 2, 3, 4]))
    const issues = run('descriptive', data, { depVars: ['label'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'label' }
      })
    ])
  })

  it('string 方法（frequency）收到数值列 → stringRequired', () => {
    const data = table(num('score', [1, 2, 3, 4]))
    const issues = run('frequency', data, { depVars: ['score'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.stringRequired',
        params: { var: 'score' }
      })
    ])
  })

  it('registry 声明 numeric 的 CFA 收到字符串列 → numericRequired', () => {
    const data = table(
      num('q1', [1, 2, 3, 4]),
      num('q2', [2, 3, 4, 5]),
      str('q3', ['a', 'b', 'c', 'd'])
    )
    const issues = run('cfa', data, { depVars: ['q1', 'q2', 'q3'] })
    expect(keys(issues)).toContain('precondition.numericRequired')
    expect(issues[0]).toMatchObject({
      key: 'precondition.numericRequired',
      params: { var: 'q3' }
    })
  })

  it('unknown 列（整列全缺失）不满足 numeric → numericRequired；不崩', () => {
    const data = table(unk('allMissing', ['', '', 'NA', '']), num('x', [1, 2, 3, 4]))
    const issues = run('descriptive', data, { depVars: ['allMissing'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'allMissing' }
      })
    ])
  })

  it('选择不足：regression 只有因变量 → tooFewVariables min=2', () => {
    const data = diverseFrame(['y', 'x1', 'x2'], 12)
    const issues = run('regression', data, { depVars: ['y'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.tooFewVariables',
        params: { min: 2 }
      })
    ])
  })

  it('选择不足：correlation / ttest_paired / reliability 各只选 1 个 → min=2', () => {
    const data = diverseFrame(['a', 'b'], 6)
    for (const methodId of ['correlation', 'ttest_paired', 'reliability']) {
      const issues = run(methodId, data, { depVars: ['a'] })
      expect(issues, methodId).toEqual([
        expect.objectContaining({
          key: 'precondition.tooFewVariables',
          params: { min: 2 }
        })
      ])
    }
  })

  it('选择不足：EFA / CFA / Harman 少于 3 个题项 → min=3', () => {
    const data = diverseFrame(['a', 'b'], 40)
    for (const methodId of ['efa', 'cfa', 'harman']) {
      const issues = run(methodId, data, { depVars: ['a', 'b'] })
      expect(issues, methodId).toEqual([
        expect.objectContaining({
          key: 'precondition.tooFewVariables',
          params: { min: 3 }
        })
      ])
    }
  })

  it('选择不足：path_analysis 只选 1 个节点 → min=2', () => {
    const data = diverseFrame(['x', 'y'], 35)
    const issues = run('path_analysis', data, {
      depVars: ['x'],
      textValues: { pathSpec: 'x > y' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.tooFewVariables',
        params: { min: 2 }
      })
    ])
  })

  it('分类 / 分组方法未选分组变量 → groupVariableRequired', () => {
    const data = twoGroupFrame()
    for (const methodId of [
      'ttest_independent',
      'anova',
      'nonparametric',
      'summary_by'
    ]) {
      const issues = run(methodId, data, { depVars: ['score'] })
      expect(issues, methodId).toEqual([
        expect.objectContaining({ key: 'precondition.groupVariableRequired' })
      ])
    }
  })

  it('roles 方法缺角色 → roleNotSelected（params.role），不继续误报样本量', () => {
    const data = diverseFrame(['x', 'm', 'y'], 60)
    const issues = run('mediation', data, {
      depVars: [],
      roleVars: { x: 'x', m: 'm' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.roleNotSelected',
        params: { role: 'y' }
      })
    ])
  })

  it('roles 方法一个都没选 → 三个角色各报 roleNotSelected', () => {
    const data = diverseFrame(['x', 'm', 'y'], 60)
    const issues = run('mediation', data, { roleVars: {} })
    expect(keys(issues)).toEqual([
      'precondition.roleNotSelected',
      'precondition.roleNotSelected',
      'precondition.roleNotSelected'
    ])
    expect(issues.map((issue) => issue.params?.role)).toEqual(['x', 'm', 'y'])
  })

  it('重复角色：mediation 的 x 与 m 是同一变量 → duplicateRoleVariable', () => {
    const data = diverseFrame(['x', 'm', 'y'], 60)
    const issues = run('mediation', data, {
      roleVars: { x: 'x', m: 'x', y: 'y' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'x' }
      })
    ])
  })

  it('重复角色：moderation 的 x 与 w 相同；moderated_mediation 的 m 与 y 相同', () => {
    const data = diverseFrame(['x', 'm', 'y', 'w'], 60)
    const mod = run('moderation', data, { roleVars: { x: 'x', w: 'x', y: 'y' } })
    expect(mod).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'x' }
      })
    ])
    const mm = run('moderated_mediation', data, {
      roleVars: { x: 'x', m: 'm', y: 'm', w: 'w' }
    })
    expect(mm).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'm' }
      })
    ])
  })

  it('重复角色：配对 t / 相关 / 卡方 的两个变量相同 → duplicateRoleVariable', () => {
    const data = table(
      num('a', [1, 2, 3, 4, 5, 6]),
      str('b', ['x', 'y', 'x', 'y', 'x', 'y'])
    )
    for (const methodId of ['ttest_paired', 'correlation']) {
      const issues = run(methodId, data, { depVars: ['a', 'a'] })
      expect(issues, methodId).toEqual([
        expect.objectContaining({
          key: 'precondition.duplicateRoleVariable',
          params: { var: 'a' }
        })
      ])
    }
    const chi = run('chisquare', data, { depVars: ['b', 'b'] })
    expect(chi).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'b' }
      })
    ])
  })

  it('重复角色：回归把因变量又当自变量 / 自变量重复 → duplicateRoleVariable', () => {
    const data = diverseFrame(['y', 'x1', 'x2'], 12)
    for (const depVars of [
      ['y', 'x1', 'y'],
      ['y', 'x1', 'x1']
    ]) {
      const issues = run('regression', data, { depVars })
      expect(issues).toEqual([
        expect.objectContaining({
          key: 'precondition.duplicateRoleVariable',
          params: { var: depVars[2] }
        })
      ])
    }
  })

  it('重复角色：Logistic 把因变量又当自变量 → duplicateRoleVariable', () => {
    const data = diverseFrame(['y', 'x1', 'x2'], 12)
    const issues = run('logistic_regression', data, { depVars: ['y', 'x1', 'y'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'y' }
      })
    ])
  })

  it('重复角色：分组变量与结局变量相同 → duplicateRoleVariable', () => {
    const data = table(num('score', [1, 2, 3, 4, 5, 6]))
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'score'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'score' }
      })
    ])
  })

  it('缺失值口径：NA / 空串 / -999 计为缺失（影响有效 n）', () => {
    const data = table(
      num('x', ['1', '2', 'NA', '', '-999', '-99']),
      num('y', ['2', '3', '4', '5', '6', '7'])
    )
    // 只有前 2 行成对有效；若把 -999 / -99 当有效值会得到 4 对（误放行）
    const issues = run('correlation', data, { depVars: ['x', 'y'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.sampleTooSmall',
        params: { n: 2, min: 3 }
      })
    ])
  })

  it('缺失值口径：99 默认是有效观测（不能按 SPSS 惯例误当缺失）', () => {
    // 若 99 被误判为缺失，有效 n=1 → sampleTooSmall；正确口径应放行（n=2）
    const ok = table(num('x', ['99', '100', 'NA', '-999', '']))
    expect(run('ttest_one', ok, { depVars: ['x'] })).toEqual([])
  })

  it('数值字符串与数值混用：按数值字面量识别有效值', () => {
    const data = table(
      num('x', ['1', 2, '3.5', 'NA', '-99']),
      num('y', ['2', '4', '7', '9', '11'])
    )
    // 前 3 对有效；x 非常量、y 非常量 → 放行
    expect(run('correlation', data, { depVars: ['x', 'y'] })).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 二、分组比较：独立样本 t / 非参数 / ANOVA / summary_by
 * ══════════════════════════════════════════════════════════════════════ */

describe('独立样本 t 检验（ttest_independent）', () => {
  it('典型两组数据 → 通过', () => {
    expect(
      run('ttest_independent', twoGroupFrame(5, 5), {
        depVars: ['score'],
        groupVar: 'group'
      })
    ).toEqual([])
  })

  it('分组变量也是数值编码（1/2）→ 通过（分组变量不限制类型）', () => {
    const data = table(num('group', [1, 1, 1, 2, 2, 2]), num('score', [1, 2, 3, 4, 5, 6]))
    expect(
      run('ttest_independent', data, { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('分组水平 <2（全部同组）→ groupLevelsTooFew + 建议', () => {
    const data = table(str('group', ['A', 'A', 'A', 'A']), num('score', [1, 2, 3, 4]))
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupLevelsTooFew',
        params: { var: 'group', levels: 1 },
        suggestionKey: 'precondition.groupLevelsTooFew.suggestion'
      })
    ])
  })

  it('分组变量全缺失 → 水平 0，仍给 groupLevelsTooFew', () => {
    const data = table(str('group', ['', 'NA', '', '']), num('score', [1, 2, 3, 4]))
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupLevelsTooFew',
        params: { var: 'group', levels: 0 }
      })
    ])
  })

  it('分组水平 >2 → ttestGroupLevelsTooMany + 替代建议「单因素方差分析（ANOVA）」', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C']),
      num('score', [1, 2, 3, 4, 5, 6])
    )
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.ttestGroupLevelsTooMany',
        params: { var: 'group', levels: 3 },
        suggestionKey: 'precondition.ttestGroupLevelsTooMany.anovaSuggestion',
        suggestionParams: { levels: 3 }
      })
    ])
  })

  it('某组有效 n <2 → groupSampleTooSmall（params.group / n / min=2）', () => {
    const data = table(str('group', ['A', 'B', 'B', 'B']), num('score', [1, 2, 3, 4]))
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupSampleTooSmall',
        params: { group: 'A', n: 1, min: 2 },
        suggestionKey: 'precondition.groupSampleTooSmall.suggestion'
      })
    ])
  })

  it('有效 n 先剔除结局缺失：A 组 2 个有效、B 组 3 个有效 → 通过', () => {
    const data = table(
      str('group', ['A', 'A', 'A', 'B', 'B', 'B']),
      num('score', [1, '', 3, 4, 5, 6])
    )
    expect(
      run('ttest_independent', data, { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('某组结局缺失过多导致有效 n=1 → groupSampleTooSmall', () => {
    const data = table(
      str('group', ['A', 'A', 'A', 'B', 'B', 'B']),
      num('score', [1, '', 'NA', 4, 5, 6])
    )
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupSampleTooSmall',
        params: { group: 'A', n: 1, min: 2 }
      })
    ])
  })

  it('某组只在结局缺失的行里出现：不计入分组水平（与生成器先剔缺失一致，不误拦）', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C']),
      num('score', [1, 2, 3, 4, '', 'NA'])
    )
    // C 组结局全缺失 → 有效水平只有 A/B 两个 → 放行（生成器也会看到 2 组）
    expect(
      run('ttest_independent', data, { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('结局变量为常量 → constantVariable + 建议', () => {
    const data = table(
      str('group', ['A', 'A', 'A', 'B', 'B', 'B']),
      num('score', [5, 5, 5, 5, 5, 5])
    )
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'score' },
        suggestionKey: 'precondition.constantVariable.suggestion'
      })
    ])
  })

  it('分组值缺失（NA / 空串）不计入水平；每组仍有 ≥2 → 通过', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'NA', '']),
      num('score', [1, 2, 3, 4, 5, 6])
    )
    expect(
      run('ttest_independent', data, { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('结局变量是字符串列 → numericRequired（类型检查先于数据检查）', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B']),
      str('score', ['1', '2', '3', '4'])
    )
    const issues = run('ttest_independent', data, {
      depVars: ['score'],
      groupVar: 'group'
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'score' }
      })
    ])
  })
})

describe('非参数检验（nonparametric，Mann-Whitney U）', () => {
  it('典型两组数据 → 通过', () => {
    expect(
      run('nonparametric', twoGroupFrame(5, 5), { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('分组水平 <2 → groupLevelsTooFew', () => {
    const data = table(str('group', ['A', 'A', 'A']), num('score', [1, 2, 3]))
    expect(
      keys(run('nonparametric', data, { depVars: ['score'], groupVar: 'group' }))
    ).toEqual(['precondition.groupLevelsTooFew'])
  })

  it('分组水平 >2：只说明，不给替代建议（本应用未实现 Kruskal-Wallis）', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C']),
      num('score', [1, 2, 3, 4, 5, 6])
    )
    const issues = run('nonparametric', data, { depVars: ['score'], groupVar: 'group' })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      key: 'precondition.mannWhitneyGroupLevelsTooMany',
      params: { var: 'group', levels: 3 }
    })
    expect(issues[0].suggestionKey).toBeUndefined()
  })

  it('每组 n ≥2 且结局非常量 → 通过；某组 n=1 → groupSampleTooSmall', () => {
    const small = table(str('group', ['A', 'B', 'B']), num('score', [1, 2, 3]))
    expect(
      keys(run('nonparametric', small, { depVars: ['score'], groupVar: 'group' }))
    ).toEqual(['precondition.groupSampleTooSmall'])
  })

  it('结局变量为常量 → constantVariable（Mann-Whitney 全并列无意义）', () => {
    const data = table(str('group', ['A', 'A', 'B', 'B']), num('score', [5, 5, 5, 5]))
    expect(
      keys(run('nonparametric', data, { depVars: ['score'], groupVar: 'group' }))
    ).toEqual(['precondition.constantVariable'])
  })
})

describe('单因素方差分析（anova）', () => {
  it('典型三组数据 → 通过', () => {
    const data = table(
      str('group', ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C', 'C']),
      num('score', [1, 2, 3, 4, 5, 6, 7, 8, 9])
    )
    expect(run('anova', data, { depVars: ['score'], groupVar: 'group' })).toEqual([])
  })

  it('只有两组也允许（≥2 即可）→ 通过', () => {
    expect(
      run('anova', twoGroupFrame(3, 3), { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('分组水平 <2 → groupLevelsTooFew', () => {
    const data = table(str('group', ['A', 'A', 'A']), num('score', [1, 2, 3]))
    const issues = run('anova', data, { depVars: ['score'], groupVar: 'group' })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupLevelsTooFew',
        params: { var: 'group', levels: 1 }
      })
    ])
  })

  it('某组 n=1 → groupSampleTooSmall（每组至少 2 个有效观测）', () => {
    const data = table(
      str('group', ['A', 'B', 'B', 'B', 'C', 'C', 'C']),
      num('score', [1, 2, 3, 4, 5, 6, 7])
    )
    const issues = run('anova', data, { depVars: ['score'], groupVar: 'group' })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.groupSampleTooSmall',
        params: { group: 'A', n: 1, min: 2 }
      })
    ])
  })

  it('组内常量但组间不同（组方差为 0）→ 不整组误拦，但结局整体非常量 → 通过预检', () => {
    // R 端 aov 能跑（组间有差异但组内无变异）；这是「不把常量列规则滥用」的边界
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C']),
      num('score', [1, 1, 2, 2, 3, 3])
    )
    expect(run('anova', data, { depVars: ['score'], groupVar: 'group' })).toEqual([])
  })

  it('结局变量整体为常量 → constantVariable', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C']),
      num('score', [5, 5, 5, 5, 5, 5])
    )
    expect(keys(run('anova', data, { depVars: ['score'], groupVar: 'group' }))).toEqual([
      'precondition.constantVariable'
    ])
  })

  it('分组水平 >2 是 ANOVA 的正常场景，不报「过多」', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B', 'C', 'C', 'D', 'D']),
      num('score', [1, 2, 3, 4, 5, 6, 7, 8])
    )
    expect(run('anova', data, { depVars: ['score'], groupVar: 'group' })).toEqual([])
  })
})

describe('分类汇总（summary_by）', () => {
  it('典型两组数值 → 通过', () => {
    expect(
      run('summary_by', twoGroupFrame(3, 3), { depVars: ['score'], groupVar: 'group' })
    ).toEqual([])
  })

  it('某组只有 1 个观测是允许的（R 端输出 SD=NA，不失败）→ 不误拦', () => {
    const data = table(str('group', ['A', 'B', 'B', 'B']), num('score', [1, 2, 3, 4]))
    expect(run('summary_by', data, { depVars: ['score'], groupVar: 'group' })).toEqual([])
  })

  it('分组水平 <2 → groupLevelsTooFew', () => {
    const data = table(str('group', ['A', 'A', 'A']), num('score', [1, 2, 3]))
    expect(
      keys(run('summary_by', data, { depVars: ['score'], groupVar: 'group' }))
    ).toEqual(['precondition.groupLevelsTooFew'])
  })

  it('有效 n <2（组+值都有效）→ sampleTooSmall', () => {
    const data = table(str('group', ['A', 'B', '', '']), num('score', [1, '', 2, 3]))
    const issues = run('summary_by', data, { depVars: ['score'], groupVar: 'group' })
    expectSampleTooSmall(issues, 1, 2)
  })

  it('常量值变量按组汇总 → 合法，不拦', () => {
    const data = table(str('group', ['A', 'A', 'B', 'B']), num('score', [5, 5, 5, 5]))
    expect(run('summary_by', data, { depVars: ['score'], groupVar: 'group' })).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 三、配对 / 单样本 t、卡方、相关
 * ══════════════════════════════════════════════════════════════════════ */

describe('配对样本 t 检验（ttest_paired）', () => {
  it('典型前后测（差值有变异）→ 通过', () => {
    const data = table(num('pre', [1, 2, 3, 4, 5]), num('post', [2, 4, 5, 8, 10]))
    expect(run('ttest_paired', data, { depVars: ['pre', 'post'] })).toEqual([])
  })

  it('成对有效 n <2 → sampleTooSmall', () => {
    const data = table(num('pre', [1, '']), num('post', [2, 3]))
    expectSampleTooSmall(run('ttest_paired', data, { depVars: ['pre', 'post'] }), 1, 2)
  })

  it('成对有效 n=2 且差值有变异 → 正好达到下限，放行', () => {
    const data = table(num('pre', [1, 2]), num('post', [2, 4]))
    expect(run('ttest_paired', data, { depVars: ['pre', 'post'] })).toEqual([])
  })

  it('前后测差值恒定（post = pre + 1）→ pairedDifferenceConstant + 建议', () => {
    const data = table(num('pre', [1, 2, 3, 4]), num('post', [2, 3, 4, 5]))
    const issues = run('ttest_paired', data, { depVars: ['pre', 'post'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.pairedDifferenceConstant',
        params: { var1: 'pre', var2: 'post' },
        suggestionKey: 'precondition.pairedDifferenceConstant.suggestion'
      })
    ])
  })

  it('十进制小数相减的浮点残渣不应误判为「差值有变异」', () => {
    const data = table(num('pre', [1.1, 2.2, 3.3]), num('post', [1.0, 2.1, 3.2]))
    expect(keys(run('ttest_paired', data, { depVars: ['pre', 'post'] }))).toEqual([
      'precondition.pairedDifferenceConstant'
    ])
  })

  it('一个变量恒定、但另一个有变异（差值有变异）→ 不误拦', () => {
    const data = table(num('pre', [5, 5, 5, 5]), num('post', [1, 2, 3, 4]))
    expect(run('ttest_paired', data, { depVars: ['pre', 'post'] })).toEqual([])
  })
})

describe('单样本 t 检验（ttest_one）', () => {
  it('典型数据 → 通过', () => {
    expect(
      run('ttest_one', table(num('score', [1, 2, 3, 4, 5])), { depVars: ['score'] })
    ).toEqual([])
  })

  it('有效 n <2 → sampleTooSmall（缺失不计入）', () => {
    const data = table(num('score', [1, 'NA', '-999', '']))
    expectSampleTooSmall(run('ttest_one', data, { depVars: ['score'] }), 1, 2)
  })

  it('n=2 且非常量 → 放行', () => {
    expect(run('ttest_one', table(num('score', [1, 2])), { depVars: ['score'] })).toEqual(
      []
    )
  })

  it('常量结局 → constantVariable（sd=0，R t.test 会报 essentially constant）', () => {
    const data = table(num('score', [5, 5, 5, 5]))
    const issues = run('ttest_one', data, { depVars: ['score'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'score' }
      })
    ])
  })
})

describe('卡方检验（chisquare）', () => {
  it('典型 2×2 平衡表（期望 25）→ 通过', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['Y', 'N'],
      [
        [25, 25],
        [25, 25]
      ]
    )
    expect(run('chisquare', data, { depVars: ['group', 'outcome'] })).toEqual([])
  })

  it('低基数数值编码列（0/1 × 0/1）可当分类变量 → 通过', () => {
    const group: number[] = []
    const outcome: number[] = []
    for (let i = 0; i < 100; i++) {
      group.push(i < 50 ? 0 : 1)
      outcome.push(i % 2)
    }
    const data = table(num('group', group), num('outcome', outcome))
    expect(run('chisquare', data, { depVars: ['group', 'outcome'] })).toEqual([])
  })

  it('数值列取值超过 10 个 → chisquareNeedsCategorical（不是分类变量）', () => {
    const code: number[] = []
    const grp: string[] = []
    for (let i = 0; i < 24; i++) {
      code.push((i % 12) + 1)
      grp.push(i % 2 === 0 ? 'A' : 'B')
    }
    const data = table(num('code', code), str('grp', grp))
    const issues = run('chisquare', data, { depVars: ['code', 'grp'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.chisquareNeedsCategorical',
        params: { var: 'code', levels: 12, max: 10 }
      })
    ])
  })

  it('某个分类变量只有 1 个类别 → chisquareLevelsTooFew', () => {
    const data = table(
      str('group', ['A', 'A', 'B', 'B']),
      str('outcome', ['Y', 'Y', 'Y', 'Y'])
    )
    const issues = run('chisquare', data, { depVars: ['group', 'outcome'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.chisquareLevelsTooFew',
        params: { var: 'outcome', levels: 1 }
      })
    ])
  })

  it('两个变量都只有 1 个类别 → 各报一条 chisquareLevelsTooFew', () => {
    const data = table(str('a', ['X', 'X']), str('b', ['Y', 'Y']))
    const issues = run('chisquare', data, { depVars: ['a', 'b'] })
    expect(keys(issues)).toEqual([
      'precondition.chisquareLevelsTooFew',
      'precondition.chisquareLevelsTooFew'
    ])
    expect(issues.map((issue) => issue.params?.var)).toEqual(['a', 'b'])
  })

  it('2×2 低期望频数（n=16，期望各 4）→ expectedFrequencyLow + Fisher 建议（可覆盖软提示）', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['Y', 'N'],
      [
        [7, 1],
        [1, 7]
      ]
    )
    const issues = run('chisquare', data, { depVars: ['group', 'outcome'] })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      key: 'precondition.expectedFrequencyLow',
      params: {
        var1: 'group',
        var2: 'outcome',
        n: 16,
        lowCells: 4,
        totalCells: 4,
        lowPct: '100.0',
        minExpected: '4.00'
      },
      suggestionKey: 'precondition.expectedFrequencyLow.fisherSuggestion'
    })
    // Fisher 建议不带参数
    expect(issues[0].suggestionParams).toBeUndefined()
    // T111：expectedFrequencyLow 全部为可覆盖软提示（2×2 随附 FISHER 的情形也能确认后继续）
    expect(issues[0].overridable).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
    // 分级字段是「新增」：key / params / suggestion 文本与原断言完全一致，整个对象形状精确钉住
    expect(issues[0]).toEqual({
      key: 'precondition.expectedFrequencyLow',
      params: {
        var1: 'group',
        var2: 'outcome',
        n: 16,
        lowCells: 4,
        totalCells: 4,
        lowPct: '100.0',
        minExpected: '4.00'
      },
      suggestionKey: 'precondition.expectedFrequencyLow.fisherSuggestion',
      overridable: true
    })
  })

  it('2×3 低期望频数（3/6 单元格 <5）→ expectedFrequencyLow + 合并类别/增大样本建议（可覆盖软提示）', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['c1', 'c2', 'c3'],
      [
        [5, 3, 2],
        [5, 7, 8]
      ]
    )
    const issues = run('chisquare', data, { depVars: ['group', 'outcome'] })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      key: 'precondition.expectedFrequencyLow',
      params: {
        n: 30,
        lowCells: 3,
        totalCells: 6,
        lowPct: '50.0',
        minExpected: '3.33'
      },
      suggestionKey: 'precondition.expectedFrequencyLow.mergeSuggestion'
    })
    // T111：更大列联表的低期望频数也是可覆盖软提示（生成器只 WARN 后继续）
    expect(issues[0].overridable).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
    expect(issues[0]).toEqual({
      key: 'precondition.expectedFrequencyLow',
      params: {
        var1: 'group',
        var2: 'outcome',
        n: 30,
        lowCells: 3,
        totalCells: 6,
        lowPct: '50.0',
        minExpected: '3.33'
      },
      suggestionKey: 'precondition.expectedFrequencyLow.mergeSuggestion',
      overridable: true
    })
  })

  it('2×2 期望频数恰好 =5（<5 才算低）→ 通过', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['Y', 'N'],
      [
        [5, 5],
        [5, 5]
      ]
    )
    expect(run('chisquare', data, { depVars: ['group', 'outcome'] })).toEqual([])
  })

  it('低期望单元格占比恰好 20%（1/10，且最小期望 3≥1）→ 不拦（严格 >20%）', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['c1', 'c2', 'c3', 'c4', 'c20', 'c6', 'c7', 'c8', 'c9', 'c10'],
      [
        [3, 5, 5, 5, 5, 5, 5, 5, 5, 7],
        [9, 15, 15, 15, 15, 15, 15, 17, 18, 16]
      ]
    )
    // row A=50, B=150；c1=12，其余列 20/20/20/20/20/20/22/23/23
    // 期望：A×c1=3（唯一 <5 的单元格），其余均 ≥5 → lowCells=1/20=5%，放行
    expect(run('chisquare', data, { depVars: ['group', 'outcome'] })).toEqual([])
  })

  it('列联表只统计两个变量都非缺失的行', () => {
    const base = contingencyFrame(
      ['A', 'B'],
      ['Y', 'N'],
      [
        [25, 25],
        [25, 25]
      ]
    )
    // 往数据里加 10 行 outcome 缺失的数据，不应削弱期望频数到被误拦
    const rows = [
      ...base.rows,
      ...Array.from({ length: 10 }, () => ({ group: 'A', outcome: '' }))
    ]
    const data: Data = { columns: base.columns, rows }
    expect(run('chisquare', data, { depVars: ['group', 'outcome'] })).toEqual([])
  })

  it('同一变量做两列 → duplicateRoleVariable（先于卡方计算）', () => {
    const data = contingencyFrame(
      ['A', 'B'],
      ['Y', 'N'],
      [
        [25, 25],
        [25, 25]
      ]
    )
    const issues = run('chisquare', data, { depVars: ['group', 'group'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'group' }
      })
    ])
  })
})

describe('相关分析（correlation）', () => {
  it('典型成对数据 → 通过', () => {
    expect(
      run('correlation', diverseFrame(['x', 'y'], 10), { depVars: ['x', 'y'] })
    ).toEqual([])
  })

  it('Spearman 选项不改变前提检查（非常量即可）→ 通过', () => {
    const data = diverseFrame(['x', 'y'], 10)
    expect(
      run('correlation', data, {
        depVars: ['x', 'y'],
        options: { correlationMethod: 'spearman' }
      })
    ).toEqual([])
  })

  it('有效配对 n=2 → sampleTooSmall min=3；n=3 → 放行', () => {
    const two = table(num('x', [1, 2, '']), num('y', [2, 4, 6]))
    expectSampleTooSmall(run('correlation', two, { depVars: ['x', 'y'] }), 2, 3)
    const three = table(num('x', [1, 2, 3]), num('y', [2, 4, 7]))
    expect(run('correlation', three, { depVars: ['x', 'y'] })).toEqual([])
  })

  it('任一对变量为常量 → constantVariable', () => {
    const data = table(num('x', [5, 5, 5, 5, 5]), num('y', [1, 2, 3, 4, 5]))
    const issues = run('correlation', data, { depVars: ['x', 'y'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'x' },
        suggestionKey: 'precondition.constantVariable.suggestion'
      })
    ])
  })

  it('常量性按成对有效行判定：x 全列有变异，但在 y 有效的行里恒定 → constantVariable', () => {
    const data = table(num('x', [1, 2, 5, 5, 5, '']), num('y', ['', '', 3, 4, 5, 6]))
    const issues = run('correlation', data, { depVars: ['x', 'y'] })
    expect(keys(issues)).toEqual(['precondition.constantVariable'])
    expect(issues[0].params).toEqual({ var: 'x' })
  })

  it('成对有效 n 恰好 3 且变量非常量 → 放行（不因 n<4 过度限制）', () => {
    const data = table(
      num('x', [1, 2, 3, 'NA', '-999', '']),
      num('y', [2, 4, 7, 8, 9, 10])
    )
    // 前 3 行成对有效
    expect(run('correlation', data, { depVars: ['x', 'y'] })).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 四、回归 / Logistic
 * ══════════════════════════════════════════════════════════════════════ */

describe('线性回归（regression）', () => {
  it('典型数据（n=12，k=2）→ 通过', () => {
    expect(
      run('regression', diverseFrame(['y', 'x1', 'x2'], 12), {
        depVars: ['y', 'x1', 'x2']
      })
    ).toEqual([])
  })

  it('n < k+2（k=2，n=3）→ sampleTooSmall min=4', () => {
    const data = table(num('y', [1, 2, 4]), num('x1', [1, 2, 3]), num('x2', [2, 1, 4]))
    const issues = run('regression', data, { depVars: ['y', 'x1', 'x2'] })
    expectSampleTooSmall(issues, 3, 4)
  })

  it('n = k+2（k=2，n=4）正好达到下限 → 放行', () => {
    const data = table(
      num('y', [1, 2, 4, 8]),
      num('x1', [1, 2, 3, 4]),
      num('x2', [2, 1, 4, 3])
    )
    expect(run('regression', data, { depVars: ['y', 'x1', 'x2'] })).toEqual([])
  })

  it('k=1 时 n=3（n=k+2）→ 放行；n=2 → sampleTooSmall min=3', () => {
    const two = table(num('y', [1, 2]), num('x', [1, 2]))
    expectSampleTooSmall(run('regression', two, { depVars: ['y', 'x'] }), 2, 3)
    const three = table(num('y', [1, 2, 4]), num('x', [1, 2, 3]))
    expect(run('regression', three, { depVars: ['y', 'x'] })).toEqual([])
  })

  it('自变量为常量 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(['y', 'x1', 'x2'], 12), 'x1', 5)
    const issues = run('regression', data, { depVars: ['y', 'x1', 'x2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'x1' }
      })
    ])
  })

  it('因变量为常量 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(['y', 'x1', 'x2'], 12), 'y', 5)
    const issues = run('regression', data, { depVars: ['y', 'x1', 'x2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'y' }
      })
    ])
  })

  it('缺失值 listwise 后 n 不足：12 行中 9 行 x1 缺失 → n=3 < 4 → sampleTooSmall', () => {
    const base = diverseFrame(['y', 'x1', 'x2'], 12)
    const data = blankRows(base, 'x1', [3, 4, 5, 6, 7, 8, 9, 10, 11])
    expectSampleTooSmall(run('regression', data, { depVars: ['y', 'x1', 'x2'] }), 3, 4)
  })

  it('字符串自变量 → numericRequired', () => {
    const data = table(
      num('y', [1, 2, 3, 4]),
      num('x1', [1, 2, 3, 4]),
      str('x2', ['a', 'b', 'c', 'd'])
    )
    const issues = run('regression', data, { depVars: ['y', 'x1', 'x2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'x2' }
      })
    ])
  })
})

describe('Logistic 回归（logistic_regression）', () => {
  /** 二元结局：前 half 个 0、后 half 个 1；自变量为 diverse 数值列 */
  function binaryFrame(n = 60, nIv = 2): Data {
    const half = Math.floor(n / 2)
    const y = [
      ...Array.from({ length: half }, () => 0),
      ...Array.from({ length: n - half }, () => 1)
    ]
    return table(
      num('y', y),
      ...names('x', nIv).map((name, j) =>
        num(
          name,
          Array.from(
            { length: n },
            (_, i) => ((i * (j + 1) + j * 3) % 19) + i * 0.017 + j * 0.11
          )
        )
      )
    )
  }

  it('典型二元 Logistic（n=60，k=2，30/30）→ 通过', () => {
    expect(
      run('logistic_regression', binaryFrame(60, 2), {
        depVars: ['y', 'x1', 'x2']
      })
    ).toEqual([])
  })

  it('有序三分类（每类 20）→ 通过', () => {
    const n = 60
    const y = [
      ...Array.from({ length: 20 }, () => 0),
      ...Array.from({ length: 20 }, () => 1),
      ...Array.from({ length: 20 }, () => 2)
    ]
    const x = Array.from({ length: n }, (_, i) => ((i * 7) % 23) + i * 0.031)
    const data = table(num('y', y), num('x1', x))
    expect(run('logistic_regression', data, { depVars: ['y', 'x1'] })).toEqual([])
  })

  it('二元结局 5/5、n=10（生成器硬下限）→ 通过（min = max(10, k+2) = 10）', () => {
    const y = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    const data = table(num('y', y), num('x', x))
    expect(run('logistic_regression', data, { depVars: ['y', 'x'] })).toEqual([])
  })

  it('n < 10 → sampleTooSmall，min=10（生成器硬下限，不是 k+2=3）', () => {
    const y = [0, 0, 0, 0, 1, 1, 1, 1]
    const x = [1, 2, 3, 4, 5, 6, 7, 8]
    const data = table(num('y', y), num('x', x))
    const issues = run('logistic_regression', data, { depVars: ['y', 'x'] })
    expectSampleTooSmall(issues, 8, 10)
  })

  it('n=10 但 k=9 → n < k+2=11 → sampleTooSmall min=11', () => {
    const data = table(
      num('y', [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]),
      ...names('x', 9).map((name, j) =>
        num(
          name,
          Array.from({ length: 10 }, (_, i) => i * (j + 1) + j * 0.37)
        )
      )
    )
    const issues = run('logistic_regression', data, { depVars: ['y', ...names('x', 9)] })
    expectSampleTooSmall(issues, 10, 11)
  })

  it('因变量为常量（只有 1 个水平）→ logisticOutcomeLevels', () => {
    const data = binaryFrame(20, 1)
    const rows = data.rows.map((row) => ({ ...row, y: 1 }))
    const issues = run(
      'logistic_regression',
      { columns: data.columns, rows },
      {
        depVars: ['y', 'x1']
      }
    )
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.logisticOutcomeLevels',
        params: { var: 'y', levels: 1 }
      })
    ])
  })

  it('因变量 11 个水平（>10）→ logisticOutcomeLevels（生成器只支持 2 或 3–10 类）', () => {
    const n = 88
    const y = Array.from({ length: n }, (_, i) => Math.floor(i / 8))
    const x = Array.from({ length: n }, (_, i) => ((i * 5) % 31) + i * 0.013)
    const data = table(num('y', y), num('x', x))
    const issues = run('logistic_regression', data, { depVars: ['y', 'x'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.logisticOutcomeLevels',
        params: { var: 'y', levels: 11 }
      })
    ])
  })

  it('最小类别 <5（30 行中 26/4）→ logisticSmallClass + 建议（可覆盖软提示）', () => {
    const y = [
      ...Array.from({ length: 26 }, () => 0),
      ...Array.from({ length: 4 }, () => 1)
    ]
    const x = Array.from({ length: 30 }, (_, i) => ((i * 7) % 23) + i * 0.031)
    const data = table(num('y', y), num('x', x))
    const issues = run('logistic_regression', data, { depVars: ['y', 'x'] })
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      key: 'precondition.logisticSmallClass',
      params: { var: 'y', level: '1', n: 4, min: 5 },
      suggestionKey: 'precondition.logisticSmallClass.suggestion',
      suggestionParams: { level: '1', n: 4, min: 5 }
    })
    // T111：生成器只 LOGIT_WARN 后继续 → 标为可覆盖软提示；key / params / suggestion 不变
    expect(issues[0].overridable).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
    expect(issues[0]).toEqual({
      key: 'precondition.logisticSmallClass',
      params: { var: 'y', level: '1', n: 4, min: 5 },
      suggestionKey: 'precondition.logisticSmallClass.suggestion',
      suggestionParams: { level: '1', n: 4, min: 5 },
      overridable: true
    })
  })

  it('最小类别恰好 5 个观测 → 通过（<5 才拦）', () => {
    const y = [
      ...Array.from({ length: 25 }, () => 0),
      ...Array.from({ length: 5 }, () => 1)
    ]
    const x = Array.from({ length: 30 }, (_, i) => ((i * 7) % 23) + i * 0.031)
    const data = table(num('y', y), num('x', x))
    expect(run('logistic_regression', data, { depVars: ['y', 'x'] })).toEqual([])
  })

  it('多个小类别各报一条 logisticSmallClass', () => {
    const y = [
      ...Array.from({ length: 40 }, () => 0),
      ...Array.from({ length: 3 }, () => 1),
      ...Array.from({ length: 2 }, () => 2)
    ]
    const x = Array.from({ length: 45 }, (_, i) => ((i * 7) % 23) + i * 0.031)
    const data = table(num('y', y), num('x', x))
    const issues = run('logistic_regression', data, { depVars: ['y', 'x'] })
    expect(issues.map((issue) => issue.params?.level)).toEqual(['1', '2'])
    expect(issues.every((issue) => issue.key === 'precondition.logisticSmallClass')).toBe(
      true
    )
    // T111：该规则「全部」issue 都可覆盖（多条小类别也全为软提示）
    expect(issues.every((issue) => issue.overridable === true)).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
  })

  it('常量自变量 → constantVariable', () => {
    const data = overrideColumn(binaryFrame(40, 2), 'x1', 7)
    const issues = run('logistic_regression', data, { depVars: ['y', 'x1', 'x2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'x1' }
      })
    ])
  })

  it('缺失值 listwise 后 n<10：12 行中 x1 缺 4 行 → n=8 → sampleTooSmall min=10', () => {
    const data = blankRows(binaryFrame(12, 1), 'x1', [0, 3, 6, 9])
    const issues = run('logistic_regression', data, { depVars: ['y', 'x1'] })
    expectSampleTooSmall(issues, 8, 10)
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 五、问卷 / 因子方法：信度 / EFA / CFA / Harman / CVI
 * ══════════════════════════════════════════════════════════════════════ */

describe('信度分析（reliability）', () => {
  it('典型 3 题项 × 10 行 → 通过', () => {
    expect(
      run('reliability', diverseFrame(['q1', 'q2', 'q3'], 10), {
        depVars: ['q1', 'q2', 'q3']
      })
    ).toEqual([])
  })

  it('只有 2 个题项（正好下限）且 n≥2 → 通过', () => {
    expect(
      run('reliability', diverseFrame(['q1', 'q2'], 6), { depVars: ['q1', 'q2'] })
    ).toEqual([])
  })

  it('有效 n <2（listwise 后只剩 1 行）→ sampleTooSmall', () => {
    const base = diverseFrame(['q1', 'q2', 'q3'], 3)
    const data = blankRows(base, 'q1', [1, 2])
    expectSampleTooSmall(run('reliability', data, { depVars: ['q1', 'q2', 'q3'] }), 1, 2)
  })

  it('n=2 且每项非常量 → 放行（下限就是 2）', () => {
    const data = table(num('q1', [1, 2]), num('q2', [2, 4]), num('q3', [5, 3]))
    expect(run('reliability', data, { depVars: ['q1', 'q2', 'q3'] })).toEqual([])
  })

  it('某个题项为常量 → constantVariable（生成器 stop：项目方差为 0）', () => {
    const data = overrideColumn(diverseFrame(['q1', 'q2', 'q3'], 10), 'q2', 5)
    const issues = run('reliability', data, { depVars: ['q1', 'q2', 'q3'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'q2' }
      })
    ])
  })

  it('缺失值 listwise：5 行中 q2 缺 2 行 → n=3 仍通过', () => {
    const data = blankRows(diverseFrame(['q1', 'q2', 'q3'], 5), 'q2', [1, 3])
    expect(run('reliability', data, { depVars: ['q1', 'q2', 'q3'] })).toEqual([])
  })
})

describe('探索性因子分析（efa）', () => {
  const items5 = names('q', 5)

  it('典型数据（n=40，5 题项）→ 通过', () => {
    expect(run('efa', diverseFrame(items5, 40), { depVars: items5 })).toEqual([])
  })

  it('n=29（5 题项）→ sampleTooSmall min=30', () => {
    const issues = run('efa', diverseFrame(items5, 29), { depVars: items5 })
    expectSampleTooSmall(issues, 29, 30)
  })

  it('n=30（5 题项）→ 正好达到下限，放行', () => {
    expect(run('efa', diverseFrame(items5, 30), { depVars: items5 })).toEqual([])
  })

  it('不按 n≥2×题项数 过度限制：n=30、p=20（30 < 40）仍放行', () => {
    const items20 = names('q', 20)
    expect(run('efa', diverseFrame(items20, 30), { depVars: items20 })).toEqual([])
  })

  it('题项数接近/超过样本量：p=31、n=32 → min = p+2 = 33 → sampleTooSmall', () => {
    const items31 = names('q', 31)
    const issues = run('efa', diverseFrame(items31, 32), { depVars: items31 })
    expectSampleTooSmall(issues, 32, 33)
  })

  it('p=31、n=33（正好 n=p+2）→ 放行', () => {
    const items31 = names('q', 31)
    expect(run('efa', diverseFrame(items31, 33), { depVars: items31 })).toEqual([])
  })

  it('常量题项 → constantVariable（相关矩阵含非有限值，生成器 stop）', () => {
    const data = overrideColumn(diverseFrame(items5, 40), 'q3', 5)
    const issues = run('efa', data, { depVars: items5 })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'q3' }
      })
    ])
  })

  it('listwise 缺失导致 n 跌破 30：35 行中 q1 缺 6 行 → n=29 → sampleTooSmall', () => {
    const data = blankRows(diverseFrame(items5, 35), 'q1', [0, 1, 2, 3, 4, 5])
    const issues = run('efa', data, { depVars: items5 })
    expectSampleTooSmall(issues, 29, 30)
  })
})

describe('验证性因子分析（cfa）', () => {
  const items4 = names('q', 4)

  it('典型数据（n=120，4 题项）→ 通过', () => {
    expect(run('cfa', diverseFrame(items4, 120), { depVars: items4 })).toEqual([])
  })

  it('n=99 → sampleTooSmall min=100（生成器硬要求，不是 30）', () => {
    const issues = run('cfa', diverseFrame(items4, 99), { depVars: items4 })
    expectSampleTooSmall(issues, 99, 100)
  })

  it('n=100 正好达到下限 → 放行', () => {
    expect(run('cfa', diverseFrame(items4, 100), { depVars: items4 })).toEqual([])
  })

  it('listwise 缺失导致 n 跌破 100：105 行中 q2 缺 6 行 → n=99 → sampleTooSmall', () => {
    const data = blankRows(diverseFrame(items4, 105), 'q2', [0, 1, 2, 3, 4, 5])
    const issues = run('cfa', data, { depVars: items4 })
    expectSampleTooSmall(issues, 99, 100)
  })

  it('常量题项 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(items4, 120), 'q4', 5)
    const issues = run('cfa', data, { depVars: items4 })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'q4' }
      })
    ])
  })
})

describe('Harman 单因子检验（harman）', () => {
  const items4 = names('q', 4)

  it('典型数据（n=40，4 题项）→ 通过', () => {
    expect(run('harman', diverseFrame(items4, 40), { depVars: items4 })).toEqual([])
  })

  it('n=29 → sampleTooSmall min=30', () => {
    const issues = run('harman', diverseFrame(items4, 29), { depVars: items4 })
    expectSampleTooSmall(issues, 29, 30)
  })

  it('n=30 正好达到下限 → 放行', () => {
    expect(run('harman', diverseFrame(items4, 30), { depVars: items4 })).toEqual([])
  })

  it('只有 2 个题项 → tooFewVariables min=3（按生成器 p≥3，而非注册表 minVars=2）', () => {
    const data = diverseFrame(['q1', 'q2'], 40)
    const issues = run('harman', data, { depVars: ['q1', 'q2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.tooFewVariables',
        params: { min: 3 }
      })
    ])
  })

  it('常量题项 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(items4, 40), 'q1', 5)
    const issues = run('harman', data, { depVars: items4 })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'q1' }
      })
    ])
  })
})

describe('内容效度指数（cvi）', () => {
  // 行 = 专家，列 = 题项（1–4 分）
  const experts3: Data = table(
    num('item1', [4, 3, 4]),
    num('item2', [3, 4, 3]),
    num('item3', [4, 4, 3])
  )

  it('典型 3 位专家 × 3 题项 → 通过', () => {
    expect(run('cvi', experts3, { depVars: ['item1', 'item2', 'item3'] })).toEqual([])
  })

  it('2 位专家（正好下限）→ 通过', () => {
    const data = table(num('item1', [4, 3]), num('item2', [3, 4]))
    expect(run('cvi', data, { depVars: ['item1', 'item2'] })).toEqual([])
  })

  it('只有 1 行（1 位专家）→ sampleTooSmall min=2', () => {
    const data = table(num('item1', [4]), num('item2', [3]))
    const issues = run('cvi', data, { depVars: ['item1', 'item2'] })
    expectSampleTooSmall(issues, 1, 2)
  })

  it('未选择题项 → tooFewVariables min=1', () => {
    const issues = run('cvi', experts3, { depVars: [] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.tooFewVariables',
        params: { min: 1 }
      })
    ])
  })

  it('题项是字符串列 → numericRequired', () => {
    const data = table(str('item1', ['高', '低']), num('item2', [3, 4]))
    const issues = run('cvi', data, { depVars: ['item1', 'item2'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'item1' }
      })
    ])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 六、因果链方法：中介 / 调节 / 有调节的中介 / 路径 / SEM / 层次回归
 * ══════════════════════════════════════════════════════════════════════ */

describe('中介效应（mediation）', () => {
  it('典型数据（n=60）→ 通过', () => {
    const data = diverseFrame(['x', 'm', 'y'], 60)
    expect(run('mediation', data, { roleVars: { x: 'x', m: 'm', y: 'y' } })).toEqual([])
  })

  it('n=30（任务建议下限）实际按下限 50 拦（生成器硬要求）→ sampleTooSmall min=50', () => {
    const data = diverseFrame(['x', 'm', 'y'], 30)
    const issues = run('mediation', data, { roleVars: { x: 'x', m: 'm', y: 'y' } })
    expectSampleTooSmall(issues, 30, 50)
  })

  it('n=49 → sampleTooSmall min=50；n=50 正好达到下限 → 放行', () => {
    const data49 = diverseFrame(['x', 'm', 'y'], 49)
    expectSampleTooSmall(
      run('mediation', data49, { roleVars: { x: 'x', m: 'm', y: 'y' } }),
      49,
      50
    )
    const data50 = diverseFrame(['x', 'm', 'y'], 50)
    expect(run('mediation', data50, { roleVars: { x: 'x', m: 'm', y: 'y' } })).toEqual([])
  })

  it('listwise 缺失：60 行中 m 缺 11 行 → n=49 → sampleTooSmall', () => {
    const base = diverseFrame(['x', 'm', 'y'], 60)
    const data = blankRows(
      base,
      'm',
      Array.from({ length: 11 }, (_, i) => i)
    )
    const issues = run('mediation', data, { roleVars: { x: 'x', m: 'm', y: 'y' } })
    expectSampleTooSmall(issues, 49, 50)
  })

  it('角色变量为常量 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(['x', 'm', 'y'], 60), 'm', 5)
    const issues = run('mediation', data, { roleVars: { x: 'x', m: 'm', y: 'y' } })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'm' }
      })
    ])
  })

  it('角色变量类型不符 → numericRequired；角色变量不存在 → variableNotFound', () => {
    const data = table(
      str(
        'x',
        Array.from({ length: 60 }, (_, i) => (i % 2 ? 'a' : 'b'))
      ),
      num(
        'm',
        diverseFrame(['m'], 60).rows.map((row) => row.m)
      ),
      num(
        'y',
        diverseFrame(['y'], 60).rows.map((row) => row.y)
      )
    )
    const badType = run('mediation', data, { roleVars: { x: 'x', m: 'm', y: 'y' } })
    expect(badType).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'x' }
      })
    ])
    const ghostData = diverseFrame(['x', 'm', 'y'], 60)
    const missing = run('mediation', ghostData, {
      roleVars: { x: 'x', m: 'ghost', y: 'y' }
    })
    expect(missing).toEqual([
      expect.objectContaining({
        key: 'precondition.variableNotFound',
        params: { var: 'ghost' }
      })
    ])
  })
})

describe('调节效应（moderation）', () => {
  it('典型数据（n=35）→ 通过；n=30 正好下限 → 通过', () => {
    const data35 = diverseFrame(['x', 'w', 'y'], 35)
    expect(run('moderation', data35, { roleVars: { x: 'x', w: 'w', y: 'y' } })).toEqual(
      []
    )
    const data30 = diverseFrame(['x', 'w', 'y'], 30)
    expect(run('moderation', data30, { roleVars: { x: 'x', w: 'w', y: 'y' } })).toEqual(
      []
    )
  })

  it('n=29 → sampleTooSmall min=30', () => {
    const data = diverseFrame(['x', 'w', 'y'], 29)
    const issues = run('moderation', data, { roleVars: { x: 'x', w: 'w', y: 'y' } })
    expectSampleTooSmall(issues, 29, 30)
  })

  it('常量调节变量 W → constantVariable（生成器 stop）', () => {
    const data = overrideColumn(diverseFrame(['x', 'w', 'y'], 35), 'w', 5)
    const issues = run('moderation', data, { roleVars: { x: 'x', w: 'w', y: 'y' } })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'w' }
      })
    ])
  })

  it('缺角色 W → roleNotSelected {role: w}', () => {
    const data = diverseFrame(['x', 'w', 'y'], 35)
    const issues = run('moderation', data, { roleVars: { x: 'x', y: 'y' } })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.roleNotSelected',
        params: { role: 'w' }
      })
    ])
  })
})

describe('有调节的中介（moderated_mediation）', () => {
  const roles = { x: 'x', m: 'm', y: 'y', w: 'w' }

  it('典型数据（n=55）→ 通过；n=50 正好下限 → 通过', () => {
    const data55 = diverseFrame(['x', 'm', 'y', 'w'], 55)
    expect(run('moderated_mediation', data55, { roleVars: roles })).toEqual([])
    const data50 = diverseFrame(['x', 'm', 'y', 'w'], 50)
    expect(run('moderated_mediation', data50, { roleVars: roles })).toEqual([])
  })

  it('n=49 → sampleTooSmall min=50', () => {
    const data = diverseFrame(['x', 'm', 'y', 'w'], 49)
    const issues = run('moderated_mediation', data, { roleVars: roles })
    expectSampleTooSmall(issues, 49, 50)
  })

  it('常量角色 M → constantVariable', () => {
    const data = overrideColumn(diverseFrame(['x', 'm', 'y', 'w'], 55), 'm', 5)
    const issues = run('moderated_mediation', data, { roleVars: roles })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'm' }
      })
    ])
  })

  it('缺角色 W → roleNotSelected {role: w}', () => {
    const data = diverseFrame(['x', 'm', 'y', 'w'], 55)
    const issues = run('moderated_mediation', data, {
      roleVars: { x: 'x', m: 'm', y: 'y' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.roleNotSelected',
        params: { role: 'w' }
      })
    ])
  })
})

describe('路径分析（path_analysis）', () => {
  const nodes = ['x', 'm', 'y']

  it('典型数据（n=35，三节点 + 路径文本）→ 通过', () => {
    const data = diverseFrame(nodes, 35)
    expect(
      run('path_analysis', data, {
        depVars: nodes,
        textValues: { pathSpec: 'x > m, m > y, x > y' }
      })
    ).toEqual([])
  })

  it('只选 2 个节点（生成器允许；注册表 minVars=3 是 UI 限制）→ 通过', () => {
    const data = diverseFrame(['x', 'y'], 35)
    expect(
      run('path_analysis', data, {
        depVars: ['x', 'y'],
        textValues: { pathSpec: 'x > y' }
      })
    ).toEqual([])
  })

  it('n=29 → sampleTooSmall min=30', () => {
    const data = diverseFrame(nodes, 29)
    const issues = run('path_analysis', data, {
      depVars: nodes,
      textValues: { pathSpec: 'x > m, m > y' }
    })
    expectSampleTooSmall(issues, 29, 30)
  })

  it('pathSpec 缺失 / 只有空白 → pathSpecRequired', () => {
    const data = diverseFrame(nodes, 35)
    for (const pathSpec of [undefined, '', '   ']) {
      const issues = run('path_analysis', data, {
        depVars: nodes,
        textValues: pathSpec === undefined ? {} : { pathSpec }
      })
      expect(issues).toEqual([
        expect.objectContaining({ key: 'precondition.pathSpecRequired' })
      ])
    }
  })

  it('节点重复 → duplicateRoleVariable', () => {
    const data = diverseFrame(nodes, 35)
    const issues = run('path_analysis', data, {
      depVars: ['x', 'x', 'y'],
      textValues: { pathSpec: 'x > y' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'x' }
      })
    ])
  })

  it('常量节点 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(nodes, 35), 'y', 5)
    const issues = run('path_analysis', data, {
      depVars: nodes,
      textValues: { pathSpec: 'x > m, m > y' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'y' }
      })
    ])
  })

  it('字符串节点 → numericRequired；不存在的节点 → variableNotFound', () => {
    const data = diverseFrame(nodes, 35)
    const missing = run('path_analysis', data, {
      depVars: ['x', 'm', 'ghost'],
      textValues: { pathSpec: 'x > m' }
    })
    expect(missing).toEqual([
      expect.objectContaining({
        key: 'precondition.variableNotFound',
        params: { var: 'ghost' }
      })
    ])
    const dataWithText = table(
      num(
        'x',
        diverseFrame(['x'], 35).rows.map((r) => r.x)
      ),
      str(
        'm',
        Array.from({ length: 35 }, (_, i) => (i % 2 ? 'a' : 'b'))
      ),
      num(
        'y',
        diverseFrame(['y'], 35).rows.map((r) => r.y)
      )
    )
    const badType = run('path_analysis', dataWithText, {
      depVars: nodes,
      textValues: { pathSpec: 'x > m' }
    })
    expect(badType).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'm' }
      })
    ])
  })

  it('listwise 缺失导致 n=29 → sampleTooSmall', () => {
    const base = diverseFrame(nodes, 35)
    const data = blankRows(base, 'y', [0, 1, 2, 3, 4, 5])
    const issues = run('path_analysis', data, {
      depVars: nodes,
      textValues: { pathSpec: 'x > m, m > y' }
    })
    expectSampleTooSmall(issues, 29, 30)
  })
})

describe('结构方程模型（sem）', () => {
  const items = ['x1', 'x2', 'x3', 'x4']
  const spec = 'F1: x1, x2; F2: x3, x4'
  const structure = 'F1 > F2'
  const semInput = (data: Data, extra: Extra = {}) =>
    run('sem', data, {
      depVars: items,
      textValues: { itemsByFactor: spec, structure },
      ...extra
    })

  it('典型数据（n=120，2 因子 × 2 指标）→ 通过', () => {
    expect(semInput(diverseFrame(items, 120))).toEqual([])
  })

  it('中文全角标点（；：，）与英文标点同口径 → 通过', () => {
    const data = diverseFrame(items, 120)
    expect(
      run('sem', data, {
        depVars: items,
        textValues: { itemsByFactor: 'F1：x1，x2；F2：x3，x4', structure }
      })
    ).toEqual([])
  })

  it('n=99 → sampleTooSmall min=100；n=100 正好下限 → 通过', () => {
    expectSampleTooSmall(semInput(diverseFrame(items, 99)), 99, 100)
    expect(semInput(diverseFrame(items, 100))).toEqual([])
  })

  it('itemsByFactor 为空 → semFactorSpecRequired', () => {
    const data = diverseFrame(items, 120)
    for (const itemsByFactor of ['', '   ']) {
      const issues = run('sem', data, {
        depVars: items,
        textValues: { itemsByFactor, structure }
      })
      expect(issues).toEqual([
        expect.objectContaining({ key: 'precondition.semFactorSpecRequired' })
      ])
    }
  })

  it('itemsByFactor 解析不出任何「因子: 指标」→ semFactorSpecRequired', () => {
    const data = diverseFrame(items, 120)
    const issues = run('sem', data, {
      depVars: items,
      textValues: { itemsByFactor: 'F1', structure }
    })
    expect(issues).toEqual([
      expect.objectContaining({ key: 'precondition.semFactorSpecRequired' })
    ])
  })

  it('同一指标出现在两个因子里 → duplicateRoleVariable', () => {
    const data = diverseFrame(['x1', 'x2', 'x3'], 120)
    const issues = run('sem', data, {
      depVars: ['x1', 'x2', 'x3'],
      textValues: { itemsByFactor: 'F1: x1, x2; F2: x2, x3', structure }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.duplicateRoleVariable',
        params: { var: 'x2' }
      })
    ])
  })

  it('指标不在列中 → variableNotFound；指标为字符串列 → numericRequired', () => {
    const data = diverseFrame(['x1', 'x3', 'x4'], 120)
    const missing = run('sem', data, {
      depVars: ['x1', 'x3', 'x4'],
      textValues: { itemsByFactor: 'F1: x1, ghost; F2: x3, x4', structure }
    })
    expect(missing).toEqual([
      expect.objectContaining({
        key: 'precondition.variableNotFound',
        params: { var: 'ghost' }
      })
    ])

    const mixed = table(
      num(
        'x1',
        diverseFrame(['x1'], 120).rows.map((r) => r.x1)
      ),
      str(
        'x2',
        Array.from({ length: 120 }, (_, i) => (i % 2 ? 'a' : 'b'))
      ),
      num(
        'x3',
        diverseFrame(['x3'], 120).rows.map((r) => r.x3)
      ),
      num(
        'x4',
        diverseFrame(['x4'], 120).rows.map((r) => r.x4)
      )
    )
    const badType = run('sem', mixed, {
      depVars: items,
      textValues: { itemsByFactor: spec, structure }
    })
    expect(badType).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'x2' }
      })
    ])
  })

  it('常量指标 → constantVariable', () => {
    const data = overrideColumn(diverseFrame(items, 120), 'x4', 5)
    expect(semInput(data)).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'x4' }
      })
    ])
  })

  it('listwise 缺失导致 n=99 → sampleTooSmall min=100', () => {
    const data = blankRows(diverseFrame(items, 105), 'x3', [0, 1, 2, 3, 4, 5])
    expectSampleTooSmall(semInput(data), 99, 100)
  })
})

describe('层次回归（hierarchical_regression）', () => {
  const frame = (n = 20) => diverseFrame(['dv', 'x1', 'x2', 'x3'], n)
  const blockSpec = 'x1,x2 | x3'

  it('典型数据（20 行，两个区块）→ 通过', () => {
    expect(
      run('hierarchical_regression', frame(), {
        depVars: ['dv', 'x1', 'x2', 'x3'],
        textValues: { blockSpec }
      })
    ).toEqual([])
  })

  it('块内支持全角逗号（与生成器 parseBlocks 同口径）→ 通过', () => {
    expect(
      run('hierarchical_regression', frame(), {
        depVars: ['dv', 'x1', 'x2', 'x3'],
        textValues: { blockSpec: 'x1，x2 | x3' }
      })
    ).toEqual([])
  })

  it('只有 1 个区块 → hierarchicalBlocksRequired {blocks:1}', () => {
    const issues = run('hierarchical_regression', frame(), {
      depVars: ['dv', 'x1', 'x2', 'x3'],
      textValues: { blockSpec: 'x1,x2' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.hierarchicalBlocksRequired',
        params: { blocks: 1 }
      })
    ])
  })

  it('blockSpec 为空 / 只有空块 → hierarchicalBlocksRequired {blocks:0}', () => {
    for (const spec of ['', '   ', ' | ']) {
      const issues = run('hierarchical_regression', frame(), {
        depVars: ['dv', 'x1', 'x2', 'x3'],
        textValues: { blockSpec: spec }
      })
      expect(issues, JSON.stringify(spec)).toEqual([
        expect.objectContaining({
          key: 'precondition.hierarchicalBlocksRequired',
          params: { blocks: 0 }
        })
      ])
    }
  })

  it('末尾空块被忽略：x1,x2 | 仍只算 1 个区块 → 拦', () => {
    const issues = run('hierarchical_regression', frame(), {
      depVars: ['dv', 'x1', 'x2', 'x3'],
      textValues: { blockSpec: 'x1,x2 | ' }
    })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.hierarchicalBlocksRequired',
        params: { blocks: 1 }
      })
    ])
  })

  it('区块变量不在列中 → variableNotFound；区块变量为字符串 → numericRequired', () => {
    const missing = run('hierarchical_regression', frame(), {
      depVars: ['dv', 'x1', 'x2', 'x3'],
      textValues: { blockSpec: 'x1,ghost | x3' }
    })
    expect(missing).toEqual([
      expect.objectContaining({
        key: 'precondition.variableNotFound',
        params: { var: 'ghost' }
      })
    ])

    const data = table(
      num(
        'dv',
        diverseFrame(['dv'], 20).rows.map((r) => r.dv)
      ),
      str(
        'grp',
        Array.from({ length: 20 }, (_, i) => (i % 2 ? 'a' : 'b'))
      ),
      num(
        'x3',
        diverseFrame(['x3'], 20).rows.map((r) => r.x3)
      )
    )
    const badType = run('hierarchical_regression', data, {
      depVars: ['dv'],
      textValues: { blockSpec: 'grp | x3' }
    })
    expect(badType).toEqual([
      expect.objectContaining({
        key: 'precondition.numericRequired',
        params: { var: 'grp' }
      })
    ])
  })

  it('变量在区块间重复 / DV 出现在区块里 → duplicateRoleVariable', () => {
    for (const spec of ['x1 | x1', 'dv | x1']) {
      const issues = run('hierarchical_regression', frame(), {
        depVars: ['dv', 'x1', 'x2', 'x3'],
        textValues: { blockSpec: spec }
      })
      expect(issues, spec).toEqual([
        expect.objectContaining({
          key: 'precondition.duplicateRoleVariable',
          params: { var: spec.includes('dv') ? 'dv' : 'x1' }
        })
      ])
    }
  })

  it('n=9 → sampleTooSmall min=10', () => {
    const data = diverseFrame(['dv', 'x1', 'x2'], 9)
    const issues = run('hierarchical_regression', data, {
      depVars: ['dv', 'x1', 'x2'],
      textValues: { blockSpec: 'x1 | x2' }
    })
    expectSampleTooSmall(issues, 9, 10)
  })

  it('n=10 但共 9 个自变量 → n < k+2=11 → sampleTooSmall min=11', () => {
    const ivs = names('x', 9)
    const data = diverseFrame(['dv', ...ivs], 10)
    const issues = run('hierarchical_regression', data, {
      depVars: ['dv', ...ivs],
      textValues: { blockSpec: 'x1,x2,x3 | x4,x5,x6,x7,x8,x9' }
    })
    expectSampleTooSmall(issues, 10, 11)
  })

  it('n=10 且 k=2 → 刚好达到下限，放行', () => {
    const data = diverseFrame(['dv', 'x1', 'x2'], 10)
    expect(
      run('hierarchical_regression', data, {
        depVars: ['dv', 'x1', 'x2'],
        textValues: { blockSpec: 'x1 | x2' }
      })
    ).toEqual([])
  })

  it('区块变量为常量 → constantVariable；因变量为常量 → constantVariable', () => {
    for (const [column, expected] of [
      ['x2', 'x2'],
      ['dv', 'dv']
    ] as const) {
      const data = overrideColumn(frame(), column, 5)
      const issues = run('hierarchical_regression', data, {
        depVars: ['dv', 'x1', 'x2', 'x3'],
        textValues: { blockSpec }
      })
      expect(issues, column).toEqual([
        expect.objectContaining({
          key: 'precondition.constantVariable',
          params: { var: expected }
        })
      ])
    }
  })

  it('listwise 缺失导致 n=9 → sampleTooSmall；未选因变量 → tooFewVariables', () => {
    const base = frame(15)
    const data = blankRows(base, 'x1', [0, 1, 2, 3, 4, 5])
    const issues = run('hierarchical_regression', data, {
      depVars: ['dv', 'x1', 'x2', 'x3'],
      textValues: { blockSpec }
    })
    expectSampleTooSmall(issues, 9, 10)
    const noDv = run('hierarchical_regression', frame(), {
      depVars: [],
      textValues: { blockSpec }
    })
    expect(noDv).toEqual([
      expect.objectContaining({
        key: 'precondition.tooFewVariables',
        params: { min: 1 }
      })
    ])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 七、描述性统计 / 频数 / 正态性
 * ══════════════════════════════════════════════════════════════════════ */

describe('描述性统计（descriptive）', () => {
  it('典型数据 → 通过；常量列合法（SD=0 也是要描述的结果）→ 不拦', () => {
    const data = table(num('age', [20, 21, 22, 23]), num('constant', [5, 5, 5, 5]))
    expect(run('descriptive', data, { depVars: ['age', 'constant'] })).toEqual([])
  })

  it('n=2 → 通过；n=1 → sampleTooSmall min=2', () => {
    expect(run('descriptive', table(num('x', [1, 2])), { depVars: ['x'] })).toEqual([])
    expectSampleTooSmall(
      run('descriptive', table(num('x', [1])), { depVars: ['x'] }),
      1,
      2
    )
  })
})

describe('频数统计（frequency）', () => {
  it('典型字符串变量 → 通过；单一类别（常量）合法 → 不拦', () => {
    const data = table(
      str('gender', ['男', '女', '男', '女', '男']),
      str('same', ['A', 'A', 'A', 'A', 'A'])
    )
    expect(run('frequency', data, { depVars: ['gender', 'same'] })).toEqual([])
  })

  it('n=1 → sampleTooSmall min=2', () => {
    expectSampleTooSmall(
      run('frequency', table(str('gender', ['男'])), { depVars: ['gender'] }),
      1,
      2
    )
  })
})

describe('正态性检验（normality）', () => {
  it('典型数据 → 通过；n=3 正好下限 → 通过', () => {
    expect(run('normality', diverseFrame(['x'], 10), { depVars: ['x'] })).toEqual([])
    expect(run('normality', table(num('x', [1, 2, 3])), { depVars: ['x'] })).toEqual([])
  })

  it('有效 n=2 → sampleTooSmall min=3（缺失不计入）', () => {
    const data = table(num('x', [1, 'NA', '', '-999']))
    expectSampleTooSmall(run('normality', data, { depVars: ['x'] }), 1, 3)
    const two = table(num('x', [1, 2, 'NA']))
    expectSampleTooSmall(run('normality', two, { depVars: ['x'] }), 2, 3)
  })

  it('n=5000 允许；n=5001 → normalityTooLarge + 建议', () => {
    const ok = table(
      num(
        'x',
        Array.from({ length: 5000 }, (_, i) => i % 101)
      )
    )
    expect(run('normality', ok, { depVars: ['x'] })).toEqual([])
    const tooBig = table(
      num(
        'x',
        Array.from({ length: 5001 }, (_, i) => i % 101)
      )
    )
    const issues = run('normality', tooBig, { depVars: ['x'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.normalityTooLarge',
        params: { n: 5001, max: 5000 },
        suggestionKey: 'precondition.normalityTooLarge.suggestion'
      })
    ])
  })

  it('常量数据 → constantVariable（Shapiro-Wilk 不能用于常量）', () => {
    const data = table(num('x', [5, 5, 5, 5, 5]))
    const issues = run('normality', data, { depVars: ['x'] })
    expect(issues).toEqual([
      expect.objectContaining({
        key: 'precondition.constantVariable',
        params: { var: 'x' }
      })
    ])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 八、24 个方法「典型正常数据」全量放行（防止规则误拦合法分析）
 * ══════════════════════════════════════════════════════════════════════ */

describe('24 个注册方法：典型正常数据全部返回 []（不误拦）', () => {
  function buildTypical(methodId: string): PreconditionInput {
    switch (methodId) {
      case 'descriptive':
        return makeInput(methodId, diverseFrame(['x', 'y'], 8), { depVars: ['x', 'y'] })
      case 'ttest_independent':
        return makeInput(methodId, twoGroupFrame(5, 5), {
          depVars: ['score'],
          groupVar: 'group'
        })
      case 'ttest_paired':
        return makeInput(
          methodId,
          table(num('pre', [1, 2, 3, 4, 5, 6]), num('post', [2, 4, 5, 8, 10, 12])),
          { depVars: ['pre', 'post'] }
        )
      case 'ttest_one':
        return makeInput(methodId, table(num('score', [1, 2, 3, 4, 5])), {
          depVars: ['score']
        })
      case 'anova':
        return makeInput(
          methodId,
          table(
            str('group', ['A', 'A', 'A', 'B', 'B', 'B', 'C', 'C', 'C']),
            num('score', [1, 2, 3, 4, 5, 6, 7, 8, 9])
          ),
          { depVars: ['score'], groupVar: 'group' }
        )
      case 'chisquare':
        return makeInput(
          methodId,
          contingencyFrame(
            ['A', 'B'],
            ['Y', 'N'],
            [
              [25, 25],
              [25, 25]
            ]
          ),
          { depVars: ['group', 'outcome'] }
        )
      case 'correlation':
        return makeInput(methodId, diverseFrame(['x', 'y'], 10), { depVars: ['x', 'y'] })
      case 'regression':
        return makeInput(methodId, diverseFrame(['y', 'x1', 'x2'], 12), {
          depVars: ['y', 'x1', 'x2']
        })
      case 'reliability':
        return makeInput(methodId, diverseFrame(['q1', 'q2', 'q3'], 10), {
          depVars: ['q1', 'q2', 'q3']
        })
      case 'normality':
        return makeInput(methodId, diverseFrame(['x'], 10), { depVars: ['x'] })
      case 'nonparametric':
        return makeInput(methodId, twoGroupFrame(5, 5), {
          depVars: ['score'],
          groupVar: 'group'
        })
      case 'frequency':
        return makeInput(
          methodId,
          table(
            str('gender', ['男', '女', '男', '女', '男', '女']),
            str('city', ['A', 'B', 'A', 'B', 'A', 'B'])
          ),
          { depVars: ['gender', 'city'] }
        )
      case 'summary_by':
        return makeInput(methodId, twoGroupFrame(3, 3), {
          depVars: ['score'],
          groupVar: 'group'
        })
      case 'efa':
        return makeInput(methodId, diverseFrame(names('q', 5), 36), {
          depVars: names('q', 5)
        })
      case 'cfa':
        return makeInput(methodId, diverseFrame(names('q', 4), 110), {
          depVars: names('q', 4)
        })
      case 'cvi':
        return makeInput(
          methodId,
          table(
            num('item1', [4, 3, 4, 3]),
            num('item2', [3, 4, 3, 4]),
            num('item3', [4, 4, 3, 3])
          ),
          { depVars: ['item1', 'item2', 'item3'] }
        )
      case 'harman':
        return makeInput(methodId, diverseFrame(names('q', 4), 36), {
          depVars: names('q', 4)
        })
      case 'mediation':
        return makeInput(methodId, diverseFrame(['x', 'm', 'y'], 60), {
          roleVars: { x: 'x', m: 'm', y: 'y' }
        })
      case 'moderation':
        return makeInput(methodId, diverseFrame(['x', 'w', 'y'], 35), {
          roleVars: { x: 'x', w: 'w', y: 'y' }
        })
      case 'moderated_mediation':
        return makeInput(methodId, diverseFrame(['x', 'm', 'y', 'w'], 55), {
          roleVars: { x: 'x', m: 'm', y: 'y', w: 'w' }
        })
      case 'path_analysis':
        return makeInput(methodId, diverseFrame(['x', 'm', 'y'], 35), {
          depVars: ['x', 'm', 'y'],
          textValues: { pathSpec: 'x > m, m > y, x > y' }
        })
      case 'sem':
        return makeInput(methodId, diverseFrame(['x1', 'x2', 'x3', 'x4'], 110), {
          depVars: ['x1', 'x2', 'x3', 'x4'],
          textValues: {
            itemsByFactor: 'F1: x1, x2; F2: x3, x4',
            structure: 'F1 > F2'
          }
        })
      case 'hierarchical_regression':
        return makeInput(methodId, diverseFrame(['dv', 'x1', 'x2', 'x3'], 20), {
          depVars: ['dv', 'x1', 'x2', 'x3'],
          textValues: { blockSpec: 'x1,x2 | x3' }
        })
      case 'logistic_regression': {
        const data = table(
          num('y', [
            ...Array.from({ length: 30 }, () => 0),
            ...Array.from({ length: 30 }, () => 1)
          ]),
          ...names('x', 2).map((name, j) =>
            num(
              name,
              Array.from(
                { length: 60 },
                (_, i) => ((i * (j + 1) + j * 3) % 19) + i * 0.017
              )
            )
          )
        )
        return makeInput(methodId, data, { depVars: ['y', 'x1', 'x2'] })
      }
      default:
        throw new Error(`测试缺少方法 ${methodId} 的典型数据`)
    }
  }

  it('测试表覆盖注册表的全部 24 个 methodId', () => {
    const registryIds = METHODS.map((method) => method.id).sort()
    const builtIds = METHODS.map((method) => method.id)
    // 每个注册方法都能构造典型输入（未知 id 会在 buildTypical 里抛出）
    for (const id of builtIds) expect(() => buildTypical(id)).not.toThrow()
    expect(registryIds).toHaveLength(24)
  })

  it.each(METHODS.map((method) => [method.id]))('%s：典型数据返回 []', (methodId) => {
    const input = buildTypical(methodId)
    expect(checkPreconditions(input)).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════════
 * 九、软 / 硬分级（v0.3.8 / T111）：overridable 与 canOverrideIssues()
 *
 * 口径：
 * - 仅 expectedFrequencyLow（所有该规则 issue，含 2×2 与更大列联表）与
 *   logisticSmallClass（所有该规则 issue）带 overridable: true —— 这两处生成器会
 *   继续执行、只发统计警告；
 * - 其余规则不设 overridable（等价 false）＝ 硬阻断；
 * - checkPreconditions 的返回语义不变：有 issue 仍返回非空数组（可覆盖 ≠ 自动放行）。
 * ══════════════════════════════════════════════════════════════════════ */

describe('T111 软 / 硬分级：可覆盖规则、硬阻断与 canOverrideIssues()', () => {
  /** 2×2 低期望频数（n=16，期望各 4）：生成器会照算卡方并随附 FISHER 行 */
  function lowExpected2x2(): PreconditionIssue[] {
    return run(
      'chisquare',
      contingencyFrame(
        ['A', 'B'],
        ['Y', 'N'],
        [
          [7, 1],
          [1, 7]
        ]
      ),
      { depVars: ['group', 'outcome'] }
    )
  }

  /** Logistic 最小类别 <5（30 行中 26/4）：生成器只 LOGIT_WARN 后继续 */
  function smallLogisticClass(): PreconditionIssue[] {
    const y = [
      ...Array.from({ length: 26 }, () => 0),
      ...Array.from({ length: 4 }, () => 1)
    ]
    const x = Array.from({ length: 30 }, (_, i) => ((i * 7) % 23) + i * 0.031)
    return run('logistic_regression', table(num('y', y), num('x', x)), {
      depVars: ['y', 'x']
    })
  }

  const hardCases: { name: string; key: string; issues: () => PreconditionIssue[] }[] = [
    {
      name: '无数据 noData',
      key: 'precondition.noData',
      issues: () =>
        checkPreconditions({
          methodId: 'descriptive',
          columns: [{ name: 'x', type: 'numeric' }],
          rows: [],
          depVars: ['x']
        })
    },
    {
      name: '样本量不足 sampleTooSmall',
      key: 'precondition.sampleTooSmall',
      issues: () => run('descriptive', table(num('x', [1])), { depVars: ['x'] })
    },
    {
      name: '类型不符 numericRequired',
      key: 'precondition.numericRequired',
      issues: () =>
        run('descriptive', table(str('label', ['a', 'b', 'c', 'd'])), {
          depVars: ['label']
        })
    },
    {
      name: '分组水平不足 groupLevelsTooFew',
      key: 'precondition.groupLevelsTooFew',
      issues: () =>
        run(
          'anova',
          table(str('group', ['A', 'A', 'A', 'A']), num('score', [1, 2, 3, 4])),
          { depVars: ['score'], groupVar: 'group' }
        )
    },
    {
      name: '常量列 constantVariable',
      key: 'precondition.constantVariable',
      issues: () =>
        run('ttest_one', table(num('score', [5, 5, 5, 5])), { depVars: ['score'] })
    },
    {
      name: '重复角色 duplicateRoleVariable',
      key: 'precondition.duplicateRoleVariable',
      issues: () =>
        run('correlation', table(num('x', [1, 2, 3, 4]), num('y', [2, 1, 4, 3])), {
          depVars: ['x', 'x']
        })
    },
    {
      name: '卡方类别不足 chisquareLevelsTooFew',
      key: 'precondition.chisquareLevelsTooFew',
      issues: () =>
        run(
          'chisquare',
          table(str('group', ['A', 'A', 'B', 'B']), str('outcome', ['Y', 'Y', 'Y', 'Y'])),
          { depVars: ['group', 'outcome'] }
        )
    },
    {
      name: 'Logistic 结局水平非法 logisticOutcomeLevels',
      key: 'precondition.logisticOutcomeLevels',
      issues: () =>
        run(
          'logistic_regression',
          table(
            num(
              'y',
              Array.from({ length: 20 }, () => 1)
            ),
            num(
              'x',
              Array.from({ length: 20 }, (_, i) => i + 0.1)
            )
          ),
          { depVars: ['y', 'x'] }
        )
    }
  ]

  it('2×2 expectedFrequencyLow：返回非空（不自动放行），唯一 issue 可覆盖', () => {
    const issues = lowExpected2x2()
    expect(issues).toHaveLength(1)
    expect(issues[0].key).toBe('precondition.expectedFrequencyLow')
    expect(issues[0].overridable).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
  })

  it('logisticSmallClass：返回非空（不自动放行），可覆盖', () => {
    const issues = smallLogisticClass()
    expect(issues).toHaveLength(1)
    expect(issues[0].key).toBe('precondition.logisticSmallClass')
    expect(issues[0].overridable).toBe(true)
    expect(canOverrideIssues(issues)).toBe(true)
  })

  it.each(hardCases)(
    '硬阻断：$name → overridable 不设为 true，canOverrideIssues 为 false',
    (c) => {
      const issues = c.issues()
      expect(keys(issues)).toContain(c.key)
      expect(issues[0].overridable).toBeUndefined()
      expect(issues.every((issue) => issue.overridable !== true)).toBe(true)
      expect(canOverrideIssues(issues)).toBe(false)
    }
  )

  it('混合 hard + soft（Logistic 常量自变量 + 最小类别 <5）：两类 issue 同时返回，仍不可覆盖', () => {
    const y = [
      ...Array.from({ length: 26 }, () => 0),
      ...Array.from({ length: 4 }, () => 1)
    ]
    // x1 恒定 → constantVariable（硬阻断）；x2 有变异 → 仅剩最小类别 <5（软提示）
    const x1 = Array.from({ length: 30 }, () => 3)
    const x2 = Array.from({ length: 30 }, (_, i) => ((i * 11) % 17) + i * 0.07)
    const data = table(num('y', y), num('x1', x1), num('x2', x2))
    const issues = run('logistic_regression', data, { depVars: ['y', 'x1', 'x2'] })

    expect(keys(issues)).toEqual([
      'precondition.constantVariable',
      'precondition.logisticSmallClass'
    ])
    expect(issues[0].overridable).toBeUndefined()
    expect(issues[1].overridable).toBe(true)
    // 只要有一条硬阻断 → 不得给出「仍要运行」出口
    expect(canOverrideIssues(issues)).toBe(false)
  })

  it('canOverrideIssues：空数组 / 全软 / 全硬 / 混合 / 显式 false 的语义', () => {
    expect(canOverrideIssues([])).toBe(false)
    expect(
      canOverrideIssues([{ key: 'precondition.expectedFrequencyLow', overridable: true }])
    ).toBe(true)
    expect(
      canOverrideIssues([
        { key: 'precondition.expectedFrequencyLow', overridable: true },
        { key: 'precondition.logisticSmallClass', overridable: true }
      ])
    ).toBe(true)
    // 硬阻断省略 overridable
    expect(
      canOverrideIssues([
        { key: 'precondition.expectedFrequencyLow', overridable: true },
        { key: 'precondition.sampleTooSmall' }
      ])
    ).toBe(false)
    // 显式 false 同样视为硬阻断
    expect(
      canOverrideIssues([
        { key: 'precondition.expectedFrequencyLow', overridable: true },
        { key: 'precondition.logisticSmallClass', overridable: false }
      ])
    ).toBe(false)
  })
})
