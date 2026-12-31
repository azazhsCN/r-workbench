/**
 * AI 解读数字校验（v0.3.7 / T55）
 *
 * 问题：`interpretService.generateInterpretation()` 把模型返回的解读原样交给 UI。
 * 模型可能正确地引用统计量并四舍五入（-3.7671 → -3.77），也可能写错符号、抄错位数，
 * 或者给出一个结果里根本不存在的数字。本模块把 `ParsedAnalysis` 的
 * tables / keyValues / diagnostics 当作**唯一事实来源**，抽出其中出现过的所有数字，
 * 再逐个核对解读里的数字；对不上任何事实的数字以 `mismatches` 返回，由 UI 标记。
 *
 * 边界（刻意为之）：
 *   - 纯函数、不 import i18n、不访问 DOM / 存储；文案由调用方（AnalysisStepCard）负责。
 *   - **只收结构化字段**：`rawOutput` 不在 `FactSource` 里。原始 R 输出里有些中间量
 *     （如合并方差 t 检验的 df、未进 keyValues 的统计量）不在事实集中；模型若引用它们
 *     会被报为「未匹配」。因此 UI 文案应写「未在结果中找到 / 请人工核对」，而不是
 *     「AI 编造」。调用方若想覆盖这些数字，可先把它们补进 keyValues。
 *   - 不做语义判断：数字对得上就算通过（哪怕语境说反了，如把「显著」说成「不显著」）；
 *     也不核对数字与标签的对应关系（把 t 值写成 p 值、只要该数字在事实集中仍会通过）。
 *     本模块只回答一个问题：**这个数字在结果里出现过吗（允许合理舍入）？**
 *
 * ── 数字是怎么抽出来的 ────────────────────────────────────────────────
 * 事实侧与解读侧共用同一个词法扫描器 `scanNumericTokens()`，支持：
 *   `p < 0.001` / `p = .026` / `p ≤ .05`（比较符只是上下文，抽到的是数字本身）
 *   `78.09%`（百分号随 token 保留在原文里，数值按「百分点」比较：78.09% ↔ 78.09；
 *   带 % 的 token 还额外接受 0–1 比例事实 ×100，见「怎样算对得上」D）
 *   `-7.2449`、`−3.77`（Unicode 负号）、`1.2e-5`、`2.3E-20`、`1,234.56`（千分位）
 *   `0.05 (0.02)`、`[0.02, 0.25]`、`t(18.33)`、`χ²(28)` 等括号/列表里的数字
 * 不把「连字符/范围」误当负号：`2020-2024`、`L2-L1`、`5-10` 中的 `-` 前一个字符是
 * 数字或字母，因此只抽出正数（年份随后被年份规则跳过）。
 *
 * ── 事实侧（collectFactNumbers）──────────────────────────────────────
 * 收集 tables 的表头 / 所有单元格 / 表注，keyValues 的值，diagnostics 的 value。
 * **不做任何过滤**（小整数、年份、阈值也照收）：过滤只针对解读里的 token，
 * 事实集越完整，正确引用越不会被误报。表题（"表1 …"）只是排版序号，不收集；
 * keyValues 的键名、diagnostics 的 label 也不收集。
 * 百分比按原数值收：`"78.09%"` → 78.09；数值型百分比列（表头带 %，单元格为 33.3）
 * 也是 33.3。因此解读写 `78.09%` 或 `33.3%` 都按 78.09 / 33.3 比对。
 * 0–1 比例（如准确率 `0.7400`、R² `0.8268`）同样按原值 0.74 / 0.8268 收入；
 * 不在收集时 ×100，换算只发生在匹配阶段（且仅对带 %/％ 的 token，见 D）。
 *
 * ── 解读侧哪些 token 不核对（跳过）───────────────────────────────────
 * 1. **小整数**：不带小数点、不带指数的整数且 |v| ≤ 99（含 0 与负数）。
 *    理由：组数、量表点数、题项数、df、序号（"2 组"、"5 点量表"、"3 个变量"、
 *    "F1"、"L2"）与统计量在字面上不可区分；逐一核对会把正常叙述全标成错误。
 *    代价：19 人、50 次、78% 这类 ≤ 99 的整数引用不核对（假阴性）；整数百分比
 *    同样按此规则跳过（`74%` 不核对、`74.0%` 才核对，见 D）。
 * 2. **年份**：不带小数点、不带指数的整数且 1900 ≤ v ≤ 2100（"2024 年"、"2020-2024"）。
 *    代价：恰好落在这个区间的计数（如 2000 次 Bootstrap）也会被当作年份跳过。
 * 3. **常见阈值 / 常数**（按数值比较，`0.050`、`.05`、`5e-2` 都等于 0.05）：
 *      0.05  0.01  0.001  0.0001  0.1  0.9  0.95  0.99
 *      1  2  5  10  20  50  95  100
 *    用途：显著性水平（p < .05、α = 0.01）、置信水平（95% CI、0.95）、
 *    零假设值（OR = 1；差值 = 0 已属小整数）等约定俗成的门槛，通常不是从结果里
 *    抄来的统计量；`p > .05`、`p < .001` 这类写法即使事实集里没有也要放行。
 *    其中整数多数已被规则 1 覆盖，`100` 与 `0.0001 / 0.99` 是显式补充
 *    （`p < .0001` 是常见报告惯例；99% CI；整数百分比 `100%` 也因 `100` 被跳过）。
 *    白名单**有意保持克制**：
 *    0.2 / 0.5 / 0.8（Cohen 基准）、0.7（α 可接受线）、0.3 等不在其中——
 *    它们同时是常见的真实统计量取值（r = 0.5、p = 0.20…），一律放行会留下
 *    明显的漏报口子；如果解读要引用这类基准，它们应像 α ≥ 0.7、KMO > 0.8 那样
 *    已经写在表的 note 里（解析器本来就会把表注收进事实集）。
 *    注意：过滤按**数值**而非上下文，所以 `p = 0.05` 这样的真实 p 值若恰好等于
 *    白名单常数也不会被核对（假阴性）；`-0.05` 不白名单（负号不是阈值写法）。
 * 4. 溢出成 Infinity、或非零尾数下溢成 0 的怪异字面量（"1e999"）直接跳过。
 * 其余 token 都计入 `checked`（无论最后通过与否）；同一个数字出现多次按**多次**计
 * （`checked` 与 `mismatches` 都是逐次出现计数，index 指向各自位置）。
 *
 * ── 怎样算「对得上」（matchesFact）──────────────────────────────────
 * 对任一事实数字 fact，满足以下任一条即通过：
 * A. 精确相等（`0.025` ↔ `0.025`、`300` ↔ `300`、`1.2e-38` ↔ `1.2e-38`）。
 * B. **按 token 的小数位数四舍五入对齐**（「四舍五入」= half-up / 远离零）：
 *    `round(fact, d) === token 值`，d 为 token 的小数位数（科学计数法取尾数的小数位）。
 *      fact 0.0247 → token 0.025 ✓（0.0247 保留 3 位 = 0.025）
 *      fact 0.0247 → token 0.024 ✗（截断不是舍入）
 *      fact 0.0247 → token 0.026 ✗
 *      fact 12.3456 → token 12.3 ✓ / 12.35 ✓ / 12.34 ✗
 *      fact 0.8475 → token 0.848 ✓（0.8475 保留 3 位 = 0.848；这里不用 toFixed：
 *        它对 1.005 / 2.675 这类“十进制上正好是 5”的数会受二进制表示影响给出
 *        1.00 / 2.67，而本模块的 roundTo 按十进制移位，结果与手算四舍五入一致）
 *      fact -3.7671 → token -3.77 ✓，token 3.77 ✗（符号不同不算）
 *    **至少保留 2 位有效数字**：只有 1 位有效数字的粗略舍入不算有效引用——
 *      fact 0.0247 → token 0.02 ✗（0.02 有 2 位小数，但只剩 1 位有效数字；
 *      按需求「0.0247 → 0.02 不通过」）；同理 fact 0.032 → 0.03 ✗、fact 0.5123 → 0.5 ✗；
 *      保留 2 位及以上有效数字的写法（0.51、0.62、0.83、0.025）正常通过。
 *      精确相等不受此限（事实本身就是 0.02 时，写 0.02 通过）。
 *      整数 token（如 549 ← 549.4197）不受此限，直接按 0 位小数对齐。
 * C. **仅科学计数法 token**：额外允许 0.1% 相对容差（`|token - fact| / max ≤ 0.001`）。
 *    科学计数法通常用来写极小的 p 值（1.67e-31、2.09e-309），尾数只剩几位时
 *    相对误差比小数位对齐更能表达「同一个量级上大致相等」；例如 1.201e-38 ↔ 1.2e-38
 *    在 0.1% 内放行，1.3e-38（8.3%）仍被拒。**不适用于普通大数**：样本量 5000、
 *    随机种子 20240101 这类整数必须精确或按小数位对齐——若对大数也开相对容差，
 *    5001 会误配 5000（0.02%），计数类数字就失去了核对意义。
 *    大数走 B：549.4197 → 549（整数）✓ / 549.4 ✓ / 549.42 ✓ / 550 ✗；
 *    123456.78 → 123457 ✓；5000 → 5,000 ✓ / 5.0e3 ✓ / 5001 ✗ / 5.1e3 ✗。
 * D. **仅带 `%` / `％` 的 token**（v0.3.8 / T112）：额外允许 |fact| ≤ 1 的事实按
 *    `fact × 100` 对齐（0–1 比例 → 百分点；用十进制移位 `shiftDecimal(fact, 2)`，
 *    避免 0.74 * 100 之类的浮点尾差）。判定沿用 A/B/C 的同一套规则：精确相等、按 token
 *    小数位 half-up 舍入、至少 2 位有效数字、科学计数法 0.1% 相对容差都照常适用。
 *      事实 0.7400 → token 74.0% ✓（scaled 74.0）、74.1% ✗、74.00% ✓；
 *      事实 0.8268 → token 82.68% ✓、82.7% ✓、82.6% ✗、8.3e1% ✓（科学计数）；
 *      事实 0.00074 → token 0.074% ✓、0.07% ✗（舍入后只剩 1 位有效数字）、7.4e-2% ✓；
 *      事实 0（边界）→ token 0.0% ✓（精确相等；0% 被小整数跳过）；
 *      事实 1（边界）→ ×100 = 100，但 100%、100.0% 等值 100 的写法都被阈值白名单 100
 *                       跳过（1%、1.0% 同样因小整数 / 白名单 1 跳过）；靠近上边界的
 *                       0.999 → 99.9% ✓；
 *      事实 -0.25 → token -25.0% ✓；符号不同（25.0%）✗。
 *    **单向**：只有「百分比 token ← 0–1 事实 ×100」这一方向；非百分比 token 不做任何
 *    换算，事实 >1 也不会反向除以 100。例如事实 0.74 时写 `74.0`（无 %）✗；事实 74 时
 *    写 `0.74%` ✗。原有的百分点比较保持不变：`78.09% ↔ 78.09`、`33.3% ↔ 33.3`。
 *    精确相等不受「≥2 位有效数字」限制，缩放后同样适用：事实 0.005 → `0.5%` ✓
 *    （scaled 0.5 精确相等）；但 0.0074 → `0.7%` ✗（0.74 按 1 位小数舍入成 0.7 后只剩
 *    1 位有效数字），`0.74%` ✓。
 *
 * 已知取舍（假阳性 / 假阴性）见 `_notes_t55.md`、`_notes_v038_t111_t112.md` 与单测：
 *   - 0–1 事实 ↔ 百分比 token 现在**单向**互通（见 D）：R² = 0.8268 → "82.68%"、
 *     准确率 0.7400 → "74.0%" 通过；但非百分比 token 不换算（0.7400 → "74.0" 仍 ✗）、
 *     事实 >1 不反向换算（74.0 → "0.74%" 仍 ✗）；由其他派生运算得到的数字
 *     （如 1 - R²、加权平均）仍不在事实集里，会被报未匹配。
 *   - 整数百分比仍按「小整数 / 白名单」跳过：0.7400 → `74%` 不核对（假阴性），
 *     写成 `74.0%` 才会核对；`100%` 与 `100.0%` 都因值 100 命中白名单而跳过
 *     （上边界 fact 1 的任何 100 百分比写法都不会被核对；`1%` / `1.0%` 同理被跳过）。
 *   - 换算只看 0–1 值域、不看语义：概率 / 相关系数等 0–1 事实也可能让 `50.0%` 之类的
 *     百分比 token 通过（假阳性口子）；`-0.25` 与 `-25.0%` 同理。
 *   - 1 位有效数字的粗略舍入（p = .032 写成 p = .03）会被报未匹配。
 *   - `× 10^-5` 这类非 e 记法不识别为单个科学计数 token。
 *   - 白名单常数、小整数、年份即使被写错也不会报（见上）。
 */

