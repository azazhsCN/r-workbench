/**
 * OpenCode Go 订阅兼容（v0.3.6 / T90-T96）
 *
 * ── 为什么需要这个模块 ──
 *
 * OpenCode Go 是 OpenCode 的订阅制模型网关（Go / Go Plus / Go Teams），提供 OpenAI 兼容的
 * Chat Completions 接口。它看起来"只要把 baseUrl 填到自定义服务商就能用"——实际不是：
 *
 *   - **必须带 `x-opencode-session: ses_...` 请求头**。官方原文：
 *     「Send a stable session ID with every request so Console can route a conversation
 *     consistently and reuse its prompt cache. **Go requires it.**」
 *     实测（2026-12-17）：不带该头 → HTTP 400 `MissingSessionID`。
 *   - 模型目录是动态的（`GET /v1/models`，官方明说会随测试增减），不能写死白名单。
 *   - 403 是"没有 Go 订阅"（`EntitlementError`），与 401 无效 Key 不是一回事。
 *
 * 所以 Go 的支持不能只是"再加一个 baseUrl"，必须是**一等公民的 provider preset**，
 * 由请求层按 provider 条件附加 header。
 *
 * ── 官方文档（2026-12-17 核对）──
 *   - 订阅 / 端点：https://opencode.ai/zh/docs/console/go/
 *   - Base URLs / 会话头：https://opencode.ai/docs/console/harnesses/
 *   - 模型列表 API：https://opencode.ai/zh/docs/console/api/models
 *
 * 官方文档与模型目录都会变；改这里之前先核对一手文档并更新日期。
 */

/** provider id（与 SettingsPage 的 PRESET、本地 Key 存储的 key 一致） */
export const OPENCODE_GO_PROVIDER = 'opencode-go'

/** Go 的 OpenAI Chat Completions base（现有拼法 `${baseUrl}/chat/completions`） */
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1'

/** 模型目录（Key 可选；返回含月额度等元数据） */
export const OPENCODE_GO_MODELS_URL = 'https://opencode.ai/inference/go/v1/models'

/** 用量接口：rolling（5 小时）/ weekly / monthly */
export const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage'

/** 官方订阅说明 */
export const OPENCODE_GO_DOCS_URL = 'https://opencode.ai/zh/docs/console/go/'

/**
 * 模型目录拉取失败时的兜底（只作 UI 提示 / 快捷填充，**不做白名单校验**）。
 * 取自 2026-12-17 官方 `/v1/models` 实测返回的 chat 类型模型；模型会变，以接口为准。
 */
export const OPENCODE_GO_FALLBACK_MODELS = [
  'deepseek-v4.1-flash',
  'kimi-k3',
  'gpt-6-luna',
  'qwen3.8-max',
  'glm-5.4'
]

export function isOpenCodeGo(provider: string): boolean {
  return provider === OPENCODE_GO_PROVIDER
}

/**
 * 生成 Go 的会话 ID（`ses_` + 32 hex）。
 *
 * 为什么需要稳定：官方要求「同一对话用一个稳定 session ID」，
 * 这样网关才能把同一对话路由到同一处并复用 prompt cache；每轮都换等于没给。
 * 生命周期由 `AIService` 管理：一个 AIService 实例（≈ 一次应用运行 / 一段对话）内恒定。
 */
export function generateGoSessionId(): string {
  const bytes = new Uint8Array(16)
  const c = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: Crypto }).crypto : undefined
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    // 极少数测试环境没有 crypto：仍生成符合格式的随机串（不用于安全用途）
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return 'ses_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** `/v1/models` 里一个可用的 chat 模型（只保留 UI 需要的字段） */
export interface GoModel {
  id: string
  name: string
  description?: string
  /** Go 计划下该模型的月额度（美元）。来自 `go.monthly_usage.go` */
  monthlyAllowanceGo?: number
  /** 零数据留存（ZDR） */
  zdr?: boolean
  /** 是否会把数据用于训练 */
  training?: boolean
  contextLimit?: number
}

