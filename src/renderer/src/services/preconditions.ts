/**
 * T54 统计前提校验（执行前拦截）—— 纯函数模块
 *
 * ── 定位 ──
 * 向导在真正生成 R 代码之前调用 `checkPreconditions(input)`：
 * 返回空数组 = 通过；非空 = 本次选择存在前提问题，**是否放行由调用方决定**。
 * 本模块不 import i18n、不访问 store、不执行 R：只返回 i18n key 与插值参数，
 * 由调用方翻译并展示（key 与中英文案见 `_notes_t54.md`、`_notes_v038_t111_t112.md`）。
 *
 * ── 软 / 硬分级（v0.3.8 / T111）──
 * `PreconditionIssue.overridable` 区分两类问题；**返回语义不变**（有 issue 仍返回非空数组，
 * 不直接执行；是否给「了解风险，仍要运行」出口由接入层按 `canOverrideIssues()` 决定）：
 *   - `overridable: true`（软提示 / 可覆盖）：对应规则下**生成器会继续执行、只输出统计警告**
 *     的情形。仅两条规则：`expectedFrequencyLow`（卡方期望频数过低，含 2×2 随附 FISHER
 *     的情形）与 `logisticSmallClass`（Logistic 最小类别 <5）。全部 issue 都为 true 时，
 *     接入层可在用户显式确认风险后放行，并把被覆盖的 key 记入 `step.preconditionOverrides`。
 *   - 未设置 / false（硬阻断）：生成器会 stop，或继续只会产出无意义 / 误导性结果；
 *     只要有一条即不得提供「仍要运行」（`canOverrideIssues()` 返回 false）。
 * 混合 hard + soft 时按硬阻断处理。只有以上两条规则会带 `overridable: true`；
 * 新增可覆盖规则必须同时核对生成器确实只 WARN 后继续，并同步测试与文档。
 *
 * ── 口径（重要，改规则前先读）──
 * 1. **缺失值 / 数值判定复用 dataService 的单一真相**：`isMissingValue()` 与
 *    `isNumericLike()`。与 R 端 READ_CSV 的 na.strings（同一组哨兵）一致：
 *    `NA`、空串、`.`、`-999`、`-99` 等算缺失；`99` / `999` 默认是**有效观测**
 *    （SPSS 惯例哨兵只有用户显式勾选后才会在导入层被归一化）。
 * 2. **n 一律指「有效 n」**：
 *    - 逐行删除（listwise）的方法：涉及变量的完整有效行（相关分析取成对有效）；
 *    - 分组方法：先剔除结局或分组缺失的行，再数分组水平 / 每组有效 n（与生成器
 *      `keep <- !is.na(g) & !is.na(y)` 的顺序一致——某组若结局全缺失，R 端看不到它）；
 *    - 描述性 / 频数：按数据行数 `rows.length`（它们允许缺失，逐变量有效 n 由
 *      R 端逐列报告；不因某一列缺失多而误拦整个分析）；
 *    - CVI：按数据行数（行 = 专家）。
 * 3. **阈值与现有生成器的硬 stop 对齐**（否则会出现「预检通过 → R 必然报错」）：
 *    有些生成器的门槛比任务说明里的建议值更严，本模块取**生成器门槛**并在此注明：
 *    - CFA / SEM：n ≥ 100（生成器 `stop("...要求 n >= 100")`；不是 30）；
 *    - Harman：≥ 3 题项且 n ≥ 30（生成器 p<3 / n<30 都会 stop；注册表
 *      harman.minVars=2 与生成器不一致，本模块按生成器拦 2 题项）；
 *    - 中介 / 有调节的中介：n ≥ 50（生成器硬下限；不是 30）；
 *    - 调节：n ≥ 30；路径分析：n ≥ 30；
 *    - Logistic：n ≥ 10（生成器硬下限）**且** n ≥ 自变量数 + 2；
 *    - 层次回归：n ≥ 10 且 n ≥ 自变量数 + 2（后者是 `lm` 留出残差自由度的
 *      必要条件，生成器没显式检查但 n 不足时 ΔF/R² 会变成 NaN）。
 * 4. **不过度严格**（只有明确会失败 / 误导的才阻断）：
 *    - EFA 不采用「n ≥ 2×题项数」的经验法则（会误拦合法分析）；只拦 n < 30
 *      或 n < p+2（相关矩阵满秩、留 1 个残差自由度的技术下限）。低 KMO 等
 *      「适合度不佳但能算」的问题仍交给执行后的 KMO/Bartlett 与诊断提示；
 *    - 描述性 / 频数允许常量列与单类别；`summary_by` 允许某组只有 1 个观测
 *      （生成器会输出 NA 的 SD，不会失败）；
 *    - 配对 t 只要求**差值**非常量，不要求两个变量各自非常量；
 *    - 相关分析不因非正态阻断（Spearman 也走同一入口）。
 * 5. **未知 methodId 返回 []**：本模块不替未知 / 未来方法做假设，宁可不拦。
 * 6. **`min` 参数是本次实际适用的门槛**（例如 EFA 是 `max(30, p+2)`），
 *    不一定等于常量。
 */
import { METHODS, type VariableRole } from '../data/methodRegistry'
import { isMissingValue, isNumericLike } from './dataService'
import { parseBlocks } from './rGenerators/hierarchicalRegression'

export interface PreconditionColumn {
  name: string
  /**
   * `unknown` 来自 dataService 的 `ColumnInfo`（整列全缺失时 analyzeColumns 产出
   * `unknown`）。为了让向导可以直接传 `dataset.columnInfo`，这里接受它：
   * 校验 numeric / string 时，`unknown` 视为「不满足」，相应给出 numericRequired /
   * stringRequired；卡方等按取值判定的方法则由「有效水平为 0」自然拦下。
   */
  type: 'numeric' | 'string' | 'unknown'
}

export interface PreconditionInput {
  methodId: string
  columns: PreconditionColumn[]
  rows: Record<string, unknown>[]
  depVars: string[]
  groupVar?: string
  roleVars?: Record<string, string>
  options?: Record<string, string>
  textValues?: Record<string, string>
}