import type { ParsedAnalysis } from './resultParser'

/** 一个未在事实集合中找到对应值的数字 token */
export interface NumberMismatch {
  /** token 原文（含负号、小数点、科学计数指数；百分比带 %；千分位保留逗号） */
  token: string
  /** token 在解读文本中的起始下标（UTF-16 code unit，可直接用于 slice） */
  index: number
  /** token 前后各约 20 个字符的上下文（含 token 本身，原样切片） */
  context: string
}

/** 数字校验结果 */
export interface NumberVerificationResult {
  /** 没有任何未匹配数字 */
  ok: boolean
  /** 实际参与核对（未被过滤规则跳过）的 token 次数；通过 + 未通过 */
  checked: number
  /** 未匹配的 token，按在解读中出现的先后顺序排列 */
  mismatches: NumberMismatch[]
}

/**
 * 事实来源：只需要 `ParsedAnalysis` 的三个结构化字段。
 * 直接传整个 `ParsedAnalysis` 也满足此类型（结构兼容）。
 */
export type FactSource = Pick<ParsedAnalysis, 'tables' | 'keyValues' | 'diagnostics'>

/* ══════════════════════════════════════════════════════════════════
 * 过滤 / 容差常量
 * ══════════════════════════════════════════════════════════════════ */

/** 小整数上限（含）：|整数| ≤ 99 一律不核对（0 与负整数同样算） */
const SMALL_INTEGER_LIMIT = 99

