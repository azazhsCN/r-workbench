/**
 * v0.3.7 / T50：AnalysisStep —— 一次分析执行的完整产物。
 *
 * ── 为什么需要它 ──
 *
 * v0.3.6 之前，一次分析的产物被拆散在四处、且互不连通：
 *   - `AnalysisResult`（rService）：只有 success/output/errors/warnings；
 *     `tables` 与 `plots` 字段恒为 `[]`（实际数据在别处）。
 *   - `ParsedAnalysis`（resultParser）：type/tables/keyValues/diagnostics，但没有 rCode、参数、图。
 *   - `Message`（ChatPage）：rCode/rResult/parsedTables/interpretation，只活在对话消息里。
 *   - WizardPage 的局部 state：生成的 `code` 用完即弃，result 只有一份，重新执行即覆盖。
 *
 * 结果就是三根"断掉的连线"：AI 看不到上轮统计量（T52）、用户没有可展开的步骤卡片（T51）、
 * 没有"多分析 → 一份报告"的实体（T53）。
 *
 * AnalysisStep 把一次执行的**全部事实**收进一个对象，并用 AnalysisStepsContext 跨页面共享
 * （wizard 与 chat 各产生 step，同一份列表供 T51 卡片 / T52 上下文 / T53 报告消费）。
 *
 * ⚠️ 不要把它和 `resultSchema.ts` 里的 `ResultBase` 混为一谈：后者自 v0.3.0 起就没有被
 * 任何生产代码引用（见 TECH_DEBT D22）；本文件的类型是**实际被消费**的当前协议。
 */
import type { ParsedAnalysis } from './resultParser'
import { shortFingerprint } from './datasetFingerprint'

export type StepSource = 'wizard' | 'chat'

/** 一张已生成的图（PNG）。base64 不含 `data:image/png;base64,` 前缀。 */
export interface StepPlot {
  /** 图表类型 id（plotService 的 type，如 'boxplot' / 'scatter'） */
  type: string
  /** 本地化后的图表名称（如「箱线图」），用于卡片与报告图注 */
  label: string
  /** PNG 原始 base64 */
  base64: string
}

/** 向导式分析的选择（chat 路径没有结构化参数，只有 AI 生成的 rCode） */
export interface StepParams {
  /** 位置式变量（descriptive / correlation / ttest 等） */
  variables?: string[]
  /** 分组变量 */
  groupVar?: string
  /** 具名角色 → 变量名（mediation / moderation / sem 等） */
  roles?: Record<string, string>
  /** 选项（如 correlation 的 pearson/spearman、cfaFactors） */
  options?: Record<string, string>
  /** 文本参数（路径列表 / SEM 结构等） */
  texts?: Record<string, string>
}

/**
 * 一次分析执行前的统计前提校验结果快照（v0.3.8 / T101，“检查结果写入 step”）。
 *
 * - `methodKnown`：本次方案的方法是否被应用识别（false = 未声明可识别方法，**不是**通过）。
 * - `checked`：是否真正调用过 `checkPreconditions` 做过校验。
 * - `passed`：校验是否通过（`checked && issueKeys` 为空）。未知方法 / 未校验时必须为 false。
 * - `issueKeys`：未通过时 `PreconditionIssue.key` 列表（用于卡片 / 摘要展示）；通过时缺省。
 *
 * ⚠️ 只有 `checked === true && passed === true` 才表示「已通过前提校验」；
 *    `methodKnown === false` 或 `checked === false` 时一律是「未做校验」，文案不得写成已通过。
 */
export interface StepPrecheck {
  methodKnown: boolean
  checked: boolean
  passed: boolean
  issueKeys?: string[]
}

/** 一次分析执行的完整产物（T50） */
export interface AnalysisStep {
  id: string
  source: StepSource
  /**
   * 方法标识：
   *   - wizard：`METHODS[].id`（注册表 id）
   *   - chat：`parseROutput` 依横幅识别出的分析类型（如 ttest_independent；无法识别时为 'unknown'）
   */
  method: string
  /** wizard 的结构化选择；chat 路径没有（undefined） */
  params?: StepParams
  /** 生成/执行的 R 代码 */
  rCode: string
  /** 原始 R 输出（供展开查看 / 报告附录 / AI 回溯） */
  result: string
  success: boolean
  errors: string[]
  warnings: string[]
  tables: ParsedAnalysis['tables']
  diagnostics: ParsedAnalysis['diagnostics']
  /** 关键数值（用于 T52 上下文回灌与 T55 数字校验） */
  keyValues: ParsedAnalysis['keyValues']
  /** 已生成的图（wizard 的 PlotViewer 回调写入；chat 目前通常为空） */
  plots: StepPlot[]
  /** AI 结果解读（若有） */
  interpretation?: string
  timestamp: number

  /* ── v0.3.8 / T101：方案与数据身份 ──────────────────────────────────
   * 下面五个字段都是可选的：v0.3.7 之前产生的 step（以及未接线的旧调用点）没有它们，
   * 所有消费方必须按「缺省」处理，不能假设它们一定存在。 */

