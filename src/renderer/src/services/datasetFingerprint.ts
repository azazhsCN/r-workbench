/**
 * v0.3.8 / T101：数据集指纹 + 步骤过期判断（纯函数模块）
 *
 * ── 为什么需要它 ──
 *
 * v0.3.7 的 `AnalysisStep` 只记录分析当时的代码与结果，不记录「这份结果是对哪一份数据算的」。
 * 用户重新导入 / 修改数据后，旧步骤仍会进入 AI 上下文（`buildStepsContext`）与报告，
 * 于是 AI 会把旧数据的统计量当成当前数据的结论继续推理，报告也会把两份数据的结果拼在一起。
 *
 * 指纹给每份数据一个稳定的身份：`AnalysisStep.datasetFingerprint` 记住分析时的数据身份，
 * 之后用 `isStepStale(step, 当前指纹)` 判断步骤是否过期，用 `filterContextSteps` 在注入
 * AI 上下文 / 报告前过滤掉过期步骤（默认不进入；UI 可提供显式覆盖）。
 *
 * ── 指纹口径（改规则前先读）──
 *
 * `computeDatasetFingerprint` 是**同步、确定、与对象身份无关**的哈希：
 *   1. 列数 + headers 顺序（列名本身）；
 *   2. 每一列按 headers 顺序取 `columnInfo` 的 name / type
 *      （`columnInfo` 按列名索引；重排 `columnInfo` 数组不影响结果；多出 / 缺失条目会计入，
 *      没有对应 `columnInfo` 的 header 用单独的「缺失」标记）；
 *   3. 行数 + 逐行、逐列（按 headers 顺序）的单元格**值**；行的先后顺序有意义；
 *   4. 值按类型规范化：`null` / `undefined` 视为同一种「缺失」；number 按 IEEE-754 双精度位
 *      模式（-0 归一为 0；NaN 统一处理）；string 按 UTF-16 码元 + 长度前缀；boolean / bigint /
 *      Date / 其它对象各有类型标签。**类型标签保证 `1` 与 `'1'`、`null` 与 `'null'` 不会碰撞**。
 *   5. 每行中不在 headers 里的额外键、`columnInfo` 里的 `missing` / `total` 计数**不参与**
 *      哈希：前者不是数据列，后者可由数据推导，且不同导入路径对缺失值的归一化时机可能不同。
 *
 * ⚠️ **不是加密安全哈希**：两路 FNV-1a 32-bit 只用于「是否同一份数据 / 是否变化」的快速判断，
 * 不用于签名、防篡改或安全场景。碰撞概率对本地数据版本判断足够低，但不提供密码学保证。
 *
 * ── 已知取舍 ──
 *
 * - 旧步骤（v0.3.7，无 `datasetFingerprint`）：无法证明它基于当前数据，但也不能因此误杀
 *   所有旧会话。规则是「当前无数据（null）才算 stale；有数据时按可用处理」，见 `isStepStale`。
 * - 重新导入**完全相同**的数据（同值、同类型、同列顺序）指纹不变，步骤仍有效——这是期望行为
 *   （数据内容未变，结果仍成立）。
 * - 行顺序不同 → 指纹不同（行顺序会影响依赖顺序的展示 / 抽样，按「变更」处理）。
 */
import type { ParseResult } from './dataService'
import type { AnalysisStep } from './analysisSteps'

/** 指纹前缀；完整指纹为 `fp-` + 16 位小写十六进制（如 `fp-0123456789abcdef`）。 */
export const DATASET_FINGERPRINT_PREFIX = 'fp-'

/** 完整指纹的格式：`fp-` + 16 位小写十六进制（两路 32-bit 哈希拼接）。 */
export const DATASET_FINGERPRINT_PATTERN = /^fp-[0-9a-f]{16}$/