/** 年份区间（含端点）：纯整数落在 [1900, 2100] 视为年份，不核对 */
const YEAR_MIN = 1900
const YEAR_MAX = 2100

/**
 * 常见阈值 / 常数（按数值比较，保留原始 double 字面量）。
 * 前 6 个来自需求清单（0.05 / 0.01 / 0.001 / 0.1 / 0.9 / 0.95）；
 * 0.99 覆盖 99% CI；0.0001 覆盖 `p < .0001` 的报告惯例；
 * 1 / 2 / 5 / 10 / 20 / 50 / 95 为需求清单中的整数（多数同时被“小整数”规则跳过，
 * 保留在此是为了让规则自解释）；100 是清单里唯一 ≥ 100 的常数（如“满分 100 分”）。
 */
const THRESHOLD_CONSTANTS: ReadonlySet<number> = new Set([
  0.05, 0.01, 0.001, 0.0001, 0.1, 0.9, 0.95, 0.99, 1, 2, 5, 10, 20, 50, 95, 100
])

/** 四舍五入/精确匹配之外，至少还要保留这么多位有效数字（防止 0.0247 → 0.02 蒙混过关） */
const MIN_SIGNIFICANT_DIGITS = 2

/** 科学计数法 token 的相对容差：0.1% */
const SCIENTIFIC_REL_TOLERANCE = 1e-3

