/**
 * 共享类型定义
 * 供主进程和渲染进程共同使用
 * 注意：所有类型必须与实际 IPC 返回值对齐
 */

// ── R 代码高危调用静态扫描（T105） ──────────────────────

/** 风险级别：high = 明确高危（命令执行 / 删除 / 联网 / 越界读写）；medium = 需要留意（如切换工作目录、加载非白名单包） */
export type RCodeRiskSeverity = 'high' | 'medium'

/**
 * `scanRCodeRisk()` 的单条命中（详见 `src/main/rCodeGuard.ts`）。
 * - `rule`：稳定规则 id（`shell_exec` / `file_mutation` / `network_access` / `env_change` /
 *   `setwd` / `dynamic_code` / `install_packages` / `unexpected_library` /
 *   `path_outside_workspace` / `indirect_call`），UI 用它映射 i18n 文案；
 * - `evidence`：简短片段（最长 120 字符，已压缩空白），用于让用户看到「哪一行触发了规则」；
 * - `message`：中文兜底说明（可选，UI 优先按 rule 做 i18n）。
 *
 * 注意：这是**静态启发式扫描**（best-effort），不是沙箱；绕过方式很多（见 notes）。
 */
export interface RCodeRiskHit {
  rule: string
  evidence: string
  severity: RCodeRiskSeverity
  message?: string
}

/**
 * `r:execute` / `r:plot` 的可选第 3 个参数（T105）。
 * - `runId`：本次 R 运行的标识，传给 `r:cancel` 可中止；缺省则不可取消（旧调用兼容）；
 * - `guard`：仅 `r:execute` 使用。为 `true` 时先做高危扫描；命中且未 `allowRisky` 则不执行；
 * - `allowRisky`：用户确认「仍要运行」后传 `true`，跳过阻断（命中仍会记录在返回的 `riskHits` 中）。
 */
export interface RRunOptions {
  runId?: string
  guard?: boolean
  allowRisky?: boolean
}

// R 执行结果（与 ipc.ts r:execute handler 返回值对齐）
export interface RExecuteResult {
  success: boolean
  output: string
  errors: string[]
  stderr: string
  /**
   * R 运行期间产生的 warning（v0.2.6 起上浮）。
   * v0.2.5 之前 warning 走 stderr 被静默丢弃，导致
   * "卡方近似可能不正确"、"无法计算精确 p 值（存在结点）" 等
   * 统计警告永远到不了用户面前。
   */
  warnings?: string[]
  /** 因超时被中断（此时 output 可能仍有部分结果） */
  timedOut?: boolean
  /** 输出被 maxBuffer 截断 */
  truncated?: boolean
  /**
   * 被用户通过 `r:cancel` 主动取消（T105）。
   * 此时 `success: false`、`errors: ['已取消']`、`output: ''`；UI 应显示「已取消」而不是「失败」。
   */
  cancelled?: boolean
  /**
   * 被高危调用护栏拦截（T105，仅 `r:execute` 且 `options.guard === true`）。
   * 此时 R **未执行**，`errors` 为空数组，`riskHits` 给出命中列表；UI 应让用户选择「允许本次 / 取消」。
   */
  blocked?: boolean
  /**
   * 扫描命中列表（T105）。`blocked: true` 时必填；`guard: true && allowRisky: true` 且实际执行时
   * 也会附带（记录用户已确认的风险，供审计/提示用）。未启用 guard 或未命中时缺省。
   */
  riskHits?: RCodeRiskHit[]
}

// R 绘图结果（与 ipc.ts r:plot handler 返回值对齐）
export interface RPlotResult {
  success: boolean
  base64: string | null
  path: string | null
  error: string | null
  stderr?: string
  warnings?: string[]
  timedOut?: boolean
  truncated?: boolean
  /** 被用户通过 `r:cancel` 主动取消（T105）：`success: false`、`error: '已取消'`、`base64/path: null` */
  cancelled?: boolean
}

// R 环境检测状态
export interface RStatus {
  found: boolean
  path: string
  version: string
}

// 数据集列信息
export interface ColumnInfo {
  name: string
  type: 'numeric' | 'string' | 'unknown'
  missing: number
  total: number
}

// 数据集信息
export interface DatasetInfo {
  name: string
  columns: ColumnInfo[]
  rowCount: number
  filePath?: string
}
