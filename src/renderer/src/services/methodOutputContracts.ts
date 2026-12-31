/**
 * v0.3.8 / T102：24 个方法的**期望输出契约** + 完成 / 诊断质量评估（纯逻辑，无 React / i18n 依赖）。
 *
 * ── 它解决什么问题 ──
 *
 * v0.3.7 之前，`AnalysisStep.success` 只是「R 正常退出 + 解析无错」。它回答不了两个用户真正关心的问题：
 *   1. 该方法**应该**产出的表都出来了吗？（例如 t 检验没有「各组描述统计」表、CFA 缺载荷表）
 *   2. 统计前提与诊断是什么状态？（例如 Fligner 检验 p = 0.045 → 方差不齐；KMO = 0.45 → 不适合做因子分析）
 *
 * 本模块只做**声明、比对与分级**，不改变 R 计算结果、不重算统计量、不改 T55 数字核对：
 *   - 契约：按**表题语义**（中英双语正则）匹配 `AnalysisStep.tables`；表题来自 `resultParser` 的
 *     `parser.table.*`（D07 已 i18n），所以中文与英文界面都必须能命中；
 *   - 完成度：只区分 `complete` / `incomplete` / `not_assessed`；
 *   - 诊断质量：只区分 `passed` / `warning` / `failed` / `not_assessed`，规则见下方「诊断质量」一节。
 *
 * ── 与真实 R 输出的对齐（重要）──
 *
 * 契约按 `resultParser.ts` 的实际产出逻辑逐方法推导，并用 `scripts/validate/generated/*.R` 的**真实 R 输出**
 * 跑通（见 `methodOutputContracts.test.ts` 的 REAL_SAMPLES）。需要特别记住的几个分支：
 *   - `anova` 的事后比较表只在「p < 0.05 且组数 > 2 且 TukeyHSD 成功」时产出 → **可选**；
 *   - `cfa` 的「因子间相关」表只在 n_fac ≥ 2 时产出 → **条件必需**（由「组合信度与平均方差抽取量」表的行数推断）；
 *   - `moderation` 的 Johnson-Neyman 表求解失败或无显著区间时不产出 → **可选**；
 *   - `logistic_regression` 的「类别阈值」「比例优势检查」只在有序（K > 2）时产出 → **条件必需**（由「因变量各水平分布」表行数推断）。
 *
 * `methodRegistry` 的 24 个 id 与 `detectAnalysisType` 的返回值**逐字一致**（测试中同时对照了注册表与真实样例）。
 *
 * ⚠️ 纯逻辑模块：不要在这里 import i18n / React；`missingKeys` 与 `labelKey` 只是给 UI 的建议键。
 * 展示文案的中英文见 `D:\Claude_Code\R-Workbench\_notes_v038_t102.md`。
 */
import type { AnalysisStep } from './analysisSteps'
import type { Diagnostic, TableData } from './resultParser'

/* ══════════════════════════════════════════════════════════════════
 * 一、对外类型
 * ══════════════════════════════════════════════════════════════════ */

export type StepCompleteness = 'complete' | 'incomplete' | 'not_assessed'
export type DiagnosticQuality = 'passed' | 'warning' | 'failed' | 'not_assessed'

/** 24 个已注册方法 id（与 `methodRegistry.ts` 的 METHOD id、`detectAnalysisType` 的返回值一致） */
export type KnownMethodId =
  | 'descriptive'
  | 'ttest_independent'
  | 'ttest_paired'
  | 'anova'
  | 'chisquare'
  | 'correlation'
  | 'regression'
  | 'reliability'
  | 'efa'
  | 'cfa'
  | 'cvi'
  | 'harman'
  | 'ttest_one'
  | 'normality'
  | 'nonparametric'
  | 'frequency'
  | 'summary_by'
  | 'mediation'
  | 'moderation'
  | 'moderated_mediation'
  | 'path_analysis'
  | 'sem'
  | 'hierarchical_regression'
  | 'logistic_regression'

/**
 * 诊断信号类别（机器可读）。
 *
 * `diagnostic_*` 是「诊断原文触发的通用规则」；其余是评估器按数值/关键诊断推导的专用类别。
 * UI 可只消费 `severity`，也可按 `code` 选择更细的文案（如 KMO 过低 vs 方差齐性失败）。
 */
export type DiagnosticFindingCode =
  | 'run_failed'
  | 'r_warning'
  | 'r_warning_failed'
  | 'diagnostic_warning'
  | 'diagnostic_failed'
  | 'variance_nonhomogeneous'
  | 'residual_nonnormal'
  | 'assumption_not_verifiable'
  | 'kmo_low'
  | 'bartlett_not_significant'
  | 'sem_small_sample_ratio'
  | 'sem_partial_convergence'
  | 'key_diagnostic_missing'

/** 一条诊断 / 警告信号（比 `diagnosticNotes` 更结构化，供 UI 与报告做 i18n / 聚合）。 */
export interface DiagnosticFinding {
  severity: 'failed' | 'warning'
  code: DiagnosticFindingCode
  /**
   * 关联的全局语义 role，例如 `efa.kmo`（仅关键诊断缺失时给出）；
   * 其余情况下原文在 `label` / `value` / `warning` 中。
   */
  role?: string
  /** 来自 `step.diagnostics` 的原始 label（parser 已按当前语言本地化；R 自由文本保持原文） */
  label?: string
  /** 来自 `step.diagnostics` 的原始 value */
  value?: string
  /** 来自 `step.warnings` 的原始 R warning */
  warning?: string
  /** 评估器合成提示的建议 i18n 键（仅缺关键诊断时提供；其余提示用原文即可） */
  noteKey?: string
  /** `noteKey` 的插值参数 */
  noteParams?: Record<string, string>
}

/**
 * 单个 AnalysisStep 的输出评估结果。
 *
 * 必选字段与 T102 约定一致；`missingRoles` / `missingKeys` / `diagnosticFindings` 为**附加字段**，
 * 便于 UI 走 i18n（`missingOutputs` 是中文可读标签，只作兜底）。
 */
