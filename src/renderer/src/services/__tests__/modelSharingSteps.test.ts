/**
 * v0.3.8 / T100 补充：步骤摘要外发最小化（modelSharingSteps.ts）。
 */
import { describe, it, expect } from 'vitest'
import { createAnalysisStep } from '../analysisSteps'
import { DEFAULT_MODEL_SHARING_POLICY, type ModelSharingPolicy } from '../modelSharing'
import { isStepSensitiveForModel, sanitizeStepsForModel } from '../modelSharingSteps'

const policy = (over: Partial<ModelSharingPolicy> = {}): ModelSharingPolicy => ({
  ...DEFAULT_MODEL_SHARING_POLICY,
  ...over
})

const table = (headers: string[]) => ({
  title: '表1 结果',
  headers,
  rows: [headers.map(() => '1')]
})

const mk = (over: Partial<Parameters<typeof createAnalysisStep>[0]>) =>
  createAnalysisStep({ source: 'wizard', method: 'descriptive', ...over })

describe('sanitizeStepsForModel（T100 步骤摘要最小化）', () => {
  it('普通步骤（q1/q2/group）不被误伤，原样保留', () => {
    const steps = [
      mk({
        params: { variables: ['q1', 'q2'], groupVar: 'group' },
        tables: [table(['变量', 'M'])],
        keyValues: { 均值: 3.4, 样本量: 30 },
        diagnostics: [{ kind: 'assumption', label: '正态性', value: 'p = .12' }]
      })
    ]
    const out = sanitizeStepsForModel(steps, policy())
    expect(out.steps).toHaveLength(1)
    expect(out.omittedForSensitivity).toBe(0)
    expect(isStepSensitiveForModel(steps[0], policy())).toBe(false)
  })

  it('变量名是敏感列（姓名 / 学号）→ 整个步骤不进入摘要', () => {
    const a = mk({ params: { variables: ['姓名', '得分'] }, tables: [table(['姓名', 'M'])] })
    const b = mk({ params: { variables: ['q1'], groupVar: '学号' } })
    const out = sanitizeStepsForModel([a, b], policy())
    expect(out.steps).toHaveLength(0)
    expect(out.omittedForSensitivity).toBe(2)
  })

  it('表头/表注/keyValues 键/诊断值中出现敏感列名 → 省略该步骤', () => {
    const byHeader = mk({ tables: [table(['变量', '手机号'])] })
    const byKey = mk({ keyValues: { 身份证: 'x', 均值: 3 } })
    const byDiag = mk({ diagnostics: [{ kind: 'note', label: '注', value: '按患者编号分组' }] })
    const byNote = mk({ tables: [{ title: 't', headers: ['q1'], rows: [[1]], note: '含邮箱信息' }] })
    const out = sanitizeStepsForModel([byHeader, byKey, byDiag, byNote], policy())
    expect(out.steps).toHaveLength(0)
    expect(out.omittedForSensitivity).toBe(4)
  })

  it('用户自定义敏感列（精确名）也生效；非敏感步骤保留', () => {
    const sensitive = mk({ params: { variables: ['custom_col'] } })
    const normal = mk({ params: { variables: ['q1'] } })
    const out = sanitizeStepsForModel([sensitive, normal], policy({ sensitiveColumns: ['custom_col'] }))
    expect(out.steps.map((s) => s.id)).toEqual([normal.id])
    expect(out.omittedForSensitivity).toBe(1)
  })

  it('只报数量不报名称；不修改输入数组', () => {
    const steps = [mk({ params: { variables: ['姓名'] } }), mk({ params: { variables: ['q1'] } })]
    const snapshot = JSON.stringify(steps)
    const out = sanitizeStepsForModel(steps, policy())
    expect(out.omittedForSensitivity).toBe(1)
    expect(JSON.stringify(steps)).toBe(snapshot)
  })
})
