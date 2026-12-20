/**
 * savImport.ts — 主进程的**纯函数**层（无 electron / fs / child_process 依赖，可直接被 Vitest 导入）
 *
 * 本文件承载两类可测逻辑（v0.2.6 只允许新增这一个文件）：
 *   1) SPSS (.sav) 导入：SysVarType 映射、逐行读取与截断检测、缺失值统计（T2/T3）
 *   2) Word 导出：officecli batch 命令构造与输入校验（T12）
 *      + 多节报告（T53）：多 section（heading / tables / interpretation / images）校验与命令构造。
 *        报告侧同样只依赖纯 JS（PNG data URL 用 Buffer 解码，不碰 fs/electron），可直接单测。
 */

import { DOCX_REPORT_LIMITS } from '../shared/docxReport'
import type { DocxReportImageInput, DocxReportSectionInput } from '../shared/docxReport'

/* ═══════════════════════════════════════════════════════════════
 * 一、SPSS (.sav) 导入
 * ═══════════════════════════════════════════════════════════════ */

/**
 * sav-reader 的 `SysVarType` 是一个**未导出**的 const enum：
 *
 *   // node_modules/sav-reader/dist/SysVar.d.ts
 *   export declare const enum SysVarType { numeric = 0, string = 1 }
 *
 * 包入口 `dist/index.d.ts` 只导出 `SavBufferReader` / `SavFileReader` / `DateHelper`，
 * 枚举本身拿不到，因此这里用本地常量镜像它（值必须与上游一致）。
 *
 * ⚠ 绝对不要改回 `v.type === 'numeric'`：`v.type` 的静态类型是 `0 | 1`，与字符串比较
 *   恒为 false（TS2367 + 运行期逻辑错误），会导致**每一个** .sav 列都被标记为 `string`，
 *   于是 `DataContext.getNumericColumns()` 永远为空 → 向导页所有数值方法都选不到变量。
 */
export const SAV_TYPE_NUMERIC = 0
export const SAV_TYPE_STRING = 1

export type SavColumnType = 'numeric' | 'string'

/** 把 sav-reader 的数值枚举映射为本应用前端的列类型 */
export function mapSavColumnType(type: unknown): SavColumnType {
  return type === SAV_TYPE_NUMERIC ? 'numeric' : 'string'
}

/** .sav 单文件大小上限（超过视为异常，避免 OOM） */
export const MAX_SAV_FILE_BYTES = 200 * 1024 * 1024

/**
 * .sav 读取行数上限。
 * 逐行读取并在到达此上限时停止；绝不调用 `readAllRows()`（其实现会先把全部行读进内存，
 * 之前的 `.slice(0, MAX_SAV_ROWS)` 因此完全无法阻止内存峰值随文件总行数增长）。
 */
export const MAX_SAV_ROWS = 200_000

/** 逐行读取所需的最小 reader 契约（`SavReader.readNextRow` 满足它） */
export interface MinimalSavReader {
  readNextRow(includeNulls?: boolean): Promise<unknown>
}

/** 只用到 name / type / missing 三个字段的 sysvar 视图 */
export interface SavSysVarLike {
  name: string
  type?: unknown
  missing?: unknown
}

export interface SavColumnInfo {
  name: string
  type: SavColumnType
  missing: number
  total: number
}

/**
 * `SavMeta` 没有 `nrows`。（旧代码 `sav.meta.nrows ?? MAX_SAFE_INTEGER` 恒为 MAX_SAFE_INTEGER，
 * 是 T3 的根因。）真实用例数是 `meta.header.n_cases`：SPSS 规范里 "Set to the number of cases
 * in the file if it is known, or -1 otherwise"。未知（-1）或非整数时返回 null。
 *
 * 见 node_modules/sav-reader/dist/records/HeaderRecord.d.ts（n_cases 字段注释）。
 */
export function declaredCaseCount(meta: unknown): number | null {
  const header = (meta as { header?: { n_cases?: unknown } } | null | undefined)?.header
  const n = header?.n_cases
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return null
  return n
}

/** 把一行原始对象补全为「每个表头都有值」的对象（null/undefined → ''，与旧行为一致） */
export function normalizeSavRow(
  row: unknown,
  headers: readonly string[]
): Record<string, unknown> {
  const src = (row ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const h of headers) {
    const val = src[h]
    out[h] = val === null || val === undefined ? '' : val
  }
  return out
}

export function normalizeSavRows(
  rows: readonly unknown[],
  headers: readonly string[]
): Record<string, unknown>[] {
  return rows.map((r) => normalizeSavRow(r, headers))
}

/**
 * 单元格是否算作缺失。
 * 与 v0.2.5 的判定保持一致，仅抽出为纯函数：
 *  空串 / null / undefined、等于 `missing` 声明值（数字或数组之一）、
 *  以及字符串形态的 '.' / 'NA' / 空白。
 */
export function isMissingCell(value: unknown, missingValues?: unknown): boolean {
  if (value === '' || value === null || value === undefined) return true
  if (typeof missingValues === 'number' && value === missingValues) return true
  if (Array.isArray(missingValues) && missingValues.includes(value as never)) return true
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '' || trimmed === '.' || trimmed.toLowerCase() === 'na') return true
  }
  return false
}

/** 逐列统计缺失数 + 列类型（T2 的类型映射在此生效） */
export function computeColumnInfo(
  sysVars: readonly SavSysVarLike[],
  rows: readonly Record<string, unknown>[]
): SavColumnInfo[] {
  return sysVars.map((v) => {
    let missing = 0
    for (const row of rows) {
      if (isMissingCell(row[v.name], v.missing)) missing++
    }
    return {
      name: v.name,
      type: mapSavColumnType(v.type),
      missing,
      total: rows.length
    }
  })
}

export interface ReadSavRowsOptions {
  /** 最多读取的行数，默认 MAX_SAV_ROWS */
  maxRows?: number
  /**
   * 读取达到上限后，是否再多读一行以确认被截断（默认 true）。
   * 需要多一次 `readNextRow()`，但能在文件头未记录用例数时给出准确的 truncated 标志。
   */
  probeTruncation?: boolean
  /** 文件头声明的用例数（`declaredCaseCount(meta)`）；已知且 ≤ maxRows 时跳过探测 */
  declaredRows?: number | null
}