export interface PreconditionIssue {
  /** i18n key（消息），如 `precondition.sampleTooSmall` */
  key: string
  params?: Record<string, string | number>
  /** 可选：替代建议 i18n key */
  suggestionKey?: string
  suggestionParams?: Record<string, string | number>
  /**
   * 是否属于「用户显式确认风险后仍可继续」的软提示（v0.3.8 / T111）。
   *
   * - `true`：仅 `expectedFrequencyLow`（任意列联表的低期望频数，含 2×2 随附 FISHER 的情形）
   *   与 `logisticSmallClass`（Logistic 最小类别 <5）——生成器在这两种情况下会继续执行、
   *   只输出统计警告。
   * - 省略（等价于 `false`）：硬阻断（生成器会 stop，或结果不可靠 / 无意义），
   *   不得提供「仍要运行」。
   *
   * 本字段**不改变** `checkPreconditions` 的返回语义：有 issue 仍返回非空数组；
   * 是否放行由调用方用 `canOverrideIssues()` 决定。
   */
  overridable?: boolean
}

type Row = Record<string, unknown>
type Params = Record<string, string | number>

/* ══════════════════════════════════════════════════════════════════════
 * 阈值（每条都注明依据；改阈值前请对照生成器）
 * ══════════════════════════════════════════════════════════════════════ */

/** 独立 t / Mann-Whitney / ANOVA：每组至少 2 个有效观测（生成器硬要求） */
const MIN_PER_GROUP = 2
/** 相关分析：至少 3 对有效观测（生成器硬要求） */
const MIN_CORRELATION_N = 3
/** Shapiro-Wilk 的有效样本范围（R `shapiro.test` 要求 3–5000） */
const MIN_NORMALITY_N = 3
const MAX_NORMALITY_N = 5000
/** 信度：至少 2 个题项、2 个有效样本（生成器硬要求） */
const MIN_RELIABILITY_ITEMS = 2
const MIN_RELIABILITY_N = 2
/** EFA 生成器硬下限：n ≥ 30、p ≥ 3 */
const MIN_EFA_N = 30
const MIN_EFA_ITEMS = 3
/** CFA 生成器硬下限：n ≥ 100、p ≥ 3 */
const MIN_CFA_N = 100
const MIN_CFA_ITEMS = 3
/** Harman 生成器硬下限：p ≥ 3、n ≥ 30 */
const MIN_HARMAN_ITEMS = 3
const MIN_HARMAN_N = 30
/** 路径分析 / 调节 / 中介 / 有调节的中介：均取生成器 stop 的硬下限 */
const MIN_PATH_N = 30
const MIN_MODERATION_N = 30
const MIN_MEDIATION_N = 50
const MIN_MODERATED_MEDIATION_N = 50
/** 层次回归 / Logistic 生成器硬下限：n ≥ 10 */
const MIN_HIERARCHICAL_N = 10
const MIN_LOGISTIC_N = 10
/** Logistic 每个因变量类别的最少观测数（生成器只 WARN 后继续；本模块标为可覆盖软提示，见下） */
const MIN_LOGISTIC_CLASS_N = 5
/** 回归（含 Logistic / 层次回归）留残差自由度：n ≥ k + 2（参数 k 个斜率 + 截距） */
const REGRESSION_DF_OVERHEAD = 2
/** 卡方：期望频数 <5 的单元格超过 20%，或存在期望频数 <1 的单元格 → 近似不可靠 */
const CHI_SQUARE_MIN_EXPECTED = 5
const CHI_SQUARE_MAX_NUMERIC_LEVELS = 10
/** SEM 生成器硬下限 n ≥ 100（与 CFA 相同） */
const MIN_SEM_N = 100

/**
 * 各方法最少需要选中的变量数（非 roles 方法）。
 *
 * 默认取生成器硬要求，**不是**照抄注册表 minVars：
 * - harman：生成器要求 p≥3（注册表 minVars=2 会放行 2 题项，随后 R 必然 stop）；
 * - path_analysis：任务口径「至少 2 个变量」（注册表 minVars=3 是 UI 的额外限制）；
 * - hierarchical_regression：只需 1 个因变量，自变量由 blockSpec 给出；
 * - cvi：生成器允许 1 个题项（注册表 minVars=2 是 UI 的限制）；
 * - sem：指标由 itemsByFactor 给出，这里不做 depVars 数量下限（canProceed 仍要求 ≥4）。
 * 真正的「选够变量」由 canProceed() 负责；这里的下限只是防止独立调用时
 * 后续代码访问不存在的 depVars[0]/[1]。
 */
const MIN_SELECTED: Record<string, number> = {
  descriptive: 1,
  ttest_independent: 1,
  ttest_paired: 2,
  ttest_one: 1,
  anova: 1,
  chisquare: 2,
  correlation: 2,
  regression: 2,
  reliability: MIN_RELIABILITY_ITEMS,
  normality: 1,
  nonparametric: 1,
  frequency: 1,
  summary_by: 1,
  efa: MIN_EFA_ITEMS,
  cfa: MIN_CFA_ITEMS,
  cvi: 1,
  harman: MIN_HARMAN_ITEMS,
  path_analysis: 2,
  hierarchical_regression: 1,
  logistic_regression: 2
}

/**
 * 变量承担**不同角色**（位置敏感）的方法：同一变量不能占两个位置。
 * 如配对 t 的两个测量、相关/卡方的两个变量、回归的 DV 与 IV、
 * 路径分析的节点列表。描述性 / 信度 / EFA 等「同质变量列表」不在此列：
 * 它们没有角色冲突（重复选择由 UI 阻止，R 端也会自行报错）。
 */
const DISTINCT_ROLE_METHODS = new Set([
  'ttest_paired',
  'correlation',
  'chisquare',
  'regression',
  'logistic_regression',
  'path_analysis'
])

/* ══════════════════════════════════════════════════════════════════════
 * 小工具：i18n issue 构造
 * ══════════════════════════════════════════════════════════════════════ */

