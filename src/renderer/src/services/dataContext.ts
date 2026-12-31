/**
 * v0.3.7 / T52（含 D20）：给 AI 对话的「数据上下文」构建器。
 *
 * 旧实现（ChatPage.getDataContext）只传变量名/类型/有效样本数：
 *   - 模型看不到分布（均值/标准差/偏度/唯一值），只能盲猜该用参数还是非参数方法；
 *   - 也没有任何数据预览，无法判断编码、量表方向或异常值。
 *
 * 而 v0.3.5 的智能推荐已经算好了 `DatasetProfile`（columnProfile.ts），
 * `useData().profile` 也早就暴露了——只是 ChatPage 从没消费它（D20）。
 *
 * 本模块把「数据集 + DatasetProfile」压成一段紧凑文本：列画像 + 分组/量表线索 + 前 N 行预览。
 * 纯函数、无 i18n 依赖，便于单测；并强制总长度上限，避免长数据集把 prompt 撑爆。
 *
 * ── v0.3.8 / T100：模型外发控制 ──
 *
 * 旧实现默认把**前 5 行原始数据**拼进发给 AI 的上下文，且不做任何列过滤——
 * 与 README「数据文件从不离开你的电脑」正面冲突（第三方 v0.3.7 审查 §3.1）。
 *
 * 现在支持 `opts.policy`（来自 `modelSharing.ts`）：
 *   - 默认策略（summary_only / previewRows 0）下**不发送任何原始行**，
 *     并明确写出「数据预览: 未发送原始行」；
 *   - 开启预览时最多发送 policy 允许的 N 行，且**敏感列整列不出现在预览中**；
 *   - 自动识别 + 用户自定义的敏感列从列画像、分组线索、量表线索、数据提示中整体排除
 *     （连列名都不出现，更不发取值）。
 *
 * ⚠️ **不传 policy 时保持 v0.3.7 既有行为（默认前 5 行、不过滤）**，因为
 * `analysisSteps.test.ts` 等历史测试仍按旧语义断言；ChatPage 必须显式传入
 * `getModelSharingPolicy()`（Lead 接线）。这是兼容层，不是默认外发行为。
 */
import type { DatasetProfile, ColumnProfile } from './columnProfile'
import type { ParseResult } from './dataService'
import {
  getEffectivePreviewRows,
  getEffectiveSensitiveColumns,
  type ModelSharingPolicy
} from './modelSharing'

export interface DataSummaryOptions {
  /**
   * 预览行数（默认 5；超长时会自动减少）。
   * 仅在**未传 `policy`** 时生效；传了 policy 时以 `getEffectivePreviewRows(policy)` 为准
   * （策略优先于调用方参数，避免误传 previewRows 绕过外发策略）。
   */
  previewRows?: number
  /** 总字符上限（默认 4000） */
  maxChars?: number
  /**
   * v0.3.8 / T100 模型外发策略。传入时启用敏感列过滤与默认「不发原始行」。
   * 不传时保持 v0.3.7 行为（向后兼容历史调用方/测试）。
   */
  policy?: ModelSharingPolicy
}

/** 只依赖构建上下文需要的字段（便于测试传最小对象） */
export type DataSummaryInput = Pick<ParseResult, 'headers' | 'rows' | 'columnInfo' | 'dataset'>

function fmtNum(v: number | undefined | null, digits = 3): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—'
  const rounded = Number(v.toFixed(digits))
  return String(rounded)
}