  /**
   * 本次分析所基于的数据集指纹（`computeDatasetFingerprint(dataset)`）。
   * 缺失 = 旧 v0.3.7 step 或生成时没有数据；过期判断见 `isStepStale`。
   * 注意：这是**分析时**的快照，不要在执行后回填当前指纹——否则过期判断永远不成立。
   */
  datasetFingerprint?: string
  /** 分析时的数据集名称快照（如 `demo.csv`；仅用于展示 / 报告，不参与过期判断）。 */
  datasetName?: string
  /**
   * 本次分析的方案编号（`createPlanId(method)`）。
   * Chat：由 AI 声明的 r-plan 方案生成；向导：由用户选中的方法生成。
   * 缺失 = 旧 v0.3.7 step / 未走方案声明。
   */
  planId?: string
  /**
   * 用户在 T111 软提示（`PreconditionIssue.overridable === true`）上显式确认风险后继续时，
   * 被覆盖的 issue i18n key 列表（如 `['precondition.expectedFrequencyLow']`）。
   * 未覆盖任何问题时应为 `undefined`（不是空数组），便于 UI 区分「覆盖过」与「正常通过」。
   */
  preconditionOverrides?: string[]
  /** R 运行被用户取消（T105）。取消不是失败：`success` 为 false 时应配合本字段区分展示。 */
  cancelled?: boolean
  /**
   * 执行前统计前提校验的结果快照（T101 / T54）。旧 v0.3.7 step 与未经校验的路径缺省；
   * 未知方法 / 未校验时必须显式记录 `{ methodKnown: false, checked: false, passed: false }`
   * 或 `{ methodKnown: true, checked: false, passed: false }`，不能靠缺省字段假装通过。
   */
  precheck?: StepPrecheck
}

/** createAnalysisStep 的入参：只有 source/method 必填，其余缺省为空 */
export type AnalysisStepInput = Pick<AnalysisStep, 'source' | 'method'> &
  Partial<Omit<AnalysisStep, 'id' | 'timestamp' | 'source' | 'method'>>

let stepSeq = 0

/**
 * 生成一个新的 AnalysisStep（纯数据构造；id 含进程内自增序号 + 时间戳，避免同一毫秒碰撞）。
 * 不读全局状态、不调 i18n —— 便于单测与在 chat / wizard 两处复用。
 */
export function createAnalysisStep(input: AnalysisStepInput): AnalysisStep {
  stepSeq += 1
  const timestamp = Date.now()
  return {
    id: `step-${timestamp.toString(36)}-${stepSeq.toString(36)}-${Math.floor(Math.random() * 0xffff).toString(36)}`,
    timestamp,
    source: input.source,
    method: input.method,
    params: input.params,
    rCode: input.rCode ?? '',
    result: input.result ?? '',
    success: input.success ?? true,
    errors: input.errors ?? [],
    warnings: input.warnings ?? [],
    tables: input.tables ?? [],
    diagnostics: input.diagnostics ?? [],
    keyValues: input.keyValues ?? {},
    plots: input.plots ?? [],
    interpretation: input.interpretation,
    // T101 字段原样透传：缺省保持 undefined（尤其不要给 preconditionOverrides 默认 []，
    // 否则无法区分「覆盖过但列表为空」与「从未覆盖」）。
    datasetFingerprint: input.datasetFingerprint,
    datasetName: input.datasetName,
    planId: input.planId,
    preconditionOverrides: input.preconditionOverrides,
    cancelled: input.cancelled,
    // 不提供默认对象：缺省 = 旧 step / 未记录校验结果，不能默认成「已通过」
    precheck: input.precheck
  }
}

/** 把参数对象压成一行可读文本（供摘要 / AI 上下文）。无内容时返回空串。 */
export function formatStepParams(params?: StepParams): string {
  if (!params) return ''
  const parts: string[] = []
  if (params.variables && params.variables.length > 0) parts.push(`变量=${params.variables.join(', ')}`)
  if (params.groupVar) parts.push(`分组变量=${params.groupVar}`)
  if (params.roles && Object.keys(params.roles).length > 0) {
    parts.push(
      '角色=' +
        Object.entries(params.roles)
          .map(([role, v]) => `${role}:${v}`)
          .join(', ')
    )
  }
  if (params.options && Object.keys(params.options).length > 0) {
    parts.push(
      '选项=' +
        Object.entries(params.options)
          .map(([k, v]) => `${k}:${v}`)
          .join(', ')
    )
  }
  if (params.texts && Object.keys(params.texts).length > 0) {
    parts.push(
      '文本参数=' +
        Object.entries(params.texts)
          .map(([k, v]) => `${k}:${v.replace(/\s+/g, ' ').slice(0, 80)}`)
          .join('; ')
    )
  }
  return parts.join('；')
}

