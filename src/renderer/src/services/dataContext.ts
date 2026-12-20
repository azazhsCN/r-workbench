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
 */
import type { DatasetProfile, ColumnProfile } from './columnProfile'
import type { ParseResult } from './dataService'

export interface DataSummaryOptions {
  /** 预览行数（默认 5；超长时会自动减少） */
  previewRows?: number
  /** 总字符上限（默认 4000） */
  maxChars?: number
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
 */
export function buildDataContextSummary(
  dataset: DataSummaryInput,
  profile: DatasetProfile | null,
  opts: DataSummaryOptions = {}
): string {
  const previewRows = opts.previewRows ?? 5
  const maxChars = opts.maxChars ?? 4000
  const name = dataset.dataset?.name || '未命名数据集'
  const rowCount = dataset.rows.length
  const colCount = dataset.headers.length

  const profByName = new Map<string, ColumnProfile>()
  for (const c of profile?.columns ?? []) profByName.set(c.name, c)
  const infoByName = new Map(dataset.columnInfo.map((c) => [c.name, c]))

  const lines: string[] = []
  lines.push(`数据集: ${name}`)
  lines.push(`行数: ${rowCount}`)
  lines.push(`列数: ${colCount}`)
  lines.push('列画像（类型；有效样本；缺失；唯一值；数值列另给均值/SD/偏度/峰度；有语义线索或量表标记的会标注）:')
  for (const h of dataset.headers) {
    const info = infoByName.get(h)
    const type: 'numeric' | 'string' = info?.type === 'string' ? 'string' : 'numeric'
    lines.push(columnLine(h, type, profByName.get(h), info))
  }

  if (profile) {
    const groups = [...profile.binaryGroups, ...profile.multiGroups]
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
    if (profile.scaleItems.length > 0) {
      lines.push(`疑似量表题项(${profile.scaleItems.length}): ${profile.scaleItems.map((c) => c.name).join('、')}`)
    }
    const flags: string[] = []
    if (profile.hasNonNormalNumeric) flags.push('存在明显偏态的数值变量')
    if (profile.idColumns.length > 0) flags.push(`疑似 ID 列（分析时应排除）: ${profile.idColumns.join('、')}`)
    if (profile.looksLikeExpertRating) flags.push('检测到「行=专家」评分结构（内容效度 CVI 的合法前提）')
    if (flags.length > 0) lines.push(`数据提示: ${flags.join('；')}`)
  }

  // 预览：先尝试 previewRows 行；超长则逐行减少；再不行整体截断
  const makePreview = (n: number): string => {
    if (n <= 0 || rowCount === 0) return ''
    const out: string[] = []
    out.push(`数据预览（前 ${Math.min(n, rowCount)} 行）:`)
    out.push(dataset.headers.map((h) => cellText(h, 16)).join(' | '))
    for (let i = 0; i < Math.min(n, rowCount); i++) {
      const row = dataset.rows[i] ?? {}
      out.push(dataset.headers.map((h) => cellText(row[h], 22)).join(' | '))
    }
    return out.join('\n')
  }

  let n = previewRows
  while (n > 0) {
    const preview = makePreview(n)
    const full = [...lines, '', preview].join('\n')
    if (full.length <= maxChars) return full
    n -= 1
  }
  // 连 1 行预览都放不下：只保留画像，必要时截断
  const noPreview = lines.join('\n')
  return noPreview.length > maxChars ? noPreview.slice(0, maxChars) + '\n…（已截断）' : noPreview
}