export interface StepOutputAssessment {
  completeness: StepCompleteness
  diagnosticQuality: DiagnosticQuality
  /**
   * 缺失必需输出的**可读标签**（中文兜底，便于直接展示 / 报告导出提示）。
   * 当执行失败时为 `['执行失败（无结果）']`，不再逐张列出缺失表。
   */
  missingOutputs: string[]
  /** 缺失必需输出的全局语义 role（`<method>.<outputId>`，如 `ttest_independent.groups`）；执行失败时为 `['execution_failed']`。 */
  missingRoles: string[]
  /** 与 `missingRoles` 一一对应的建议 i18n 键（`analysis.output.<method>.<outputId>`）；执行失败时为 `analysis.output.executionFailed`。 */
  missingKeys: string[]
  /** 方法是否有契约；`false` 时 completeness / diagnosticQuality 均为 `not_assessed`、missing 列表为空。 */
  contractKnown: boolean
  /** 需要提醒的诊断 / 警告摘要（原文来自 parser 或 R，通常已本地化；缺关键诊断时为评估器合成提示）。 */
  diagnosticNotes: string[]
  /** 结构化的诊断信号（附加字段，始终存在，可为空数组）。 */
  diagnosticFindings: DiagnosticFinding[]
}

/** `evaluateStepOutput` 的入参：从 AnalysisStep 中只取评估所需的字段。 */
export type StepOutputInput = Pick<
  AnalysisStep,
  'method' | 'success' | 'errors' | 'tables' | 'diagnostics' | 'warnings'
>

/** 条件必需的判断函数：入参为「各输出 role → 已匹配到的表」，返回该输出在当前分支是否必需。 */
export type RequiredResolver = (
  matched: ReadonlyMap<string, readonly TableData[]>
) => boolean

/**
 * 一条期望输出。
 *
 * - `title` 只匹配**表标题**（不是完整中文句子；包含中英关键词，兼容 D07 的英文界面）。
 * - `required`：`true` 始终必需；`false` 可选；函数为条件必需（例如 2 因子 CFA 才要求因子间相关表）。
 */
export interface OutputRequirement {
  /** 方法内唯一语义 role */
  id: string
  /** 中文可读标签（兜底） */
  labelZh: string
  /** 英文可读标签（供 UI / 报告） */
  labelEn: string
  /** 建议 i18n 键：`analysis.output.<method>.<id>` */
  labelKey: string
  /** 匹配表题的正则（不带 g 标志，保证 .test 可重复调用） */
  title: RegExp
  required: boolean | RequiredResolver
}

/** 关键诊断：该方法正常输出必然产生、且直接影响「前提是否可确认」的诊断项。 */
export interface KeyDiagnosticSpec {
  /** 方法内唯一语义 role */
  id: string
  labelZh: string
  labelEn: string
  /** 建议 i18n 键：`analysis.diagnostic.<method>.<id>` */
  labelKey: string
  /** 在 `step.diagnostics` 中查找该项 */
  match: (diagnostic: Diagnostic) => boolean
  /** 缺失时的提示（中文兜底；英文见 missingNoteEn） */
  missingNoteZh: string
  missingNoteEn: string
  /** 建议 i18n 键：`analysis.diagnostic.missing.<method>.<id>`（整句文案） */
  missingNoteKey: string
}

export interface MethodOutputContract {
  id: KnownMethodId
  nameZh: string
  nameEn: string
  /** 复用既有方法名键 `wizard.method.<id>`（24 个键均已在 locale 中存在） */
  nameKey: string
  /** 全部期望输出（含可选 / 条件必需），按「核心 → 可选」顺序 */
  outputs: readonly OutputRequirement[]
  keyDiagnostics: readonly KeyDiagnosticSpec[]
}

/** 步骤状态标签的建议 i18n 键（由 `getStepStatusKey` 返回）。 */
export type StepStatusKey =
  | 'analysis.status.complete'
  | 'analysis.status.completeWithDiagnosticHints'
  | 'analysis.status.completeWithDiagnosticFailure'
  | 'analysis.status.incomplete'
  | 'analysis.status.notAssessed'

/* ══════════════════════════════════════════════════════════════════
 * 二、诊断质量规则
 * ══════════════════════════════════════════════════════════════════ */

/** Fligner / Levene 方差齐性检验（t 检验 / ANOVA） */
const VARIANCE_LABEL_RE = /方差齐性|homogeneity of variance/i
/** 回归残差正态性（Shapiro-Wilk） */
const RESID_NORMAL_LABEL_RE = /残差正态性|residual normality/i
const KMO_LABEL_RE = /\bKMO\b/i
const BARTLETT_LABEL_RE = /Bartlett|球形检验|sphericity/i

/**
 * parser 把 `CFA_NOTE` / `CVI_NOTE` 统一映射为 kind='warning'，但它们包含大量**常规说明**
 *（估计方法、阈值表、Pc 公式、探索—验证同源声明）。因此这两类按文本内容判定，不按 kind 一刀切；
 * 其余 kind='warning'（`*_WARN`、`DQ_WARN`、`WARN_EXPECTED`、`NOTE_DROPPED` 等）一律至少 warning。
 */
const ADVISORY_NOTE_LABEL_RE =
  /^(?:CFA_NOTE|CVI_NOTE|(?:CFA|CVI)[\s_]*(?:提示|备注|note))$/i

/** 已知的「含负面词但语义正常」的备注：命中即视为信息性，不参与失败 / 警告词匹配。 */
const BENIGN_NOTE_RE = /未检出需要自动反向计分的题项|未检出\s*Heywood|未发现\s*Heywood/i

/**
 * 失败词（仅在排除被否定的短语后匹配）。
 * 例：「未发现严重共同方法偏差」「未检出 Heywood 案例」「未检出需要自动反向计分的题项（…或无法计算）」不得触发。
 */
const FAILURE_PATTERNS: readonly RegExp[] = [
  /失败/,
  /错误/,
  /异常/,
  /不成立/,
  /不满足/,
  /不通过/,
  /不适用/,
  /不适合/,
  /未收敛/,
  /不收敛/,
  /无法收敛/,
  /无法计算/,
  /无法估计/,
  /不可解释/,
  /不可信/,
  /完全\s*\/?\s*准?分离/,
  /完全分离/,
  /准分离/,
  /奇异/,
  /非正定/,
  /非有限值/,
  /严重/,
  /(?:failed|failure|singular|not positive definite|non-finite)/i
]

/** 被否定的失败词：先剔除，再匹配 `FAILURE_PATTERNS`。 */
const NEGATED_FAILURE_PHRASES: readonly RegExp[] = [
  /未发现严重(?:的)?/g,
  /未检出严重(?:的)?/g,
  /无严重(?:的)?/g,
  /不存在严重(?:的)?/g,
  /没有严重(?:的)?/g,
  /未发现明显异常/g,
  /未发现异常/g,
  /无明显异常/g,
  /无异常/g,
  /未见异常/g,
  /未出现异常/g,
  /没有异常/g,
  /未检出异常/g,
  /未发现错误/g,
  /无错误/g
]

