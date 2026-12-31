import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useData } from '../contexts/DataContext'
import { useAI } from '../contexts/AIContext'
import { useAnalysisSteps } from '../contexts/AnalysisStepsContext'
import { RService, type AnalysisResult } from '../services/rService'
import { datasetToCSV } from '../services/dataService'
import { parseROutput } from '../services/resultParser'
import { parserTranslator } from '../services/parserTranslate'
import { generateInterpretation } from '../services/interpretService'
import { createAnalysisStep, type StepParams, type StepPrecheck } from '../services/analysisSteps'
import { checkPreconditions, canOverrideIssues, type PreconditionIssue } from '../services/preconditions'
import { createPlanId } from '../services/chatPlan'
import { isStepStale } from '../services/datasetFingerprint'
import { loadSession, patchSession } from '../services/sessionStore'
import { threeLineTableToHTML } from '../components/threeLineTableUtils'
import PlotViewer from '../components/PlotViewer'
import AnalysisStepCard from '../components/AnalysisStepCard'
import ReportExportButton from '../components/ReportExportButton'
import MethodRecommend from '../components/MethodRecommend'
import { applySelectionToWizard, describeWarning, type SelectionWarning } from '../services/selectionApply'
import { METHODS, type AnalysisMethod } from '../data/methodRegistry'

/** 向导步骤 */
type WizardStep = 'select' | 'configure' | 'execute' | 'result'



/**
 * 回退标签：仅在语言包缺少对应键时使用。
 * 注意这里已是英文，避免中文界面以外的用户看到中文
 * （v0.2.6 起 i18n 覆盖向导全部配置区）。
 *
 * **键必须是方法 id**（`METHODS[].id`），不是 nameKey 的末段，也不是别的拼法：
 * v0.3.0 里 `chisquare` 的键写成 `chi_square`、`summary_by` 写成 `summary`，
 * 而查找侧用 `nameKey.split('.').pop()` —— 两套命名一旦不同，回退就会静默失效
 * （表现为英文界面下看到中文名，且不易发现）。现在查找侧以 id 为准，见 `fallbackFor`。
 */
const FALLBACK_LABELS: Record<string, { name: string; desc: string; category: string }> = {
  descriptive: { name: 'Descriptive Statistics', desc: 'Mean, median, SD, min, max', category: 'Basic' },
  ttest_independent: { name: 'Independent-samples t-test', desc: 'Compare means of two independent groups', category: 'Difference tests' },
  ttest_paired: { name: 'Paired-samples t-test', desc: 'Compare two measurements on the same subjects', category: 'Difference tests' },
  anova: { name: 'One-way ANOVA', desc: 'Compare means across multiple groups', category: 'Difference tests' },
  chisquare: { name: 'Chi-square test', desc: 'Test independence of two categorical variables', category: 'Difference tests' },
  correlation: { name: 'Correlation', desc: 'Linear association between two variables', category: 'Relationship' },
  regression: { name: 'Linear regression', desc: 'Model a dependent variable from predictors', category: 'Relationship' },
  reliability: { name: 'Reliability', desc: "Cronbach's alpha for a scale", category: 'Survey' },
  efa: { name: 'Exploratory factor analysis', desc: 'KMO, Bartlett and factor loadings', category: 'Survey' },
  cfa: { name: 'Confirmatory factor analysis', desc: 'Test the factor structure of a scale', category: 'Survey' },
  cvi: { name: 'Content validity index', desc: 'I-CVI, S-CVI and modified kappa from expert ratings', category: 'Survey' },
  harman: { name: 'Harman single-factor test', desc: 'Unrotated PCA for common method bias', category: 'Survey' },
  ttest_one: { name: 'One-sample t-test', desc: 'Test a sample mean against a value', category: 'Difference tests' },
  normality: { name: 'Normality test', desc: 'Shapiro-Wilk test for normality', category: 'Basic' },
  nonparametric: { name: 'Nonparametric test', desc: 'Mann-Whitney U when normality fails', category: 'Difference tests' },
  frequency: { name: 'Frequency', desc: 'Counts and percentages of categories', category: 'Basic' },
  summary_by: { name: 'Summary by group', desc: 'Group-wise means and SDs', category: 'Basic' },
  // v0.3.2 因果链五方法
  mediation: { name: 'Mediation analysis', desc: 'Indirect effect of X on Y through M with bootstrap percentile CI', category: 'Causal' },
  moderation: { name: 'Moderation analysis', desc: 'Interaction of X and W on Y, ΔR² and simple slopes', category: 'Causal' },
  moderated_mediation: { name: 'Moderated mediation', desc: 'W moderates the X→M path: index of moderated mediation', category: 'Causal' },
  path_analysis: { name: 'Path analysis', desc: 'Equation-by-equation OLS with direct / indirect / total effects', category: 'Causal' },
  sem: { name: 'Structural equation modelling', desc: 'Joint ML estimation of measurement and structural models', category: 'Causal' }
}

/**
 * 解析 SEM 的「因子结构」文本 → `Record<因子名, 指标[]>`。
 *
 * 输入形如 `F1: i1, i2; F2: i3, i4`：
 *   - 顶层用分号分隔因子，`:` 或中文全角 `：` 分隔因子名与指标；
 *   - 指标之间用半角或全角逗号分隔，两端空白剔除、空项丢弃；
 *   - **同名因子合并**而不是覆盖：`F1: i1, i2; F1: i3` 得到 `F1: [i1, i2, i3]`。
 *     早期版本直接赋值，第二块会静默吃掉第一块（用户少填的指标不会报错，
 *     SEM 只是拟合了一个指标更少的模型）——正是 v0.3.2 要消灭的静默失败。
 *
 * 任何解析不出来的片段都**直接丢弃**（返回空对象的一部分），而不是猜一个默认因子名：
 * 猜错的因子结构会静默产出一份看起来正常的 SEM 结果。
 * 完全解析不出因子时由 `canProceed()` 拦下，用户看到的是「还不能开始」。
 */
