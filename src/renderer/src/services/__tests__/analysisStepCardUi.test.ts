import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

/**
 * AnalysisStepCard 的取消态渲染契约（v0.3.8 / T105）。
 *
 * 背景：main 的 `r:execute` 在用户点「停止 R」后返回
 * `{ success: false, cancelled: true, errors: ['已取消'] }`。旧卡片把任何
 * `!success && errors.length > 0` 都渲染成红色「错误」区块，于是取消的步骤同时出现
 * 橙色「已取消」徽标与红色「错误：已取消」——语义矛盾（ui-smoke 在真实 Electron 里发现）。
 *
 * 与 dataQualityUi.test.ts 一样，这里做的是**静态契约检查**（项目没有 React 测试库，
 * 不改测试环境）；真实渲染由 `scripts/shots/verify-r-guard-cancel.mjs` 的 CDP 断言覆盖。
 */
describe('AnalysisStepCard 取消态不渲染红色错误区（T105 UI 契约）', () => {
  const CARD = join(__dirname, '..', '..', 'components', 'AnalysisStepCard.tsx')
  const src = readFileSync(CARD, 'utf8')

  it('错误区条件包含 !step.cancelled（取消优先于 errors 占位）', () => {
    expect(src, '错误区未排除 cancelled 步骤').toMatch(
      /\{!step\.success\s*&&\s*!step\.cancelled\s*&&\s*step\.errors\.length\s*>\s*0\s*&&\s*\(/
    )
  })

  it('原始输出（hasRaw）不把取消占位 errors 当成原始输出', () => {
    expect(src, 'hasRaw 未排除 cancelled 的 errors').toMatch(
      /const hasRaw = Boolean\(step\.result \|\| \(!step\.cancelled && step\.errors\.length > 0\)\)/
    )
  })

  it('取消徽标仍用「已取消」文案（step.cancelled 优先于 success/failed）', () => {
    expect(src).toMatch(/step\.cancelled\s*\?\s*t\('r\.cancelled'\)/)
    expect(src).toMatch(/const execTone = step\.cancelled \? 'var\(--warning\)'/)
  })
})