/**
 * 失败但被明确限定为「不影响主分析 / 仅辅助检验」的场景 → 降级为 warning。
 * 目前真实输出中两处：
 *   - 调节效应：`Johnson-Neyman 区间求解失败或无显著区间…不影响主分析结论`（JN 是可选表）；
 *   - SEM：`嵌套模型 LR 检验不可用（约束模型未收敛），无法判断结构路径的联合判别力`（联合检验是辅助证据）。
 */
const DOWNGRADE_TO_WARNING_RE =
  /不影响主分析结论|嵌套模型|联合判别力|does not affect the main analysis/i

/**
 * 注意词：仅用于 kind='note'（以及 CFA_NOTE / CVI_NOTE 这类信息性备注）的升级判断。
 *
 * 设计原则：**generic 的方法学局限声明不算警告**（如「探索—验证同源」「本版不提供间接效应 CI」
 * 「结局方程未纳入 W 的固定设定」「Harman 灵敏度低」）——它们每次都会出现，若都算 warning 会让
 * warning 失去区分度；这些声明仍会原样出现在 diagnostics 与卡片诊断区中。
 * 只有**本次结果特有的问题**（数值异常、假设风险、样本量偏小、缺失删除、收敛/一致性问题等）才升级。
 */
const CAUTION_PATTERNS: readonly RegExp[] = [
  /警告/, // SEM 多起点不一致的「警告：…」
  /不一致/, // HIER ΣΔR² 不一致、SEM 多起点不一致、MM index 与条件效应不一致
  /不稳定/, // 中介 a 路径、Logistic 小类别
  /稳定性低/, // SEM 仅 2 指标的潜变量
  /偏低/, // 自变量与中介变量相关偏低
  /偏少/, // 调节有效样本偏少、CVI 专家数偏少
  /偏小/, // 中介总效应偏小
  /不足/, // 样本量不足 / 检验力不足
  /有限/, // 结论稳定性有限
  /较低/, // 检验力较低
  /需谨慎|谨慎解读/, // Heywood 等
  /Heywood/i,
  /模型恰好识别/, // df = 0：CFI/TLI/RMSEA 无判别力（不误伤路径分析的「恰好识别时等价」）
  /无判别力/,
  /逐行删除|listwise/i, // 缺失值 listwise 删除（NOTE_DROPPED 之外的 *_NOTE 中）
  /不可靠/,
  /不可用/, // 标准误不可用 / p 值不可用 / LR 检验不可用
  /无法判断/, // 无法判断结构路径的联合判别力
  /超出数据支撑/, // EFA 指定因子数被收缩
  /无定义/, // prop_mediated 在总效应接近 0 时无定义
  /符号相反|遮蔽效应/, // 中介符号相反
  /不确定度极大/,
  /未出现在任何路径中|对模型无贡献/, // 路径分析中选了但没入模型的变量
  /没有超过.*基线|没有体现出预测价值/i, // Logistic 准确率不高于基线
  /强烈依赖/, // 折半信度依赖分半方式
  /评分范围受限|全部评分均\s*>=\s*3/ // CVI 全部评分 >= 3，缺少分歧、需复核
]

const P_VALUE_RE =
  /p\s*(?:[=<>≤≥]|&lt;|&gt;)\s*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)/i
const NUMBER_RE = /-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/i

/** SEM 的「每个参数约 X 个样本（建议 >= 10）」；X < 10 时升为 warning。 */
const SEM_RATIO_RE = /每个参数约\s*([\d.]+)\s*个样本/
/** SEM 的「a/b 个起点收敛」；未全部收敛时升为 warning。 */
const SEM_MULTISTART_RE = /(\d+)\s*\/\s*(\d+)\s*个起点收敛/

function stripNegatedFailureWords(text: string): string {
  let out = text
  for (const re of NEGATED_FAILURE_PHRASES) out = out.replace(re, '')
  return out
}

function hasFailureSignal(text: string): boolean {
  const cleaned = stripNegatedFailureWords(text)
  return FAILURE_PATTERNS.some((re) => re.test(cleaned))
}

function hasCautionSignal(text: string): boolean {
  const cleaned = stripNegatedFailureWords(text)
  return CAUTION_PATTERNS.some((re) => re.test(cleaned))
}

/** 从 "p = 0.045" / "p < 0.001" 中取 p 值；"p = NA" / "无法计算" 返回 null。 */
function extractPValue(text: string): number | null {
  const m = text.match(P_VALUE_RE)
  if (!m) return null
  const value = Number(m[1])
  return Number.isFinite(value) ? value : null
}

/** 解析单个数值（KMO 等）；无法解析返回 null。 */
function extractNumber(text: string): number | null {
  const m = text.match(NUMBER_RE)
  if (!m) return null
  const value = Number(m[0])
  return Number.isFinite(value) ? value : null
}

interface DiagnosticVerdict {
  severity: 'failed' | 'warning'
  code: DiagnosticFindingCode
}

/**
 * 按目标样例分类一条诊断；返回 null 表示「信息性，不计入质量」。
 */