function parseItemsByFactor(input: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const block of input.split(/[;；]/)) {
    const seg = block.trim()
    if (!seg) continue
    const idx = seg.search(/[:：]/)
    // idx <= 0 表示没有冒号，或因子名为空（`": i1, i2"`）
    if (idx <= 0) continue
    const factor = seg.slice(0, idx).trim()
    const items = seg
      .slice(idx + 1)
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!factor || items.length === 0) continue
    // 同名因子合并、指标去重（保留首次出现的顺序）。
    // 块内重复（`F1: i1, i1, i2`）与跨块重复（`F1: i1, i2; F1: i3`）都要处理：
    // 重复指标会让 R 端的测量模型矩阵出现重复列，拟合失败或载荷错位。
    const merged = out[factor] ?? []
    for (const item of items) {
      if (!merged.includes(item)) merged.push(item)
    }
    out[factor] = merged
  }
  return out
}

export default function WizardPage() {
  const { t } = useTranslation()
  const {
    dataset,
    hasData,
    datasetFingerprint,
    getNumericColumns,
    getStringColumns,
    getAllColumns,
    pendingSelection,
    requestSelection,
    consumeSelection
  } = useData()
  const { isConfigured } = useAI()
  const { steps, addStep, appendPlot, hydrated: stepsHydrated } = useAnalysisSteps()

  const [step, setStep] = useState<WizardStep>('select')
  const [selectedMethod, setSelectedMethod] = useState<AnalysisMethod | null>(null)
  /** v0.3.7 / T50：当前结果页对应的 AnalysisStep（步骤卡片 / 报告用） */
  const [currentStepId, setCurrentStepId] = useState<string | null>(null)
  /** v0.3.7 / T54：执行前统计前提校验结果（非空 = 拦截，不执行） */
  const [preconditionIssues, setPreconditionIssues] = useState<PreconditionIssue[]>([])
  const [depVars, setDepVars] = useState<string[]>([])
  const [groupVar, setGroupVar] = useState<string>('')
  const [mu, setMu] = useState<number>(0) // S9: 单样本 t 检验的检验值
  /** 相关分析的相关系数类型（v0.2.6：Spearman 此前在后端已支持但 UI 无法选择） */
  const [correlationMethod, setCorrelationMethod] = useState<'pearson' | 'spearman'>('pearson')
  /** CFA 的因子数（v0.3.1：auto = 由 EFA 特征值 > 1 自动判定；'1'..'4' 为强制指定） */
  const [cfaFactors, setCfaFactors] = useState<string>('auto')
  /**
   * 具名变量角色 → 变量名（v0.3.2）。
   *
   * 键是 `METHODS[].roles[].id`（'x' / 'm' / 'y' / 'w'），值是列名。
   * **这是 v0.3.2 的核心改造**：中介/调节类方法里变量含义由角色决定，不能靠位置。
   * `M = aX + e ; Y = c'X + bM + e` 中交换 X 与 M 会得到完全不同的模型，
   * 且错了不会报错——只会静默输出一个含义相反的结论。
   */
  const [roleVars, setRoleVars] = useState<Record<string, string>>({})
  /** `textInputs` 的文本参数（路径分析的路径列表、SEM 的因子结构与结构路径） */
  const [textValues, setTextValues] = useState<Record<string, string>>({})
  const [, setIsExecuting] = useState(false)
  /** v0.3.8 / T105：当前向导 R 运行的 runId（用于「停止 R」） */
  const [runningRunId, setRunningRunId] = useState<string | null>(null)
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [interpretation, setInterpretation] = useState<string>('')
  const [interpretLoading, setInterpretLoading] = useState(false)
  /** 应用推荐预选时的问题提示（列不存在 / 角色缺失等），由用户手动关闭 */
  const [selectionWarnings, setSelectionWarnings] = useState<SelectionWarning[]>([])

  /**
   * T54：用户一改动选择（变量 / 分组 / 角色 / 选项），上一次的「执行前检查未通过」面板即视为过期。
   * 否则把分组从 3 水平改回 2 水平后，旧的「t 检验只能比较 2 组」仍挂在页面上直到再次点开始。
   * 拦截发生在 handleExecute 内且此时依赖未变，因此不会把刚产生的 issue 立刻清掉。
   */
  useEffect(() => {
    setPreconditionIssues([])
  }, [depVars, groupVar, roleVars, textValues, correlationMethod, cfaFactors, mu, selectedMethod?.id])

  const resetWizard = useCallback(() => {
    setStep('select')
    setSelectedMethod(null)
    setDepVars([])
    setGroupVar('')
    setRoleVars({})
    setTextValues({})
    setResult(null)
    setInterpretation('')
    setCurrentStepId(null)
    setPreconditionIssues([])
  }, [])

  // ── v0.3.8 / T106：恢复上次向导结果（仅当会话记录了 wizardStepId 且对应 step 已恢复）──
  const wizardRestoreRef = useRef(false)
  const [wizardHydrated, setWizardHydrated] = useState(false)
  useEffect(() => {
    if (!stepsHydrated || wizardRestoreRef.current) return
    wizardRestoreRef.current = true
    let cancelled = false
    void loadSession().then((snap) => {
      if (cancelled) return
      const id = typeof snap?.wizardStepId === 'string' ? snap.wizardStepId : ''
      if (id) {
        const found = steps.find((s) => s.id === id)
        const method = found ? METHODS.find((m) => m.id === found.method) : undefined
        if (found && method) {
          setSelectedMethod(method)
          setCurrentStepId(found.id)
          setResult({
            success: found.success,
            output: found.result,
            tables: [],
            plots: [],
            errors: found.errors,
            warnings: found.warnings,
            cancelled: found.cancelled
          })
          setInterpretation(found.interpretation || '')
          setPreconditionIssues([])
          setStep('result')
        }
      }
      setWizardHydrated(true)
    })
    return () => {
      cancelled = true
    }
  }, [stepsHydrated, steps])

  // 持久化「当前结果页对应的步骤」——刷新/重启后可恢复到同一结果页
  useEffect(() => {
    if (!wizardHydrated) return
    void patchSession({ wizardStepId: currentStepId }).catch(() => {
      /* 自动保存失败不打断向导 */
    })
  }, [wizardHydrated, currentStepId])

  // 清空会话（ChatPage 的「清空会话」）时重置向导页状态
  useEffect(() => {
    const onCleared = () => {
      wizardRestoreRef.current = true
      resetWizard()
    }
    window.addEventListener('rwb:session-cleared', onCleared)
    return () => window.removeEventListener('rwb:session-cleared', onCleared)
  }, [resetWizard])

  const handleSelectMethod = (method: AnalysisMethod) => {
    setSelectedMethod(method)
    setDepVars([])
    setGroupVar('')
    setRoleVars({})
    setTextValues({})
    setSelectionWarnings([])
    setPreconditionIssues([])
    setStep('configure')
  }

  /**
   * 消费「推荐 → 向导」的预选请求（v0.3.5 / T73）。
   *
   * ── 为什么用 useEffect 而不是直接把 selection 当初始 state ──
   * 向导页是**常驻挂载**的（App 用 display 切换页面，不卸载），所以它在
   * 数据页点推荐时根本不会重新挂载，读不到新的 initial state。
   * 必须监听 `pendingSelection` 的变化并主动应用。
   *
   * ── 为什么消费完立刻清空 ──
   * 不清空的话，用户手动改了变量之后，任何一次 re-render（或切页回来）
   * 都会重新套用那份建议，把用户的手动修改冲掉——表现为"改了又变回去"。
   *
   * 真正的状态换算全部交给 `applySelectionToWizard()`（纯函数、可单测），
   * 这里只做 state 赋值，不写任何判断逻辑。
   */
  useEffect(() => {
    if (!pendingSelection) return
    const available = dataset?.headers ?? []
    const patch = applySelectionToWizard(pendingSelection, available)
    if (patch.method) {
      setSelectedMethod(patch.method)
      setDepVars(patch.depVars)
      setRoleVars(patch.roleVars)
      setTextValues(patch.textValues)
      setGroupVar(patch.groupVar)
      setResult(null)
      setInterpretation('')
      setCurrentStepId(null)
      setPreconditionIssues([])
      setStep(patch.step)
    }
    setSelectionWarnings(patch.warnings)
    consumeSelection()
  }, [pendingSelection, dataset, consumeSelection])

  /**
   * 推荐面板点「用这个方法分析」→ 写入 DataContext 通道。
   *
   * 向导页自己发起的推荐不需要切页（已经在这一页），写入后上面的 effect
   * 会在下一轮渲染消费它，因此走的是**和从数据页跳转完全同一条路径**。
   * 这一点很重要：如果这里改成直接 setState，就会存在两套应用逻辑，
   * 而其中一套（从数据页来的那条）恰恰是不常被走到的、最容易腐坏的那条。
   */
  const handleApplyRecommendation = (selection: {
    methodId: string
    variables: string[]
    roles?: Record<string, string>
    texts?: Record<string, string>
    groupVar?: string
  }) => {
    requestSelection({
      methodId: selection.methodId,
      variables: selection.variables,
      roles: selection.roles,
      texts: selection.texts,
      groupVar: selection.groupVar
    })
  }

  const toggleVar = (varName: string) => {
    setDepVars((prev) =>
      prev.includes(varName) ? prev.filter((v) => v !== varName) : [...prev, varName]
    )
  }

  /** 具名角色选择：同一角色重复点同一变量 = 取消该角色（不做「已选则忽略」的静默行为） */
  const setRoleVar = (roleId: string, varName: string) => {
    setRoleVars((prev) => {
      const next = { ...prev }
      if (next[roleId] === varName) delete next[roleId]
      else next[roleId] = varName
      return next
    })
  }

  const setTextValue = (id: string, value: string) => {
    setTextValues((prev) => ({ ...prev, [id]: value }))
  }

  /**
   * 角色 id → 该角色选中的变量名；未选返回空串。
   *
   * 只对声明了 `roles` 的方法有意义。未声明的方法不会调用它
   * （进入配置页时 `roleVars` 已清空，两套语义不会混用）。
   */
  const roleValue = (roleId: string): string => roleVars[roleId] ?? ''

  /**
   * 能否进入「开始分析」。
   *
   * 三条互斥的变量口径（v0.3.2 起）：
   *   1. 声明 `roles` → 每个角色都必须选中（角色数即变量数，minVars/maxVars 不参与）；
   *   2. 否则照旧按 `depVars.length >= minVars` + `needsGroup`；
   *   3. 最后统一校验必填的 `textInputs` 非空。
   *
   * 第 1 条是硬约束：**不允许**用"已选够 3 个变量"来放行中介分析，
   * 那正是"看起来正常、含义相反"的静默错误来源。
   */
  const canProceed = (): boolean => {
    if (!selectedMethod) return false
    if (selectedMethod.roles && selectedMethod.roles.length > 0) {
      const allRolesFilled = selectedMethod.roles.every((r) => Boolean(roleValue(r.id)))
      if (!allRolesFilled) return false
    } else {
      if (depVars.length < selectedMethod.minVars) return false
      if (selectedMethod.needsGroup && !groupVar) return false
    }
    // 必填 textInputs：只校验"非空"，不校验格式——格式错误由 R 端给出可操作报错，
    // 在这里用正则猜一遍只会把合法输入（全角符号、多余空格）挡在外面。
    for (const ti of selectedMethod.textInputs ?? []) {
      if (!textValues[ti.id]?.trim()) return false
    }
    // 例外：SEM 的因子结构必须**至少解析出一个因子**才放行。
    // 只判"非空"不够——用户填了 `F1`（漏冒号）时文本非空但解析结果为空对象，
    // 那会生成一份测量模型为空的 R 代码。这里宁可先不许开始。
    if (selectedMethod.id === 'sem') {
      const parsed = parseItemsByFactor(textValues['itemsByFactor'] ?? '')
      if (Object.keys(parsed).length === 0) return false
    }
    return true
  }

  const handleExecute = async (allowOverride = false) => {
    if (!selectedMethod || !dataset) return

    // T54 + T111：执行前统计前提校验。
    //   - 默认：有 issue 就**不执行**（留在配置页展示原因与替代建议）；
    //   - T111：若**全部** issue 都是可覆盖的软提示（expectedFrequencyLow / logisticSmallClass），
    //     用户显式点「了解风险，仍要运行」时 `allowOverride=true` 才继续；含任何硬阻断则永远不放行。
    const issues = checkPreconditions({
      methodId: selectedMethod.id,
      columns: dataset.columnInfo,
      rows: dataset.rows,
      depVars,
      groupVar: groupVar || undefined,
      roleVars,
      options: { correlationMethod, cfaFactors, mu: String(mu) },
      textValues
    })
    setPreconditionIssues(issues)
    if (issues.length > 0 && !(allowOverride && canOverrideIssues(issues))) return

    // T111 / T101：记录覆盖了哪些软提示 + 前提校验快照（passed 仍为 false，不伪装成通过）
    const overrideKeys = issues.length > 0 ? issues.map((issue) => issue.key) : undefined
    const precheck: StepPrecheck =
      issues.length === 0
        ? { methodKnown: true, checked: true, passed: true }
        : { methodKnown: true, checked: true, passed: false, issueKeys: overrideKeys }

    // T101：方案编号 + 数据指纹（用于续写 / 报告校验）
    const planId = createPlanId(selectedMethod.id)
    const datasetFp = datasetFingerprint ?? undefined
    const datasetName = dataset.dataset?.name

    setStep('execute')
    setIsExecuting(true)

    // T50：把向导页的结构化选择固化为 step.params（chat 路径没有这些）
    const optionValues: Record<string, string> = {}
    if (selectedMethod.id === 'correlation') optionValues.correlationMethod = correlationMethod
    if (selectedMethod.id === 'cfa') optionValues.cfaFactors = cfaFactors
    if (selectedMethod.id === 'ttest_one') optionValues.mu = String(mu)
    const stepParams: StepParams = {
      variables: depVars.length > 0 ? [...depVars] : undefined,
      groupVar: groupVar || undefined,
      roles: Object.keys(roleVars).length > 0 ? { ...roleVars } : undefined,
      options: Object.keys(optionValues).length > 0 ? optionValues : undefined,
      texts: Object.keys(textValues).length > 0 ? { ...textValues } : undefined
    }

    // 生成 CSV 数据，通过 IPC 传入主进程写入临时文件（修复 #3）
    const csv = datasetToCSV(dataset.headers, dataset.rows)
    const dataFile = 'data.csv'

    let code = ''
    const method = selectedMethod.id

    // 生成器分发表：新增方法只需在此注册一行，避免 13 分支 if-else 链
    // （v0.2.6 技术债 #1：长 if-else 链是新增方法时的回归高发点）
    const generators: Record<string, () => string> = {
      descriptive: () => RService.descriptiveCode(depVars, dataFile),
      ttest_independent: () => RService.tTestIndependentCode(depVars[0], groupVar, dataFile),
      ttest_paired: () => RService.tTestPairedCode(depVars[0], depVars[1], dataFile),
      ttest_one: () => RService.tTestOneSampleCode(depVars[0], mu, dataFile),
      anova: () => RService.anovaCode(depVars[0], groupVar, dataFile),
      chisquare: () => RService.chiSquareCode(depVars[0], depVars[1], dataFile),
      correlation: () => RService.correlationCode(depVars[0], depVars[1], correlationMethod, dataFile),
      regression: () => RService.regressionCode(depVars[0], depVars.slice(1), dataFile),
      reliability: () => RService.reliabilityCode(depVars, dataFile),
      efa: () => RService.efaCode(depVars, undefined, dataFile),
      cfa: () => RService.cfaCode(depVars, cfaFactors === 'auto' ? undefined : Number(cfaFactors), dataFile),
      cvi: () => RService.cviCode(depVars, dataFile),
      harman: () => RService.harmanCode(depVars, dataFile),
      normality: () => RService.normalityTestCode(depVars, dataFile),
      nonparametric: () => RService.nonparametricCode(depVars[0], groupVar, dataFile),
      frequency: () => RService.frequencyCode(depVars, dataFile),
      summary_by: () => RService.summaryByCode(groupVar, depVars[0], dataFile),
      // v0.3.2 因果链：变量按**角色**取值（roleVars['x'] 等），不再靠 depVars 的位置。
      // 下面五行必须保持单行 —— method-registry.test.ts 用正则逐行静态解析这张表。
      mediation: () => RService.mediationCode(roleValue('x'), roleValue('m'), roleValue('y'), dataFile),
      moderation: () => RService.moderationCode(roleValue('x'), roleValue('w'), roleValue('y'), dataFile),
      moderated_mediation: () => RService.moderatedMediationCode(roleValue('x'), roleValue('m'), roleValue('y'), roleValue('w'), dataFile),
      path_analysis: () => RService.pathAnalysisCode(depVars, textValues['pathSpec'] ?? '', dataFile),
      sem: () => RService.semCode(parseItemsByFactor(textValues['itemsByFactor'] ?? ''), textValues['structure'] ?? '', dataFile),
      // v0.3.4：层次回归用 textValues['blockSpec'] 传区块规格（形如 "x1,x2 | x3,x4"）
      hierarchical_regression: () => RService.hierarchicalRegressionCode(depVars[0], textValues['blockSpec'] ?? '', dataFile),
      // v0.3.4：Logistic 回归，depVars[0] 为因变量，其余为自变量
      logistic_regression: () => RService.logisticRegressionCode(depVars[0], depVars.slice(1), dataFile)
    }
    const generate = generators[method]
    code = generate ? generate() : ''

    if (!code) {
      const failed: AnalysisResult = {
        success: false,
        output: '',
        tables: [],
        plots: [],
        errors: [t('wizard.noGenerator', { method })],
        warnings: []
      }
      setResult(failed)
      const step = createAnalysisStep({
        source: 'wizard',
        method,
        params: stepParams,
        planId,
        datasetFingerprint: datasetFp,
        datasetName,
        precheck,
        preconditionOverrides: overrideKeys,
        success: false,
        errors: failed.errors
      })
      addStep(step)
      setCurrentStepId(step.id)
      setIsExecuting(false)
      setStep('result')
      return
    }

    // T105：传入 runId 以支持「停止 R」；向导生成器代码不经过 AI 高危扫描（不传 guard）
    const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    setRunningRunId(runId)
    let execResult: AnalysisResult
    try {
      // 通过 IPC 传递 CSV，不在代码中内嵌（修复 #3）
      execResult = await RService.execute(code, csv, { runId })
    } catch (err) {
      const message = (err as { message?: string } | null)?.message || String(err)
      execResult = {
        success: false,
        output: '',
        tables: [],
        plots: [],
        errors: [t('chat.executeError', { error: message })],
        warnings: []
      }
    } finally {
      setRunningRunId((cur) => (cur === runId ? null : cur))
    }

    setResult(execResult)
    const wasCancelled = execResult.cancelled === true

    // 自动触发 AI 解读（取消 / 失败不解读）
    const parsed = execResult.success && execResult.output ? parseROutput(execResult.output, parserTranslator) : null
    let interp = ''
    if (!wasCancelled && parsed && parsed.tables.length > 0 && isConfigured) {
      setInterpretLoading(true)
      try {
        interp = await generateInterpretation(parsed)
        setInterpretation(interp)
      } catch {
        setInterpretation('')
      } finally {
        setInterpretLoading(false)
      }
    }

    // T50：记录一个 AnalysisStep（失败 / 取消也记录 —— 用户可查看原因，下一轮/报告可追溯）
    const step = createAnalysisStep({
      source: 'wizard',
      method,
      params: stepParams,
      planId,
      datasetFingerprint: datasetFp,
      datasetName,
      precheck,
      preconditionOverrides: overrideKeys,
      cancelled: wasCancelled || undefined,
      rCode: code,
      result: execResult.output,
      success: execResult.success,
      errors: execResult.errors,
      warnings: execResult.warnings ?? [],
      tables: parsed?.tables ?? [],
      diagnostics: parsed?.diagnostics ?? [],
      keyValues: parsed?.keyValues ?? {},
      interpretation: interp || undefined
    })
    addStep(step)
    setCurrentStepId(step.id)

    setIsExecuting(false)
    setStep('result')
  }

  /** T105：停止正在运行的向导 R 任务 */
  const handleStopR = async () => {
    if (!runningRunId) return
    try {
      await window.api?.r?.cancel(runningRunId)
    } catch {
      /* 竞态：任务可能刚好结束；最终状态由 handleExecute 的结果更新 */
    }
  }

  // 获取可选变量列表
  const getAvailableVars = (): string[] => {
    if (!selectedMethod) return []
    if (selectedMethod.varType === 'numeric') return getNumericColumns()
    if (selectedMethod.varType === 'string') return getStringColumns()
    return getAllColumns()
  }

  // 按类别分组方法（技术债 #2：原实现每次渲染重复计算，改为 useMemo）
  const categories = useMemo(
    () =>
      METHODS.reduce<Record<string, AnalysisMethod[]>>((acc, m) => {
        if (!acc[m.category]) acc[m.category] = []
        acc[m.category].push(m)
        return acc
      }, {}),
    []
  )

  /** v0.3.7：当前结果页对应的 AnalysisStep（T51 卡片；T53 报告从 steps 里选它） */
  const currentStep = steps.find((s) => s.id === currentStepId) ?? null
  /** v0.3.8 / T101：当前结果是否基于旧数据（不匹配当前数据集指纹） */
  const currentStepStale = currentStep ? isStepStale(currentStep, datasetFingerprint) : false
  /** v0.3.8 / T111：全部问题均可覆盖时才给「了解风险，仍要运行」出口 */
  const softOnly = canOverrideIssues(preconditionIssues)
  const overrideRiskKeys: string[] = []
  for (const issue of preconditionIssues) {
    if (issue.key === 'precondition.expectedFrequencyLow') {
      overrideRiskKeys.push('wizard.precondition.overrideRisk.expectedFrequencyLow')
      if (issue.suggestionKey === 'precondition.expectedFrequencyLow.fisherSuggestion') {
        overrideRiskKeys.push('wizard.precondition.overrideRisk.expectedFrequencyLow.fisher')
      }
    } else if (issue.key === 'precondition.logisticSmallClass') {
      overrideRiskKeys.push('wizard.precondition.overrideRisk.logisticSmallClass')
    }
  }
  const uniqueOverrideRiskKeys = [...new Set(overrideRiskKeys)]

  /**
   * 传给 `PlotViewer` 的变量列表（v0.3.2）。
   *
   * - 具名角色方法：按 `roles` 的声明顺序取各角色选中的变量 —— 顺序有意义（x→m→y），
   *   与生成器拿到的角色一致，图表侧的散点/折线才不会张冠李戴；
   * - 其余方法：沿用位置式的 `depVars`。
   *
   * 放在结果页渲染前计算，避免在 JSX 里写三目嵌套（也便于上面 `chartVars.length > 0` 判断）。
   */
  const chartVars = selectedMethod?.roles?.length
    ? selectedMethod.roles.map((r) => roleValue(r.id)).filter(Boolean)
    : depVars

  // 解析方法/描述/类别的本地化文本。
  // 语言包缺键时回退到英文标签（而不是中文 name/description），
  // 否则英文界面会出现中文方法名。
  // 回退键直接用方法 id：nameKey 的末段曾与 id 不一致（chisquare vs chi_square、
  // summary_by vs summary），导致回退静默失效。
  const fallbackFor = (m: AnalysisMethod) => FALLBACK_LABELS[m.id]
  const methodName = (m: AnalysisMethod) =>
    m.nameKey ? t(m.nameKey, { defaultValue: fallbackFor(m)?.name ?? m.name }) : m.name
  const methodDesc = (m: AnalysisMethod) =>
    m.descKey ? t(m.descKey, { defaultValue: fallbackFor(m)?.desc ?? m.description }) : m.description
  const categoryLabel = (c: string, m?: AnalysisMethod) => {
    const fb = m ? fallbackFor(m)?.category : undefined
    return m?.categoryKey ? t(m.categoryKey, { defaultValue: fb ?? c }) : c
  }

  return (
    <div className="wizard-page">
      <div className="page-header">
        <h1>
          📊 {t('wizard.title')}
          {selectedMethod && step !== 'select' && (
            <span style={{ fontWeight: 400, fontSize: 16, color: 'var(--text-secondary)', marginLeft: 12 }}>
              / {selectedMethod.icon} {methodName(selectedMethod)}
            </span>
          )}
        </h1>
        <p>
          {step === 'select' && t('wizard.step.select')}
          {step === 'configure' && t('wizard.step.configure')}
          {step === 'execute' && t('wizard.step.execute')}
          {step === 'result' && t('wizard.step.result')}
        </p>
      </div>

      <div className="page-body">
        {/* v0.3.5 / T73：智能推荐入口。
            放在 select 步骤顶部——这正是用户"不知道选哪个方法"的时刻。
            onApply 走 DataContext 通道，与从数据页跳转完全同一条路径。 */}
        {step === 'select' && hasData && (
          <MethodRecommend onApply={handleApplyRecommendation} variant="card" />
        )}

        {/* 预选警告（列不存在 / 角色缺失等）：绝不静默，必须让用户看到 */}
        {selectionWarnings.length > 0 && step === 'configure' && (
          <div
            style={{
              background: 'var(--warning-bg)',
              border: '1px solid var(--warning)',
              borderRadius: 'var(--radius-md)',
              padding: 12,
              marginBottom: 16,
              fontSize: 13
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
              <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
                {selectionWarnings.map((w, i) => {
                  const d = describeWarning(w)
                  return <li key={`${w.kind}-${i}`}>{t(d.key, d.params)}</li>
                })}
              </ul>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setSelectionWarnings([])}
                style={{ flexShrink: 0 }}
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* 步骤 1：选择分析方法 */}
        {step === 'select' && (
          <div className="animate-fade-in">
            {!hasData && (
              <div
                style={{
                  background: 'var(--warning-bg)',
                  border: '1px solid var(--warning)',
                  borderRadius: 'var(--radius-md)',
                  padding: 12,
                  marginBottom: 20,
                  fontSize: 13
                }}
              >
                ⚠️ {t('wizard.noData')}
              </div>
            )}
            {Object.entries(categories).map(([cat, methods]) => (
              <div key={cat} style={{ marginBottom: 28 }}>
                <h3 style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  {categoryLabel(cat, methods[0])}
                </h3>
                <div className="wizard-grid">
                  {methods.map((m) => (
                    <div
                      key={m.id}
                      className={`wizard-card ${selectedMethod?.id === m.id ? 'active' : ''}`}
                      onClick={() => handleSelectMethod(m)}
                      style={{ opacity: hasData ? 1 : 0.6 }}
                    >
                      <div className="wizard-card-icon">{m.icon}</div>
                      <div className="wizard-card-name">{methodName(m)}</div>
                      <div className="wizard-card-desc">{methodDesc(m)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 步骤 2：配置变量 */}
        {step === 'configure' && selectedMethod && (
          <div className="animate-slide-up">
            <button className="btn btn-ghost btn-sm" onClick={resetWizard} style={{ marginBottom: 16 }}>
              {/* 箭头由 i18n 文案自带（"← 返回选择"），不要在代码里重复硬编码 */}
              {t('wizard.backToSelect')}
            </button>

            {/* v0.3.2：声明了 roles 的方法按**角色**渲染，每个角色独立一块选择区。
                未声明的（含路径分析 / SEM 这类同质节点方法）走下面原有的位置式选择区。 */}
            {selectedMethod.roles && selectedMethod.roles.length > 0 ? (
              <>
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                    {t('wizard.roles.title')}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>
                    {t('wizard.roles.desc')}
                  </div>
                </div>
                {selectedMethod.roles.map((role) => {
                  const candidates =
                    role.varType === 'numeric' ? getNumericColumns() : getStringColumns()
                  const chosen = roleValue(role.id)
                  // 同一变量不能被两个角色同时占用：x 与 m 取了同一列，
                  // 中介模型就退化成"X 中介 X"，同样是不报错的静默错配。
                  // 已被**其他**角色占用的列渲染为禁用，点不动（先在原角色取消即可腾出）。
                  const takenByOthers = new Set(
                    selectedMethod.roles!
                      .filter((r) => r.id !== role.id)
                      .map((r) => roleValue(r.id))
                      .filter(Boolean)
                  )
                  return (
                    <div className="var-section" key={role.id}>
                      <div className="var-section-title">
                        {t(role.labelKey, { defaultValue: role.label })}
                      </div>
                      <div className="var-section-desc">
                        {role.descKey
                          ? t(role.descKey, { defaultValue: role.desc ?? '' })
                          : role.desc}
                      </div>
                      <div className="var-tags">
                        {candidates.map((v) => {
                          const taken = takenByOthers.has(v) && chosen !== v
                          return (
                            <span
                              key={v}
                              className={`var-tag ${chosen === v ? 'selected' : ''} ${taken ? 'disabled' : ''}`}
                              title={taken ? t('wizard.role.taken') : undefined}
                              onClick={() => {
                                if (!taken) setRoleVar(role.id, v)
                              }}
                            >
                              {v}
                            </span>
                          )
                        })}
                        {candidates.length === 0 && (
                          <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>
                            {t('wizard.noVarMatch')}
                          </span>
                        )}
                      </div>
                      <div className="var-count">
                        {chosen
                          ? t('wizard.role.selected', { name: chosen })
                          : t('wizard.role.unselected')}
                      </div>
                    </div>
                  )
                })}
              </>
            ) : (
              <div className="var-section">
                <div className="var-section-title">
                  {selectedMethod.needsGroup ? '选择因变量（数值型）' : `选择变量（${selectedMethod.minVars === selectedMethod.maxVars ? `选${selectedMethod.minVars}个` : `至少选${selectedMethod.minVars}个`}）`}
                </div>
                <div className="var-section-desc">
                  {selectedMethod.id === 'regression'
                    ? t('wizard.depVarHint')
                    : selectedMethod.id === 'ttest_paired'
                    ? t('wizard.pairedHint')
                    : selectedMethod.id === 'correlation'
                    ? t('wizard.corrHint')
                    : t('wizard.clickSelect')}
                </div>
                <div className="var-tags">
                  {getAvailableVars().map((v) => (
                    <span
                      key={v}
                      className={`var-tag ${depVars.includes(v) ? 'selected' : ''} ${!depVars.includes(v) && depVars.length >= selectedMethod.maxVars ? 'disabled' : ''}`}
                      onClick={() => toggleVar(v)}
                    >
                      {v}
                    </span>
                  ))}
                  {getAvailableVars().length === 0 && (
                    <span style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>
                      {t('wizard.noVarMatch')}
                    </span>
                  )}
                </div>
                <div className="var-count">
                  {t('wizard.selectedCount', { selected: depVars.length, max: selectedMethod.maxVars })}
                  {depVars.length > 0 && (
                    <span>：{depVars.join('、')}</span>
                  )}
                </div>
              </div>
            )}

            {selectedMethod.needsGroup && (
              <div className="var-section">
                <div className="var-section-title">{t('wizard.selectGroupVar')}</div>
                <div className="var-section-desc">
                  {t('wizard.selectGroupVar.desc')}
                </div>
                <div className="var-tags">
                  {getStringColumns().map((v) => (
                    <span
                      key={v}
                      className={`var-tag ${groupVar === v ? 'selected' : ''}`}
                      onClick={() => setGroupVar(v)}
                    >
                      {v}
                    </span>
                  ))}
                  {getNumericColumns()
                    .filter((v) => !depVars.includes(v))
                    .map((v) => (
                      <span
                        key={v}
                        className={`var-tag ${groupVar === v ? 'selected' : ''}`}
                        onClick={() => setGroupVar(v)}
                      >
                        {v}
                      </span>
                    ))}
                </div>
                {groupVar && (
                  <div className="var-count">{t('wizard.groupVarLabel', { name: groupVar })}</div>
                )}
              </div>
            )}

            {/* S9: 单样本 t 检验需要指定检验值 */}
            {selectedMethod.id === 'ttest_one' && (
              <div className="var-section">
                <div className="var-section-title">{t('wizard.specifyMu')}</div>
                <div className="var-section-desc">{t('wizard.specifyMu.desc')}</div>
                <input
                  type="number"
                  value={mu}
                  onChange={(e) => setMu(Number(e.target.value))}
                  style={{ width: 200, padding: '6px 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)' }}
                />
              </div>
            )}

            {/* v0.2.6: 相关系数类型选择（后端早已支持 Spearman，此前 UI 无法选择） */}
            {selectedMethod.id === 'correlation' && (
              <div className="var-section">
                <div className="var-section-title">{t('wizard.corrMethod')}</div>
                <div className="var-section-desc">{t('wizard.corrMethod.desc')}</div>
                <div className="var-tags">
                  <span
                    className={`var-tag ${correlationMethod === 'pearson' ? 'selected' : ''}`}
                    onClick={() => setCorrelationMethod('pearson')}
                  >
                    Pearson
                  </span>
                  <span
                    className={`var-tag ${correlationMethod === 'spearman' ? 'selected' : ''}`}
                    onClick={() => setCorrelationMethod('spearman')}
                  >
                    Spearman
                  </span>
                </div>
              </div>
            )}

            {/* v0.3.1: CFA 因子数（auto = 按 Kaiser 准则自动判定） */}
            {selectedMethod.id === 'cfa' && (
              <div className="var-section">
                <div className="var-section-title">{t('wizard.cfaFactors')}</div>
                <div className="var-section-desc">{t('wizard.cfaFactors.desc')}</div>
                <div className="var-tags">
                  {(selectedMethod.options?.find((o) => o.id === 'cfaFactors')?.values ?? []).map(
                    (v) => (
                      <span
                        key={v.value}
                        className={`var-tag ${cfaFactors === v.value ? 'selected' : ''}`}
                        onClick={() => setCfaFactors(v.value)}
                      >
                        {t(v.labelKey, { defaultValue: v.label })}
                      </span>
                    )
                  )}
                </div>
              </div>
            )}

            {/* v0.3.2：文本型结构参数（路径列表 / SEM 因子结构与结构路径）。
                这类结构无法用枚举表达，只能让用户填文本；值为空时 canProceed() 拦下。 */}
            {(selectedMethod.textInputs ?? []).map((ti) => (
              <div className="var-section" key={ti.id}>
                <div className="var-section-title">
                  {t(ti.labelKey, { defaultValue: ti.label })}
                </div>
                {ti.descKey && (
                  <div className="var-section-desc">
                    {t(ti.descKey, { defaultValue: ti.desc ?? '' })}
                  </div>
                )}
                <input
                  type="text"
                  value={textValues[ti.id] ?? ''}
                  placeholder={ti.placeholder}
                  onChange={(e) => setTextValue(ti.id, e.target.value)}
                  style={{
                    width: '100%',
                    maxWidth: 520,
                    padding: '6px 12px',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)'
                  }}
                />
              </div>
            ))}

            {/* T54 / T111：执行前统计前提校验
                - 默认拦截：显示原因 + 替代建议，不执行；
                - 全部为可覆盖软提示时：显示风险说明 +「了解风险，仍要运行」；
                - 含硬阻断时：沿用「未通过」，不提供任何绕过入口。 */}
            {preconditionIssues.length > 0 && (
              <div
                role="alert"
                style={{
                  background: 'var(--warning-bg)',
                  border: '1px solid var(--warning)',
                  borderRadius: 'var(--radius-md)',
                  padding: 12,
                  marginBottom: 16,
                  fontSize: 13
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 6 }}>
                  ⚠️ {softOnly ? t('wizard.precondition.titleSoft') : t('wizard.precondition.title')}
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
                  {preconditionIssues.map((issue, i) => (
                    <li key={`${issue.key}-${i}`}>
                      {t(issue.key, issue.params)}
                      {issue.suggestionKey && (
                        <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                          💡 {t(issue.suggestionKey, issue.suggestionParams)}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {softOnly && (
                  <div role="note" style={{ marginTop: 8, fontSize: 12 }}>
                    <div style={{ fontWeight: 600 }}>⚠️ {t('wizard.precondition.overrideRisk.title')}</div>
                    <ul style={{ margin: '4px 0', paddingLeft: 18, lineHeight: 1.7 }}>
                      {uniqueOverrideRiskKeys.map((key) => (
                        <li key={key}>{t(key)}</li>
                      ))}
                    </ul>
                    <div style={{ color: 'var(--text-secondary)', marginBottom: 8 }}>
                      {t('wizard.precondition.overrideHint')}
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handleExecute(true)}
                      >
                        ⚠️ {t('wizard.precondition.overrideButton')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setPreconditionIssues([])}
                      >
                        {t('wizard.precondition.overrideBack')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 12 }}>
              <button
                className="btn btn-primary btn-lg"
                onClick={() => handleExecute()}
                disabled={!canProceed()}
              >
                🚀 {t('wizard.start')}
              </button>
              <button className="btn btn-ghost" onClick={resetWizard}>
                {t('wizard.cancel')}
              </button>
            </div>
          </div>
        )}

        {/* 步骤 3：执行中 */}
        {step === 'execute' && (
          <div className="empty-state animate-fade-in">
            <div style={{ fontSize: 48, marginBottom: 16, animation: 'spin 1s linear infinite' }}>⏳</div>
            <div className="empty-state-text">{t('wizard.executing', { name: selectedMethod ? methodName(selectedMethod) : '' })}</div>
            <div className="empty-state-hint">{t('wizard.executingHint')}</div>
            {runningRunId && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ marginTop: 14 }}
                onClick={() => void handleStopR()}
              >
                ⏹️ {t('chat.stopR')}
              </button>
            )}
          </div>
        )}

        {/* 步骤 4：结果 */}
        {step === 'result' && result && selectedMethod && (
          <div className="animate-slide-up">
            {/* 操作按钮 */}
            <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost btn-sm" onClick={resetWizard}>
                ← {t('wizard.reanalyze')}
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => handleExecute()}>
                🔄 {t('wizard.reexecute')}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const output = result.output || result.errors.join('\n')
                  navigator.clipboard.writeText(output).then(() => alert(t('wizard.copied.raw')))
                }}
              >
                📋 {t('wizard.copyOutput')}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const parsed = parseROutput(result.output || '', parserTranslator)
                  const html = threeLineTableToHTML(parsed.tables, interpretation)
                  const plainText = parsed.tables.map((t) => {
                    const h = t.headers.join('\t')
                    const r = t.rows.map((row) => row.join('\t')).join('\n')
                    return `${t.title}\n${h}\n${r}\n${t.note || ''}`
                  }).join('\n\n') + (interpretation ? '\n\n' + interpretation : '')
                  try {
                    await window.api.clipboard.writeHtml(html, plainText)
                    alert(t('wizard.copied.word'))
                  } catch {
                    navigator.clipboard.writeText(plainText).then(() => alert(t('wizard.copied.plain')))
                  }
                }}
              >
                📄 {t('wizard.copyToWord')}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const parsed = parseROutput(result.output || '', parserTranslator)
                  // 尝试用 OfficeCLI 生成 .docx
                  if (window.api?.officecli) {
                    const cli = await window.api.officecli.detect()
                    if (cli.found) {
                      const savePath = await window.api.dialog.saveFile({
                        defaultName: t('wizard.report.defaultName', { method: methodName(selectedMethod) }),
                        filters: [{ name: t('wizard.report.filterWord'), extensions: ['docx'] }]
                      })
                      if (savePath) {
                        const res = await window.api.officecli.generateDocx({
                          title: t('wizard.report.title', { method: methodName(selectedMethod) }),
                          tables: parsed.tables,
                          interpretation,
                          savePath
                        })
                        if (res.success) {
                          alert(t('wizard.report.saved', { path: res.path }))
                        } else {
                          alert(t('wizard.report.failed', { error: res.error }))
                        }
                      }
                      return
                    }
                  }
                  // 降级：导出 HTML 三线表报告
                  const html = threeLineTableToHTML(parsed.tables, interpretation)
                  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = t('wizard.report.defaultName', { method: methodName(selectedMethod) }).replace('.docx', '.html')
                  a.click()
                  URL.revokeObjectURL(url)
                  alert(t('wizard.report.officecliOffline'))
                }}
              >
                📥 {t('wizard.exportReport')}
              </button>
              {/* v0.3.7 / T53：多分析报告（把本次会话里的步骤一起导出为一份 Word，含图表） */}
              <ReportExportButton />
            </div>

            {/* 成功 / 失败 / 已取消 提示（T105：取消不是失败，用 warning 色而非 error） */}
            <div
              style={{
                background: result.success
                  ? 'var(--success-bg)'
                  : result.cancelled
                    ? 'var(--warning-bg)'
                    : 'var(--error-bg)',
                border: `1px solid ${result.success ? 'var(--success)' : result.cancelled ? 'var(--warning)' : 'var(--error)'}`,
                borderRadius: 'var(--radius-md)',
                padding: 12,
                marginBottom: 16,
                fontSize: 14,
                fontWeight: 500
              }}
            >
              {result.cancelled
                ? `⏹️ ${t('r.cancelled')}`
                : result.success
                  ? t('wizard.analyzeDone')
                  : t('wizard.analyzeFailed')}
            </div>

            {/* T51：工具卡片 —— 参数 / R 代码 / 三线表 / 诊断与警告 / 图表 / AI 解读 / 原始输出
                全部收进一张可展开的卡片（AnalysisStepCard）。PlotViewer 作为 plotSlot 嵌在「图表」区：
                用户选图型 → 生成 → appendPlot 回写 step → 卡片内即时显示（不再重复跑一遍分析/AI 解读）。 */}
            {currentStep && (
              <AnalysisStepCard
                step={currentStep}
                defaultOpen
                stale={currentStepStale}
                currentFingerprint={datasetFingerprint}
                plotSlot={
                  chartVars.length > 0 ? (
                    <PlotViewer
                      methodId={selectedMethod.id}
                      variables={chartVars}
                      groupVar={groupVar || undefined}
                      hideAnalysis
                      onPlot={(plot) => appendPlot(currentStep.id, plot)}
                    />
                  ) : undefined
                }
              />
            )}

            {/* 未配置 AI 时的解读提示（卡片里因此没有解读区块） */}
            {!interpretation && !interpretLoading && result.success && !isConfigured && (
              <div
                style={{
                  background: 'var(--warning-bg)',
                  border: '1px solid var(--warning)',
                  borderRadius: 'var(--radius-md)',
                  padding: 12,
                  marginTop: 16,
                  fontSize: 13
                }}
              >
                💡 {t('wizard.interpretation.hint')}
              </div>
            )}

            {/* v0.3.2：因果链方法的前置提示 —— 中介/调节的前提是测量工具本身站得住 */}
            {selectedMethod && selectedMethod.categoryKey === 'wizard.category.causal' && (
              <div
                style={{
                  background: 'var(--primary-bg)',
                  border: '1px solid var(--primary)',
                  borderRadius: 'var(--radius-md)',
                  padding: 12,
                  marginTop: 16,
                  fontSize: 13
                }}
              >
                💡 {t('wizard.causalHint')}
              </div>
            )}

            {/* 使用提示 */}
            <div
              style={{
                background: 'var(--primary-bg)',
                border: '1px solid var(--primary)',
                borderRadius: 'var(--radius-md)',
                padding: 16,
                marginTop: 16,
                fontSize: 13
              }}
            >
              💡 <strong>{t('common.tip')}:</strong>{t('wizard.tip.copy')}
              {t('wizard.tip.export')}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