function makeIssue(
  key: string,
  params?: Params,
  suggestionKey?: string,
  suggestionParams?: Params,
  overridable?: boolean
): PreconditionIssue {
  const out: PreconditionIssue = { key }
  if (params) out.params = params
  if (suggestionKey) {
    out.suggestionKey = suggestionKey
    if (suggestionParams) out.suggestionParams = suggestionParams
  }
  // 只有软提示才写字段；硬阻断保持省略，不改变既有 issue 形状（overridable !== true 即硬阻断）
  if (overridable === true) out.overridable = true
  return out
}

function sampleTooSmall(n: number, min: number): PreconditionIssue {
  return makeIssue(
    'precondition.sampleTooSmall',
    { n, min },
    'precondition.sampleTooSmall.suggestion'
  )
}

function groupLevelsTooFew(varName: string, levels: number): PreconditionIssue {
  return makeIssue(
    'precondition.groupLevelsTooFew',
    { var: varName, levels },
    'precondition.groupLevelsTooFew.suggestion'
  )
}

function groupSampleTooSmall(group: string, n: number): PreconditionIssue {
  return makeIssue(
    'precondition.groupSampleTooSmall',
    { group, n, min: MIN_PER_GROUP },
    'precondition.groupSampleTooSmall.suggestion'
  )
}

function duplicateRoleIssue(varName: string): PreconditionIssue {
  return makeIssue('precondition.duplicateRoleVariable', { var: varName })
}

/** 常量列 issues；`completeRows` 必须是已按 listwise 过滤后的有效行 */
function constantIssues(completeRows: Row[], vars: string[]): PreconditionIssue[] {
  return constantVars(completeRows, vars).map((varName) =>
    makeIssue(
      'precondition.constantVariable',
      { var: varName },
      'precondition.constantVariable.suggestion'
    )
  )
}

/* ══════════════════════════════════════════════════════════════════════
 * 小工具：数据口径（与 R 读入 CSV 后的行为对齐）
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 单元格 → 有限数值；缺失或非数值字面量返回 null。
 *
 * 缺失先判（`-999` 虽是 isNumericLike，但按哨兵算缺失），再判数值字面量；
 * 比 `Number(value)` 严格（不会把 true / 0x10 / 空白当成数）。
 */
function validNumeric(value: unknown): number | null {
  if (isMissingValue(value)) return null
  if (!isNumericLike(value)) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * 单元格 → 分组 / 类别键；缺失返回 null。
 *
 * 数值列按数值归一化（`"1.0"` 与 `"1"` 同组，与 R 读入后 `factor()` 的行为一致）；
 * 字符串列保留去空白后的原文。数值列里混入的非数值文本保留原文（R 会把整列
 * 读成字符，`factor()` 仍会把它当一个水平）。
 */
function categoryKey(value: unknown, columnType: string | undefined): string | null {
  if (isMissingValue(value)) return null
  if (columnType === 'numeric') {
    const n = validNumeric(value)
    if (n !== null) return String(n)
  }
  const key = String(value).trim()
  return key === '' ? null : key
}

/** 所有变量都取到有限数值的完整有效行（listwise） */
function completeNumericRows(rows: Row[], vars: string[]): Row[] {
  return rows.filter((row) => vars.every((v) => validNumeric(row[v]) !== null))
}

/** 在完整有效行上取值少于 2 个的变量（常量列） */
function constantVars(completeRows: Row[], vars: string[]): string[] {
  return vars.filter((v) => {
    const distinct = new Set<number>()
    for (const row of completeRows) {
      const n = validNumeric(row[v])
      if (n !== null) distinct.add(n)
    }
    return distinct.size < 2
  })
}

function duplicateNames(names: string[]): string[] {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name)
}

/**
 * 分组方法（t / ANOVA / Mann-Whitney / summary_by）的有效行与各组人数。
 *
 * 顺序与生成器一致：先剔除**结局**缺失，再剔除**分组**缺失，然后数水平。
 * 因此「某组只在结局缺失的行里出现」不会被算作多出来的水平（避免误拦）。
 */
function collectGroupRows(
  rows: Row[],
  outcomeVar: string,
  groupVar: string,
  groupColumnType: string | undefined
): { validRows: Row[]; groups: Map<string, number> } {
  const validRows: Row[] = []
  const groups = new Map<string, number>()
  for (const row of rows) {
    if (validNumeric(row[outcomeVar]) === null) continue
    const key = categoryKey(row[groupVar], groupColumnType)
    if (key === null) continue
    validRows.push(row)
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  return { validRows, groups }
}

/** 相对容差下全部近似相等（用于配对差值：避免十进制小数相减的浮点残渣误判为有变异） */
function allNearlyEqual(values: number[], tolerance = 1e-9): boolean {
  if (values.length < 2) return true
  const first = values[0]
  const scale = Math.max(1, Math.abs(first))
  return values.every((v) => Math.abs(v - first) <= tolerance * scale)
}

/* ══════════════════════════════════════════════════════════════════════
 * 小工具：SEM 因子结构 / 层次回归区块（与既有解析器同口径）
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 解析 SEM 的「因子结构」文本 → 因子列表。
 *
 * ⚠️ 与 `WizardPage.tsx` 的 `parseItemsByFactor()` **逐条同口径**（该函数未导出、
 * 本任务也不改 WizardPage，只能在此镜像；改语义时两处必须同步）：
 *   - 分号（`;` / `；`）分隔因子，`:` / `：` 分隔因子名与指标；
 *   - 指标用 `,` / `，` 分隔，去空白、丢空项；
 *   - 同名因子合并、指标去重（保留首次出现顺序）；
 *   - 解析不出的片段直接丢弃（`idx <= 0` 或指标为空）。
 *
 * 本模块只用它判断「至少解析出 1 个因子」并取出指标名做列存在性 / 数值型 /
 * n / 常量检查；因子数（2–4）、每因子指标数（2–6）、结构路径写法 / 环路等
 * 更深的结构校验仍由 canProceed 与生成器负责（见任务边界）。
 */
function parseSemFactorSpec(input: string): { name: string; items: string[] }[] {
  const factors: { name: string; items: string[] }[] = []
  const indexByName = new Map<string, number>()
  for (const block of input.split(/[;；]/)) {
    const seg = block.trim()
    if (!seg) continue
    const idx = seg.search(/[:：]/)
    if (idx <= 0) continue
    const factor = seg.slice(0, idx).trim()
    const items = seg
      .slice(idx + 1)
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!factor || items.length === 0) continue
    let at = indexByName.get(factor)
    if (at === undefined) {
      at = factors.length
      indexByName.set(factor, at)
      factors.push({ name: factor, items: [] })
    }
    for (const item of items) {
      if (!factors[at].items.includes(item)) factors[at].items.push(item)
    }
  }
  return factors
}