function classifyDiagnostic(diagnostic: Diagnostic): DiagnosticVerdict | null {
  const { kind, label, value } = diagnostic
  const text = `${label} ${value}`.trim()

  // 效应量 / 检验方法：本身不参与质量判定。
  // ⚠️ 特别注意：t 检验生成器**始终**以 Welch 为主检验（rService.ts 的 `t.test(g1, g2)` 默认 var.equal=FALSE），
  // 因此 METHOD = "Welch Two Sample t-test" 即使方差齐（Fligner p = 0.449）也会出现，不能作为 warning 信号。
  if (kind === 'effect' || kind === 'method') return null

  if (BENIGN_NOTE_RE.test(text)) return null

  if (kind === 'assumption') {
    // ── 专用数值规则（只读取诊断已经给出的 p / 数值，不重算）──
    if (VARIANCE_LABEL_RE.test(label)) {
      const p = extractPValue(value)
      if (p === null) return { severity: 'warning', code: 'assumption_not_verifiable' }
      return p < 0.05 ? { severity: 'warning', code: 'variance_nonhomogeneous' } : null
    }
    if (RESID_NORMAL_LABEL_RE.test(label)) {
      const p = extractPValue(value)
      if (p === null) return { severity: 'warning', code: 'assumption_not_verifiable' }
      return p < 0.05 ? { severity: 'warning', code: 'residual_nonnormal' } : null
    }
    if (KMO_LABEL_RE.test(label)) {
      const kmo = extractNumber(value)
      if (kmo === null) return { severity: 'warning', code: 'assumption_not_verifiable' }
      if (kmo < 0.6) return { severity: 'failed', code: 'kmo_low' }
      return kmo < 0.7 ? { severity: 'warning', code: 'kmo_low' } : null
    }
    if (BARTLETT_LABEL_RE.test(label)) {
      const p = extractPValue(value)
      if (p === null) return { severity: 'warning', code: 'assumption_not_verifiable' }
      return p >= 0.05 ? { severity: 'failed', code: 'bartlett_not_significant' } : null
    }
    return verdictFromText(text)
  }

  if (kind === 'warning') {
    // CFA_NOTE / CVI_NOTE 由 parser 映射为 warning，但内容多为常规说明 → 按文本判定。
    if (ADVISORY_NOTE_LABEL_RE.test(label)) return verdictFromText(text)
    // 其余 warning：失败词（且未被降级）→ failed，否则一律 warning。
    if (hasFailureSignal(text)) {
      return DOWNGRADE_TO_WARNING_RE.test(text)
        ? { severity: 'warning', code: 'diagnostic_warning' }
        : { severity: 'failed', code: 'diagnostic_failed' }
    }
    return { severity: 'warning', code: 'diagnostic_warning' }
  }

  // kind='note'：默认信息性；只有结果特有的风险才升级。
  if (kind === 'note') {
    // SEM 样本量 / 参数量之比：文本每次都带「建议 >= 10」，需读实际数值。
    const ratio = text.match(SEM_RATIO_RE)
    if (ratio) {
      const nPerParam = Number(ratio[1])
      return Number.isFinite(nPerParam) && nPerParam < 10
        ? { severity: 'warning', code: 'sem_small_sample_ratio' }
        : null
    }
    // SEM 多起点部分收敛：读 a/b 数值。
    const multi = text.match(SEM_MULTISTART_RE)
    if (multi) {
      const converged = Number(multi[1])
      const starts = Number(multi[2])
      if (Number.isFinite(converged) && Number.isFinite(starts) && converged < starts) {
        return { severity: 'warning', code: 'sem_partial_convergence' }
      }
      // 全部收敛时继续走通用文本规则（可捕获「不一致」等）
    }
    return verdictFromText(text)
  }

  return null
}

function verdictFromText(text: string): DiagnosticVerdict | null {
  if (hasFailureSignal(text)) {
    return DOWNGRADE_TO_WARNING_RE.test(text)
      ? { severity: 'warning', code: 'diagnostic_warning' }
      : { severity: 'failed', code: 'diagnostic_failed' }
  }
  if (hasCautionSignal(text)) return { severity: 'warning', code: 'diagnostic_warning' }
  return null
}

/** 一条 R warning（来自 `step.warnings`）：有失败词 → failed，否则 warning。 */
function classifyRWarning(warning: string): DiagnosticVerdict {
  if (hasFailureSignal(warning)) {
    return DOWNGRADE_TO_WARNING_RE.test(warning)
      ? { severity: 'warning', code: 'r_warning' }
      : { severity: 'failed', code: 'r_warning_failed' }
  }
  return { severity: 'warning', code: 'r_warning' }
}

/* ══════════════════════════════════════════════════════════════════
 * 三、契约定义
 * ══════════════════════════════════════════════════════════════════ */

function makeOutput(
  method: KnownMethodId,
  id: string,
  labelZh: string,
  labelEn: string,
  title: RegExp,
  required: boolean | RequiredResolver = true
): OutputRequirement {
  return {
    id,
    labelZh,
    labelEn,
    labelKey: `analysis.output.${method}.${id}`,
    title,
    required
  }
}

function makeKeyDiagnostic(
  method: KnownMethodId,
  id: string,
  labelZh: string,
  labelEn: string,
  match: (diagnostic: Diagnostic) => boolean,
  missingNoteZh: string,
  missingNoteEn: string
): KeyDiagnosticSpec {
  return {
    id,
    labelZh,
    labelEn,
    labelKey: `analysis.diagnostic.${method}.${id}`,
    match,
    missingNoteZh,
    missingNoteEn,
    missingNoteKey: `analysis.diagnostic.missing.${method}.${id}`
  }
}

function defineContract(
  id: KnownMethodId,
  nameZh: string,
  nameEn: string,
  outputs: readonly OutputRequirement[],
  keyDiagnostics: readonly KeyDiagnosticSpec[] = []
): MethodOutputContract {
  return { id, nameZh, nameEn, nameKey: `wizard.method.${id}`, outputs, keyDiagnostics }
}

function isVarianceDiagnostic(d: Diagnostic): boolean {
  return d.kind === 'assumption' && VARIANCE_LABEL_RE.test(d.label)
}

function isResidualNormalityDiagnostic(d: Diagnostic): boolean {
  return d.kind === 'assumption' && RESID_NORMAL_LABEL_RE.test(d.label)
}

function isKmoDiagnostic(d: Diagnostic): boolean {
  return d.kind === 'assumption' && KMO_LABEL_RE.test(d.label)
}

function isBartlettDiagnostic(d: Diagnostic): boolean {
  return d.kind === 'assumption' && BARTLETT_LABEL_RE.test(d.label)
}

/** 已匹配表的行数（用于条件必需判断；表不存在 → 0）。 */
function rowsOf(
  matched: ReadonlyMap<string, readonly TableData[]>,
  outputId: string
): number {
  const tables = matched.get(outputId)
  return tables && tables.length > 0 ? tables[0].rows.length : 0
}

/** CFA：存在 ≥ 2 个因子时（由因子信度/AVE 表行数推断），生成器必然输出「因子间相关」表。 */
const cfaHasMultipleFactors: RequiredResolver = (matched) =>
  rowsOf(matched, 'reliability') >= 2

/** 有序 Logistic：因变量水平数 > 2 时（由水平分布表行数推断），必然输出阈值表与比例优势检查表。 */
const logisticIsOrdinal: RequiredResolver = (matched) => rowsOf(matched, 'levels') > 2

export const METHOD_OUTPUT_CONTRACTS: Readonly<
  Record<KnownMethodId, MethodOutputContract>