/* ── FNV-1a 双通道参数 ────────────────────────────────────────────────
 * 通道 A 用标准 FNV-1a 32-bit 参数；通道 B 换一组 offset basis / prime，
 * 两路同时吸收同一字节流，最终拼成 64 bit 输出（降低单路 32-bit 的碰撞概率）。
 * 两路都是奇数乘法因子，保证在 2^32 上可逆、扩散充分。 */
const FNV_OFFSET_A = 0x811c9dc5
const FNV_PRIME_A = 0x01000193
const FNV_OFFSET_B = 0x9e3779b9
const FNV_PRIME_B = 0x85ebca6b

/* ── 值类型标签 ──────────────────────────────────────────────────────
 * 先喂标签再喂值，避免不同类型但字节表示相同的值产生同一指纹
 * （例如 number 1 与 string '1'、null 与 string 'null'）。 */
const TAG_MISSING = 0
const TAG_NUMBER = 1
const TAG_STRING = 2
const TAG_BOOLEAN = 3
const TAG_BIGINT = 4
const TAG_DATE = 5
const TAG_OTHER = 6
/** 该 header 在 columnInfo 中没有对应条目时使用（与任何真实 type 字符串区分）。 */
const TAG_COLUMN_MISSING = 0
const TAG_COLUMN_PRESENT = 1

function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0')
}

/** 对象的兜底字符串化：`Object.create(null)` 等没有 toString 的值不能抛错。 */
function safeToString(v: unknown): string {
  try {
    return String(v)
  } catch {
    try {
      return Object.prototype.toString.call(v)
    } catch {
      return '[unprintable]'
    }
  }
}

/**
 * 增量 FNV-1a 双通道 hasher。
 *
 * 所有 `feed*` 都直接内联字节循环（避免逐字节函数调用），状态保存在两个 number 字段里。
 * 字节流编码约定（全部小端，跨平台一致）：
 * - `u32(v)`：4 字节；
 * - `str(s)`：4 字节长度（UTF-16 码元数）+ 每个码元的低字节、高字节（2 字节/码元）；
 * - `number(v)`：IEEE-754 双精度 8 字节（NaN 走 `str('NaN')`，避免 NaN 位模式差异）。
 */
class FingerprintHasher {
  private a = FNV_OFFSET_A
  private b = FNV_OFFSET_B
  private readonly view = new DataView(new ArrayBuffer(8))

  byte(v: number): void {
    const byte = v & 0xff
    this.a = Math.imul(this.a ^ byte, FNV_PRIME_A)
    this.b = Math.imul(this.b ^ byte, FNV_PRIME_B)
  }

  u32(v: number): void {
    let a = this.a
    let b = this.b
    for (let shift = 0; shift < 32; shift += 8) {
      const byte = (v >>> shift) & 0xff
      a = Math.imul(a ^ byte, FNV_PRIME_A)
      b = Math.imul(b ^ byte, FNV_PRIME_B)
    }
    this.a = a
    this.b = b
  }

  /** 字符串：长度前缀 + UTF-16 码元字节，天然区分 "ab","c" 与 "a","bc"。 */
  str(s: string): void {
    const len = s.length
    let a = this.a
    let b = this.b
    for (let shift = 0; shift < 32; shift += 8) {
      const byte = (len >>> shift) & 0xff
      a = Math.imul(a ^ byte, FNV_PRIME_A)
      b = Math.imul(b ^ byte, FNV_PRIME_B)
    }
    for (let i = 0; i < len; i++) {
      const code = s.charCodeAt(i)
      const lo = code & 0xff
      a = Math.imul(a ^ lo, FNV_PRIME_A)
      b = Math.imul(b ^ lo, FNV_PRIME_B)
      const hi = code >>> 8
      a = Math.imul(a ^ hi, FNV_PRIME_A)
      b = Math.imul(b ^ hi, FNV_PRIME_B)
    }
    this.a = a
    this.b = b
  }