/** mismatch.context 前后各保留的字符数 */
const CONTEXT_RADIUS = 20

/* ══════════════════════════════════════════════════════════════════
 * 词法扫描：从任意文本里抽出数字 token
 * ══════════════════════════════════════════════════════════════════ */

/** 负号的各种写法：ASCII 连字符、Unicode 减号、en dash、全角减号、小号减号 */
const MINUS_CHARS = '-−–－﹣'

/** 单个字符是否是负号写法（注意空串不能用 includes 判断：''.includes 恒为 true） */
function isMinusSign(char: string): boolean {
  return char.length === 1 && MINUS_CHARS.includes(char)
}

/**
 * 数字 token 正则。要点：
 * - 起始处 lookbehind `(?<![\dA-Za-z_.])`：紧跟在数字/字母/小数点后的“数字”不再单独起
 *   token（`v0.3.7`、`F1`、`L2` 里的序号不会被当成数字）；同时，连字符只有在不是紧跟
 *   数字/字母时才算负号，于是 `2020-2024`、`5-10`、`L2-L1` 不会抽出 `-2024` 之类的假负数。
 * - 尾数三种写法：带千分位的整数（`1,234` / `1,234.56`）、普通整数/小数（`12` / `12.5`）、
 *   省略整数位的小数（`.026`）。带千分位的写法必须整组出现（恰好 3 位一组）。
 * - 指数：`e`/`E` + 可选符号 + 数字；单独的 `1.2e` 只抽出 `1.2`。
 * - 百分号：仅在紧跟数字（允许空格/制表符）时并入 token 原文；数值本身仍按百分点比较，
 *   并把 token 标为 `percent`（供「0–1 事实 ×100」的单向换算使用，见 D）。
 * - group1=符号 group2=尾数原文 group3=指数原文；`%` 不入组，只留在 `token` 原文里。
 */