> = {
  /* ── 基础描述 / 差异检验 ─────────────────────────────────────────── */
  descriptive: defineContract('descriptive', '描述性统计', 'Descriptive statistics', [
    makeOutput(
      'descriptive',
      'table',
      '描述性统计表',
      'Descriptive statistics table',
      /描述性统计|descriptive statistics/i
    )
  ]),

  ttest_independent: defineContract(
    'ttest_independent',
    '独立样本 t 检验',
    'Independent-samples t test',
    [
      makeOutput(
        'ttest_independent',
        'groups',
        '各组描述统计表',
        'Group descriptive statistics table',
        /各组描述统计|group descriptive statistics/i
      ),
      makeOutput(
        'ttest_independent',
        'result',
        '独立样本 t 检验结果表',
        'Independent-samples t test results table',
        /独立样本\s*t\s*检验|independent[- ]samples?\s+t\s*test/i
      )
    ],
    [
      makeKeyDiagnostic(
        'ttest_independent',
        'variance',
        '方差齐性检验',
        'Test of homogeneity of variance',
        isVarianceDiagnostic,
        '缺少关键诊断：方差齐性检验（无法确认方差齐性前提）',
        'Missing key diagnostic: test of homogeneity of variance (equal-variance assumption not verified)'
      )
    ]
  ),

  ttest_paired: defineContract(
    'ttest_paired',
    '配对样本 t 检验',
    'Paired-samples t test',
    [
      makeOutput(
        'ttest_paired',
        'pairs',
        '配对描述统计表',
        'Paired descriptive statistics table',
        /配对描述统计|paired descriptive statistics/i
      ),
      makeOutput(
        'ttest_paired',
        'result',
        '配对样本 t 检验结果表',
        'Paired-samples t test results table',
        /配对样本\s*t\s*检验|paired[- ]samples?\s+t\s*test/i
      )
    ]
  ),

  ttest_one: defineContract('ttest_one', '单样本 t 检验', 'One-sample t test', [
    makeOutput(
      'ttest_one',
      'descriptive',
      '描述统计表',
      'Descriptive statistics table',
      /描述统计|descriptive statistics/i
    ),
    makeOutput(
      'ttest_one',
      'result',
      '单样本 t 检验结果表',
      'One-sample t test results table',
      /单样本\s*t\s*检验|one[- ]sample\s+t\s*test/i
    )
  ]),

  anova: defineContract(
    'anova',
    '单因素方差分析',
    'One-way ANOVA',
    [
      makeOutput(
        'anova',
        'groups',
        '各组描述统计表',
        'Group descriptive statistics table',
        /各组描述统计|group descriptive statistics/i
      ),
      makeOutput(
        'anova',
        'result',
        '单因素方差分析结果表',
        'One-way ANOVA results table',
        /单因素方差分析|one[- ]way\s+anova/i
      ),
      // 仅当 p < 0.05、组数 > 2 且 TukeyHSD 成功时产出；2 组或结果不显著时合法缺席。
      makeOutput(
        'anova',
        'posthoc',
        '事后多重比较表',
        'Post hoc multiple comparisons table',
        /事后多重比较|post hoc|Tukey/i,
        false
      )
    ],
    [
      makeKeyDiagnostic(
        'anova',
        'variance',
        '方差齐性检验',
        'Test of homogeneity of variance',
        isVarianceDiagnostic,
        '缺少关键诊断：方差齐性检验（无法确认方差齐性前提）',
        'Missing key diagnostic: test of homogeneity of variance (equal-variance assumption not verified)'
      )
    ]
  ),

  /* ── 关联 / 回归 / 信度 ─────────────────────────────────────────── */
  chisquare: defineContract('chisquare', '卡方检验', 'Chi-square test', [
    makeOutput(
      'chisquare',
      'result',
      '卡方检验结果表',
      'Chi-square test results table',
      /卡方检验|chi[- ]square/i
    )
  ]),

  correlation: defineContract('correlation', '相关分析', 'Correlation analysis', [
    makeOutput(
      'correlation',
      'result',
      '相关分析结果表',
      'Correlation analysis results table',
      /相关分析|correlation analysis/i
    )
  ]),

  normality: defineContract('normality', '正态性检验', 'Normality test', [
    makeOutput(
      'normality',
      'table',
      '正态性检验结果表',
      'Normality test results table',
      /正态性检验|normality test/i
    )
  ]),

  nonparametric: defineContract('nonparametric', '非参数检验', 'Non-parametric test', [
    makeOutput(
      'nonparametric',
      'groups',
      '各组描述统计表（中位数与四分位）',
      'Group descriptive statistics table (median and quartiles)',
      /各组描述统计|group descriptive statistics/i
    ),
    makeOutput(
      'nonparametric',
      'result',
      'Mann-Whitney U 检验结果表',
      'Mann-Whitney U test results table',
      /Mann-Whitney\s*U/i
    )
  ]),

  frequency: defineContract('frequency', '频数统计', 'Frequency statistics', [
    makeOutput(
      'frequency',
      'table',
      '频数统计表',
      'Frequency distribution table',
      /频数统计|frequency distribution/i
    )
  ]),

  summary_by: defineContract('summary_by', '分类汇总', 'Group summary', [
    makeOutput(
      'summary_by',
      'table',
      '分组描述统计表',
      'Descriptive statistics by group table',
      /分组描述统计|descriptive statistics by group/i
    )
  ]),

  regression: defineContract(
    'regression',
    '线性回归',
    'Linear regression',
    [
      makeOutput(
        'regression',
        'model',
        '回归模型摘要表',
        'Regression model summary table',
        /回归模型摘要|regression model summary/i
      ),
      makeOutput(
        'regression',
        'coefficients',
        '回归系数表',
        'Regression coefficients table',
        /回归系数|regression coefficients/i
      )
    ],
    [
      makeKeyDiagnostic(
        'regression',
        'residual_normality',
        '残差正态性 (Shapiro-Wilk)',
        'Residual normality (Shapiro-Wilk)',
        isResidualNormalityDiagnostic,
        '缺少关键诊断：残差正态性 (Shapiro-Wilk)（无法确认残差正态性前提）',
        'Missing key diagnostic: residual normality (Shapiro-Wilk) (normality assumption not verified)'
      )
    ]
  ),

  reliability: defineContract('reliability', '信度分析', 'Reliability analysis', [
    makeOutput(
      'reliability',
      'alpha',
      '信度分析结果表',
      'Reliability analysis results table',
      /信度分析|reliability analysis/i
    ),
    // 当前生成器对每个题项固定输出 ITEM 行（rService.reliabilityCode），正常路径必然有项目分析表。
    makeOutput(
      'reliability',
      'item_analysis',
      '项目分析（逐项删除）表',
      'Item analysis (item deleted) table',
      /项目分析|item analysis/i
    )
  ]),

  /* ── 效度 / 因子 ─────────────────────────────────────────────────── */
  efa: defineContract(
    'efa',
    '探索性因子分析',
    'Exploratory factor analysis',
    [
      makeOutput(
        'efa',
        'kmo',
        'KMO 与 Bartlett 球形检验表',
        "KMO and Bartlett's test table",
        /KMO/i
      ),
      makeOutput(
        'efa',
        'variance',
        '方差解释表',
        'Variance explained table',
        /方差解释|variance explained/i
      ),
      makeOutput(
        'efa',
        'loadings',
        '旋转后因子载荷矩阵表',
        'Rotated factor loading matrix table',
        /旋转后因子载荷|rotated factor loading/i
      )
    ],
    [
      makeKeyDiagnostic(
        'efa',
        'kmo',
        'KMO 取样适切性',
        'KMO sampling adequacy',
        isKmoDiagnostic,
        '缺少关键诊断：KMO 取样适切性（无法判断数据是否适合做因子分析）',
        'Missing key diagnostic: KMO sampling adequacy (factorability not verified)'
      ),
      makeKeyDiagnostic(
        'efa',
        'bartlett',
        'Bartlett 球形检验',
        'Bartlett test of sphericity',
        isBartlettDiagnostic,
        '缺少关键诊断：Bartlett 球形检验（无法判断变量间是否存在足够相关）',
        'Missing key diagnostic: Bartlett test of sphericity (factorability not verified)'
      )
    ]
  ),

  cfa: defineContract('cfa', '验证性因子分析', 'Confirmatory factor analysis', [
    makeOutput(
      'cfa',
      'fit',
      '模型拟合指标表',
      'Model fit indices table',
      /模型拟合指标|model fit indices/i
    ),
    makeOutput(
      'cfa',
      'loadings',
      '标准化因子载荷表',
      'Standardized factor loadings table',
      /标准化因子载荷|standardized factor loadings/i
    ),
    // n_fac < 2 时生成器不输出 CFA_FACTOR；2 因子及以上时必然输出（由信度表行数推断）。
    makeOutput(
      'cfa',
      'factor_correlation',
      '因子间相关表',
      'Inter-factor correlations table',
      /因子间相关|inter-factor correlations/i,
      cfaHasMultipleFactors
    ),
    makeOutput(
      'cfa',
      'reliability',
      '组合信度与平均方差抽取量表',
      'Composite reliability and AVE table',
      /组合信度|composite reliability/i
    )
  ]),

  cvi: defineContract('cvi', '内容效度指数', 'Content validity index', [
    makeOutput(
      'cvi',
      'item',
      '逐题内容效度指数与修正 Kappa 表',
      'Item-level content validity indices and modified kappa table',
      /逐题内容效度指数|item-level content validity/i
    ),
    makeOutput(
      'cvi',
      'summary',
      '量表级内容效度汇总表',
      'Scale-level content validity summary table',
      /量表级内容效度|scale-level content validity/i
    )
  ]),

  harman: defineContract('harman', 'Harman 单因子检验', 'Harman single-factor test', [
    makeOutput(
      'harman',
      'eigen',
      '特征值与方差解释表',
      'Eigenvalues and variance explained table',
      /特征值与方差解释|eigenvalues and variance explained/i
    ),
    makeOutput(
      'harman',
      'verdict',
      '共同方法偏差判定表',
      'Common method bias assessment table',
      /共同方法偏差|common method bias/i
    )
  ]),

  /* ── 因果链 ──────────────────────────────────────────────────────── */
  mediation: defineContract('mediation', '中介效应', 'Mediation analysis', [
    makeOutput(
      'mediation',
      'paths',
      '中介模型路径系数表',
      'Mediation model path coefficients table',
      /中介模型路径系数|mediation model path coefficients/i
    ),
    makeOutput(
      'mediation',
      'effects',
      '效应分解与 Bootstrap 置信区间表',
      'Effect decomposition and bootstrap CI table',
      /效应分解|effect decomposition/i
    ),
    makeOutput(
      'mediation',
      'standardized',
      '标准化路径系数表',
      'Standardized path coefficients table',
      /标准化路径系数|standardized path coefficients/i
    )
  ]),

  moderation: defineContract('moderation', '调节效应', 'Moderation analysis', [
    makeOutput(
      'moderation',
      'coefficients',
      '调节效应回归系数表',
      'Moderation regression coefficients table',
      /调节效应回归系数|moderation regression coefficients/i
    ),
    makeOutput(
      'moderation',
      'model',
      '模型解释力与交互项增量检验表',
      'Model explanatory power and interaction test table',
      /模型解释力|model explanatory power/i
    ),
    makeOutput(
      'moderation',
      'simple_slopes',
      '简单斜率分析表',
      'Simple slope analysis table',
      /简单斜率|simple slopes?/i
    ),
    // 求解失败或无显著区间时 R 端跳过本表，注释明确「不作为错误」→ 可选。
    makeOutput(
      'moderation',
      'johnson_neyman',
      'Johnson-Neyman 显著性区间表',
      'Johnson-Neyman regions of significance table',
      /Johnson-Neyman/i,
      false
    )
  ]),

  moderated_mediation: defineContract(
    'moderated_mediation',
    '有调节的中介',
    'Moderated mediation',
    [
      makeOutput(
        'moderated_mediation',
        'coefficients',
        '两个回归方程的系数表',
        'Coefficients of the two regression equations table',
        /两个回归方程的系数|coefficients of the two regression equations/i
      ),
      makeOutput(
        'moderated_mediation',
        'index',
        '有调节的中介效应指数表',
        'Index of moderated mediation table',
        /有调节的中介效应指数|index of moderated mediation/i
      ),
      makeOutput(
        'moderated_mediation',
        'conditional',
        '各 W 水平下的条件间接效应表',
        'Conditional indirect effects table',
        /条件间接效应|conditional indirect effects/i
      )
    ]
  ),

  path_analysis: defineContract('path_analysis', '路径分析', 'Path analysis', [
    // 锚定标题开头：避免把中介的「中介模型路径系数 / 标准化路径系数」误当成路径分析主表。
    makeOutput(
      'path_analysis',
      'paths',
      '路径系数表',
      'Path coefficients table',
      /^(?:表\s*\d+\s*)?路径系数|^(?:Table\s+\d+\.\s*)?Path coefficients/i
    ),
    makeOutput(
      'path_analysis',
      'equations',
      '各内生变量方程拟合表',
      'Equation fit table',
      /各内生变量方程拟合|equation fit for each endogenous variable/i
    ),
    // 与 mediation 的「效应分解与 Bootstrap 置信区间」区分：路径分析标题明确含「直接」/ direct。
    makeOutput(
      'path_analysis',
      'effects',
      '效应分解表',
      'Effect decomposition table',
      /效应分解.*直接|effect decomposition.*direct/i
    )
  ]),

  sem: defineContract('sem', '结构方程模型', 'Structural equation modelling', [
    makeOutput(
      'sem',
      'measurement',
      '测量模型（标准化载荷）表',
      'Measurement model (standardized loadings) table',
      /测量模型|measurement model/i
    ),
    makeOutput(
      'sem',
      'structural',
      '结构模型（潜变量间路径）表',
      'Structural model (paths among latent variables) table',
      /结构模型|structural model/i
    ),
    makeOutput(
      'sem',
      'latent_r2',
      '内生潜变量解释率 R² 表',
      'Explained variance R² of endogenous latent variables table',
      /内生潜变量解释率|explained variance/i
    ),
    makeOutput(
      'sem',
      'fit',
      '模型拟合指标表',
      'Model fit indices table',
      /模型拟合指标|model fit indices/i
    )
  ]),

  /* ── v0.3.4 回归扩展 ─────────────────────────────────────────────── */
  hierarchical_regression: defineContract(
    'hierarchical_regression',
    '层次回归',
    'Hierarchical regression',
    [
      makeOutput(
        'hierarchical_regression',
        'models',
        '层次回归模型比较表',
        'Hierarchical regression model comparison table',
        /逐区块模型比较|block-by-block model comparison/i
      ),
      makeOutput(
        'hierarchical_regression',
        'coefficients',
        '各区块新增变量回归系数表',
        'Regression coefficients of newly entered variables table',
        /各区块新增变量的回归系数|regression coefficients of newly entered variables/i
      )
    ]
  ),

  logistic_regression: defineContract(
    'logistic_regression',
    'Logistic 回归',
    'Logistic regression',
    [
      makeOutput(
        'logistic_regression',
        'levels',
        '因变量各水平分布表',
        'Distribution of dependent-variable levels table',
        /因变量各水平分布|distribution of dependent-variable levels/i
      ),
      makeOutput(
        'logistic_regression',
        'fit',
        '模型拟合与整体检验表',
        'Model fit and overall test table',
        /模型拟合与整体检验|model fit and overall test/i
      ),
      makeOutput(
        'logistic_regression',
        'coefficients',
        '回归系数与优势比表',
        'Regression coefficients and odds ratios table',
        /回归系数与优势比|regression coefficients and odds ratios/i
      ),
      // 以下两张表仅有序 Logistic（K > 2）产出；由水平分布表行数判断。
      makeOutput(
        'logistic_regression',
        'thresholds',
        '类别阈值估计表',
        'Category threshold estimates table',
        /类别阈值估计|category threshold estimates/i,
        logisticIsOrdinal
      ),
      makeOutput(
        'logistic_regression',
        'proportional_odds',
        '比例优势假设检查表',
        'Proportional odds assumption check table',
        /比例优势假设检查|proportional odds assumption check/i,
        logisticIsOrdinal
      )
    ]
  )
}

