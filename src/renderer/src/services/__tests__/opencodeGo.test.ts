/**
 * OpenCode Go 订阅兼容测试（v0.3.6 / T90-T96）
 *
 * 覆盖三层：
 *   1. 常量与纯函数：端点、会话 ID、模型目录解析、用量解析、HTTP 错误归类
 *   2. 请求层真实调用点：chat / chatStream / verifyConnection 是否真的带上
 *      `x-opencode-session`（只测纯函数 = 没测，v0.3.5 的真实教训）
 *   3. 隔离性：其他服务商不收到这个自定义头
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import i18n from '../../i18n'
import {
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_PROVIDER,
  OPENCODE_GO_FALLBACK_MODELS,
  generateGoSessionId,
  parseGoModels,
  parseGoUsage
} from '../opencodeGo'
import { aiService, buildAiHeaders, classifyAiHttpError } from '../aiService'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function setupConfig(provider: string): void {
  const settings = {
    aiProvider: provider,
    aiBaseUrl: provider === OPENCODE_GO_PROVIDER ? OPENCODE_GO_BASE_URL : 'https://api.openai.com/v1',
    aiModel: 'deepseek-v4.1-flash'
  }
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => (k === 'rworkbench_settings' ? JSON.stringify(settings) : null),
    setItem: () => {},
    removeItem: () => {}
  }
  ;(globalThis as unknown as { window: unknown }).window = {
    api: { config: { loadApiKey: async () => 'test-key', saveApiKey: async () => ({ success: true }) } }
  }
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  setupConfig(OPENCODE_GO_PROVIDER)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OpenCode Go 端点与请求头', () => {
  it('Chat Completions 完整端点符合官方 Base URLs', () => {
    expect(`${OPENCODE_GO_BASE_URL}/chat/completions`).toBe(
      'https://opencode.ai/inference/go/openai/v1/chat/completions'
    )
    // Go 的 base 必须带 /go（按量付费是 /inference，两者不能混用）
    expect(OPENCODE_GO_BASE_URL).toContain('/inference/go/')
    expect(OPENCODE_GO_BASE_URL).not.toMatch(/\/inference\/openai/)
  })

  it('buildAiHeaders：Go 带 x-opencode-session，其他服务商不带', () => {
    const go = buildAiHeaders('opencode-go', 'k', 'ses_abc')
    expect(go['x-opencode-session']).toBe('ses_abc')
    expect(go.Authorization).toBe('Bearer k')
    expect(go['Content-Type']).toBe('application/json')

    for (const p of ['openai', 'deepseek', 'qwen', 'moonshot', 'custom']) {
      const h = buildAiHeaders(p, 'k', 'ses_abc')
      expect(h['x-opencode-session'], `${p} 不应带 Go 的会话头`).toBeUndefined()
      expect(h.Authorization).toBe('Bearer k')
    }
  })

  it('会话 ID 形如 ses_ + 32 hex，且每次生成都不同', () => {
    const a = generateGoSessionId()
    const b = generateGoSessionId()
    expect(a).toMatch(/^ses_[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })

  it('兜底模型列表非空且包含默认推荐的模型', () => {
    expect(OPENCODE_GO_FALLBACK_MODELS.length).toBeGreaterThan(0)
    expect(OPENCODE_GO_FALLBACK_MODELS).toContain('deepseek-v4.1-flash')
  })
})

describe('模型目录解析（/v1/models 实测结构）', () => {
  it('只保留 type=chat 的模型，过滤 decision 与 embedding', () => {
    const models = parseGoModels({
      data: [
        {
          id: 'deepseek-v4.1-flash',
          type: 'chat',
          name: 'DeepSeek V4.1 Flash 1214',
          description: 'desc',
          limit: { context: 1000000 },
          go: { monthly_usage: { go: 100, 'go-plus': 200 }, zdr: true, training: false }
        },
        { id: 'text-embedding-3-small', type: 'embedding' },
        { id: 'jev-1.14', type: 'decision' },
        { id: 'kimi-k3', type: 'chat', name: 'Kimi K3' }
      ]
    })
    expect(models.map((m) => m.id)).toEqual(['deepseek-v4.1-flash', 'kimi-k3'])
    expect(models[0].monthlyAllowanceGo).toBe(100)
    expect(models[0].zdr).toBe(true)
    expect(models[0].training).toBe(false)
    expect(models[0].contextLimit).toBe(1000000)
  })

  it('畸形输入返回空数组而不是抛错', () => {
    expect(parseGoModels(null)).toEqual([])
    expect(parseGoModels({ data: 'not-an-array' })).toEqual([])
    expect(parseGoModels({ data: [null, 42, { type: 'chat' }, { id: '', type: 'chat' }] })).toEqual([])
  })
})

describe('用量解析（/v1/usage 实测结构）', () => {
  const sample = {
    usage: {
      rolling: { status: 'ok', percent: 2, resetsAt: '2026-12-17T16:25:35.000Z' },
      weekly: { status: 'ok', percent: 5, resetsAt: '2026-12-21T00:00:00.000Z' },
      monthly: { status: 'rate-limited', percent: 100, resetsAt: '2027-01-10T14:16:43.000Z' }
    }
  }

  it('解析三档（rolling / weekly / monthly）', () => {
    const u = parseGoUsage(sample)
    expect(u).not.toBeNull()
    expect(u!.rolling.percent).toBe(2)
    expect(u!.weekly.percent).toBe(5)
    expect(u!.monthly.status).toBe('rate-limited')
    expect(u!.monthly.resetsAt).toBe('2027-01-10T14:16:43.000Z')
  })

  it('缺任一档或 percent 非数字 → null（不显示编造的数字）', () => {
    expect(parseGoUsage({ usage: { rolling: sample.usage.rolling } })).toBeNull()
    expect(parseGoUsage({ usage: { ...sample.usage, weekly: { status: 'ok', percent: 'x' } } })).toBeNull()
    expect(parseGoUsage(null)).toBeNull()
  })

  it('percent 会被限制在 0–100', () => {
    const u = parseGoUsage({
      usage: {
        rolling: { status: 'ok', percent: 150 },
        weekly: { status: 'ok', percent: -3 },
        monthly: { status: 'ok', percent: 50 }
      }
    })!
    expect(u.rolling.percent).toBe(100)
    expect(u.weekly.percent).toBe(0)
  })
})

describe('HTTP 错误归类', () => {
  it('401 AuthError → auth', () => {
    const r = classifyAiHttpError(401, JSON.stringify({ type: 'error', error: { type: 'AuthError', message: 'Unauthorized' } }))
    expect(r.kind).toBe('auth')
    expect(r.detail).toBe('Unauthorized')
  })

  it('403 EntitlementError → entitlement（与 401 区分）', () => {
    const r = classifyAiHttpError(
      403,
      JSON.stringify({
        type: 'error',
        error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' }
      })
    )
    expect(r.kind).toBe('entitlement')
  })

  it('403 其他错误仍归为 generic（不误报成"没订阅"）', () => {
    const r = classifyAiHttpError(403, JSON.stringify({ error: { type: 'Forbidden', message: 'no' } }))
    expect(r.kind).toBe('generic')
  })

  it('429 → rateLimit；404 → modelNotFound；400 MissingSessionID → missingSession', () => {
    expect(classifyAiHttpError(429, '').kind).toBe('rateLimit')
    expect(classifyAiHttpError(404, '').kind).toBe('modelNotFound')
    expect(
      classifyAiHttpError(400, JSON.stringify({ type: 'error', error: { type: 'MissingSessionID', message: 'x' } })).kind
    ).toBe('missingSession')
  })
})

describe('请求层真实调用点（不是只测纯函数）', () => {
  it('chat：发给 Go 的请求带 x-opencode-session，同一对话两次调用值相同', async () => {
    await aiService.loadConfig()
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ choices: [{ message: { content: 'OK' } }] })
    )
    vi.stubGlobal('fetch', fetchMock)

    await aiService.chat([{ role: 'user', content: 'hi' }])
    await aiService.chat([{ role: 'user', content: 'hi again' }])

    const call1 = fetchMock.mock.calls[0]
    const call2 = fetchMock.mock.calls[1]
    expect(String(call1[0])).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions')
    const h1 = (call1[1] as RequestInit).headers as Record<string, string>
    const h2 = (call2[1] as RequestInit).headers as Record<string, string>
    expect(h1['x-opencode-session']).toBe(aiService.getSessionId())
    expect(h2['x-opencode-session']).toBe(h1['x-opencode-session'])
    expect(h1.Authorization).toBe('Bearer test-key')
  })

  it('chatStream：流式请求同样带 x-opencode-session（同一个出口）', async () => {
    await aiService.loadConfig()
    const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    )
    vi.stubGlobal('fetch', fetchMock)

    const chunks: string[] = []
    for await (const c of aiService.chatStream([{ role: 'user', content: 'hi' }])) chunks.push(c)

    expect(chunks.join('')).toBe('hi')
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(headers['x-opencode-session']).toBe(aiService.getSessionId())
  })

  it('startNewConversation 会换一个新会话 ID', async () => {
    const before = aiService.getSessionId()
    const after = aiService.startNewConversation()
    expect(after).not.toBe(before)
    expect(after).toMatch(/^ses_[0-9a-f]{32}$/)
    expect(aiService.getSessionId()).toBe(after)
  })

  it('非 Go 服务商（OpenAI）请求不带 x-opencode-session', async () => {
    setupConfig('openai')
    await aiService.loadConfig()
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ choices: [{ message: { content: 'OK' } }] })
    )
    vi.stubGlobal('fetch', fetchMock)

    await aiService.chat([{ role: 'user', content: 'hi' }])
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(headers['x-opencode-session']).toBeUndefined()
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.openai.com/v1/chat/completions')
  })

  it('chat 收到 403 EntitlementError → 返回专门的中文文案（不是裸英文）', async () => {
    await aiService.loadConfig()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } },
          403
        )
      )
    )
    const res = await aiService.chat([{ role: 'user', content: 'hi' }])
    expect(res.error).toContain('OpenCode Go 订阅')
  })

  it('verifyConnection：带会话头；ok / 403 entitlement / 429 / 401 各自归类', async () => {
    const input = {
      provider: OPENCODE_GO_PROVIDER,
      apiKey: 'test-key',
      baseUrl: OPENCODE_GO_BASE_URL,
      model: 'deepseek-v4.1-flash'
    }

    // ok
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      jsonResponse({ choices: [{ message: { content: 'Hi' } }] })
    )
    vi.stubGlobal('fetch', fetchMock)
    let r = await aiService.verifyConnection(input)
    expect(r.status).toBe('ok')
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(headers['x-opencode-session']).toBe(aiService.getSessionId())

    // 403 无订阅
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ type: 'error', error: { type: 'EntitlementError', message: 'x' } }, 403)))
    r = await aiService.verifyConnection(input)
    expect(r.status).toBe('fail')
    expect(r.kind).toBe('entitlement')

    // 429 限额：连接本身是通的 → rateLimited（不是 fail）
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'rate limited' } }, 429)))
    r = await aiService.verifyConnection(input)
    expect(r.status).toBe('rateLimited')

    // 401 无效 Key
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { type: 'AuthError', message: 'Unauthorized' } }, 401)))
    r = await aiService.verifyConnection(input)
    expect(r.status).toBe('fail')
    expect(r.kind).toBe('auth')
  })

  it('结构约束：/chat/completions 只允许出现在 aiService.ts（统一请求出口）', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join } = await import('node:path')
    const SRC = join(__dirname, '..', '..', '..', '..')
    const offenders: string[] = []

    // ⚠️ 结构断言必须先剥注释：注释里提到字面量不算"发请求"
    // （项目准则：assertion 要钉代码行为，不要钉注释）
    const stripComments = (s: string): string =>
      s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === '__tests__' || name === 'node_modules') continue
        const full = join(dir, name)
        if (statSync(full).isDirectory()) {
          walk(full)
        } else if (
          /\.(ts|tsx)$/.test(name) &&
          stripComments(readFileSync(full, 'utf8')).includes('/chat/completions')
        ) {
          offenders.push(full)
        }
      }
    }
    walk(SRC)
    expect(offenders.map((f) => f.replace(/\\/g, '/'))).toEqual([
      join(SRC, 'renderer', 'src', 'services', 'aiService.ts').replace(/\\/g, '/')
    ])
  })
})
