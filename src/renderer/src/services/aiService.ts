/**
 * AI 对话服务
 * 通过 OpenAI 兼容接口与各 LLM 服务商交互
 * 支持 OpenAI / DeepSeek / 通义千问 / 自定义接口
 */

import i18n from '../i18n'
import { METHODS } from '../data/methodRegistry'
import { generateGoSessionId, isOpenCodeGo } from './opencodeGo'
import { getChatPlanInstruction } from './chatPlan'

/**
 * 从方法注册表自动生成"支持的分析方法"清单（v0.3.5 / I-7）。
 *
 * 为什么运行时生成而不是写死在 locale：
 * ai.systemPrompt 曾硬编码 8 个方法的清单，而注册表已有 24 个。
 * 用户问"帮我做中介分析"时，模型看不到该能力存在，就会即兴手写 R 代码——
 * 绕开经过验证的生成器、解析契约与 1081 条断言守护的公式。
 *
 * 单一真相：方法增减自动反映，无需再同步维护第二份名单。
 */
export function buildMethodListPrompt(): string {
  return METHODS.map((m) => `- ${m.name}：${m.description}`).join('\n')
}

/** AI 配置 */
interface AIConfig {
  provider: string
  apiKey: string
  baseUrl: string
  model: string
}

/** 对话消息 */
interface ChatMsg {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** AI 响应 */
interface AIResponse {
  content: string
  rCode?: string
  explanation?: string
  error?: string
}

/** 单次请求超时（毫秒）—— 连接挂起时不能永久锁死发送按钮 */
export const REQUEST_TIMEOUT_MS = 60_000

/** 取当前语言的文案（i18n 可能在初始化完成前被调用，故统一 String() 兜底） */
function tr(key: string, options?: Record<string, unknown>): string {
  return String(i18n.t(key, options))
}

/**
 * 语言感知的系统提示词。
 *
 * 旧实现把「始终用中文回复」硬编码在 Prompt 里：英文界面下用户用英文提问，
 * 模型仍被指令用中文回答。现在按当前界面语言取提示词。
 */
function systemPrompt(): string {
  // 替换 {METHOD_LIST} 占位符。
  // ⚠️ 必须校验替换结果：若 locale 里忘了放占位符、或将来加了新的花括号占位符，
  // 让 AI 收到字面 "{...}" 比没有清单更糟——这里做兜底检测。
  const template = tr('ai.systemPrompt')
  // v0.3.8 / T101：在系统提示词末尾追加「r-plan 方案声明」指令。
  // 模型必须在每个 ```r-execute 之前输出 ```r-plan JSON；ChatPage 解析后走与向导相同的
  // checkPreconditions 门禁，并把 planId / 数据指纹写进 AnalysisStep。
  // 放在方法清单之后（指令里引用了「支持的分析方法」清单）。
  const planInstruction = getChatPlanInstruction(i18n.language)
  if (!template.includes('{METHOD_LIST}')) {
    // 兼容旧文案（未含占位符）：直接把清单追加到末尾，保证 AI 始终看得到方法列表
    return `${template}\n\n## 支持的分析方法\n\n${buildMethodListPrompt()}\n\n${planInstruction}\n`
  }
  const filled = template.replace('{METHOD_LIST}', buildMethodListPrompt())
  // 防御：替换后不应残留任何 {XXX} 形式的占位符
  const base = /\{[A-Z_]+\}/.test(filled) ? filled.replace(/\{[A-Z_]+\}/g, '') : filled
  return `${base}\n\n${planInstruction}\n`
}

function dataContextMessage(dataContext: string): string {
  return tr('ai.dataContext', { context: dataContext })
}

/**
 * 构建 AI 请求头（v0.3.6）。
 *
 * ⚠️ 所有 AI HTTP 请求（chat / chatStream / verifyConnection）**必须**走这里。
 *
 * 为什么集中：OpenCode Go 要求每个请求带 `x-opencode-session`（实测不带 → HTTP 400
 * `MissingSessionID`）。如果每个请求点各自拼 header，迟早漏一处 —— 这正是 v0.3.3
 * 「数据质量检查只接了 1/22 个方法」的教训。所以 header 构造只允许有一个出口。
 *
 * 该头只发给 Go：其他服务商不需要，也可能因未知自定义头被网关拒绝。
 */
export function buildAiHeaders(
  provider: string,
  apiKey: string,
  sessionId: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  }
  if (isOpenCodeGo(provider)) {
    headers['x-opencode-session'] = sessionId
  }
  return headers
}