/** 24 个有契约的方法 id（顺序与契约定义一致）。 */
export const KNOWN_METHOD_IDS = Object.keys(METHOD_OUTPUT_CONTRACTS) as KnownMethodId[]

/** 契约总数（防回归：应为 24）。 */
export const METHOD_OUTPUT_CONTRACT_COUNT = KNOWN_METHOD_IDS.length

/** 查询方法契约；未知方法（含 `'unknown'`、`'constructor'` 等）返回 undefined。 */
export function getMethodContract(method: string): MethodOutputContract | undefined {
  if (!Object.prototype.hasOwnProperty.call(METHOD_OUTPUT_CONTRACTS, method))
    return undefined
  return METHOD_OUTPUT_CONTRACTS[method as KnownMethodId]
}

/** `getMethodContract` 的别名（便于调用方按 T102 命名查找）。 */
export function getMethodOutputContract(
  method: string
): MethodOutputContract | undefined {
  return getMethodContract(method)
}

export function isKnownMethod(method: string): method is KnownMethodId {
  return getMethodContract(method) !== undefined
}

/* ══════════════════════════════════════════════════════════════════
 * 四、评估：表匹配 → 完成度；诊断 → 诊断质量
 * ══════════════════════════════════════════════════════════════════ */

/** 把表按契约 role 归类（同一张表可命中多个 role，例如「效应分解」标题族）。 */
function matchContractOutputs(
  contract: MethodOutputContract,
  tables: readonly TableData[]
): Map<string, TableData[]> {
  const matched = new Map<string, TableData[]>()
  for (const output of contract.outputs) matched.set(output.id, [])
  for (const table of tables) {
    const title = typeof table?.title === 'string' ? table.title : ''
    for (const output of contract.outputs) {
      if (output.title.test(title)) {
        matched.get(output.id)!.push(table)
      }
    }
  }
  return matched
}