export interface ReadSavRowsResult {
  rows: Record<string, unknown>[]
  /** 是否因为 maxRows 上限而丢弃了后续行 */
  truncated: boolean
  /** 实际读入的行数（= rows.length） */
  readRows: number
  /** 文件头声明的用例数；未知为 null */
  declaredRows: number | null
  /** 真实用例数：已声明则用声明值，否则未截断时等于 readRows，截断时未知（null） */
  totalRows: number | null
}

/** 把任意外部传入的 maxRows 收敛到安全区间 */
export function clampMaxRows(maxRows: unknown): number {
  const n = typeof maxRows === 'number' && Number.isFinite(maxRows) ? Math.floor(maxRows) : MAX_SAV_ROWS
  if (n <= 0) return MAX_SAV_ROWS
  return Math.min(n, MAX_SAV_ROWS)
}

/**
 * **逐行**读取 .sav（T3 核心修复）。
 *
 * 内存占用上界 = maxRows 行，与文件总行数无关。读者只需满足 `readNextRow()`：
 * sav-reader 的 `SavReader.readNextRow()` 在 EOF 返回 `null`（也会在数据耗尽时返回
 * `undefined`），两者都视为结束。纯函数、无 IO 依赖，可注入 fake reader 做单测。
 */
export async function readSavRowsIncremental(
  reader: MinimalSavReader,
  headers: readonly string[],
  options: ReadSavRowsOptions = {}
): Promise<ReadSavRowsResult> {
  const maxRows = clampMaxRows(options.maxRows)
  const probeTruncation = options.probeTruncation !== false
  const declaredRows =
    typeof options.declaredRows === 'number' && Number.isInteger(options.declaredRows) && options.declaredRows >= 0
      ? options.declaredRows
      : null

  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < maxRows; i++) {
    const raw = await reader.readNextRow()
    if (raw === null || raw === undefined) break
    rows.push(normalizeSavRow(raw, headers))
  }

  let truncated = false
  if (declaredRows !== null && declaredRows > rows.length) {
    // 文件头已声明总数且比读到的多 → 必然截断，无需探测
    truncated = true
  } else if (rows.length === maxRows && probeTruncation) {
    // 恰好读满上限：多读一行判断是否还有数据
    const probe = await reader.readNextRow()
    truncated = probe !== null && probe !== undefined
  }

  const totalRows = declaredRows !== null ? declaredRows : truncated ? null : rows.length

  return { rows, truncated, readRows: rows.length, declaredRows, totalRows }
}

/** 生成给用户看的截断提示文案（IPC 返回值的一部分） */
export function buildTruncationNotice(
  result: Pick<ReadSavRowsResult, 'truncated' | 'readRows' | 'totalRows'>,
  maxRows: number = MAX_SAV_ROWS
): string | null {
  if (!result.truncated) return null
  const total = result.totalRows === null ? '超过' : String(result.totalRows)
  return `数据量过大：文件共 ${total} 例，已仅导入前 ${maxRows.toLocaleString('en-US')} 例（实际 ${result.readRows.toLocaleString('en-US')} 行），后续分析基于截断后的数据。`
}

/* ═══════════════════════════════════════════════════════════════
 * 一之二、修正 sav-reader 2.0.8 的行读取缺陷（F3-c，2026-02 实测发现）
 *
 * 背景：`SavReader.readNextRow()` / `readAllRows()` 在**任何**字节压缩（`$FL2`）的 .sav 上
 * 都不可靠。实测（Node 20/Electron 33 与 Node 24 结果一致，sav-reader@2.0.8 为 npm 最新版）：
 *   1) `CommandReader.peekByte()`（dist/internal-readers/CommandReader.js）在 8 字节命令块
 *      的剩余字节全为 0 时会把 `commandBuffer[8]`（= `undefined`）当成“下一个非零字节”返回：
 *          let b = this.commandBuffer[i];
 *          while (b === 0 && i < 8) { i++; b = this.commandBuffer[i]; }   // i 可能变成 8
 *          if (b !== 0) return b;                                        // undefined !== 0 → return undefined
 *      `SavReader.readNextRow()` 的首行 EOF 判定是 `if (b === null || b === undefined) return null`
 *      → **读到第 1 行就被当成文件结束**。
 *   2) 即使修掉 (1)，`readNextRow()` 也不处理 SPSS 的 EOF 命令码 **252**：`readDouble2` 返回
 *      null（被当作缺失值丢弃），而 `read8CharString` 返回 null 后 `str += varStr` 会把
 *      `null` 拼成字符串 `"null"` → 凭空多出一行 `{ name: 'null' }`。
 *
 * 因此本模块**自行实现逐行读取**，直接复用 `CommandReader` 的公开原语
 * （`peekByte` 之外：`commandPointer` / `commandBuffer` / `readDouble2` / `read8CharString`），
 * 并把「下一个数据字节」定义为：命令块内剩余的非零字节，否则看下一个命令块的首字节；
 * 得到 `null`（无字节）或 **252（EOF 标记）** 时结束。
 *
 * 与 R `foreign::read.spss` 的交叉验证见 .tmp-verify 验证脚本（small.sav 6 行、big.sav 30 万行、
 * exact.sav 20 万行，数值逐一比对）。
 * ═══════════════════════════════════════════════════════════════ */

/** SPSS 压缩数据流中的 EOF 命令码（SPSS 规范：252 = end of file） */
export const SAV_COMPRESSED_EOF_CODE = 252

export interface SavCommandReaderLike {
  commandPointer: number
  commandBuffer: Uint8Array | null
  reader: { peek(len: number): Promise<Uint8Array> }
  readDouble2(compression: unknown): Promise<number | null>
  read8CharString(compression: unknown): Promise<string | null>
}

export interface SavStringSysVarLike extends SavSysVarLike {
  __child_string_sysvars?: SavStringSysVarLike[]
  __nb_string_contin_recs?: number
}

export interface SavReaderLike {
  meta: {
    sysvars: SavStringSysVarLike[]
    header: { compression?: unknown }
  }
  reader: SavCommandReaderLike
}

export interface SavRowReader extends MinimalSavReader {
  readNextRow(includeNulls?: boolean): Promise<Record<string, unknown> | null>
}

/**
 * 「下一个数据字节」：命令块内剩余的非零字节；若剩余全为 0（填充/忽略码，读取时会被
 * `readDouble2`/`read8CharString` 的 `while (code === 0)` 跳过），则看下一个命令块的首字节
 * —— 此时底层流位置正好停在下一个 8 字节块的起始处。
 * 返回 `null` 表示真正的文件结束（底层已无字节可 peek）。
 */