/* ══════════════════════════════════════════════════════════════════════
 * 各方法的数据级规则
 * ══════════════════════════════════════════════════════════════════════ */

function checkRowCountMethod(rows: Row[]): PreconditionIssue[] {
  // 描述性统计 / 频数统计：允许常量列、单类别；只拦「不足 2 行」。
  if (rows.length < 2) return [sampleTooSmall(rows.length, 2)]
  return []
}

function checkNormality(rows: Row[], varName: string): PreconditionIssue[] {
  const values = rows
    .map((row) => validNumeric(row[varName]))
    .filter((v): v is number => v !== null)
  const n = values.length
  if (n < MIN_NORMALITY_N) return [sampleTooSmall(n, MIN_NORMALITY_N)]
  if (n > MAX_NORMALITY_N) {
    return [
      makeIssue(
        'precondition.normalityTooLarge',
        { n, max: MAX_NORMALITY_N },
        'precondition.normalityTooLarge.suggestion'
      )
    ]
  }
  // 常量数据无分布可言；R 的 shapiro.test 也会 stop("data are essentially constant")
  if (new Set(values).size < 2) return constantIssues(rows, [varName])
  return []
}

function checkTtestOne(rows: Row[], varName: string): PreconditionIssue[] {
  const values = rows
    .map((row) => validNumeric(row[varName]))
    .filter((v): v is number => v !== null)
  if (values.length < 2) return [sampleTooSmall(values.length, 2)]
  // 常量结局 → sd=0，R t.test 会 stop("data are essentially constant")
  if (new Set(values).size < 2) return constantIssues(rows, [varName])
  return []
}

function checkTtestPaired(rows: Row[], var1: string, var2: string): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, [var1, var2])
  if (validRows.length < 2) return [sampleTooSmall(validRows.length, 2)]
  const diffs = validRows.map(
    (row) => (validNumeric(row[var1]) as number) - (validNumeric(row[var2]) as number)
  )
  // 只检查差值：X 与 Y 各自非常量不是必要条件（例如干预后整体平移仍有变异）。
  // 差值全相同 → sd(d)=0，R t.test(paired=TRUE) stop("data are essentially constant")。
  if (allNearlyEqual(diffs)) {
    return [
      makeIssue(
        'precondition.pairedDifferenceConstant',
        { var1, var2 },
        'precondition.pairedDifferenceConstant.suggestion'
      )
    ]
  }
  return []
}

function checkCorrelation(rows: Row[], var1: string, var2: string): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, [var1, var2])
  if (validRows.length < MIN_CORRELATION_N) {
    return [sampleTooSmall(validRows.length, MIN_CORRELATION_N)]
  }
  // 任一变量在有效配对上为常量 → sd=0，cor.test 必然失败；与 Pearson / Spearman 无关
  return constantIssues(validRows, [var1, var2])
}

function checkGroupComparison(
  methodId: 'ttest_independent' | 'nonparametric' | 'anova',
  rows: Row[],
  outcomeVar: string,
  groupVar: string,
  groupColumnType: string | undefined
): PreconditionIssue[] {
  const { validRows, groups } = collectGroupRows(
    rows,
    outcomeVar,
    groupVar,
    groupColumnType
  )
  const levels = groups.size

  if (methodId === 'anova') {
    if (levels < 2) return [groupLevelsTooFew(groupVar, levels)]
    const small = [...groups.entries()]
      .filter(([, n]) => n < MIN_PER_GROUP)
      .map(([group, n]) => groupSampleTooSmall(group, n))
    if (small.length > 0) return small
    // 常量结局 → aov 给出 NaN 的 F/p 或报错；无法解释组间差异
    return constantIssues(validRows, [outcomeVar])
  }

  // 独立样本 t / Mann-Whitney：**必须恰好 2 组**（生成器对 length(groups) != 2 直接 stop）
  if (levels < 2) return [groupLevelsTooFew(groupVar, levels)]
  if (levels > 2) {
    if (methodId === 'ttest_independent') {
      return [
        makeIssue(
          'precondition.ttestGroupLevelsTooMany',
          { var: groupVar, levels },
          'precondition.ttestGroupLevelsTooMany.anovaSuggestion',
          { levels }
        )
      ]
    }
    // 多组秩和检验（Kruskal-Wallis）本应用未实现 → 只说明，不给不可用的替代建议
    return [
      makeIssue('precondition.mannWhitneyGroupLevelsTooMany', { var: groupVar, levels })
    ]
  }
  const small = [...groups.entries()]
    .filter(([, n]) => n < MIN_PER_GROUP)
    .map(([group, n]) => groupSampleTooSmall(group, n))
  if (small.length > 0) return small
  // 结局在两组内整体为常量 → 两组的方差都为 0，R t.test 报 essentially constant；
  // Mann-Whitney 则会得到全并列的退化秩和检验，同样没有意义。
  return constantIssues(validRows, [outcomeVar])
}

function checkSummaryBy(
  rows: Row[],
  valueVar: string,
  groupVar: string,
  groupColumnType: string | undefined
): PreconditionIssue[] {
  const { validRows, groups } = collectGroupRows(
    rows,
    valueVar,
    groupVar,
    groupColumnType
  )
  if (validRows.length < 2) return [sampleTooSmall(validRows.length, 2)]
  if (groups.size < 2) return [groupLevelsTooFew(groupVar, groups.size)]
  // 不检查每组 n ≥ 2：生成器对 n=1 的组会输出 SD=NA，不会失败（不做过度限制）；
  // 也不检查常量：按组汇总一个常量变量是合法描述。
  return []
}