function outputIsRequired(
  output: OutputRequirement,
  matched: ReadonlyMap<string, readonly TableData[]>
): boolean {
  if (typeof output.required === 'boolean') return output.required
  return output.required(matched)
}

/**
 * 评估一个步骤的输出完成度与诊断质量。
 *
 * 规则（详见 notes 与模块头注释）：
 *   - 未知方法 → completeness='not_assessed'、diagnosticQuality='not_assessed'、contractKnown=false、
 *     missing 列表为空、diagnosticNotes 为空（即使执行失败也不评估）。
 *   - 已知方法 + 执行失败（`success === false` 或 `errors` 非空）→ completeness='incomplete'、
 *     diagnosticQuality='failed'、missingRoles=['execution_failed']；不再逐张列出缺失表。
 *   - 已知方法 + 成功：按契约匹配表题；缺任一必需表（含条件必需表满足条件时）→ 'incomplete' +
 *     missingOutputs（可读标签）/ missingRoles / missingKeys；必需表齐全 → 'complete'。
 *   - 诊断质量：基于 diagnostics（kind + label/value 文本）、warnings、关键诊断缺失与 success；
 *     规则见 `classifyDiagnostic` / `classifyRWarning`。`failed` 不因「缺表」产生，只由执行失败、
 *     严重诊断/警告、或 EFA 前提数值（KMO < .6 / Bartlett p ≥ .05）产生；`passed` 表示未发现需提示的信号，
 *     **不等于**统计结论显著或科学复核通过。
 *
 * 纯函数：不修改入参，不依赖 Date/随机数/i18n。
 */