export async function peekNextSavDataByte(cmd: SavCommandReaderLike): Promise<number | null> {
  if (cmd.commandPointer > 0 && cmd.commandPointer < 8 && cmd.commandBuffer) {
    for (let i = cmd.commandPointer; i < 8; i++) {
      const b = cmd.commandBuffer[i]
      if (b !== 0) return b
    }
  }
  try {
    const buf = await cmd.reader.peek(1)
    if (!buf || buf.length !== 1) return null
    return buf[0]
  } catch {
    // 底层流已耗尽：AsyncChunkReader/AsyncReader 在真正 EOF 时抛错
    return null
  }
}

/**
 * 逐行读取一行 .sav 数据（修正版）。
 * 语义与 `SavReader.readNextRow()` 一致：非压缩模式读原始 double/8 字节字符串；
 * 压缩模式读命令码。遇到 EOF 标记或无数据返回 `null`。
 */
export async function readNextSavRow(
  sav: SavReaderLike,
  includeNulls = false
): Promise<Record<string, unknown> | null> {
  const cmd = sav.reader
  const compression = sav.meta?.header?.compression ?? null

  const next = await peekNextSavDataByte(cmd)
  if (next === null || next === SAV_COMPRESSED_EOF_CODE) return null

  const row: Record<string, unknown> = {}
  for (const v of sav.meta.sysvars) {
    if (v.type === SAV_TYPE_NUMERIC) {
      const d = await cmd.readDouble2(compression)
      if (includeNulls || (d !== null && d !== undefined)) row[v.name] = d
    } else if (v.type === SAV_TYPE_STRING) {
      const allSysVars = [v, ...(v.__child_string_sysvars ?? [])]
      let str = ''
      for (const sv of allSysVars) {
        let varStr = ''
        // 上游这里是 `varStr += await read8CharString(...)`：一旦返回 null 就拼成字符串 "null"
        const head = await cmd.read8CharString(compression)
        if (typeof head === 'string') varStr += head
        const continuations = sv.__nb_string_contin_recs ?? 0
        for (let j = 0; j < continuations; j++) {
          const cont = await cmd.read8CharString(compression)
          if (typeof cont === 'string') varStr += cont
        }
        if (varStr.length > 255) varStr = varStr.substring(0, 255)
        str += varStr
      }
      const strVal = str.trimEnd()
      if (includeNulls || strVal.length > 0) row[v.name] = strVal
    }
  }
  return row
}

/**
 * 把 `SavBufferReader` / `SavFileReader` 实例包装成一个**修正过的**行读取器。
 * 不做任何 monkey-patch：只使用 reader 的公开字段与原语，因此对上游版本升级是安全的
 * （若上游修好了，本函数仍可继续工作）。
 */
export function createSavRowReader(sav: unknown): SavRowReader {
  const source = sav as SavReaderLike
  return {
    readNextRow: (includeNulls = false) => readNextSavRow(source, includeNulls)
  }
}

/* ═══════════════════════════════════════════════════════════════
 * 二、R 脚本 stdout 解析
 * ═══════════════════════════════════════════════════════════════ */

/**
 * R 安装目录版本号的**数值**降序比较（最新版本优先）。
 * 旧的 `versions.sort().reverse()` 是字典序：`['R-4.6.0','R-4.10.0']` 排序后会优先选中
 * **R-4.6.0**，用户装了 4.10 反而用到旧版。此函数同时可用于对 `--version` 输出的版本号排序。
 */
export function compareRVersionDesc(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .replace(/^R-?/i, '')
      .split(/[.\-+_]/)
      .map((p) => Number.parseInt(p, 10))
      .filter((n) => !Number.isNaN(n))
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0) // 降序
    if (diff !== 0) return diff
  }
  return 0
}

export interface RStdoutParseResult {
  /** 去掉哨兵后的正文输出 */
  output: string
  /** 错误行数组（0 或 1 项；保留多行原文） */
  errors: string[]
  /** 错误原文（无错误为 null） */
  error: string | null
  /** 是否看到 `__RWB_DONE__`（脚本正常跑完的标志） */
  completed: boolean
}

/**
 * 解析 R 侧包装脚本的 stdout。
 *
 * 旧实现是 `stdout.match(/__RWB_ERROR__:(.*)/)`：JS 的 `.` **不匹配换行**，
 * 于是 `conditionMessage(e)` 里的多行 R 报错只留下第一行；`[1]` 又丢掉了 `\n` 之外的内容。
 * 这里改为先定位哨兵、再截到 `__RWB_DONE__` 之前，完整保留多行报错。
 *
 * 同时暴露 `completed`，超时/被 maxBuffer 杀掉的进程不会有 `__RWB_DONE__`。
 */
export function parseRScriptStdout(stdout: unknown): RStdoutParseResult {
  const text = typeof stdout === 'string' ? stdout : ''
  const START = '__RWB_ERROR__:'
  const DONE = '__RWB_DONE__'

  const completed = text.includes(DONE)
  const startIdx = text.indexOf(START)

  let error: string | null = null
  let output: string

  if (startIdx >= 0) {
    const after = text.slice(startIdx + START.length)
    const doneIdx = after.indexOf(DONE)
    const rawError = doneIdx >= 0 ? after.slice(0, doneIdx) : after
    const cleaned = rawError.trim()
    error = cleaned.length > 0 ? cleaned : '（R 未提供错误信息）'
    output = text.slice(0, startIdx) + (doneIdx >= 0 ? after.slice(doneIdx + DONE.length) : '')
  } else {
    output = text
  }

  // 兜底：正文里若还残留 DONE 标记则去掉
  output = output.split(DONE).join('').trim()

  return { output, errors: error ? [error] : [], error, completed }
}

/**
 * 从 R 的 stderr 中提取 warning 消息。
 *
 * v0.2.7：`RExecuteResult.warnings` 自 v0.2.6 起就在类型里声明，但 `r:execute`
 * 的返回对象**从未给它赋值**，于是渲染层的警告面板（ChatPage / WizardPage）
 * 永远是空的。用户在"卡方期望频数不足""存在结点无法计算精确 p 值"这类
 * 前提不满足的情况下拿不到任何提示——这属于静默错误。
 *
 * R 包装脚本设了 `options(warn = 1)`，因此 warning 会立即写入 stderr。实测形态：
 *   1) 单行：   Warning in t.test(x, y) : cannot compute exact p-value with ties
 *   2) 块标题： Warning message:
 *               In chisq.test(x) : Chi-squared approximation may be incorrect
 *   3) 多行：   Warning message:
 *               In model.matrix.default(mt, mf, contrasts) :
 *                 non-list contrasts argument ignored
 *   4) 汇总：   In addition: Warning messages:
 *               1: In a : second
 *               （内容是前文已出现过的，必须跳过以免重复计数）
 *
 * 只取 warning，不取 error（error 由 `__RWB_ERROR__` 哨兵走 errors 通道）。
 */
