/**
 * v0.3.8 / T101：Chat 方案声明（r-plan）解析 + 前提校验输入映射 + 方案编号
 *
 * ── 为什么需要它 ──
 *
 * v0.3.7 的 Chat 自动执行绕过 T54：AI 生成的 R 代码直接跑，method 可能为 unknown、
 * 没有任何结构化参数，用户也看不到「这次分析声明了什么方法、哪些变量、哪些选项」。
 * T101 要求 Chat 与向导共用同一执行门禁：AI 在 ```r-execute 之前先输出一个 ```r-plan
 * JSON 声明（方法 id + 变量与角色 + 关键选项），应用解析后：
 *   1. 能对应到 `METHODS` 注册方法 → 用 `planToPreconditionInput` 转成
 *      `PreconditionInput`，调用与向导相同的 `checkPreconditions`；不满足则不自动执行；
 *   2. 对应不上（或 AI 未声明）→ **明确标记为未知 / 未做校验**，不假装已通过预检；
 *   3. 把 `planId` 与数据指纹写入 AnalysisStep，供 T101 的续写 / 报告校验使用。
 *
 * ── 解析口径（重要）──
 *
 * - 只认 `r-plan` 围栏代码块里的**严格 JSON**（`JSON.parse`）：非法 JSON、缺 method、
 *   method 不是非空字符串、顶层不是对象 → 一律返回 `null`。**不从 R 代码 / 正文里猜方法**。
 * - 围栏稳健性：允许 `r-plan` 前后空格、大小写（`R-PLAN`）、`r-plan json` 形式、CRLF、
 *   3 个及以上反引号或波浪线围栏；嵌在其它代码块（如 markdown 示例）里的 r-plan 不算；
 *   多个 r-plan 块时取**第一个能解析成功的**（第一个对应随后第一个 r-execute）。
 * - method：先按注册表 id 做**不区分大小写**的匹配（AI 偶尔写错大小写不应被当成未知方法），
 *   命中则 `method` 归一为注册表里的规范 id、`methodKnown: true`；此时若原始写法与规范 id
 *   不同，会在 `rawMethod` 里保留原始写法便于排查。未命中则 `method: 'unknown'`、
 *   `methodKnown: false`、`rawMethod` 保留原值（去掉首尾空格）。字面量 `"unknown"` 也走此分支。
 * - 字段清洗（`variables` / `groupVar` / `roles` / `options` / `texts`）：
 *   字符串 / 数字 / 布尔标量 → 转成字符串并去掉首尾空白；空串、null、对象、数组等其它类型
 *   → 丢弃。`variables` 也接受单个字符串（归一为单元素数组）。清洗后为空的字段不写进
 *   ChatPlan（保持 undefined）。**不**从 R 代码或正文补全缺失字段。
 * - `planToPreconditionInput` 只对「注册表里确实存在」的方法返回输入；未知方法返回 `null`
 *   （调用方不得把 null 当成「通过预检」）。已知方法但 variables 等缺失时仍返回输入，
 *   由 `checkPreconditions` 给出 tooFewVariables / groupVariableRequired 等具体问题。
 */
import { METHODS } from '../data/methodRegistry'
import type { ParseResult } from './dataService'
import type { PreconditionInput } from './preconditions'

/** r-plan 代码块的语言标记（markdown info string 的第一个 token，不区分大小写）。 */
export const CHAT_PLAN_BLOCK_LANGUAGE = 'r-plan'

/** 无法对应注册方法时 `ChatPlan.method` 的固定值。 */
export const CHAT_PLAN_UNKNOWN_METHOD = 'unknown'

/**
 * AI 方案声明（ChatPlan）。
 *
 * `method` + `methodKnown` 是判别字段：
 * - 已知方法：`method` 为注册表规范 id（如 `ttest_independent`），`methodKnown: true`；
 * - 未知 / 自定义方法：`method: 'unknown'`，`methodKnown: false`，`rawMethod` 保留 AI 原值。
 */