/** 取一个字符串的简短单行版本（压掉换行、超长截断） */
function shortText(v: unknown, max = 60): string {
  const s = typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

/**
 * 生成单个 step 的「供 AI 阅读的摘要」（T52 增量分析用）。
 *
 * 只放**事实**（关键数值、表名、诊断、警告）；不把整张表塞进上下文，避免 token 爆掉。
 * 数值来自 `keyValues`（parseROutput 的关键数值）与 `diagnostics`。
 */
export function buildStepSummary(step: AnalysisStep, opts?: { maxKeyValues?: number; maxDiagnostics?: number }): string {
  const maxKV = opts?.maxKeyValues ?? 30
  const maxDiag = opts?.maxDiagnostics ?? 12
  const lines: string[] = []
  // T105：被用户取消的步骤不写成「执行失败」（success 同为 false，靠 cancelled 区分）。
  const statusText = step.cancelled ? '已取消' : step.success ? '执行成功' : '执行失败'
  lines.push(
    `方法: ${step.method}；来源: ${step.source === 'wizard' ? '向导式分析' : 'AI 对话'}；${statusText}`
  )
  // T101：有数据指纹时，在方法行之后追加一行短标识（取 fp- 之后前 8 位，见 shortFingerprint）。
  // 旧 step 没有 fingerprint 时不输出该行，既有摘要格式保持不变。
  if (step.datasetFingerprint) {
    lines.push(`数据指纹: ${shortFingerprint(step.datasetFingerprint)}`)
  }
  // T101：前提校验结果快照。四态映射（未记录 precheck 的旧 step 不输出该行）：
  //   methodKnown=false                  → 未做（未声明可识别方法）
  //   methodKnown=true, checked=false    → 未做（未执行校验）
  //   checked=true, passed=true          → 已通过
  //   checked=true, passed=false         → 未通过: <issueKeys>
  if (step.precheck) {
    const p = step.precheck
    if (!p.methodKnown) {
      lines.push('前提校验: 未做（未声明可识别方法）')
    } else if (!p.checked) {
      lines.push('前提校验: 未做（未执行校验）')
    } else if (p.passed) {
      lines.push('前提校验: 已通过')
    } else {
      const keys = (p.issueKeys ?? []).filter((k) => typeof k === 'string' && k.length > 0)
      lines.push(keys.length > 0 ? `前提校验: 未通过: ${keys.join(', ')}` : '前提校验: 未通过')
    }
  }
  const params = formatStepParams(step.params)
  if (params) lines.push(`参数: ${params}`)
  if (step.success) {
    const kvs = Object.entries(step.keyValues)
    if (kvs.length > 0) {
      const shown = kvs.slice(0, maxKV).map(([k, v]) => `${k}=${shortText(v, 40)}`)
      lines.push(`关键数值: ${shown.join('，')}${kvs.length > maxKV ? `（其余 ${kvs.length - maxKV} 项略）` : ''}`)
    }
    const diags = step.diagnostics
    if (diags.length > 0) {
      const shown = diags.slice(0, maxDiag).map((d) => `${d.label}: ${shortText(d.value, 80)}`)
      lines.push(`诊断: ${shown.join('；')}${diags.length > maxDiag ? `（其余 ${diags.length - maxDiag} 条略）` : ''}`)
    }
    if (step.warnings.length > 0) {
      lines.push(`R 警告: ${step.warnings.slice(0, 6).map((w) => shortText(w, 100)).join('；')}`)
    }
    if (step.tables.length > 0) {
      lines.push(`三线表(${step.tables.length}): ${step.tables.map((t) => t.title || '（无题）').join('；')}`)
    }
    if (step.plots.length > 0) {
      lines.push(`图(${step.plots.length}): ${step.plots.map((p) => p.label).join('；')}`)
    }
  } else if (step.errors.length > 0) {
    lines.push(`错误: ${step.errors.slice(0, 6).map((e) => shortText(e, 120)).join('；')}`)
  }
  return lines.join('\n')
}

/**
 * 把已执行的 steps 压成注入 AI 对话的「增量上下文」（T52）。
 *
 * 预算控制：默认 maxChars=3000。**优先保留最新的步骤**（越近越相关）；
 * 较早放不下的步骤省略并显式注明。没有任何 step 时返回空串（调用方据此不加段落）。
 */
export function buildStepsContext(steps: AnalysisStep[], maxChars = 3000): string {
  if (steps.length === 0) return ''
  const blocks = steps.map((s, i) => `[步骤 ${i + 1}] ${buildStepSummary(s)}`)
  const kept: string[] = []
  let used = 0
  for (let i = blocks.length - 1; i >= 0; i--) {
    const cost = blocks[i].length + 1
    if (used + cost > maxChars) break
    kept.unshift(blocks[i])
    used += cost
  }
  if (kept.length === 0) {
    // 单步就超预算：截断最新一步，至少留一点
    return blocks[blocks.length - 1].slice(0, Math.max(0, maxChars))
  }
  const omitted = steps.length - kept.length
  const header = '此前已执行的分析步骤（按时间顺序，供你基于上一轮结果继续分析；不要编造未出现的数值）：'
  const omittedNote = omitted > 0 ? `（较早的 ${omitted} 个步骤因长度限制省略）` : ''
  return [header, omittedNote, ...kept].filter(Boolean).join('\n')
}