const NUMBER_TOKEN_RE =
  /(?<![\dA-Za-z_.])([+\-−–－﹣]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:[eE]([+\-−–－﹣]?\d+))?(?:[ \t]*[%％])?/g

/** 扫描得到的数字 token（内部结构，不导出） */
interface ParsedNumberToken {
  /** 原文：如 "-3.77"、".026"、"1.2e-5"、"33.5%"、"5,000" */
  token: string
  /** 在源文本中的起始下标 */
  index: number
  /** 数值（已处理负号、千分位、指数；-0 归一为 0） */
  value: number
  /** 带符号的尾数数值（科学计数法对齐时用），如 "2.09e-309" → 2.09 */
  mantissaValue: number
  /** 小数位数：尾数小数点后的数字个数（"0.025"→3，".026"→3，"1.2e-5"→1，整数→0） */
  decimals: number
  /** 尾数去掉符号/小数点/千分位/前导零后的数字串，长度即有效数字位数 */
  significantDigits: string
  /** 是否写成科学计数法（带 e/E 指数） */
  scientific: boolean
  /** 指数值（非科学计数为 0） */
  exponent: number
  /** 是否是不带小数点、不带指数的纯整数写法（"300" / "5,000" / "-2"） */
  integer: boolean
  /** 原文是否紧接百分号（`%` 或全角 `％`，数字与 `%` 间允许空格/制表符）；token 末尾即 % */
  percent: boolean
}

/**
 * 把任意文本切成数字 token。
 * 说明：正则含 `g` 标志，作为模块级常量会被复用，这里每次先重置 lastIndex，
 * 避免上一次调用中途 return/抛错留下脏状态（本函数总是跑完整个字符串）。
 */
function scanNumericTokens(text: string): ParsedNumberToken[] {
  const out: ParsedNumberToken[] = []
  if (!text) return out
  NUMBER_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = NUMBER_TOKEN_RE.exec(text)) !== null) {
    const token = match[0]
    const sign = match[1] ?? ''
    const mantissaRaw = match[2]
    const expRaw = match[3]
    const negative = isMinusSign(sign)

    const mantissa = mantissaRaw.replace(/,/g, '')
    const scientific = expRaw !== undefined
    let exponent = 0
    if (expRaw !== undefined) {
      const expSign = isMinusSign(expRaw[0]) ? '-' : ''
      const expDigits = expRaw.replace(/^[+\-−–－﹣]/, '')
      exponent = Number(expSign + expDigits)
    }

    // 用十进制字符串拼接交给 Number 解析（正确舍入到最近的 double），
    // 避免 `1.2 * 1e-5` 这类二次乘法引入多余尾差。
    const value = Number(`${negative ? '-' : ''}${mantissa}e${exponent}`)
    if (!Number.isFinite(value)) continue // 如 1e999：溢出，跳过
    if (value === 0 && Number(mantissa) !== 0) continue // 如 1e-999：非零尾数下溢成 0，跳过

    const dot = mantissa.indexOf('.')
    const decimals = dot >= 0 ? mantissa.length - dot - 1 : 0
    const significantDigits = mantissa.replace('.', '').replace(/^0+/, '')
    const mantissaValue = Number(`${negative ? '-' : ''}${mantissa}`)
    // 正则已把紧跟数字（允许空格/制表符）的 %/％ 并入 token 原文；据原文末尾判定百分比 token
    const percent = /[%％]$/.test(token)

    out.push({
      token,
      index: match.index,
      value: value === 0 ? 0 : value,
      mantissaValue: mantissaValue === 0 ? 0 : mantissaValue,
      decimals,
      significantDigits,
      scientific,
      exponent,
      integer: dot < 0 && !scientific,
      percent
    })
  }
  return out
}

/* ══════════════════════════════════════════════════════════════════
 * 事实集合
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 收集事实数字（去重，按首次出现顺序返回）。
 *
 * 来源：tables 的 headers / rows 所有单元格 / note（不含 title），keyValues 的 value，
 * diagnostics 的 value。任何文本里的数字（含小整数、年份、阈值、百分比、科学计数、
 * 括号/区间/范围里的数字）都会收进来；这里**不做**解读侧那套过滤。
 */