function cellText(v: unknown, max = 22): string {
  if (v === null || v === undefined) return 'NA'
  const s = typeof v === 'string' ? v : String(v)
  const flat = s.replace(/\s+/g, ' ').trim()
  if (flat === '') return 'NA'
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

/** 构造单列画像行（有 profile 用 profile；没有时回退到 columnInfo 的简单信息） */
function columnLine(
  name: string,
  type: 'numeric' | 'string',
  prof: ColumnProfile | undefined,
  fallback?: { missing?: number; total?: number }
): string {
  if (!prof) {
    const missing = fallback?.missing ?? 0
    const total = fallback?.total ?? 0
    return `- ${name}（${type}；有效 ${Math.max(0, total - missing)}；缺失 ${missing}；唯一值未知）`
  }
  const valid = Math.max(0, prof.total - prof.missing)
  const parts: string[] = [`${type}`, `有效 ${valid}`, `缺失 ${prof.missing}`, `唯一值 ${prof.cardinality}`]
  if (prof.type === 'numeric' && prof.mean !== undefined) {
    parts.push(`均值 ${fmtNum(prof.mean)}`)
    parts.push(`SD ${fmtNum(prof.sd)}`)
    if (prof.skew !== undefined) parts.push(`偏度 ${fmtNum(prof.skew, 2)}`)
    if (prof.kurtosis !== undefined) parts.push(`峰度 ${fmtNum(prof.kurtosis, 2)}`)
  }
  if (prof.likely_categorical) parts.push('疑似分类')
  if (prof.is_scale_item) parts.push('量表题项')
  if (prof.semantic_hint) parts.push(`语义:${prof.semantic_hint}`)
  return `- ${name}（${parts.join('；')}）`
}

/**
 * 构建给 AI 的数据上下文。
 *
 * 结构：数据集概要 → 列画像 → 结构线索（分组 / 量表 / 偏态） → 前 N 行预览。
 * 整体超过 maxChars 时会先减预览行数、再整体截断（保留前面的画像与线索）。
 *
 * 传 `opts.policy` 时：
 * - 敏感列（自动识别 ∪ 自定义精确列名）不进入列画像 / 分组线索 / 量表线索 / 数据提示 / 预览；
 * - 默认策略不产生「数据预览（前 N 行）」段，而是明确写「数据预览: 未发送原始行」；
 * - 只有 `mode === 'preview'` 且有非敏感列时才发送预览，行数上限为 policy 的生效行数。
 */
export function buildDataContextSummary(
  dataset: DataSummaryInput,
  profile: DatasetProfile | null,
  opts: DataSummaryOptions = {}
): string {
  const policy = opts.policy
  const previewRows = policy ? getEffectivePreviewRows(policy) : (opts.previewRows ?? 5)
  const maxChars = opts.maxChars ?? 4000
  const name = dataset.dataset?.name || '未命名数据集'
  const rowCount = dataset.rows.length
  const allHeaders = dataset.headers
  const colCount = allHeaders.length

  // 敏感列过滤：仅在传 policy 时启用（不传 policy = 兼容 v0.3.7 旧行为）
  const sensitiveSet = new Set<string>(
    policy ? getEffectiveSensitiveColumns(allHeaders, policy) : []
  )
  const visibleHeaders = policy ? allHeaders.filter((h) => !sensitiveSet.has(h)) : allHeaders
  const hiddenCount = colCount - visibleHeaders.length

  const profByName = new Map<string, ColumnProfile>()
  for (const c of profile?.columns ?? []) profByName.set(c.name, c)
  const infoByName = new Map(dataset.columnInfo.map((c) => [c.name, c]))

  const lines: string[] = []
  lines.push(`数据集: ${name}`)
  lines.push(`行数: ${rowCount}`)
  if (policy && hiddenCount > 0) {
    // 只报告「隐藏了多少列」，不报告被隐藏列的名称
    lines.push(`列数: ${visibleHeaders.length}（另有 ${hiddenCount} 个敏感列已隐藏）`)
  } else {
    lines.push(`列数: ${colCount}`)
  }
  lines.push('列画像（类型；有效样本；缺失；唯一值；数值列另给均值/SD/偏度/峰度；有语义线索或量表标记的会标注）:')
  for (const h of visibleHeaders) {
    const info = infoByName.get(h)
    const type: 'numeric' | 'string' = info?.type === 'string' ? 'string' : 'numeric'
    lines.push(columnLine(h, type, profByName.get(h), info))
  }

  if (profile) {
    const groups = [...profile.binaryGroups, ...profile.multiGroups].filter(
      (g) => !sensitiveSet.has(g.name)
    )
    if (groups.length > 0) {
      lines.push(
        '可作分组变量的列: ' +
          groups
            .map((g) => {
              const levels = profile.binaryGroups.includes(g) ? 2 : '≥3'
              return `${g.name}(${levels} 水平)`
            })
            .join('、')
      )
    } else {
      lines.push('可作分组变量的列: 无')
    }
    const scaleItems = profile.scaleItems.filter((c) => !sensitiveSet.has(c.name))
    if (scaleItems.length > 0) {
      lines.push(`疑似量表题项(${scaleItems.length}): ${scaleItems.map((c) => c.name).join('、')}`)
    }
    const flags: string[] = []
    if (profile.hasNonNormalNumeric) flags.push('存在明显偏态的数值变量')
    const idColumns = profile.idColumns.filter((n) => !sensitiveSet.has(n))
    if (idColumns.length > 0) flags.push(`疑似 ID 列（分析时应排除）: ${idColumns.join('、')}`)
    if (profile.looksLikeExpertRating) flags.push('检测到「行=专家」评分结构（内容效度 CVI 的合法前提）')
    if (flags.length > 0) lines.push(`数据提示: ${flags.join('；')}`)
  }

  // 预览：先尝试 previewRows 行；超长则逐行减少；再不行整体截断。
  // 传 policy 时只使用可见列，且行数由 getEffectivePreviewRows 决定。
  const makePreview = (n: number): string => {
    if (n <= 0 || rowCount === 0 || visibleHeaders.length === 0) return ''
    const out: string[] = []
    const hiddenTag = policy && hiddenCount > 0 ? `；已隐藏 ${hiddenCount} 个敏感列` : ''
    out.push(`数据预览（前 ${Math.min(n, rowCount)} 行${hiddenTag}）:`)
    out.push(visibleHeaders.map((h) => cellText(h, 16)).join(' | '))
    for (let i = 0; i < Math.min(n, rowCount); i++) {
      const row = dataset.rows[i] ?? {}
      out.push(visibleHeaders.map((h) => cellText(row[h], 22)).join(' | '))
    }
    return out.join('\n')
  }

  // 策略下「不发原始行」的明确说明（放在画像之后；不包含任何行内容）
  const noRawRowsNote = (): string => {
    if (!policy) return ''
    if (previewRows <= 0) {
      return '数据预览: 未发送原始行（仅发送画像与聚合统计；可在「设置 → AI 可见数据」中调整）'
    }
    if (visibleHeaders.length === 0) {
      return '数据预览: 未发送原始行（所有列均为敏感列，已隐藏）'
    }
    return '数据预览: 未发送原始行（超出上下文长度预算）'
  }

  // 策略下有两种「确定性不发原始行」的情况：未开启预览（或预览 0 行）、或无可发送的非敏感列。
  // 在尝试预览之前就把说明行放进基础内容。
  const baseLines = [...lines]
  const previewImpossible =
    Boolean(policy) && (previewRows <= 0 || visibleHeaders.length === 0)
  if (previewImpossible) baseLines.push(noRawRowsNote())

  const buildWithoutPreview = (): string => {
    const parts = [...baseLines]
    if (policy && !previewImpossible) {
      // 预览行数 > 0 且存在可见列，但受 maxChars 限制连 1 行也放不下
      parts.push(noRawRowsNote())
    }
    const text = parts.join('\n')
    return text.length > maxChars ? text.slice(0, maxChars) + '\n…（已截断）' : text
  }

  if (previewImpossible) return buildWithoutPreview()

  let n = previewRows
  while (n > 0) {
    const preview = makePreview(n)
    if (!preview) break
    const full = [...baseLines, '', preview].join('\n')
    if (full.length <= maxChars) return full
    n -= 1
  }
  // 连 1 行预览都放不下：只保留画像，必要时截断
  return buildWithoutPreview()
}