function checkChisquare(
  rows: Row[],
  columnByName: Map<string, PreconditionColumn>,
  var1: string,
  var2: string
): PreconditionIssue[] {
  const col1 = columnByName.get(var1) as PreconditionColumn
  const col2 = columnByName.get(var2) as PreconditionColumn
  const issues: PreconditionIssue[] = []

  // 分类变量口径：接受字符串列；数值列只有在「实质低基数」时才当分类变量
  // （注册表 chisquare.varType='string' 让向导只列文本列；这里额外容忍程序调用
  //  传入的数值编码分类列，如性别 0/1、Likert 1–5）。上限 10：超过 10 个不同
  //  取值的数值列几乎不可能是分类编码，硬做卡方只会得到大量稀疏单元格。
  const varKeys = (varName: string, col: PreconditionColumn): string[] => {
    const keys: string[] = []
    for (const row of rows) {
      const key = categoryKey(row[varName], col.type)
      if (key !== null) keys.push(key)
    }
    return keys
  }
  const allKeys1 = varKeys(var1, col1)
  const allKeys2 = varKeys(var2, col2)
  for (const [varName, col, keys] of [
    [var1, col1, allKeys1],
    [var2, col2, allKeys2]
  ] as const) {
    if (col.type === 'string') continue
    const distinct = new Set(keys).size
    if (distinct > CHI_SQUARE_MAX_NUMERIC_LEVELS) {
      issues.push(
        makeIssue('precondition.chisquareNeedsCategorical', {
          var: varName,
          levels: distinct,
          max: CHI_SQUARE_MAX_NUMERIC_LEVELS
        })
      )
    }
  }
  if (issues.length > 0) return issues

  // 只保留两个变量都非缺失的有效行，再建列联表
  const validRows: { k1: string; k2: string }[] = []
  for (const row of rows) {
    const k1 = categoryKey(row[var1], col1.type)
    const k2 = categoryKey(row[var2], col2.type)
    if (k1 !== null && k2 !== null) validRows.push({ k1, k2 })
  }

  // 水平按首次出现顺序（只用于建表；R 端 table 会对水平排序，不影响期望频数）
  const levels1: string[] = []
  const levels2: string[] = []
  for (const { k1, k2 } of validRows) {
    if (!levels1.includes(k1)) levels1.push(k1)
    if (!levels2.includes(k2)) levels2.push(k2)
  }
  if (levels1.length < 2) {
    issues.push(
      makeIssue('precondition.chisquareLevelsTooFew', {
        var: var1,
        levels: levels1.length
      })
    )
  }
  if (levels2.length < 2) {
    issues.push(
      makeIssue('precondition.chisquareLevelsTooFew', {
        var: var2,
        levels: levels2.length
      })
    )
  }
  if (issues.length > 0) return issues

  const rowIndex = new Map(levels1.map((level, i) => [level, i]))
  const colIndex = new Map(levels2.map((level, j) => [level, j]))
  const table: number[][] = levels1.map(() => levels2.map(() => 0))
  for (const { k1, k2 } of validRows) {
    table[rowIndex.get(k1) as number][colIndex.get(k2) as number] += 1
  }

  const n = validRows.length
  const rowTotals = table.map((row) => row.reduce((sum, value) => sum + value, 0))
  const colTotals = levels2.map((_, j) => table.reduce((sum, row) => sum + row[j], 0))
  const totalCells = levels1.length * levels2.length
  let lowCells = 0
  let minExpected = Number.POSITIVE_INFINITY
  for (let i = 0; i < levels1.length; i++) {
    for (let j = 0; j < levels2.length; j++) {
      const expected = (rowTotals[i] * colTotals[j]) / n
      if (expected < CHI_SQUARE_MIN_EXPECTED) lowCells += 1
      if (expected < minExpected) minExpected = expected
    }
  }

  // 卡方近似的两条 Cochran 条件：
  //   a) 期望频数 <5 的单元格 **严格超过** 20%（恰好 20% 不拦，用整数比较避免浮点误差）；
  //   b) 不允许任何单元格期望频数 <1（即使占比 ≤20%，近似也不可靠）。
  // 生成器自己只在事后输出 WARN_EXPECTED，且照算 p 值（不会 stop）——因此本规则标为
  // **可覆盖软提示**（overridable: true）：默认不确认时仍按 issue 拦截；用户显式确认风险后
  // 接入层可放行，结果里会看到卡方近似（2×2 时还会随附 FISHER 行）。
  const tooManyLowCells = lowCells * 5 > totalCells
  const hasTinyCell = minExpected < 1
  if (!tooManyLowCells && !hasTinyCell) return []

  const is2x2 = levels1.length === 2 && levels2.length === 2
  // ⚠️ 生成器的 Fisher 行为（已读 rService.chiSquareCode）：只有在 **2×2** 时
  // 才会附带 `fisher.test(tbl)` 并输出 FISHER 行；更大的列联表不会自动做精确检验。
  // 因此只有 2×2 才建议 Fisher；其余建议合并类别/增大样本（不能建议一个本应用
  // 没有的能力，例如「改用 Fisher 精确检验」按钮——2×2 的 Fisher 结果也是随卡方
  // 生成器一起产出的，用户确认风险并继续后才能在结果里看到 FISHER 行）。
  return [
    makeIssue(
      'precondition.expectedFrequencyLow',
      {
        var1,
        var2,
        n,
        lowCells,
        totalCells,
        lowPct: ((lowCells / totalCells) * 100).toFixed(1),
        minExpected: minExpected.toFixed(2)
      },
      is2x2
        ? 'precondition.expectedFrequencyLow.fisherSuggestion'
        : 'precondition.expectedFrequencyLow.mergeSuggestion',
      undefined,
      true
    )
  ]
}