export function parseRWarnings(stderr: unknown): string[] {
  const text = typeof stderr === 'string' ? stderr : ''
  if (!text.trim()) return []

  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  /** 当前正在累积的 warning（多行时会追加） */
  let current: string[] | null = null
  /** 是否处在 "In addition: Warning messages:" 汇总块内（内容需丢弃） */
  let inSummary = false

  const flush = (): void => {
    if (!current) return
    const body = current.join(' ').replace(/\s+/g, ' ').trim()
    if (body.length > 0) out.push(body)
    current = null
  }

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '')
    const trimmed = line.trim()
    if (!trimmed) continue

    // ── 汇总块开始：后续条目是前文 warning 的重复 ──
    if (/^In addition:\s*Warning messages?:/i.test(trimmed)) {
      flush()
      inSummary = true
      continue
    }

    // ── 汇总块内的 "1: In a : second" 形式条目，跳过 ──
    if (inSummary) {
      if (/^\d+:\s/.test(trimmed)) continue
      // 遇到非汇总格式的行，说明汇总块结束
      inSummary = false
    }

    // ── 块标题 "Warning message:" / "Warning messages:" —— 单独不成条，等下一行 ──
    if (/^(Warning messages?|警告信息)\s*:?\s*$/i.test(trimmed)) {
      flush()
      current = []
      continue
    }

    // ── warning 起始行（带内容） ──
    if (/^(Warning|警告)\b/i.test(trimmed)) {
      flush()
      current = [stripWarningPrefix(trimmed)]
      continue
    }

    // ── 续行：缩进的上下文，或 "In ... :" 形式的调用位置 ──
    if (current !== null) {
      current.push(trimmed)
      continue
    }
  }
  flush()

  return out.map((w) => w.slice(0, 500)).filter((w) => w.length > 0)
}

/** 去掉 "Warning in foo() :" / "Warning:" / "Warning message:" 前缀，只留正文 */
function stripWarningPrefix(s: string): string {
  return s
    .replace(/^Warning messages?\s*:\s*/i, '')
    .replace(/^Warning\s+in\s+[^:]*:\s*/i, '')
    .replace(/^Warning\s*:\s*/i, '')
    .replace(/^警告信息?\s*[:：]\s*/, '')
    .trim()
}


/* ═══════════════════════════════════════════════════════════════
 * 三、Word 导出（officecli batch）
 * ═══════════════════════════════════════════════════════════════ */

/** 单次导出的规模上限（超出直接报错，而不是静默生成一个卡死的文档） */
export const MAX_DOCX_TABLES = 50
export const MAX_DOCX_TABLE_ROWS = 1000
export const MAX_DOCX_TABLE_COLS = 60
/** 全文档单元格总量上限（含表头行） */
export const MAX_DOCX_CELLS = 60_000
/** 单个段落文本长度上限 */
export const MAX_DOCX_TEXT_CHARS = 20_000
/** 单张表的标题/表注长度上限 */
export const MAX_DOCX_TABLE_LABEL_CHARS = 500

export interface DocxTableInput {
  title?: unknown
  headers?: unknown
  rows?: unknown
  note?: unknown
}

export interface NormalizedDocxTable {
  title: string
  note: string
  headers: string[]
  rows: string[][]
  /** 实际建表的列数 = max(headers.length, 最长数据行长度)，避免 tc[] 越界 */
  cols: number
  /** 建表行数 = 数据行数 + 1（表头行） */
  tableRows: number
}

export interface NormalizedDocxPayload {
  title: string
  tables: NormalizedDocxTable[]
  interpretation: string
  savePath: string
}

export interface OfficecliBatchCommand {
  command: string
  [key: string]: unknown
}

/** 把任意值渲染成单行文本（去掉控制字符；officecli 的 prop 文本对 \n 有特殊语义） */
export function toDocxText(value: unknown, maxChars = MAX_DOCX_TEXT_CHARS): string {
  if (value === null || value === undefined) return ''
  const s = typeof value === 'string' ? value : String(value)
  return s
    .replace(/\r\n/g, ' ')
    .replace(/[\r\n\t\v\f]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, maxChars)
}

/**
 * 校验并归一化 Word 导出请求。
 * 旧实现直接 `tables.length`（`tables: undefined` → TypeError）且按 `headers.length` 建表
 * （参差行会去 set 不存在的 `tc[]`，实测真实 CLI 直接 exit 1）。
 */
export function validateDocxPayload(data: unknown): NormalizedDocxPayload {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('无效参数：导出请求必须是对象')
  }
  const payload = data as DocxTableInput & {
    title?: unknown
    tables?: unknown
    interpretation?: unknown
    savePath?: unknown
  }

  if (typeof payload.title !== 'string') throw new Error('无效参数：title 必须是字符串')
  const title = toDocxText(payload.title, MAX_DOCX_TEXT_CHARS)
  if (title.trim() === '') throw new Error('无效参数：title 不能为空')

  if (typeof payload.savePath !== 'string' || payload.savePath.trim() === '') {
    throw new Error('无效参数：savePath 必须是字符串')
  }
  const savePath = payload.savePath

  if (!Array.isArray(payload.tables)) {
    throw new Error('无效参数：tables 必须是数组')
  }
  if (payload.tables.length > MAX_DOCX_TABLES) {
    throw new Error(`表格数量超限（${payload.tables.length} > ${MAX_DOCX_TABLES}）`)
  }

  const interpretation =
    payload.interpretation === undefined || payload.interpretation === null
      ? ''
      : typeof payload.interpretation === 'string'
        ? payload.interpretation
        : (() => {
            throw new Error('无效参数：interpretation 必须是字符串')
          })()

  const cellState: TableCellState = { totalCells: 0 }
  const tables: NormalizedDocxTable[] = payload.tables.map((raw, index) =>
    normalizeDocxTable(raw, `第 ${index + 1} 张表`, cellState)
  )

  return { title, tables, interpretation, savePath }
}