export interface ChatPlan {
  /** 注册方法规范 id；未知方法时固定为 `'unknown'`。 */
  method: string
  /** 是否对应到 `METHODS` 中已注册的方法（false = 未做前提校验，不是「已通过」）。 */
  methodKnown: boolean
  /** 方法未知或原始写法与规范 id 不同时保留原始写法（已去首尾空格）。 */
  rawMethod?: string
  /** 位置式变量名（顺序有意义，通常因变量在前）；未声明时 undefined。 */
  variables?: string[]
  /** 分组变量名；未声明时 undefined。 */
  groupVar?: string
  /** 具名角色 → 变量名（中介 / 调节 / 有调节的中介等）；未声明时 undefined。 */
  roles?: Record<string, string>
  /** 关键选项 → 字符串值（如 correlationMethod、cfaFactors、mu）；未声明时 undefined。 */
  options?: Record<string, string>
  /** 文本参数 → 字符串值（如 pathSpec、itemsByFactor、blockSpec）；未声明时 undefined。 */
  texts?: Record<string, string>
}

/* ══════════════════════════════════════════════════════════════════════
 * 给 AI 的 system prompt 指令（Lead 注入 Chat system prompt；中英各一份）
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 中文系统提示词指令：要求模型在 ```r-execute 之前输出 ```r-plan JSON。
 *
 * 直接拼到 Chat system prompt 末尾即可（建议加在方法清单 `{METHOD_LIST}` 之后，
 * 因为文案里引用了「下方『支持的分析方法』清单」）。包含：
 * - 必须字段、含义与取值约束；
 * - 独立样本 t 检验完整示例 `{"method":"ttest_independent",...}`；
 * - 无法识别方法时必须输出 `{"method":"unknown"}`（明确不等于通过预检）。
 */
export const CHAT_PLAN_INSTRUCTION_ZH = [
  '## 分析方案声明（r-plan，必须遵守）',
  '',
  '每当你准备输出 ```r-execute 代码块时，必须先输出一个独立的 ```r-plan 代码块（r-plan 在前；一次回复包含多个分析时，按顺序为每个 r-execute 各配一个 r-plan）。应用会读取 r-plan，对可识别的方法执行与向导式分析相同的统计前提校验，据此决定是否自动执行，并为步骤记录数据指纹与方案编号。',
  '',
  'r-plan 内必须是严格的 JSON 对象：不要写注释、尾逗号、单引号或省略引号，也不要在 JSON 前后夹杂解释文字。声明必须与随后的 R 代码一致；不要为了绕过校验而填写虚假的方法或变量。没有 R 代码的纯解释性回复不需要 r-plan。',
  '',
  '字段（未用到的可省略；变量名与参数值一律写成字符串，不要写数字、布尔值或 R 表达式）：',
  '- method：必填，必须是下方「支持的分析方法」清单中的注册方法 id（区分大小写，如 "ttest_independent"、"anova"、"correlation"、"mediation"）。无法对应任何已注册方法时写 "unknown"；不要自造方法 id。',
  '- variables：字符串数组，参与分析的变量名（通常因变量/结局变量在前；如相关分析 [x, y]）。',
  '- groupVar：分组变量名（方法需要分组时填写）。',
  '- roles：对象，具名角色到变量名的映射，用于中介/调节/有调节的中介等角色方法，如 {"x":"stress","m":"support","y":"anxiety"}。',
  '- options：对象，关键选项的字符串值，如 {"correlationMethod":"spearman"}、{"mu":"50"}。',
  '- texts：对象，文本参数，如路径分析 {"pathSpec":"x -> m\\nm -> y"}、SEM {"itemsByFactor":"F1: i1, i2; F2: i3, i4"}、层次回归 {"blockSpec":"x1, x2 | x3, x4"}。',
  '- 所有变量名必须与数据列名完全一致（包括中文名与大小写）。',
  '',
  '示例：独立样本 t 检验，比较不同性别在数学成绩上的差异。先输出：',
  '',
  '```r-plan',
  '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"性别"}',
  '```',
  '',
  '然后在其后输出对应的 ```r-execute 代码块。',
  '',
  '如果这次分析属于应用未注册的自定义分析（自定义建模、数据清洗、画图等），也必须输出：',
  '',
  '```r-plan',
  '{"method":"unknown"}',
  '```',
  '',
  '"unknown" 表示未做统计前提校验，不代表已通过校验；请在回复中提醒用户自行核对统计前提。'
].join('\n')

/**
 * English system prompt instruction: require the model to emit a ```r-plan JSON block
 * before every ```r-execute block. Same contract as {@link CHAT_PLAN_INSTRUCTION_ZH}.
 */