/** 归类后的 AI HTTP 错误（v0.3.6） */
export type AiErrorKind =
  | 'auth'
  | 'entitlement'
  | 'rateLimit'
  | 'modelNotFound'
  | 'missingSession'
  | 'generic'

/**
 * 把 HTTP 错误响应归类（v0.3.6）。
 *
 * OpenCode Go 的错误体形如：
 *   401 → {"type":"error","error":{"type":"AuthError","message":"Unauthorized"}}
 *   403 → {"type":"error","error":{"type":"EntitlementError","message":"OpenCode Go subscription required."}}
 *   400 → {"type":"error","error":{"type":"MissingSessionID","message":"..."}}
 *   429 → 触发 5 小时 / 每周 / 每月用量限额
 *
 * 403 / EntitlementError 必须与 401 区分：一个是没有订阅，一个是 Key 无效——
 * 用户要做的事完全不同（去订阅 vs 换 Key）。
 */
export function classifyAiHttpError(
  status: number,
  bodyText: string
): { kind: AiErrorKind; detail: string } {
  let type = ''
  let detail = ''
  try {
    const json = JSON.parse(bodyText) as {
      error?: { type?: unknown; message?: unknown }
      message?: unknown
    }
    type = typeof json?.error?.type === 'string' ? json.error.type : ''
    detail =
      (typeof json?.error?.message === 'string' && json.error.message) ||
      (typeof json?.message === 'string' && json.message) ||
      ''
  } catch {
    // 非 JSON 响应：detail 留空，由调用方展示原文片段
  }
  if (status === 401) return { kind: 'auth', detail }
  if (status === 403 && type === 'EntitlementError') return { kind: 'entitlement', detail }
  if (status === 429) return { kind: 'rateLimit', detail }
  if (status === 404) return { kind: 'modelNotFound', detail }
  if (status === 400 && type === 'MissingSessionID') return { kind: 'missingSession', detail }
  return { kind: 'generic', detail }
}

/** 把归类后的错误翻译成当前语言的用户可读文案 */
function errorKindMessage(kind: AiErrorKind, status: number): string {
  switch (kind) {
    case 'auth':
      return tr('ai.error.auth')
    case 'entitlement':
      return tr('ai.error.entitlement')
    case 'rateLimit':
      return tr('ai.error.rateLimit')
    case 'modelNotFound':
      return tr('ai.error.modelNotFound')
    case 'missingSession':
      return tr('ai.error.missingSession')
    default:
      return tr('ai.error.apiFailed', { status })
  }
}

/** 把响应体里的服务商错误消息解析出来（流式与非流式共用） */
async function parseErrorBody(response: Response): Promise<string> {
  const fallback = tr('ai.error.apiFailed', { status: response.status })
  const body = await response.text().catch(() => '')
  if (!body) return fallback
  const { kind, detail } = classifyAiHttpError(response.status, body)
  if (kind !== 'generic') return errorKindMessage(kind, response.status)
  if (detail) return detail
  return body.length > 300 ? `${fallback} — ${body.slice(0, 300)}` : `${fallback} — ${body}`
}

interface RequestSignal {
  signal: AbortSignal
  cleanup: () => void
  /** 超时触发的 abort（用于区分用户点击"停止生成"） */
  didTimeOut: () => boolean
}

/**
 * 组合外部取消信号与 60 秒超时。
 *
 * 旧实现的流式请求没有任何 AbortSignal/超时：连接一旦挂起，
 * `isStreaming` 永远为 true，发送按钮永久禁用且无法取消。
 */
function createRequestSignal(external?: AbortSignal): RequestSignal {
  const controller = new AbortController()
  let timedOut = false
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)

  const onAbort = (): void => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', onAbort, { once: true })
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      external?.removeEventListener('abort', onAbort)
    },
    didTimeOut: () => timedOut
  }
}