/** 跨表累计状态：单次导出与多节报告共用同一个 MAX_DOCX_CELLS 上限 */
interface TableCellState {
  totalCells: number
}

/**
 * 校验并归一化**一张**表（单次导出与多节报告共用，避免两份校验逻辑漂移）。
 * `label` 是错误信息前缀：单次导出为「第 N 张表」，报告为「第 X 节第 Y 张表」。
 * `cellState.totalCells` 跨表累计，超过 MAX_DOCX_CELLS 抛错。
 */
function normalizeDocxTable(raw: unknown, label: string, cellState: TableCellState): NormalizedDocxTable {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label}：表格必须是对象`)
  }
  const t = raw as DocxTableInput
  if (!Array.isArray(t.headers)) throw new Error(`${label}：headers 必须是数组`)
  if (!Array.isArray(t.rows)) throw new Error(`${label}：rows 必须是数组`)

  const headers = t.headers.map((h) => toDocxText(h, MAX_DOCX_TABLE_LABEL_CHARS))
  const rows = t.rows.map((row) => {
    if (!Array.isArray(row)) throw new Error(`${label}：rows 的元素必须是数组`)
    return row.map((cell) => toDocxText(cell, MAX_DOCX_TEXT_CHARS))
  })

  if (rows.length + 1 > MAX_DOCX_TABLE_ROWS) {
    throw new Error(`${label}：行数超限（${rows.length} + 表头 > ${MAX_DOCX_TABLE_ROWS}）`)
  }
  const widest = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const cols = Math.max(headers.length, widest)
  if (cols === 0) throw new Error(`${label}：表头与数据行都为空`)
  if (cols > MAX_DOCX_TABLE_COLS) {
    throw new Error(`${label}：列数超限（${cols} > ${MAX_DOCX_TABLE_COLS}）`)
  }

  cellState.totalCells += (rows.length + 1) * cols
  if (cellState.totalCells > MAX_DOCX_CELLS) {
    throw new Error(`单元格总量超限（> ${MAX_DOCX_CELLS}）`)
  }

  return {
    title: toDocxText(t.title, MAX_DOCX_TABLE_LABEL_CHARS),
    note: toDocxText(t.note, MAX_DOCX_TABLE_LABEL_CHARS),
    headers,
    rows,
    cols,
    tableRows: rows.length + 1
  }
}

const THREE_LINE_TABLE_PROPS: Record<string, string> = {
  'border.top': 'single',
  'border.top.sz': '12',
  'border.bottom': 'single',
  'border.bottom.sz': '12',
  'border.left': 'none',
  'border.right': 'none',
  'border.insideH': 'none',
  'border.insideV': 'none'
}

/**
 * 构造 officecli `batch` 的 JSON 命令数组。
 *
 * 旧实现**每个单元格一次 execFileAsync**：实测 20 行 × 10 列 = 226 次进程创建。
 * `batch` 在一次 open/save 周期内应用全部命令（officecli batch --help），因此整个文档
 * 只需常数个进程：`create` → `batch` → `close`。
 */
export function buildDocxBatchCommands(payload: NormalizedDocxPayload): OfficecliBatchCommand[] {
  const cmds: OfficecliBatchCommand[] = []

  // 报告标题
  cmds.push({
    command: 'add',
    parent: '/',
    type: 'paragraph',
    props: { text: payload.title, bold: 'true', size: '18' }
  })

  payload.tables.forEach((table, ti) => {
    cmds.push(...buildTableCommands(table, ti + 1))
  })

  // 解读文字
  if (payload.interpretation) {
    cmds.push({ command: 'add', parent: '/', type: 'paragraph', props: { text: ' ' } })
    for (const line of payload.interpretation.split(/\r?\n/)) {
      if (!line.trim()) continue
      cmds.push({
        command: 'add',
        parent: '/',
        type: 'paragraph',
        props: { text: toDocxText(line) }
      })
    }
  }

  return cmds
}

/**
 * 生成**一张表**的全部 batch 命令：表题 → 建表 → 三线表边框 → 表头行 → 数据行 → 表注。
 * 单次导出（`buildDocxBatchCommands`）与多节报告（`buildReportBatchCommands`）共用，命令顺序
 * 与旧实现逐条一致。
 *
 * ⚠️ 表题 / 表注是 `add paragraph`，会占用 `/body/p[N]` 段落序号；表格本身不占段落序号。
 * 报告侧因此用 `countRootParagraphCommands` 把本函数返回的段落数计入图片锚点计数。
 */
function buildTableCommands(table: NormalizedDocxTable, tableIdx: number): OfficecliBatchCommand[] {
  const cmds: OfficecliBatchCommand[] = []

  if (table.title) {
    cmds.push({
      command: 'add',
      parent: '/',
      type: 'paragraph',
      props: { text: table.title, bold: 'true', size: '14' }
    })
  }

  // 建表：cols 已取 max(headers, 最长行)，绝不越界
  cmds.push({
    command: 'add',
    parent: '/',
    type: 'table',
    props: { rows: String(table.tableRows), cols: String(table.cols) }
  })

  // 三线表外观
  cmds.push({
    command: 'set',
    path: `/body/tbl[${tableIdx}]`,
    props: { ...THREE_LINE_TABLE_PROPS }
  })

  // 表头行底部细线 + 表头文字
  for (let c = 0; c < table.cols; c++) {
    cmds.push({
      command: 'set',
      path: `/body/tbl[${tableIdx}]/tr[1]/tc[${c + 1}]`,
      props: { 'border.bottom': 'single', 'border.bottom.sz': '4' }
    })
  }
  for (let c = 0; c < table.headers.length; c++) {
    cmds.push({
      command: 'set',
      path: `/body/tbl[${tableIdx}]/tr[1]/tc[${c + 1}]`,
      props: { text: table.headers[c], bold: 'true' }
    })
  }

  // 数据行（只写该行真实存在的单元格）
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r]
    for (let c = 0; c < row.length; c++) {
      cmds.push({
        command: 'set',
        path: `/body/tbl[${tableIdx}]/tr[${r + 2}]/tc[${c + 1}]`,
        props: { text: row[c] }
      })
    }
  }

  if (table.note) {
    cmds.push({
      command: 'add',
      parent: '/',
      type: 'paragraph',
      props: { text: table.note, italic: 'true', size: '10' }
    })
  }

  return cmds
}

/**
 * 一批命令里在 `/` 上追加的 paragraph 数 = 这些命令会占用的 `/body/p[N]` 序号数
 *（表格、单元格 set、picture 都不占段落序号）。
 */
function countRootParagraphCommands(commands: readonly OfficecliBatchCommand[]): number {
  return commands.filter((c) => c.command === 'add' && c.parent === '/' && c.type === 'paragraph').length
}

/** officecli 的执行计划：常数个进程（旧实现是 O(行×列) 个） */
export interface DocxExportPlan {
  /** 建表命令总数（统计口径与旧实现一致） */
  commandCount: number
  /** 子进程调用次数（新实现为常数） */
  processCount: number
  commands: OfficecliBatchCommand[]
}

export function planDocxExport(payload: NormalizedDocxPayload): DocxExportPlan {
  const commands = buildDocxBatchCommands(payload)
  return {
    commandCount: commands.length,
    // create + batch + close（+ 失败时的兜底 close 不计入正常路径）
    processCount: 3,
    commands
  }
}

/** 把 officecli `batch --json` 的返回体归一化为可读错误（envelope: success/error/warnings） */
export function parseOfficecliEnvelope(stdout: string): {
  success: boolean
  error: string | null
  warnings: string[]
} {
  const text = (stdout || '').trim()
  if (!text) return { success: false, error: 'officecli 无输出', warnings: [] }
  try {
    const parsed = JSON.parse(text) as {
      success?: unknown
      error?: unknown
      warnings?: unknown
      message?: unknown
    }
    const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => String(w)) : []
    if (parsed.success === false) {
      const err =
        parsed.error && typeof parsed.error === 'object'
          ? JSON.stringify(parsed.error)
          : String(parsed.error ?? parsed.message ?? 'officecli 报告失败')
      return { success: false, error: err, warnings }
    }
    return { success: true, error: null, warnings }
  } catch {
    // 非 JSON（例如 --json 未生效）：只要退出码为 0 就当作成功，把输出留给调用方记录
    return { success: true, error: null, warnings: [] }
  }
}

/* ═══════════════════════════════════════════════════════════════
 * 四、多节 Word 报告（T53：多分析 → 一份 Word，含图片）
 *
 * 与单次导出（第三节）的关系：
 *   - 校验 / 命令构造**并排复用**：表格走同一个 `normalizeDocxTable`，命令走同一个
 *     `buildTableCommands`；单次导出的入参、命令序列与返回语义完全不变。
 *   - 报告新增：多节标题、解读、每节表格（序号跨节连续）、PNG 图片（占位段 + picture run + 图注）。
 *
 * 段落计数规则（图片 parent 的 /body/p[N] 必须精确）：
 *   1) 只有 `{"command":"add","parent":"/","type":"paragraph"}` 会新增一个 `/body/p[N]`：
 *      报告标题、节标题、表题、表注、解读的每个非空行、图片占位段、图注。
 *   2) 表格 `add table` 与单元格 `set` 不占段落序号；`add picture` 是挂到已有段落上的 run，
 *      也不占段落序号。
 *   3) 图片流程：先 add 一个 `{text:' '}` 占位段（它成为 `/body/p[N]`，N = 此前已添加段落数 + 1），
 *      紧接着以该段为 parent 执行 `add picture`，最后按需 add 图注段。
 *   4) 实现上所有正文段落都经同一个 `addParagraph()` 追加并自增 `paragraphCount`；
 *      表格命令里的表题/表注段落用 `countRootParagraphCommands()` 补计，表本身不计。
 * ═══════════════════════════════════════════════════════════════ */

export const MAX_REPORT_SECTIONS = DOCX_REPORT_LIMITS.maxSections
export const MAX_REPORT_IMAGES = DOCX_REPORT_LIMITS.maxImages
export const MAX_REPORT_IMAGE_BYTES = DOCX_REPORT_LIMITS.maxImageBytes
export const MAX_REPORT_CAPTION_CHARS = DOCX_REPORT_LIMITS.maxCaptionChars
export const MAX_REPORT_HEADING_CHARS = DOCX_REPORT_LIMITS.maxHeadingChars
/** 全报告表格总数上限（= 单次导出的 MAX_DOCX_TABLES，二者由单测钉住一致） */
export const MAX_REPORT_TABLES = DOCX_REPORT_LIMITS.maxTables

/** PNG data URL 前缀（必须严格匹配；不接受 jpeg/webp/svg 或大小写变体） */
export const PNG_DATA_URL_PREFIX = 'data:image/png;base64,'
/** PNG 文件头 magic bytes：89 50 4E 47（完整签名前 4 字节） */
export const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47] as const

/** 校验/归一化后的图片（dataUrl 保留原串，IPC 层落盘时再解码；bytes 供诊断/单测） */
export interface NormalizedReportImage {
  dataUrl: string
  /** 已去空白并截断到 MAX_REPORT_CAPTION_CHARS 的图注；无图注为 '' */
  caption: string
  /** 解码后的 PNG 字节数 */
  bytes: number
}

export interface NormalizedReportSection {
  heading: string
  /** 无解读时为 '' */
  interpretation: string
  tables: NormalizedDocxTable[]
  images: NormalizedReportImage[]
}

export interface NormalizedReportPayload {
  title: string
  savePath: string
  sections: NormalizedReportSection[]
}

/**
 * 严格解码一张 PNG data URL。
 *
 * 校验顺序：前缀 → base64 字符集/长度 → 解码大小（单张 ≤ maxBytes）→ PNG magic → Buffer。
 * 不信任 `Buffer.from(x, 'base64')` 的宽松行为（它会静默忽略非法字符并解出截断数据）：
 * 这里要求标准 base64（允许省略末尾 `=` 的等价写法，内部补回），并重新编码比对以拒绝
 * 非法尾比特 / 多余填充。
 *
 * 只检查 PNG 文件头 `89 50 4E 47`（按契约）；IHDR 结构与 CRC 由最终 officecli 写入/validate 兜底。
 * 抛出的 Error.message 以 `label` 开头（如「第 2 节第 1 张图：…」）。
 */
export function decodePngDataUrl(
  dataUrl: unknown,
  label = '图片',
  maxBytes: number = MAX_REPORT_IMAGE_BYTES
): Buffer {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error(`${label}：仅支持 PNG data URL（必须以 ${PNG_DATA_URL_PREFIX} 开头）`)
  }
  const payload = dataUrl.slice(PNG_DATA_URL_PREFIX.length)
  if (payload.length === 0) throw new Error(`${label}：PNG base64 数据为空`)

  // 早拒：合法 base64 的编码长度超过 4*ceil(maxBytes/3) 时，解码结果必然 > maxBytes。
  // 放在 regex/解码之前，避免为超大输入分配内存或做无谓扫描。
  if (payload.length > 4 * Math.ceil(maxBytes / 3)) {
    throw new Error(`${label}：图片过大（解码后超过 ${maxBytes} 字节，上限 ${maxBytes} 字节）`)
  }

  // 字符集：标准 base64 字母表，`=` 只能出现在末尾且最多 2 个；长度 % 4 === 1 不可能是合法 base64
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length % 4 === 1) {
    throw new Error(`${label}：PNG base64 数据无效`)
  }
  // 补齐省略的末尾 '='（标准 base64 允许省略），再按补齐后的串计算真实填充数
  const padded = payload + '='.repeat((4 - (payload.length % 4)) % 4)
  const padding = padded.endsWith('==') ? 2 : padded.endsWith('=') ? 1 : 0
  const estimatedBytes = (padded.length / 4) * 3 - padding
  if (estimatedBytes > maxBytes) {
    throw new Error(`${label}：图片过大（解码后 ${estimatedBytes} 字节，上限 ${maxBytes} 字节）`)
  }

  const buf = Buffer.from(padded, 'base64')
  // 重新编码必须与补齐后的输入完全一致：拒绝非规范尾比特、内嵌填充等宽松解码才能"洗白"的输入
  if (buf.length !== estimatedBytes || buf.toString('base64') !== padded) {
    throw new Error(`${label}：PNG base64 数据无效`)
  }
  if (
    buf.length < PNG_MAGIC_BYTES.length ||
    buf[0] !== PNG_MAGIC_BYTES[0] ||
    buf[1] !== PNG_MAGIC_BYTES[1] ||
    buf[2] !== PNG_MAGIC_BYTES[2] ||
    buf[3] !== PNG_MAGIC_BYTES[3]
  ) {
    throw new Error(`${label}：不是有效的 PNG 图片（缺少 89 50 4E 47 文件头）`)
  }
  return buf
}

/**
 * 校验并归一化多节报告请求（`officecli:generateReport` 的入参）。
 *
 * 约束：
 *   - title 非空字符串（截断到 MAX_DOCX_TEXT_CHARS，与单次导出一致）；savePath 非空字符串
 *   - sections 数组，1..30 节；每节 heading 非空字符串；interpretation 可选字符串
 *   - tables 可选数组；单表校验完全复用 `normalizeDocxTable`（行/列/单元格上限、参差行归一化），
 *     全报告总表数 ≤ MAX_REPORT_TABLES，总单元格 ≤ MAX_DOCX_CELLS（跨节累计）
 *   - images 可选数组；全报告 ≤ 30 张；每张 dataUrl 必须是合法 PNG data URL（magic 89 50 4E 47、
 *     解码后 ≤ 8MB）；caption 可选字符串，截断到 MAX_REPORT_CAPTION_CHARS
 *   - 错误信息全部中文；表/图错误带「第 X 节第 Y 张表/图」定位
 *
 * 纯函数：只做结构、文本、计数与 PNG 解码校验，不读写文件（图片落盘在 IPC handler 中做）。
 */
export function validateReportPayload(data: unknown): NormalizedReportPayload {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('无效参数：导出请求必须是对象')
  }
  const payload = data as { title?: unknown; savePath?: unknown; sections?: unknown }

  if (typeof payload.title !== 'string') throw new Error('无效参数：title 必须是字符串')
  const title = toDocxText(payload.title, MAX_DOCX_TEXT_CHARS)
  if (title.trim() === '') throw new Error('无效参数：title 不能为空')

  if (typeof payload.savePath !== 'string' || payload.savePath.trim() === '') {
    throw new Error('无效参数：savePath 必须是字符串')
  }
  const savePath = payload.savePath

  if (!Array.isArray(payload.sections)) throw new Error('无效参数：sections 必须是数组')
  if (payload.sections.length === 0) throw new Error('sections 不能为空（至少需要 1 节）')
  if (payload.sections.length > MAX_REPORT_SECTIONS) {
    throw new Error(`节数超限（${payload.sections.length} > ${MAX_REPORT_SECTIONS}）`)
  }

  // 第一遍：节级结构 + 文档级数量上限（先给出准确的「N > 上限」数字，再逐项校验内容）
  let tableTotal = 0
  let imageTotal = 0
  payload.sections.forEach((raw, si) => {
    const label = `第 ${si + 1} 节`
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${label}：section 必须是对象`)
    }
    const section = raw as DocxReportSectionInput
    if (typeof section.heading !== 'string') throw new Error(`${label}：heading 必须是字符串`)
    if (toDocxText(section.heading, MAX_REPORT_HEADING_CHARS).trim() === '') {
      throw new Error(`${label}：heading 不能为空`)
    }
    if (
      section.interpretation !== undefined &&
      section.interpretation !== null &&
      typeof section.interpretation !== 'string'
    ) {
      throw new Error(`${label}：interpretation 必须是字符串`)
    }
    // tables / images 缺省、undefined 或 null 都视为空数组（渲染层可选字段常传 null）
    if (section.tables !== undefined && section.tables !== null && !Array.isArray(section.tables)) {
      throw new Error(`${label}：tables 必须是数组`)
    }
    if (section.images !== undefined && section.images !== null && !Array.isArray(section.images)) {
      throw new Error(`${label}：images 必须是数组`)
    }
    tableTotal += section.tables?.length ?? 0
    imageTotal += section.images?.length ?? 0
  })
  if (tableTotal > MAX_REPORT_TABLES) {
    throw new Error(`表格数量超限（${tableTotal} > ${MAX_REPORT_TABLES}）`)
  }
  if (imageTotal > MAX_REPORT_IMAGES) {
    throw new Error(`图片数量超限（${imageTotal} > ${MAX_REPORT_IMAGES}）`)
  }

  // 第二遍：逐节归一化（表格复用单次导出校验；图片严格解码验证 PNG + 大小）
  const cellState: TableCellState = { totalCells: 0 }
  const sections: NormalizedReportSection[] = payload.sections.map((raw, si) => {
    const section = raw as DocxReportSectionInput
    const label = `第 ${si + 1} 节`
    const heading = toDocxText(section.heading, MAX_REPORT_HEADING_CHARS)
    const interpretation = typeof section.interpretation === 'string' ? section.interpretation : ''
    const tables = (section.tables ?? []).map((t, ti) =>
      normalizeDocxTable(t, `${label}第 ${ti + 1} 张表`, cellState)
    )
    const images = (section.images ?? []).map((rawImage, ii): NormalizedReportImage => {
      const imageLabel = `${label}第 ${ii + 1} 张图`
      if (!rawImage || typeof rawImage !== 'object' || Array.isArray(rawImage)) {
        throw new Error(`${imageLabel}：图片必须是对象`)
      }
      const img = rawImage as DocxReportImageInput
      const png = decodePngDataUrl(img.dataUrl, imageLabel)
      if (img.caption !== undefined && img.caption !== null && typeof img.caption !== 'string') {
        throw new Error(`${imageLabel}：caption 必须是字符串`)
      }
      const caption = typeof img.caption === 'string' ? toDocxText(img.caption, MAX_REPORT_CAPTION_CHARS).trim() : ''
      return { dataUrl: img.dataUrl, caption, bytes: png.length }
    })
    return { heading, interpretation, tables, images }
  })

  return { title, savePath, sections }
}