export const CHAT_PLAN_INSTRUCTION_EN = [
  '## Analysis plan declaration (r-plan, mandatory)',
  '',
  'Whenever you are about to output an ```r-execute code block, you must first output a separate ```r-plan code block (r-plan first; if one reply contains several analyses, pair each r-execute with its own preceding r-plan in the same order). The app reads the r-plan, runs the same statistical precondition checks as the guided wizard for recognized methods, decides whether to auto-execute, and records a dataset fingerprint and plan id on the step.',
  '',
  'The r-plan block must contain a strict JSON object: no comments, trailing commas, single quotes, or unquoted keys, and no explanatory text inside the block. The declaration must match the R code that follows; never declare a false method or variables to bypass checks. Purely explanatory replies without R code need no r-plan.',
  '',
  'Fields (omit unused fields; write variable names and parameter values as strings, not numbers, booleans, or R expressions):',
  '- method: required. Must be a registered method id from the "Supported analysis methods" list below (case-sensitive, e.g. "ttest_independent", "anova", "correlation", "mediation"). Write "unknown" if the analysis does not correspond to any registered method; do not invent method ids.',
  '- variables: array of variable names (usually the outcome/DV first; e.g. [x, y] for correlation).',
  '- groupVar: grouping variable name (when the method needs groups).',
  '- roles: object mapping role names to variable names for role-based methods such as mediation / moderation / moderated mediation, e.g. {"x":"stress","m":"support","y":"anxiety"}.',
  '- options: object of key options with string values, e.g. {"correlationMethod":"spearman"}, {"mu":"50"}.',
  '- texts: object of text parameters, e.g. path analysis {"pathSpec":"x -> m\\nm -> y"}, SEM {"itemsByFactor":"F1: i1, i2; F2: i3, i4"}, hierarchical regression {"blockSpec":"x1, x2 | x3, x4"}.',
  '- Every variable name must exactly match a dataset column name (including case).',
  '',
  'Example: an independent-samples t-test comparing math scores between genders. First output:',
  '',
  '```r-plan',
  '{"method":"ttest_independent","variables":["math_score"],"groupVar":"gender"}',
  '```',
  '',
  'Then output the corresponding ```r-execute code block after it.',
  '',
  'For custom analyses that are not registered in the app (custom modelling, data cleaning, plotting, etc.), still output:',
  '',
  '```r-plan',
  '{"method":"unknown"}',
  '```',
  '',
  '"unknown" means no statistical precondition check was performed; it does not mean the checks passed. Remind the user to verify statistical assumptions themselves.'
].join('\n')

/**
 * 按界面语言取方案声明指令（`zh*` → 中文，其余 → 英文）。
 * 便于 aiService 在 `systemPrompt()` 里直接追加：`${systemPrompt()}\n\n${getChatPlanInstruction(i18n.language)}`。
 */
export function getChatPlanInstruction(locale?: string): string {
  const lang = (locale ?? '').toLowerCase()
  return lang.startsWith('zh') ? CHAT_PLAN_INSTRUCTION_ZH : CHAT_PLAN_INSTRUCTION_EN
}

/* ══════════════════════════════════════════════════════════════════════
 * 方法 id 解析
 * ══════════════════════════════════════════════════════════════════════ */

/** 注册表 id（小写）→ 规范 id。运行时读 `METHODS`，与向导 / 校验同源。 */
const CANONICAL_METHOD_BY_LOWER = new Map<string, string>(
  METHODS.map((m) => [m.id.toLowerCase(), m.id])
)

/** 把原始写法解析为注册表规范方法 id；未注册返回 null（不做模糊猜测）。 */
function resolveRegisteredMethod(raw: string): string | null {
  return CANONICAL_METHOD_BY_LOWER.get(raw.toLowerCase()) ?? null
}

/* ══════════════════════════════════════════════════════════════════════
 * 围栏代码块提取
 * ══════════════════════════════════════════════════════════════════════ */

interface OpeningFence {
  char: '`' | '~'
  length: number
  info: string
}

/** 识别一行是否是围栏开始（``` / ~~~，至少 3 个，可带 info string）。 */
function matchOpeningFence(line: string): OpeningFence | null {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
  if (!m) return null
  const fence = m[1]
  const char = fence[0] as '`' | '~'
  const rest = m[2]
  // CommonMark：反引号围栏的 info string 不能再含反引号（那是行内代码 / 正文，不是围栏）
  if (char === '`' && rest.includes('`')) return null
  return { char, length: fence.length, info: rest.trim() }
}

/** 该行能否关闭 open 围栏：同一种围栏字符、长度不短于开启围栏、后面只有空白。 */
function isClosingFence(line: string, open: OpeningFence): boolean {
  const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)
  return m !== null && m[1][0] === open.char && m[1].length >= open.length
}