export function collectFactNumbers(analysis: FactSource): number[] {
  const seen = new Set<number>()

  const add = (value: number): void => {
    if (!Number.isFinite(value)) return
    seen.add(value === 0 ? 0 : value)
  }
  const addText = (text: string): void => {
    for (const tk of scanNumericTokens(text)) add(tk.value)
  }
  const addValue = (value: unknown): void => {
    if (typeof value === 'number') add(value)
    else if (typeof value === 'string') addText(value)
  }

  for (const table of analysis?.tables ?? []) {
    for (const header of table.headers ?? []) addValue(header)
    for (const row of table.rows ?? []) {
      for (const cell of row) addValue(cell)
    }
    if (table.note) addValue(table.note)
  }
  for (const value of Object.values(analysis?.keyValues ?? {})) addValue(value)
  for (const diagnostic of analysis?.diagnostics ?? []) addValue(diagnostic?.value)

  return [...seen]
}

/* ══════════════════════════════════════════════════════════════════
 * 解读侧过滤规则
 * ══════════════════════════════════════════════════════════════════ */

/** 该 token 是否属于「不核对」的类别（小整数 / 年份 / 阈值常数） */
function isSkippedToken(tk: ParsedNumberToken): boolean {
  if (tk.integer) {
    const abs = Math.abs(tk.value)
    if (abs <= SMALL_INTEGER_LIMIT) return true
    if (tk.value >= YEAR_MIN && tk.value <= YEAR_MAX) return true
  }
  return THRESHOLD_CONSTANTS.has(tk.value)
}

/* ══════════════════════════════════════════════════════════════════
 * 舍入与比较（不依赖 toFixed 的字符串输出）
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 把 value 的小数点移动 places 位（正数向右，负数向左），用字符串指数移位实现。
 * 例：shiftDecimal(0.8475, 3) === 847.5（而 0.8475 * 1000 在二进制里是 847.4999…）。
 */
function shiftDecimal(value: number, places: number): number {
  if (!Number.isFinite(value) || value === 0) return value
  const [mantissa, exp] = String(value).split('e')
  const nextExp = (exp ? Number(exp) : 0) + places
  return Number(`${mantissa}e${nextExp}`)
}

/**
 * 四舍五入到指定小数位（half-up，负数远离零：-0.125 → -0.13）。
 * 为什么不直接 `Number(value.toFixed(decimals))`：
 *   - toFixed 对十进制上正好是 5 的数会受二进制表示影响：`(1.005).toFixed(2)` 得
 *     "1.00"、`(2.675).toFixed(2)` 得 "2.67"，而手算四舍五入应是 1.01 / 2.68；
 *   - toFixed 只接受 0–100 位小数，且对极小/极大数会退化成指数串或全 0。
 * 这里先归一到 15 位有效数字去掉二进制尾差，再用字符串指数移位做十进制舍入，
 * 对 0.8475 / 0.0247 / 1.005 / 2.675 这类边界也稳定。
 */
function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value) || value === 0) return value
  const sign = value < 0 ? -1 : 1
  const normalized = Number(Math.abs(value).toPrecision(15))
  const rounded = Math.round(shiftDecimal(normalized, decimals))
  return sign * shiftDecimal(rounded, -decimals)
}

/** 吸收约 8 ulp 的浮点尾差；不放大成“近似相等”（0.1% 相对容差只给科学计数法） */
function sameNumber(a: number, b: number): boolean {
  if (a === b) return true
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) <= Number.EPSILON * 8 * Math.max(Math.abs(a), Math.abs(b))
}

/** 相对误差是否在 relTol 以内（分母取两者绝对值的较大者；异号时比值恒为 2，不会通过） */
function withinRelativeTolerance(a: number, b: number, relTol: number): boolean {
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  if (scale === 0) return true
  return Math.abs(a - b) / scale <= relTol
}

/* ══════════════════════════════════════════════════════════════════
 * 判定：token 是否对得上某个事实数字
 * ══════════════════════════════════════════════════════════════════ */