/** 按「节顺序 → 节内图片顺序」展平图片（与 `buildReportBatchCommands` 的 `imagePaths` 顺序一一对应） */
export function flattenReportImages(payload: Pick<NormalizedReportPayload, 'sections'>): NormalizedReportImage[] {
  const images: NormalizedReportImage[] = []
  for (const section of payload.sections) images.push(...(section.images ?? []))
  return images
}

/** 全报告图片总数 */
export function countReportImages(payload: Pick<NormalizedReportPayload, 'sections'>): number {
  return flattenReportImages(payload).length
}

/** 全报告表格总数 */
export function countReportTables(payload: Pick<NormalizedReportPayload, 'sections'>): number {
  return payload.sections.reduce((n, section) => n + (section.tables?.length ?? 0), 0)
}

/**
 * 构造多节报告的 officecli `batch` 命令数组（纯函数）。
 *
 * `imagePaths[i]` 必须对应 `flattenReportImages(payload)[i]`，是 PNG 已落盘后的**绝对路径**
 *（IPC handler 先解码写进 mkdtemp 的临时目录，再把路径传进来）。
 *
 * 输出顺序：
 *   标题（bold 18）→ 每节 [
 *     heading（bold 16）
 *     → 每张表：表题（bold 14，若有）→ 三线表（表头/数据/边框；`/body/tbl[K]` 的 K 跨节连续）
 *               → 表注（italic 10，若有）
 *     → 解读的每个非空行（各一段；空行跳过）
 *     → 每张图：占位段 `' '` → `add picture parent=/body/p[N] {src, width:'6in'}`
 *               → 图注段（italic 10，caption 非空时；文案原样写入，不自动加「图：」）
 *   ]
 *
 * 段落锚点 N 由 `paragraphCount` 精确维护（见本节顶部规则）；表题/表注经
 * `countRootParagraphCommands` 计入。`imagePaths` 数量必须与图片数严格一致。
 */