/** `verifyConnection` 的结果（设置页据此映射为提示文案） */
export interface VerifyConnectionResult {
  status: 'ok' | 'rateLimited' | 'fail'
  kind?: AiErrorKind | 'responseAbnormal' | 'network'
  httpStatus?: number
  detail?: string
}

export class AIService {
  private config: AIConfig | null = null

  /**
   * OpenCode Go 会话 ID（v0.3.6）。
   *
   * 同一段对话内恒定（Go 要求稳定，才能路由到同一处并复用 prompt cache）；
   * 一次应用运行 = 一段对话 → 在实例创建时生成。调用 `startNewConversation()`
   * 可显式换新（将来做「新对话」时用）。
   */
  private sessionId: string = generateGoSessionId()

  /** 当前会话 ID（供测试与调试） */
  getSessionId(): string {
    return this.sessionId
  }

  /** 开始新对话：换一个新的 Go 会话 ID（下一次请求生效） */
  startNewConversation(): string {
    this.sessionId = generateGoSessionId()
    return this.sessionId
  }

  /** 加载配置 — 优先从主进程安全存储读取，回退到 localStorage */
  async loadConfig(): Promise<AIConfig | null> {
    const saved = localStorage.getItem('rworkbench_settings')
    if (saved) {
      try {
        const settings = JSON.parse(saved)
        const provider = settings.aiProvider || 'openai'
        const baseUrl = settings.aiBaseUrl
        const model = settings.aiModel

        if (!baseUrl || !model) return null

        // 优先从主进程安全存储读取 API Key（修复 #7）
        let apiKey = ''
        if (window.api?.config) {
          apiKey = (await window.api.config.loadApiKey(provider)) || ''
        }
        // 回退：从 localStorage 读取（兼容旧版）
        if (!apiKey && settings.aiApiKey) {
          apiKey = settings.aiApiKey
          // 迁移到安全存储
          if (window.api?.config) {
            await window.api.config.saveApiKey(provider, apiKey)
          }
          // S6: 迁移完成后从 localStorage 删除明文 key，避免永久残留。
          // 注意：`rest` 必须在这里解构出来，否则 delete 抛 ReferenceError，
          // 被下面的 catch 静默吞掉 → this.config 永不赋值 + 明文 key 永久残留。
          const { aiApiKey: migratedApiKey, ...rest } = settings as Record<string, unknown>
          if (migratedApiKey) {
            delete rest.aiApiKey
            localStorage.setItem('rworkbench_settings', JSON.stringify(rest))
          }
        }

        if (!apiKey) return null

        this.config = { provider, apiKey, baseUrl, model }
        return this.config
      } catch {
        // ignore
      }
    }
    return null
  }

  /** 检查是否已配置（同步检查缓存） */
  isConfigured(): boolean {
    return this.config !== null && this.config.apiKey !== ''
  }

  /** 获取当前配置 */
  async getConfig(): Promise<AIConfig | null> {
    if (!this.config) await this.loadConfig()
    return this.config
  }