/** info string 的第一个 token 是否为 r-plan（大小写不敏感；允许 `r-plan json`）。 */
function isPlanFenceInfo(info: string): boolean {
  if (!info) return false
  const token = info.split(/\s+/)[0]
  return token !== undefined && token.toLowerCase() === CHAT_PLAN_BLOCK_LANGUAGE
}

/**
 * 严格按 CommonMark 围栏规则扫描：其它语言的代码块（含其中的 r-plan 示例）会被跳过；
 * 未闭合的 r-plan 块不产出（截断的流式内容不猜）。
 */
function extractPlanBlocksStrict(content: string): string[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let open: OpeningFence | null = null
  let isPlan = false
  let buf: string[] = []
  for (const line of lines) {
    if (open === null) {
      const fence = matchOpeningFence(line)
      if (fence) {
        open = fence
        isPlan = isPlanFenceInfo(fence.info)
        buf = []
      }
      continue
    }
    if (isClosingFence(line, open)) {
      if (isPlan) blocks.push(buf.join('\n'))
      open = null
      isPlan = false
      buf = []
      continue
    }
    if (isPlan) buf.push(line)
  }
  return blocks
}

/* ══════════════════════════════════════════════════════════════════════
 * 字段清洗
 * ══════════════════════════════════════════════════════════════════════ */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 标量 → 字符串（去首尾空白）；空串与非标量返回 undefined。 */
function toCleanString(v: unknown): string | undefined {
  if (typeof v === 'string') {
    const s = v.trim()
    return s === '' ? undefined : s
  }
  if (typeof v === 'number') {
    return Number.isFinite(v) ? String(v) : undefined
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return undefined
}

/**
 * variables 清洗：字符串数组（逐项去空白、丢弃空串与非标量/数字 etc. 转字符串）；
 * 也兼容 AI 把单个字符串直接当数组写的情况（归一为单元素数组）。
 */
function cleanStringList(v: unknown): string[] | undefined {
  if (typeof v === 'string') {
    const one = toCleanString(v)
    return one === undefined ? undefined : [one]
  }
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const item of v) {
    const s = toCleanString(item)
    if (s !== undefined) out.push(s)
  }
  return out.length > 0 ? out : undefined
}

/** roles / options / texts 清洗：普通对象，键去空白，值按标量转字符串；空对象返回 undefined。 */
function cleanStringMap(v: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(v)) return undefined
  const out: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(v)) {
    const key = rawKey.trim()
    if (!key) continue
    const value = toCleanString(rawValue)
    if (value === undefined) continue
    out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/* ══════════════════════════════════════════════════════════════════════
 * 解析入口
 * ══════════════════════════════════════════════════════════════════════ */

/** 解析单个 r-plan 代码块内容；非法返回 null。 */
function parsePlanJson(text: string): ChatPlan | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.trim())
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) return null

  const methodValue = parsed.method
  if (typeof methodValue !== 'string') return null
  const rawMethod = methodValue.trim()
  if (!rawMethod) return null

  const canonical = resolveRegisteredMethod(rawMethod)
  const methodKnown = canonical !== null
  const plan: ChatPlan = {
    method: methodKnown ? canonical : CHAT_PLAN_UNKNOWN_METHOD,
    methodKnown
  }
  // 未知方法保留原值；已知方法但大小写/写法与规范 id 不同时也保留，便于排查
  if (!methodKnown || canonical !== rawMethod) plan.rawMethod = rawMethod

  const variables = cleanStringList(parsed.variables)
  if (variables !== undefined) plan.variables = variables
  const groupVar = toCleanString(parsed.groupVar)
  if (groupVar !== undefined) plan.groupVar = groupVar
  const roles = cleanStringMap(parsed.roles)
  if (roles !== undefined) plan.roles = roles
  const options = cleanStringMap(parsed.options)
  if (options !== undefined) plan.options = options
  const texts = cleanStringMap(parsed.texts)
  if (texts !== undefined) plan.texts = texts

  return plan
}

/**
 * 从 AI 回复全文里提取 ```r-plan JSON 声明。
 *
 * @param fullContent AI 回复全文（可含正文、其它代码块、多个 r-plan 块）
 * @returns 解析成功的第一个 r-plan 方案；没有块 / JSON 非法 / 顶层非对象 / 缺 method /
 *          method 非字符串或空白 → `null`。
 *
 * 说明：
 * - 未知/自定义方法**不是** `null`：返回 `{ method: 'unknown', methodKnown: false, rawMethod }`，
 *   调用方据此展示「未做前提校验」。
 * - 不做任何方法推断（不会从 r-execute 代码或正文猜方法）。
 * - 多个 r-plan 块：跳过解析失败者，返回第一个解析成功者。
 */
