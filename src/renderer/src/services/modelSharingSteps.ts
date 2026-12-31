/**
 * v0.3.8 / T100 补充：步骤摘要的外发最小化。
 *
 * `dataContext.ts` 与 `interpretService.ts` 已按外发策略过滤；但 Chat 的「已执行步骤摘要」
 * （`buildStepsContext`）由 `analysisSteps.ts` 生成，会带 params（变量名 / 角色 / 分组变量）、
 * keyValues 键名、表题 / 表头 / 表注、诊断文本。如果某步骤把敏感列（姓名 / 学号 / 患者编号…）
 * 当变量或分组变量，这些名称会进入摘要。本模块做**保守**处理：
 *   - 只要步骤的 params、keyValues 键、表格（题 / 表头 / 表注）、诊断 label/value 中
 *     出现敏感列名（自动识别规则 + 用户自定义精确列名），整个步骤**不进入** AI 步骤摘要；
 *   - 其余步骤原样保留（不修改本地 step 数据）。
 *
 * 说明：这是基于 `isSensitiveColumnName` 的启发式最小化，不是匿名化保证；`sendRawOutput`
 * 等显式选择与 `diagnostics` 的 I-9 兜底在 `interpretService` 中有独立说明。
 */
import type { AnalysisStep } from './analysisSteps'
import { isSensitiveColumnName, type ModelSharingPolicy } from './modelSharing'

export interface SanitizedStepsForModel {
  steps: AnalysisStep[]
  /** 因涉及敏感列而未进入摘要的步骤数（只报数量，不报名称） */
  omittedForSensitivity: number
}

function stepStrings(step: AnalysisStep): string[] {
  const out: string[] = []
  const p = step.params
  if (p) {
    if (p.variables) out.push(...p.variables)
    if (p.groupVar) out.push(p.groupVar)
    if (p.roles) out.push(...Object.keys(p.roles), ...Object.values(p.roles))
    if (p.options) out.push(...Object.keys(p.options), ...Object.values(p.options))
    if (p.texts) out.push(...Object.keys(p.texts), ...Object.values(p.texts))
  }
  out.push(...Object.keys(step.keyValues))
  for (const table of step.tables) {
    if (table.title) out.push(table.title)
    out.push(...table.headers)
    if (table.note) out.push(table.note)
  }
  for (const d of step.diagnostics) {
    if (d.label) out.push(d.label)
    if (d.value) out.push(d.value)
  }
  return out
}

/** 该步骤是否涉及敏感列（任一字符串命中自动 / 自定义敏感列规则） */
export function isStepSensitiveForModel(step: AnalysisStep, policy: ModelSharingPolicy): boolean {
  return stepStrings(step).some((s) => s.trim().length > 0 && isSensitiveColumnName(s, policy))
}

/**
 * 过滤出可安全进入 AI 步骤摘要的步骤（保守：涉及敏感列的整个步骤省略）。
 * 纯函数、不改输入；用于 ChatPage 的 `buildStepsContext(...)` 之前。
 */
export function sanitizeStepsForModel(steps: AnalysisStep[], policy: ModelSharingPolicy): SanitizedStepsForModel {
  const kept: AnalysisStep[] = []
  let omitted = 0
  for (const step of steps) {
    if (isStepSensitiveForModel(step, policy)) omitted += 1
    else kept.push(step)
  }
  return { steps: kept, omittedForSensitivity: omitted }
}