  /** 数字：-0 归一为 0；NaN 走固定字符串；其余按 IEEE-754 位模式（小端）。 */
  number(value: number): void {
    // -0 与 +0 在统计上完全等价，归一后不因符号位产生不同指纹
    const v = value === 0 ? 0 : value
    if (Number.isNaN(v)) {
      this.str('NaN')
      return
    }
    this.view.setFloat64(0, v, true)
    const lo = this.view.getUint32(0, true)
    const hi = this.view.getUint32(4, true)
    let a = this.a
    let b = this.b
    for (let shift = 0; shift < 32; shift += 8) {
      const byte = (lo >>> shift) & 0xff
      a = Math.imul(a ^ byte, FNV_PRIME_A)
      b = Math.imul(b ^ byte, FNV_PRIME_B)
    }
    for (let shift = 0; shift < 32; shift += 8) {
      const byte = (hi >>> shift) & 0xff
      a = Math.imul(a ^ byte, FNV_PRIME_A)
      b = Math.imul(b ^ byte, FNV_PRIME_B)
    }
    this.a = a
    this.b = b
  }

  /** 按类型规范化后喂入一个单元格值。 */
  value(v: unknown): void {
    if (v === null || v === undefined) {
      this.byte(TAG_MISSING)
      return
    }
    switch (typeof v) {
      case 'number':
        this.byte(TAG_NUMBER)
        this.number(v)
        return
      case 'string':
        this.byte(TAG_STRING)
        this.str(v)
        return
      case 'boolean':
        this.byte(TAG_BOOLEAN)
        this.byte(v ? 1 : 0)
        return
      case 'bigint':
        this.byte(TAG_BIGINT)
        this.str(v.toString())
        return
      case 'object': {
        if (v instanceof Date) {
          this.byte(TAG_DATE)
          const time = v.getTime()
          this.str(Number.isNaN(time) ? 'Invalid Date' : v.toISOString())
          return
        }
        this.byte(TAG_OTHER)
        this.str(safeToString(v))
        return
      }
      default:
        // symbol / function 等非常规单元格：只做兜底字符串化，保证不抛错
        this.byte(TAG_OTHER)
        this.str(safeToString(v))
    }
  }

  /** 把两路 32-bit 状态拼成完整指纹：`fp-` + 16 位小写十六进制。 */
  digest(): string {
    return `${DATASET_FINGERPRINT_PREFIX}${hex8(this.a)}${hex8(this.b)}`
  }
}

/**
 * 计算数据集指纹（同步、确定、与对象身份无关）。
 *
 * 时间复杂度 O(列数 + 行数 × 列数 × 单值字节数)，空间 O(列数)（仅一个列名→类型索引；
 * 不构造 JSON、不复制数据）。20 万行 × 数十列量级可用（见 `_notes_v038_t101_core.md` 实测）。
 *
 * 空数据（headers / columnInfo / rows 均为空）返回确定性的固定值（每次调用相同）。
 * 返回格式：`fp-` + 16 位小写十六进制，满足 `DATASET_FINGERPRINT_PATTERN`。
 *
 * ⚠️ 非加密安全：仅用于判断「是否同一份数据 / 数据是否变更」。
 */