export function buildReportBatchCommands(
  payload: NormalizedReportPayload,
  imagePaths: string[]
): OfficecliBatchCommand[] {
  const flatImages = flattenReportImages(payload)
  if (!Array.isArray(imagePaths)) throw new Error('imagePaths 必须是数组')
  if (imagePaths.length !== flatImages.length) {
    throw new Error(`imagePaths 数量（${imagePaths.length}）与报告图片数量（${flatImages.length}）不一致`)
  }
  for (let i = 0; i < imagePaths.length; i++) {
    if (typeof imagePaths[i] !== 'string' || imagePaths[i].trim() === '') {
      throw new Error(`第 ${i + 1} 张图片的落盘路径无效（imagePaths 必须是非空字符串）`)
    }
  }

  const cmds: OfficecliBatchCommand[] = []
  /** 已追加到 /body 的段落数；下一个段落将是 `/body/p[paragraphCount + 1]` */
  let paragraphCount = 0
  /** 已创建的表格数（跨节累计）；下一个表格是 `/body/tbl[tableCount + 1]` */
  let tableCount = 0
  let flatIndex = 0

  /** 追加一个 /body 段落并返回其 1 基序号。所有正文段落必须经此函数，图片锚点才不会错位 */
  const addParagraph = (props: Record<string, string>): number => {
    cmds.push({ command: 'add', parent: '/', type: 'paragraph', props })
    paragraphCount += 1
    return paragraphCount
  }

  // 报告标题
  addParagraph({ text: payload.title, bold: 'true', size: '18' })

  for (const section of payload.sections) {
    // 节标题（heading 原样写入；如需「一、」编号由调用方在 heading 里给出）
    addParagraph({ text: section.heading, bold: 'true', size: '16' })

    // 表格：复用单次导出的三线表命令；表格序号跨节连续
    for (const table of section.tables ?? []) {
      tableCount += 1
      const tableCmds = buildTableCommands(table, tableCount)
      cmds.push(...tableCmds)
      // 表题/表注也是正文段落 → 计入图片锚点；表格本身不计
      paragraphCount += countRootParagraphCommands(tableCmds)
    }

    // 解读：每个非空行一段（空行跳过，与单次导出一致；不额外加空段）
    if (section.interpretation) {
      for (const line of section.interpretation.split(/\r?\n/)) {
        if (!line.trim()) continue
        addParagraph({ text: toDocxText(line) })
      }
    }

    // 图片：占位段（成为 /body/p[N]）→ picture run 挂在该段 → 可选图注段
    for (const image of section.images ?? []) {
      const src = imagePaths[flatIndex]
      flatIndex += 1
      const anchor = addParagraph({ text: ' ' })
      cmds.push({
        command: 'add',
        parent: `/body/p[${anchor}]`,
        type: 'picture',
        props: { src, width: '6in' }
      })
      if (image.caption) {
        addParagraph({ text: image.caption, italic: 'true', size: '10' })
      }
    }
  }

  return cmds
}

/** 多节报告的执行计划（与单次导出同形：命令数 + 固定 3 个 officecli 子进程） */
export function planReportExport(payload: NormalizedReportPayload, imagePaths: string[]): DocxExportPlan {
  const commands = buildReportBatchCommands(payload, imagePaths)
  return {
    commandCount: commands.length,
    // create + batch + close
    processCount: 3,
    commands
  }
}