export function evaluateStepOutput(step: StepOutputInput): StepOutputAssessment {
  const contract = getMethodContract(step.method)
  if (!contract) {
    return {
      completeness: 'not_assessed',
      diagnosticQuality: 'not_assessed',
      missingOutputs: [],
      missingRoles: [],
      missingKeys: [],
      contractKnown: false,
      diagnosticNotes: [],
      diagnosticFindings: []
    }
  }

  const diagnostics = step.diagnostics ?? []
  const warnings = step.warnings ?? []
  const errors = step.errors ?? []
  const tables = step.tables ?? []
  const runFailed = step.success === false || errors.length > 0

  // ── 1) 完成度 ──
  const missingOutputs: string[] = []
  const missingRoles: string[] = []
  const missingKeys: string[] = []
  if (runFailed) {
    missingOutputs.push('执行失败（无结果）')
    missingRoles.push('execution_failed')
    missingKeys.push('analysis.output.executionFailed')
  } else {
    const matched = matchContractOutputs(contract, tables)
    for (const output of contract.outputs) {
      if (!outputIsRequired(output, matched)) continue
      if ((matched.get(output.id)?.length ?? 0) > 0) continue
      missingOutputs.push(output.labelZh)
      missingRoles.push(`${contract.id}.${output.id}`)
      missingKeys.push(output.labelKey)
    }
  }
  const completeness: StepCompleteness =
    runFailed || missingOutputs.length > 0 ? 'incomplete' : 'complete'

  // ── 2) 诊断质量 ──
  const diagnosticFindings: DiagnosticFinding[] = []
  const diagnosticNotes: string[] = []
  const addFinding = (finding: DiagnosticFinding, note?: string): void => {
    diagnosticFindings.push(finding)
    if (note && !diagnosticNotes.includes(note)) diagnosticNotes.push(note)
  }

  if (runFailed) {
    addFinding({ severity: 'failed', code: 'run_failed' })
  }

  for (const diagnostic of diagnostics) {
    const verdict = classifyDiagnostic(diagnostic)
    if (!verdict) continue
    addFinding(
      {
        severity: verdict.severity,
        code: verdict.code,
        label: diagnostic.label,
        value: diagnostic.value
      },
      `${diagnostic.label}: ${diagnostic.value}`
    )
  }

  for (const warning of warnings) {
    const verdict = classifyRWarning(warning)
    addFinding(
      {
        severity: verdict.severity,
        code: verdict.code,
        warning
      },
      warning
    )
  }

  // 关键诊断缺失：仅在非执行失败时检查（执行失败时诊断本来就可能不完整，不重复告警）。
  if (!runFailed) {
    for (const keyDiagnostic of contract.keyDiagnostics) {
      const present = diagnostics.some((d) => keyDiagnostic.match(d))
      if (present) continue
      addFinding(
        {
          severity: 'warning',
          code: 'key_diagnostic_missing',
          role: `${contract.id}.${keyDiagnostic.id}`,
          noteKey: keyDiagnostic.missingNoteKey,
          noteParams: { label: keyDiagnostic.labelZh }
        },
        keyDiagnostic.missingNoteZh
      )
    }
  }

  let diagnosticQuality: DiagnosticQuality
  if (runFailed) {
    diagnosticQuality = 'failed'
  } else if (diagnosticFindings.some((f) => f.severity === 'failed')) {
    diagnosticQuality = 'failed'
  } else if (diagnosticFindings.some((f) => f.severity === 'warning')) {
    diagnosticQuality = 'warning'
  } else {
    diagnosticQuality = 'passed'
  }

  return {
    completeness,
    diagnosticQuality,
    missingOutputs,
    missingRoles,
    missingKeys,
    contractKnown: true,
    diagnosticNotes,
    diagnosticFindings
  }
}

/**
 * 把评估结果映射为状态标签的建议 i18n 键。
 *
 * 优先级：not_assessed → incomplete → 诊断 failed / warning → complete。
 * 即：`incomplete` 的步骤一律显示「结果不完整」；诊断失败单独用 `diagnosticQuality` 的徽标表达更好。
 * 若产品坚持只显示四个状态，可将 `completeWithDiagnosticFailure` 合并进「完成（有诊断提示）」，
 * 但建议保留红色「诊断未通过」这一档（见 notes）。
 */
export function getStepStatusKey(
  assessment: Pick<StepOutputAssessment, 'completeness' | 'diagnosticQuality'>
): StepStatusKey {
  if (assessment.completeness === 'not_assessed') return 'analysis.status.notAssessed'
  if (assessment.completeness === 'incomplete') return 'analysis.status.incomplete'
  if (assessment.diagnosticQuality === 'failed') {
    return 'analysis.status.completeWithDiagnosticFailure'
  }
  if (assessment.diagnosticQuality === 'warning') {
    return 'analysis.status.completeWithDiagnosticHints'
  }
  return 'analysis.status.complete'
}

/**
 * 把缺失项翻译成可读标签（不依赖 i18n 实例；数据来自契约里的 `labelZh` / `labelEn`）。
 *
 * 建议 UI 优先用 `missingKeys` 走 i18n（Lead 可把文案键加进 locale）；本函数适合：
 *   - locale 键还没补齐时的英文兜底；
 *   - 报告导出前的纯文本提示（`describeMissingOutputs(a, i18n.language)`）。
 * 无法识别的 role（例如未来新增的合成标记）回退到 `missingOutputs` 的对应项。
 */
export function describeMissingOutputs(
  assessment: Pick<StepOutputAssessment, 'missingOutputs' | 'missingRoles'>,
  locale: 'zh-CN' | 'en-US' = 'zh-CN'
): string[] {
  const en = locale === 'en-US'
  return assessment.missingRoles.map((role, i) => {
    if (role === 'execution_failed') {
      return en ? 'Execution failed (no results)' : '执行失败（无结果）'
    }
    const dot = role.indexOf('.')
    const method = dot > 0 ? role.slice(0, dot) : ''
    const outputId = dot > 0 ? role.slice(dot + 1) : ''
    const output = getMethodContract(method)?.outputs.find((o) => o.id === outputId)
    if (output) return en ? output.labelEn : output.labelZh
    return assessment.missingOutputs[i] ?? role
  })
}