/**
 * 解析 `/v1/models` 响应。
 *
 * 只保留 `type === 'chat'` 的模型：目录里还混着 decision（Jev/Gemini Decision 等）
 * 与 embedding 模型，它们不能走 Chat Completions，列进下拉只会让用户选到必然失败的名字。
 * （2026-12-17 实测：37 个模型 → 30 个 chat + 4 个 decision + 3 个 embedding）
 */
export function parseGoModels(payload: unknown): GoModel[] {
  const data = (payload as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return []

  const models: GoModel[] = []
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue
    const m = raw as Record<string, unknown>
    if (m.type !== 'chat') continue
    if (typeof m.id !== 'string' || m.id === '') continue
    const go = m.go && typeof m.go === 'object' ? (m.go as Record<string, unknown>) : undefined
    const monthlyUsage =
      go?.monthly_usage && typeof go.monthly_usage === 'object'
        ? (go.monthly_usage as Record<string, unknown>)
        : undefined
    const allowance = monthlyUsage?.go
    const limit = m.limit && typeof m.limit === 'object' ? (m.limit as Record<string, unknown>) : undefined
    models.push({
      id: m.id,
      name: typeof m.name === 'string' && m.name ? m.name : m.id,
      description: typeof m.description === 'string' ? m.description : undefined,
      monthlyAllowanceGo: typeof allowance === 'number' ? allowance : undefined,
      zdr: typeof go?.zdr === 'boolean' ? go.zdr : undefined,
      training: typeof go?.training === 'boolean' ? go.training : undefined,
      contextLimit: typeof limit?.context === 'number' ? limit.context : undefined
    })
  }
  return models
}

/** 用量接口的一档（5 小时滚动 / 每周 / 每月） */
export interface GoUsageMeter {
  status: string
  percent: number
  resetsAt: string
}

export interface GoUsage {
  rolling: GoUsageMeter
  weekly: GoUsageMeter
  monthly: GoUsageMeter
}

function toMeter(raw: unknown): GoUsageMeter | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const percent = typeof m.percent === 'number' && Number.isFinite(m.percent) ? m.percent : null
  if (percent === null) return null
  return {
    status: typeof m.status === 'string' ? m.status : 'unknown',
    percent: Math.max(0, Math.min(100, percent)),
    resetsAt: typeof m.resetsAt === 'string' ? m.resetsAt : ''
  }
}

/**
 * 解析 `/v1/usage` 响应：
 * `{ usage: { rolling: {status, percent, resetsAt}, weekly: {...}, monthly: {...} } }`
 * 任一档缺失/畸形 → 返回 null（调用方显示「查询失败」，不显示编造的数字）。
 */
export function parseGoUsage(payload: unknown): GoUsage | null {
  const usage = (payload as { usage?: unknown } | null)?.usage
  if (!usage || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>
  const rolling = toMeter(u.rolling)
  const weekly = toMeter(u.weekly)
  const monthly = toMeter(u.monthly)
  if (!rolling || !weekly || !monthly) return null
  return { rolling, weekly, monthly }
}

/**
 * 拉取 Go 模型目录。Key 可选（官方模型目录公开）。
 * 失败时抛错，由调用方决定回退到 `OPENCODE_GO_FALLBACK_MODELS` 还是提示用户。
 */
export async function fetchGoModels(apiKey?: string, signal?: AbortSignal): Promise<GoModel[]> {
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  const res = await fetch(OPENCODE_GO_MODELS_URL, { headers, signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = await res.json()
  const models = parseGoModels(json)
  if (models.length === 0) throw new Error('empty model catalog')
  return models
}

/** 查询 Go 用量（需要 Key）。失败抛错。 */
export async function fetchGoUsage(apiKey: string, signal?: AbortSignal): Promise<GoUsage> {
  const res = await fetch(OPENCODE_GO_USAGE_URL, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = await res.json()
  const usage = parseGoUsage(json)
  if (!usage) throw new Error('unexpected usage payload')
  return usage
}