function checkRegression(rows: Row[], depVars: string[]): PreconditionIssue[] {
  // depVars[0] = 因变量，其余 = 自变量（生成器口径）
  const ivCount = depVars.length - 1
  const validRows = completeNumericRows(rows, depVars)
  // 需要 n ≥ k + 2：k 个斜率 + 截距之外至少留 1 个残差自由度；
  // n = k+1 时 R² 恒为 1、F 为 NaN，结果没有意义。
  const min = ivCount + REGRESSION_DF_OVERHEAD
  if (validRows.length < min) return [sampleTooSmall(validRows.length, min)]
  // 常量因变量 → R²/F 为 NaN；常量自变量 → 系数 NA / 设计矩阵奇异。两者都拦。
  return constantIssues(validRows, depVars)
}

function checkLogistic(rows: Row[], depVars: string[]): PreconditionIssue[] {
  const dv = depVars[0]
  const ivs = depVars.slice(1)
  const validRows = completeNumericRows(rows, depVars)
  const n = validRows.length
  // 两条都要满足：生成器硬下限 n ≥ 10；以及残差自由度 n ≥ k + 2。
  // 取两者较大值作为 min（k 较小时通常是 10）。
  const min = Math.max(MIN_LOGISTIC_N, ivs.length + REGRESSION_DF_OVERHEAD)
  if (n < min) return [sampleTooSmall(n, min)]

  // 因变量水平数（在完整有效行上；生成器先 complete.cases 再 factor）
  const levelCounts = new Map<string, number>()
  for (const row of validRows) {
    const value = validNumeric(row[dv]) as number
    const key = String(value)
    levelCounts.set(key, (levelCounts.get(key) ?? 0) + 1)
  }
  const levels = levelCounts.size
  // 生成器支持：二元（2 类）或有有序多分类（3–10 类）；K<2 或 K>10 都直接 stop。
  if (levels < 2 || levels > 10) {
    return [makeIssue('precondition.logisticOutcomeLevels', { var: dv, levels })]
  }

  const issues: PreconditionIssue[] = []
  // 常量自变量 → glm 给 NA 系数并可能不收敛
  for (const iv of ivs) {
    if (constantVars(validRows, [iv]).length > 0) {
      issues.push(
        makeIssue(
          'precondition.constantVariable',
          { var: iv },
          'precondition.constantVariable.suggestion'
        )
      )
    }
  }
  // 最小类别 <5：生成器只输出 LOGIT_WARN 后继续（不会 stop）。因此本规则标为
  // **可覆盖软提示**（overridable: true）：极小类别下 OR 的标准误很大、CI 极宽，
  // 继续给出系数表容易被当作稳定结论；默认仍按 issue 拦截，先建议用户合并类别或
  // 补样本；若用户显式确认风险并继续，接入层可放行。每个不足 5 的类别各报一条
  // （全部带 overridable: true）。
  for (const [level, count] of levelCounts) {
    if (count < MIN_LOGISTIC_CLASS_N) {
      issues.push(
        makeIssue(
          'precondition.logisticSmallClass',
          { var: dv, level, n: count, min: MIN_LOGISTIC_CLASS_N },
          'precondition.logisticSmallClass.suggestion',
          { level, n: count, min: MIN_LOGISTIC_CLASS_N },
          true
        )
      )
    }
  }
  return issues
}

function checkReliability(rows: Row[], items: string[]): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, items)
  if (validRows.length < MIN_RELIABILITY_N) {
    return [sampleTooSmall(validRows.length, MIN_RELIABILITY_N)]
  }
  // 生成器：any(item_vars == 0) || total_var == 0 → stop("项目方差为 0 ...")
  return constantIssues(validRows, items)
}

function checkEfa(rows: Row[], items: string[]): PreconditionIssue[] {
  const p = items.length // ≥3 已由 MIN_SELECTED 保证
  const validRows = completeNumericRows(rows, items)
  const n = validRows.length
  // 生成器硬要求 n≥30；另外 n < p+2 时相关矩阵不满秩（或没有残差自由度），
  // EFA/KMO 必然失败。**不**采用 n ≥ 2p 的经验法则（任务要求不过度严格）。
  const min = Math.max(MIN_EFA_N, p + 2)
  if (n < min) return [sampleTooSmall(n, min)]
  // 常量题项 → 相关矩阵出现 NaN，生成器 stop("相关矩阵含非有限值 ...")
  return constantIssues(validRows, items)
}

function checkCfa(rows: Row[], items: string[]): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, items)
  const n = validRows.length
  // 生成器 CFA 硬要求 n ≥ 100（不是 30）。n<100 时预检放行也一定会 R 报错。
  if (n < MIN_CFA_N) return [sampleTooSmall(n, MIN_CFA_N)]
  return constantIssues(validRows, items)
}

function checkHarman(rows: Row[], items: string[]): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, items)
  const n = validRows.length
  // 生成器要求 n ≥ 30、p ≥ 3（p 由 MIN_SELECTED 保证；注册表 minVars=2 不一致）。
  if (n < MIN_HARMAN_N) return [sampleTooSmall(n, MIN_HARMAN_N)]
  return constantIssues(validRows, items)
}

function checkCvi(rows: Row[]): PreconditionIssue[] {
  // 行 = 专家；生成器要求 n_experts ≥ 2。缺失/评分范围/整数等逐行校验交给生成器。
  if (rows.length < 2) return [sampleTooSmall(rows.length, 2)]
  return []
}

function checkCausalN(rows: Row[], names: string[], min: number): PreconditionIssue[] {
  const validRows = completeNumericRows(rows, names)
  if (validRows.length < min) return [sampleTooSmall(validRows.length, min)]
  // 生成器对每个变量 sd<=0 都 stop("检测到常量变量 ...")
  return constantIssues(validRows, names)
}

function checkPath(
  rows: Row[],
  depVars: string[],
  textValues: Record<string, string>
): PreconditionIssue[] {
  const spec = String(textValues['pathSpec'] ?? '').trim()
  if (!spec) return [makeIssue('precondition.pathSpecRequired')]
  const validRows = completeNumericRows(rows, depVars)
  // 生成器：n < 30 stop；每个节点 sd<=0 stop
  if (validRows.length < MIN_PATH_N) {
    return [sampleTooSmall(validRows.length, MIN_PATH_N)]
  }
  // 路径写法（A > B、节点是否存在、自环/重复边/环路）仍由生成器校验（任务边界：基础检查）。
  return constantIssues(validRows, depVars)
}