export function parseChatPlan(fullContent: string): ChatPlan | null {
  if (typeof fullContent !== 'string' || fullContent.length === 0) return null
  const blocks = extractPlanBlocksStrict(fullContent)
  for (const block of blocks) {
    const plan = parsePlanJson(block)
    if (plan !== null) return plan
  }
  return null
}

/**
 * 把 ChatPlan 转成 `checkPreconditions` 的输入（与 WizardPage 的入参同构）。
 *
 * - `plan.methodKnown === false` → `null`（未知方法不做前提校验，**不得**当作通过）。
 * - 即使 plan.methodKnown 为 true，也会再校验 `plan.method` 确实在 `METHODS` 注册表中，
 *   防止手工构造的 ChatPlan 绕过（未知方法仍返回 null）。
 * - 已知方法但变量 / 分组等缺失时**仍返回输入**：`depVars` 缺省为 `[]`，由
 *   `checkPreconditions` 返回 tooFewVariables / groupVariableRequired 等具体 issue。
 * - 字段映射：variables → depVars；roles → roleVars；options → options；texts → textValues；
 *   dataset.columnInfo → columns；dataset.rows → rows。
 */
export function planToPreconditionInput(
  plan: ChatPlan,
  dataset: Pick<ParseResult, 'columnInfo' | 'rows'>
): PreconditionInput | null {
  if (!plan.methodKnown) return null
  const methodId = resolveRegisteredMethod(plan.method)
  if (methodId === null) return null
  const columns = dataset?.columnInfo ?? []
  const rows = dataset?.rows ?? []
  return {
    methodId,
    columns,
    rows,
    depVars: plan.variables ? [...plan.variables] : [],
    ...(plan.groupVar !== undefined ? { groupVar: plan.groupVar } : {}),
    ...(plan.roles !== undefined ? { roleVars: { ...plan.roles } } : {}),
    ...(plan.options !== undefined ? { options: { ...plan.options } } : {}),
    ...(plan.texts !== undefined ? { textValues: { ...plan.texts } } : {})
  }
}

/* ══════════════════════════════════════════════════════════════════════
 * 方案编号
 * ══════════════════════════════════════════════════════════════════════ */

/** 进程内已发出的 planId（保证同一毫秒 / 相同随机数下也不重复）。 */
const issuedPlanIds = new Set<string>()
let planIdFallbackSeq = 0

/** 把方法名压成 id 片段：小写字母/数字/下划线，最长 24 字符；空或全非法 → 'unknown'。 */
function methodSlug(method: string): string {
  const slug = String(method ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24)
  return slug || CHAT_PLAN_UNKNOWN_METHOD
}

/**
 * 生成一个方案编号：`plan-<methodSlug>-<timestamp36>-<random4>`。
 *
 * 例：`plan-ttest_independent-m3k9x2ab-7f3q`（`Date.now().toString(36)` 的实际长度会变）。
 * 同一进程内通过 `Set` 保证不重复；`method` 只用于可读前缀（slug 化），不参与任何校验。
 * 测试只依赖格式与唯一性，不依赖具体随机串。
 */
export function createPlanId(method: string): string {
  const slug = methodSlug(method)
  const stamp = Date.now().toString(36)
  for (let attempt = 0; attempt < 16; attempt++) {
    // Math.random().toString(36) 形如 "0.xxxxxxxx"；slice(2,6) 取 4 位 base36
    const suffix = Math.random().toString(36).slice(2, 6).padEnd(4, '0').slice(0, 4)
    const id = `plan-${slug}-${stamp}-${suffix}`
    if (!issuedPlanIds.has(id)) {
      issuedPlanIds.add(id)
      return id
    }
  }
  // 极端兜底（例如 Math.random 被 mock 成常量）：用进程内自增序号保证唯一
  let id = ''
  do {
    planIdFallbackSeq += 1
    const seq = planIdFallbackSeq.toString(36).padStart(4, '0').slice(-4)
    id = `plan-${slug}-${stamp}-${seq}`
  } while (issuedPlanIds.has(id))
  issuedPlanIds.add(id)
  return id
}