/** 对任意 fact 值做 A/B/C 三种匹配（不涉及百分比换算） */
function matchesValue(tk: ParsedNumberToken, fact: number): boolean {
  if (!Number.isFinite(fact)) return false
  // A. 精确相等
  if (sameNumber(tk.value, fact)) return true
  if (tk.scientific) return matchesScientific(tk, fact)
  return matchesPlainRounded(tk, fact)
}

/**
 * token 是否对得上某个事实数字。
 *
 * D. **仅百分比 token**（`percent` 为 true）：额外允许 |fact| ≤ 1 的事实按
 *    `fact × 100` 对齐（0–1 比例 → 百分点）。用 shiftDecimal 做十进制移位，避免
 *    `0.74 * 100` 之类的二进制浮点尾差；对齐后沿用 A/B/C 的同一套规则（精确相等、
 *    按 token 小数位 half-up 舍入、≥2 位有效数字、科学计数法 0.1% 相对容差）。
 *    **单向**：只有百分比 token 会换算事实；反向不换算（非百分比 token 不会把事实 /100，
 *    事实 >1 也不会被缩放）。
 */
function matchesFact(tk: ParsedNumberToken, fact: number): boolean {
  if (!Number.isFinite(fact)) return false
  if (matchesValue(tk, fact)) return true
  if (tk.percent && Math.abs(fact) <= 1) {
    return matchesValue(tk, shiftDecimal(fact, 2))
  }
  return false
}

/** 普通写法（整数/小数）：按 token 的小数位数四舍五入对齐，且至少保留 2 位有效数字 */
function matchesPlainRounded(tk: ParsedNumberToken, fact: number): boolean {
  if (tk.significantDigits.length < MIN_SIGNIFICANT_DIGITS) return false
  return sameNumber(roundTo(fact, tk.decimals), tk.value)
}

/**
 * 科学计数法：尾数按小数位对齐，另加 0.1% 相对容差（仅此一种写法享受相对容差）。
 * 例：事实 2.0876321e-309，token "2.09e-309" → 尾数 2.0876321 保留 2 位 = 2.09 ✓；
 *     token "2.19e-309" → 舍入不符、相对误差 4.9% → ✗。
 */
function matchesScientific(tk: ParsedNumberToken, fact: number): boolean {
  if (withinRelativeTolerance(tk.value, fact, SCIENTIFIC_REL_TOLERANCE)) return true
  if (tk.significantDigits.length < MIN_SIGNIFICANT_DIGITS) return false
  // 把事实换算到 token 的指数位（如 1.6696692e-31 配 token 1.67e-31 → 尾数 1.6696692），
  // 再按 token 尾数的小数位数四舍五入，与 token 的带符号尾数比较。
  const factMantissa = shiftDecimal(fact, -tk.exponent)
  return sameNumber(roundTo(factMantissa, tk.decimals), tk.mantissaValue)
}

/* ══════════════════════════════════════════════════════════════════
 * 对外入口：核对解读
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 核对一段 AI 解读里的数字是否都能在事实集合中找到对应值。
 *
 * @param interpretation AI 生成的解读原文（纯文本）
 * @param analysis       事实来源：tables / keyValues / diagnostics
 * @returns `{ ok, checked, mismatches }`；`ok === (mismatches.length === 0)`。
 *          空解读或只有被跳过 token 的解读返回 `{ ok: true, checked: 0, mismatches: [] }`。
 *
 * 说明：
 * - 不修改解读原文；`index` / `context` 只用于让 UI 定位并高亮有疑问的数字。
 * - 同一数字出现多次逐次计数：`checked` 是参与核对的 token 次数，`mismatches` 中
 *   每次未通过的出现各占一条（index 不同）。
 */
export function verifyInterpretationNumbers(
  interpretation: string,
  analysis: FactSource
): NumberVerificationResult {
  const text = typeof interpretation === 'string' ? interpretation : ''
  const facts = collectFactNumbers(analysis)
  const mismatches: NumberMismatch[] = []
  let checked = 0

  for (const tk of scanNumericTokens(text)) {
    if (isSkippedToken(tk)) continue
    checked++
    if (facts.some((fact) => matchesFact(tk, fact))) continue

    const start = Math.max(0, tk.index - CONTEXT_RADIUS)
    const end = Math.min(text.length, tk.index + tk.token.length + CONTEXT_RADIUS)
    mismatches.push({
      token: tk.token,
      index: tk.index,
      context: text.slice(start, end)
    })
  }

  return { ok: mismatches.length === 0, checked, mismatches }
}