export function computeDatasetFingerprint(
  dataset: Pick<ParseResult, 'headers' | 'columnInfo' | 'rows'>
): string {
  const hasher = new FingerprintHasher()
  const headers = Array.isArray(dataset?.headers) ? dataset.headers : []
  const columns = Array.isArray(dataset?.columnInfo) ? dataset.columnInfo : []
  const rows = Array.isArray(dataset?.rows) ? dataset.rows : []

  // columnInfo 按列名索引（同名重复时后项覆盖，与 preconditions 的 Map 行为一致）。
  // 只取 name / type：missing / total 是派生计数，不参与指纹。
  const typeByHeader = new Map<string, string>()
  for (const col of columns) {
    if (!col || typeof col.name !== 'string') continue
    typeByHeader.set(col.name, typeof col.type === 'string' ? col.type : 'unknown')
  }

  // 1) 列数 + 按 headers 顺序的列名，以及「按 header 顺序」的 columnInfo name/type。
  hasher.u32(headers.length)
  for (let i = 0; i < headers.length; i++) {
    const name = typeof headers[i] === 'string' ? headers[i] : String(headers[i])
    hasher.str(name)
    const type = typeByHeader.get(name)
    if (type === undefined) {
      hasher.byte(TAG_COLUMN_MISSING)
    } else {
      hasher.byte(TAG_COLUMN_PRESENT)
      hasher.str(name)
      hasher.str(type)
    }
  }
  // columnInfo 条目总数：相对 headers 多出 / 缺失条目也视为元信息变更（防止「只改元信息」被忽略）
  hasher.u32(columns.length)

  // 2) 行数 + 逐行逐列的值。行顺序有意义，不排序。
  //    每行只读 headers 里的键：不在 headers 中的额外键不是数据列，忽略。
  hasher.u32(rows.length)
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Record<string, unknown> | null | undefined
    if (row === null || row === undefined) {
      for (let c = 0; c < headers.length; c++) hasher.value(undefined)
      continue
    }
    for (let c = 0; c < headers.length; c++) {
      const name = typeof headers[c] === 'string' ? headers[c] : String(headers[c])
      hasher.value(row[name])
    }
  }

  return hasher.digest()
}

/**
 * 指纹的短标识（供步骤卡片 / AI 上下文 / 报告展示）。
 *
 * 取 `fp-` 之后的**前 8 位**十六进制（如 `fp-0123456789abcdef` → `01234567`）。
 * 注意：短标识只用于展示，过期判断一律比较完整指纹（`isStepStale`）。
 */
export function shortFingerprint(fingerprint: string | null | undefined): string {
  if (typeof fingerprint !== 'string') return ''
  const trimmed = fingerprint.trim()
  if (!trimmed) return ''
  const body = trimmed.startsWith(DATASET_FINGERPRINT_PREFIX)
    ? trimmed.slice(DATASET_FINGERPRINT_PREFIX.length)
    : trimmed
  return body.slice(0, 8)
}

/**
 * 判断一个步骤相对当前数据是否过期（stale）。
 *
 * 规则（T101 约定）：
 * - 步骤**没有** `datasetFingerprint`（v0.3.7 旧 step）：只有当前无数据（`currentFingerprint === null`）
 *   才算 stale；当前有数据时按可用处理（不能证明过期，也不误杀旧会话）。
 * - 步骤**有** `datasetFingerprint`：`currentFingerprint === null`（数据被移除 / 无数据）
 *   或与当前指纹不相等 → stale；相等 → 不过期。
 *
 * 纯函数，不修改 step；`currentFingerprint` 需要在当前数据上调用 `computeDatasetFingerprint` 得到。
 */
export function isStepStale(
  step: Pick<AnalysisStep, 'datasetFingerprint'>,
  currentFingerprint: string | null
): boolean {
  const current = currentFingerprint ?? null
  const recorded = step.datasetFingerprint
  if (!recorded) return current === null
  return current === null || recorded !== current
}

/**
 * 过滤掉过期步骤（供 ChatPage 在 `buildStepsContext` 之前调用，也适用于报告候选步骤）。
 *
 * - 不过滤失败 / 取消的步骤（是否纳入由调用方另定；本函数只负责过期判断）。
 * - 不修改入参数组。
 * - 当前数据为 null 时，所有步骤都按 stale 过滤（没有数据就不该把旧步骤喂给 AI）。
 */
export function filterContextSteps(
  steps: AnalysisStep[],
  currentFingerprint: string | null
): AnalysisStep[] {
  return steps.filter((step) => !isStepStale(step, currentFingerprint))
}