function checkHierarchical(
  rows: Row[],
  columnByName: Map<string, PreconditionColumn>,
  depVars: string[],
  textValues: Record<string, string>
): PreconditionIssue[] {
  const dv = depVars[0]
  // 与 rGenerators/hierarchicalRegression.parseBlocks 完全同口径（直接复用）：
  // '|' 分块，块内 ',' / '，' 分变量；空块、空变量被丢弃。
  const blocks = parseBlocks(String(textValues['blockSpec'] ?? ''))
  if (blocks.length < 2) {
    return [
      makeIssue('precondition.hierarchicalBlocksRequired', { blocks: blocks.length })
    ]
  }

  const blockVars = blocks.flat()
  const issues: PreconditionIssue[] = []
  // DV 与区块变量、以及区块变量彼此之间都不能重复（重复项会让 lm 出现别名系数 /
  // 区块变量被静默忽略；生成器没有显式检查，属于会产出误导性 ΔR² 的情况）。
  for (const dup of duplicateNames([dv, ...blockVars]))
    issues.push(duplicateRoleIssue(dup))
  for (const v of [...new Set(blockVars)]) {
    const col = columnByName.get(v)
    if (!col) issues.push(makeIssue('precondition.variableNotFound', { var: v }))
    else if (col.type !== 'numeric') {
      issues.push(makeIssue('precondition.numericRequired', { var: v }))
    }
  }
  if (issues.length > 0) return issues

  const allVars = [dv, ...blockVars]
  const validRows = completeNumericRows(rows, allVars)
  // 生成器硬下限 n≥10；并且 n ≥ 总自变量数 + 2（最终区块的 lm 至少留 1 个残差
  // 自由度，否则 R²=1、ΔF 为 NaN）。总自变量数按 blockVars.length（此时已无重复）。
  const min = Math.max(MIN_HIERARCHICAL_N, blockVars.length + REGRESSION_DF_OVERHEAD)
  if (validRows.length < min) return [sampleTooSmall(validRows.length, min)]
  // 生成器检查所有区块变量方差为 0；常量 DV 会让 R²/ΔF 变 NaN，一并拦。
  return constantIssues(validRows, allVars)
}

function checkSem(
  rows: Row[],
  columnByName: Map<string, PreconditionColumn>,
  textValues: Record<string, string>
): PreconditionIssue[] {
  const factors = parseSemFactorSpec(String(textValues['itemsByFactor'] ?? ''))
  // canProceed 只要求「至少解析出 1 个因子」；这里同样只做基础检查。
  // 因子数（2–4）、每个因子指标数（2–6）、结构路径/环路等仍由生成器校验。
  if (factors.length === 0) return [makeIssue('precondition.semFactorSpecRequired')]

  const allItems = factors.flatMap((factor) => factor.items)
  const issues: PreconditionIssue[] = []
  for (const dup of duplicateNames(allItems)) issues.push(duplicateRoleIssue(dup))
  for (const item of [...new Set(allItems)]) {
    const col = columnByName.get(item)
    if (!col) issues.push(makeIssue('precondition.variableNotFound', { var: item }))
    else if (col.type !== 'numeric') {
      issues.push(makeIssue('precondition.numericRequired', { var: item }))
    }
  }
  if (issues.length > 0) return issues

  const items = [...new Set(allItems)]
  const validRows = completeNumericRows(rows, items)
  // 生成器 SEM 硬要求 n ≥ 100
  if (validRows.length < MIN_SEM_N) return [sampleTooSmall(validRows.length, MIN_SEM_N)]
  // 生成器对常量指标 stop("指标 ... 为常量（标准差为 0），无法做 SEM")
  return constantIssues(validRows, items)
}

/**
 * 角色方法（中介 / 调节 / 有调节的中介）：缺角色、重复角色、列存在性、
 * registry roles[].varType 类型、有效 n 与常量检查。
 */
function checkRoleMethod(
  methodId: string,
  roles: VariableRole[],
  rows: Row[],
  columnByName: Map<string, PreconditionColumn>,
  roleVars: Record<string, string>
): PreconditionIssue[] {
  const issues: PreconditionIssue[] = []
  const names: string[] = []
  for (const role of roles) {
    const name = String(roleVars[role.id] ?? '').trim()
    if (!name) {
      issues.push(makeIssue('precondition.roleNotSelected', { role: role.id }))
      continue
    }
    names.push(name)
  }
  if (issues.length > 0) return issues

  // 必须互不相同：如 mediation 的 x/m/y 相同会让 a、b、c' 全部退化（生成器 stop）
  for (const dup of duplicateNames(names)) issues.push(duplicateRoleIssue(dup))
  for (const role of roles) {
    const name = String(roleVars[role.id] ?? '').trim()
    const col = columnByName.get(name)
    if (!col) issues.push(makeIssue('precondition.variableNotFound', { var: name }))
    else if (col.type !== role.varType) {
      issues.push(
        makeIssue(
          role.varType === 'numeric'
            ? 'precondition.numericRequired'
            : 'precondition.stringRequired',
          { var: name }
        )
      )
    }
  }
  if (issues.length > 0) return issues

  // n 阈值与生成器硬下限一致（任务说明里的 30 是「可接受下限」，生成器实际要求 50）
  if (methodId === 'mediation') return checkCausalN(rows, names, MIN_MEDIATION_N)
  if (methodId === 'moderation') return checkCausalN(rows, names, MIN_MODERATION_N)
  if (methodId === 'moderated_mediation') {
    return checkCausalN(rows, names, MIN_MODERATED_MEDIATION_N)
  }
  return []
}