  /** 发送对话请求 */
  async chat(
    messages: ChatMsg[],
    dataContext?: string
  ): Promise<AIResponse> {
    if (!this.isConfigured()) {
      return {
        content: '',
        error: tr('ai.error.needConfig')
      }
    }

    const config = this.config!

    // 构建完整消息列表
    const fullMessages: ChatMsg[] = [
      { role: 'system', content: systemPrompt() }
    ]

    // 添加数据上下文
    if (dataContext) {
      fullMessages.push({
        role: 'system',
        content: dataContextMessage(dataContext)
      })
    }

    fullMessages.push(...messages)

    const request = createRequestSignal()
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildAiHeaders(config.provider, config.apiKey, this.sessionId),
        body: JSON.stringify({
          model: config.model,
          messages: fullMessages,
          temperature: 0.3,
          max_tokens: 4096
        }),
        signal: request.signal
      })

      if (!response.ok) {
        return { content: '', error: await parseErrorBody(response) }
      }

      const data = await response.json()
      const content = data.choices?.[0]?.message?.content || ''

      // 解析 R 代码块
      const rCodeMatch = content.match(/```r-execute\n([\s\S]*?)```/)
      const rCode = rCodeMatch ? rCodeMatch[1].trim() : undefined

      // 解释部分（排除代码块）
      const explanation = content
        .replace(/```r-execute\n[\s\S]*?```/g, '')
        .trim()

      return {
        content,
        rCode,
        explanation: explanation || undefined
      }
    } catch (error: unknown) {
      return {
        content: '',
        error: describeFetchError(error, request)
      }
    } finally {
      request.cleanup()
    }
  }

  /**
   * 验证连接（v0.3.6 从 SettingsPage 收拢进来）。
   *
   * 为什么搬进 aiService：SettingsPage 原来是自己 `fetch` 的，**不带** Go 的
   * `x-opencode-session`，于是 OpenCode Go 的「验证连接」会直接 400。
   * 收拢后所有 AI HTTP 走同一个 header 构造出口（`buildAiHeaders`），
   * 结构测试还会守住「除 aiService 外不出现 /chat/completions」。
   */
  async verifyConnection(input: {
    provider: string
    apiKey: string
    baseUrl: string
    model: string
  }): Promise<VerifyConnectionResult> {
    try {
      const response = await fetch(`${input.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildAiHeaders(input.provider, input.apiKey, this.sessionId),
        body: JSON.stringify({
          model: input.model,
          messages: [{ role: 'user', content: 'Hi' }],
          max_tokens: 5
        })
      })

      if (response.ok) {
        const data = await response.json().catch(() => null)
        if (data?.choices && data.choices.length > 0) return { status: 'ok' }
        return { status: 'fail', kind: 'responseAbnormal' }
      }

      const body = await response.text().catch(() => '')
      const { kind, detail } = classifyAiHttpError(response.status, body)
      if (response.status === 429) {
        return { status: 'rateLimited', kind, httpStatus: 429, detail }
      }
      return { status: 'fail', kind, httpStatus: response.status, detail }
    } catch (error: unknown) {
      return {
        status: 'fail',
        kind: 'network',
        detail: (error as { message?: string })?.message || ''
      }
    }
  }

  /** 流式对话请求 */
  async *chatStream(
    messages: ChatMsg[],
    dataContext?: string,
    signal?: AbortSignal
  ): AsyncGenerator<string, void, unknown> {
    if (!this.isConfigured()) {
      yield `❌ ${tr('ai.error.needConfig')}`
      return
    }

    const config = this.config!
    const fullMessages: ChatMsg[] = [
      { role: 'system', content: systemPrompt() }
    ]

    if (dataContext) {
      fullMessages.push({
        role: 'system',
        content: dataContextMessage(dataContext)
      })
    }

    fullMessages.push(...messages)

    const request = createRequestSignal(signal)
    try {
      const response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: buildAiHeaders(config.provider, config.apiKey, this.sessionId),
        body: JSON.stringify({
          model: config.model,
          messages: fullMessages,
          temperature: 0.3,
          max_tokens: 4096,
          stream: true
        }),
        signal: request.signal
      })

      if (!response.ok) {
        // 复用非流式路径的错误体解析（旧实现只显示状态码）
        yield `❌ ${await parseErrorBody(response)}`
        return
      }

      const reader = response.body?.getReader()
      if (!reader) {
        yield `❌ ${tr('ai.error.noStream')}`
        return
      }

      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          const trimmed = line.trim()
          // 宽容匹配：部分服务商返回 `data:{...}`（无空格）
          if (!trimmed || !/^data:\s?/.test(trimmed)) continue
          const data = trimmed.replace(/^data:\s?/, '')
          if (data === '[DONE]') return

          try {
            const json = JSON.parse(data)
            const delta = json.choices?.[0]?.delta?.content
            if (delta) yield delta
          } catch {
            // skip malformed lines
          }
        }
      }
    } catch (error: unknown) {
      yield `❌ ${describeFetchError(error, request)}`
    } finally {
      request.cleanup()
    }
  }
}

/** 把 fetch 异常翻译成当前语言的说明（区分超时 / 用户取消 / 网络错误） */
function describeFetchError(error: unknown, request: RequestSignal): string {
  const err = error as { name?: string; message?: string }
  if (err?.name === 'AbortError') {
    return request.didTimeOut() ? tr('ai.error.timeout') : tr('ai.error.aborted')
  }
  return tr('ai.error.network', { message: err?.message || tr('ai.error.checkNetwork') })
}

/** 导出单例 */
export const aiService = new AIService()