/* ══════════════════════════════════════════════════════════════════════
 * 入口
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 这批 issue 是否可由用户显式确认风险后整体放行（v0.3.8 / T111）。
 *
 * - 仅当 `issues` **非空**且**每一条**都 `overridable === true` 时返回 `true`；
 * - 空数组返回 `false`（没有需要确认的提示 → 正常直接执行，不需要 override 出口）；
 * - 只要有一条硬阻断（`overridable !== true`）即返回 `false`（混合 hard + soft 仍硬阻断）。
 *
 * 本函数只做判定，不改变 `checkPreconditions()` 的返回；接入层可用它决定是否显示
 * 「了解风险，仍要运行」。用户确认后建议把每条被覆盖 issue 的 `key` **逐条**写入
 * `step.preconditionOverrides`（保留重复 key：同一规则报多条时，数组长度 = 被忽略的提示
 * 条数 N），并在结果卡片 / 报告中明确标注「已忽略 N 条前提提示（用户确认）」，
 * 不要伪装成前提通过。
 */
export function canOverrideIssues(issues: readonly PreconditionIssue[]): boolean {
  return issues.length > 0 && issues.every((issue) => issue.overridable === true)
}

/**
 * 执行前统计前提校验。
 *
 * @returns 空数组 = 通过；非空 = 存在问题（**不直接视为可执行**，是否拦截由调用方决定）。
 *          每条 issue 的 `overridable` 标明软 / 硬：仅当非空且全部 `overridable === true`
 *          时，接入层才可在用户显式确认风险后继续（见 `canOverrideIssues()`）；其余情况
 *          必须拦截。未知 methodId 返回 []（不做假设、不误拦）。
 */
export function checkPreconditions(input: PreconditionInput): PreconditionIssue[] {
  const method = METHODS.find((m) => m.id === input.methodId)
  if (!method) return []

  const rows = input.rows ?? []
  const columns = input.columns ?? []
  // 无数据优先于一切（连变量是否存在都无从判断）
  if (rows.length === 0) return [makeIssue('precondition.noData')]

  const columnByName = new Map(columns.map((c) => [c.name, c]))
  const roles = method.roles ?? []
  const depVars = (input.depVars ?? []).map((v) => String(v).trim()).filter(Boolean)
  const groupVar = (input.groupVar ?? '').trim()
  const textValues = input.textValues ?? {}

  // ── 角色方法（中介 / 调节 / 有调节的中介）：独立的一套选择语义 ──
  if (roles.length > 0) {
    return checkRoleMethod(method.id, roles, rows, columnByName, input.roleVars ?? {})
  }

  // ── 第 1 阶段：选择 / 列存在性 / 类型（输入级问题；有则直接返回）──
  const issues: PreconditionIssue[] = []
  const minSelected = MIN_SELECTED[method.id] ?? 0
  if (depVars.length < minSelected) {
    issues.push(makeIssue('precondition.tooFewVariables', { min: minSelected }))
  }
  if (method.needsGroup) {
    if (!groupVar) issues.push(makeIssue('precondition.groupVariableRequired'))
    else if (!columnByName.has(groupVar)) {
      issues.push(makeIssue('precondition.variableNotFound', { var: groupVar }))
    }
  }
  for (const v of depVars) {
    if (!columnByName.has(v))
      issues.push(makeIssue('precondition.variableNotFound', { var: v }))
  }
  if (issues.length > 0) return issues

  // 类型：chisquare 自己判断「字符串列或低基数数值列」；其余按 registry.varType。
  if (method.id !== 'chisquare') {
    for (const v of depVars) {
      const col = columnByName.get(v)
      if (method.varType === 'numeric' && col?.type !== 'numeric') {
        issues.push(makeIssue('precondition.numericRequired', { var: v }))
      } else if (method.varType === 'string' && col?.type !== 'string') {
        issues.push(makeIssue('precondition.stringRequired', { var: v }))
      }
    }
    if (issues.length > 0) return issues
  }

  // 同一变量被用在两个不同角色的位置（如配对 t 的两次测量、回归的 DV 与 IV、
  // 分组变量与结局变量相同）。同质列表方法（描述性/信度/EFA…）不做此检查。
  if (method.needsGroup && groupVar && depVars[0] === groupVar) {
    issues.push(duplicateRoleIssue(groupVar))
  }
  if (DISTINCT_ROLE_METHODS.has(method.id)) {
    for (const dup of duplicateNames(depVars)) issues.push(duplicateRoleIssue(dup))
  }
  if (issues.length > 0) return issues

  // ── 第 2 阶段：数据级规则（按方法分派）──
  switch (method.id) {
    case 'descriptive':
    case 'frequency':
      // 类型检查已保证 descriptive 为 numeric、frequency 为 string
      return checkRowCountMethod(rows)
    case 'normality':
      return checkNormality(rows, depVars[0])
    case 'ttest_one':
      return checkTtestOne(rows, depVars[0])
    case 'ttest_paired':
      return checkTtestPaired(rows, depVars[0], depVars[1])
    case 'correlation':
      return checkCorrelation(rows, depVars[0], depVars[1])
    case 'ttest_independent':
    case 'nonparametric':
    case 'anova': {
      const groupColumn = columnByName.get(groupVar)
      return checkGroupComparison(
        method.id,
        rows,
        depVars[0],
        groupVar,
        groupColumn?.type
      )
    }
    case 'summary_by': {
      const groupColumn = columnByName.get(groupVar)
      return checkSummaryBy(rows, depVars[0], groupVar, groupColumn?.type)
    }
    case 'chisquare':
      return checkChisquare(rows, columnByName, depVars[0], depVars[1])
    case 'regression':
      return checkRegression(rows, depVars)
    case 'logistic_regression':
      return checkLogistic(rows, depVars)
    case 'reliability':
      return checkReliability(rows, depVars)
    case 'efa':
      return checkEfa(rows, depVars)
    case 'cfa':
      return checkCfa(rows, depVars)
    case 'harman':
      return checkHarman(rows, depVars)
    case 'cvi':
      return checkCvi(rows)
    case 'path_analysis':
      return checkPath(rows, depVars, textValues)
    case 'hierarchical_regression':
      return checkHierarchical(rows, columnByName, depVars, textValues)
    case 'sem':
      return checkSem(rows, columnByName, textValues)
    default:
      // 注册表里的方法都应有显式规则；新增方法若尚未接入规则，宁可不拦。
      return []
  }
}
