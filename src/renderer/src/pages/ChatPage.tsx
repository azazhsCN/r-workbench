import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { METHODS } from '../data/methodRegistry'
import { useAI } from '../contexts/AIContext'
import { useData } from '../contexts/DataContext'
import { useR } from '../contexts/RContext'
import { useAnalysisSteps } from '../contexts/AnalysisStepsContext'
import { RService } from '../services/rService'
import { datasetToCSV } from '../services/dataService'
import { parseROutput } from '../services/resultParser'
import { parserTranslator } from '../services/parserTranslate'
import { generateInterpretation } from '../services/interpretService'
import { buildDataContextSummary } from '../services/dataContext'
import { buildStepsContext, createAnalysisStep, type StepPrecheck } from '../services/analysisSteps'
import {
  getModelSharingPolicy,
  buildModelSharingPreviewText,
  hasAcknowledgedEgressNotice
} from '../services/modelSharing'
import { sanitizeStepsForModel } from '../services/modelSharingSteps'
import { parseChatPlan, planToPreconditionInput, createPlanId, type ChatPlan } from '../services/chatPlan'
import { filterContextSteps, isStepStale } from '../services/datasetFingerprint'
import { checkPreconditions, canOverrideIssues, type PreconditionIssue } from '../services/preconditions'
import { loadSession, patchSession, clearSession } from '../services/sessionStore'
import ModelEgressNotice from '../components/ModelEgressNotice'
import AnalysisStepCard from '../components/AnalysisStepCard'
import ReportExportButton from '../components/ReportExportButton'
import type { AnalysisResult } from '../services/rService'
import type { RCodeRiskHit } from '@shared/types'

/** 消息类型（v0.3.7：执行产物统一进 AnalysisStep，消息只保留 stepId 引用；v0.3.8 加 plan/拦截/风险字段） */
interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  rCode?: string
  /** 关联的 AnalysisStep（T50）；未执行 / 执行中时为 undefined */
  stepId?: string
  /** AI 解读生成中（T51：卡片内的解读异步回填） */
  interpretLoading?: boolean
  isExecuting?: boolean
  timestamp: number
  /** T101：AI 在 r-plan 块中声明的分析方案（未声明 / 非法为 undefined） */
  plan?: ChatPlan
  /** T101：执行前预检拦截的 issue（阻断时不生成 step；修改方案后重新提问） */
  blockedIssues?: PreconditionIssue[]
  /** T101/T111：被拦问题是否全部可覆盖（决定是否出现「了解风险，仍要运行」） */
  blockedOverridable?: boolean
  /** T105：高危调用护栏命中，等待用户「允许本次 / 取消」 */
  riskHits?: RCodeRiskHit[]
}

/** 生成一次 R 运行的唯一 id（配合 r:cancel 使用；非安全用途） */
function createRunId(): string {
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export default function ChatPage() {
  const { t, i18n } = useTranslation()
  /**
   * 欢迎语里的方法清单**运行时从注册表派生**（v0.3.5 UI 走查发现）。
   *
   * 旧实现把 7 个方法写死在 `chat.welcome` 文案里，而注册表已有 24 个——
   * 用户第一眼看到的能力清单就是过时的。这与 I-7 修的 `ai.systemPrompt`
   * 是同一类缺陷的另一个副本（文案硬编码 vs 单一真相）。
   */
  const buildWelcome = useCallback((): string => {
    const list = METHODS.map((m) => `• ${m.name} — ${m.description}`).join('\n')
    return t('chat.welcome')
      .replace('{COUNT}', String(METHODS.length))
      .replace('{METHOD_LIST}', list)
  }, [t])

  const [messages, setMessages] = useState<Message[]>(() => [
    { id: 'welcome', role: 'assistant', content: buildWelcome(), timestamp: Date.now() }
  ])
  const [input, setInput] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  /** T100：首次外发告知 / 发送前预览 / T105 当前 R runId */
  const [egressOpen, setEgressOpen] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [runningRunId, setRunningRunId] = useState<string | null>(null)
  /** T106：Chat 消息恢复 + 是否已加载会话 */
  const [chatRestoredAt, setChatRestoredAt] = useState<string | null>(null)
  const [sessionReady, setSessionReady] = useState(false)
  const sessionLoadedRef = useRef(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const { service: ai, isConfigured } = useAI()
  const { dataset, hasData, profile, datasetFingerprint } = useData()
  const { status: rStatus, error: rError } = useR()
  const {
    steps,
    addStep,
    updateStep,
    clearSteps,
    restoredAt: stepsRestoredAt,
    restoredDataset
  } = useAnalysisSteps()
  const stepMap = useMemo(() => new Map(steps.map((s) => [s.id, s])), [steps])
  /**
   * AI 自动执行（v0.3.0 / T39）。
   *
   * 产品定位：AI 生成 R 代码后**默认直接执行**，用户无需再点一次「执行」。
   * 但这不是黑箱——代码块、三线表、原始输出始终展开可见，且随时可关闭此开关
   * 回到"先看代码再执行"的教学模式（Settings 页可配置）。
   *
   * 旧行为（v0.2.x）：AI 只生成代码，执行必须由用户点击。这一处差异是
   * "AI 辅助工具"与"AI 执行者"的分界点。
   */
  const [autoRun, setAutoRun] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem('rworkbench_settings')
      if (raw) {
        const s = JSON.parse(raw) as { aiAutoRun?: boolean }
        // 默认开启；只有显式设为 false 才关闭
        return s.aiAutoRun !== false
      }
    } catch {
      /* 配置损坏时按默认值走 */
    }
    return true
  })

  // 欢迎语不能冻结在 useState 初值里：切换语言后必须重新翻译
  useEffect(() => {
    setMessages((prev) =>
      prev.map((m) => (m.id === 'welcome' ? { ...m, content: buildWelcome() } : m))
    )
  }, [i18n.language, buildWelcome])

  // 自动滚动到底部
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // ── T106：启动恢复对话消息（与 AnalysisStepsContext 各自恢复自己那一段） ──
  useEffect(() => {
    if (sessionLoadedRef.current) return
    sessionLoadedRef.current = true
    let cancelled = false
    void loadSession().then((snap) => {
      if (cancelled) return
      const raw = Array.isArray(snap?.messages) ? snap!.messages : []
      const restored = (raw as Message[])
        .filter((m) => m && typeof m.id === 'string' && typeof m.content === 'string')
        .map((m) => ({ ...m, isExecuting: false, interpretLoading: false }))
      if (restored.length > 0) {
        const hasWelcome = restored.some((m) => m.id === 'welcome')
        setMessages(
          hasWelcome
            ? restored
            : [{ id: 'welcome', role: 'assistant', content: buildWelcome(), timestamp: Date.now() }, ...restored]
        )
        // 只有真正的历史内容才显示「已恢复」；空欢迎语不算
        if (restored.some((m) => m.id !== 'welcome')) setChatRestoredAt(snap?.savedAt || null)
      }
      setSessionReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [buildWelcome])

  // ── T106：messages 自动保存（防抖 500ms；剥离瞬态执行标记） ──
  useEffect(() => {
    if (!sessionReady) return
    const timer = setTimeout(() => {
      const persisted = messages.map((m) => {
        const copy: Message = { ...m }
        delete copy.isExecuting
        delete copy.interpretLoading
        return copy
      })
      void patchSession({ messages: persisted }).catch(() => {
        /* 自动保存失败不打断对话 */
      })
    }, 500)
    return () => clearTimeout(timer)
  }, [messages, sessionReady])

  /** T106：清空会话（Chat 消息 + 全部步骤 + 主进程会话文件；向导页通过事件重置） */
  const handleClearSession = useCallback(async () => {
    if (typeof window.confirm === 'function' && !window.confirm(t('session.clearConfirm'))) return
    await clearSession()
    setMessages([{ id: 'welcome', role: 'assistant', content: buildWelcome(), timestamp: Date.now() }])
    clearSteps()
    setChatRestoredAt(null)
    setPreviewOpen(false)
    try {
      window.dispatchEvent(new Event('rwb:session-cleared'))
    } catch {
      /* 非浏览器环境忽略 */
    }
  }, [t, buildWelcome, clearSteps])

  /**
   * 数据 + 增量分析上下文（v0.3.7 / T52 → v0.3.8 T100/T101）。
   *
   * 每次发送都**按最新策略重建**：
   *   - T100：`buildDataContextSummary(..., { policy })` 默认只发画像/聚合（不发原始行），
   *     并按自动+自定义敏感列整列排除；步骤摘要先过滤 stale（T101）再剔除涉及敏感列的步骤；
   *   - 同一份 dataSummary / stepsSummary 既用于实际请求，也用于「发送前预览」，
   *     避免预览与实际请求不一致；
   *   - T52：仍把已执行步骤摘要注入，支持基于上一轮继续分析。
   */
  const buildEgressPayload = useCallback(
    (pendingText?: string) => {
      const policy = getModelSharingPolicy()
      const activeSteps = filterContextSteps(steps, datasetFingerprint)
      const sanitized = sanitizeStepsForModel(activeSteps, policy)
      const dataSummary = dataset ? buildDataContextSummary(dataset, profile, { policy }) : ''
      const baseStepsSummary = buildStepsContext(sanitized.steps)
      const stepsSummary = [
        baseStepsSummary,
        sanitized.omittedForSensitivity > 0
          ? `（另有 ${sanitized.omittedForSensitivity} 个步骤因涉及敏感列未发送摘要）`
          : ''
      ]
        .filter(Boolean)
        .join('\n')
      const dataContext = [dataSummary, stepsSummary].filter(Boolean).join('\n\n') || undefined
      const historyText = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => `${m.role === 'user' ? t('chat.me') : 'AI'}: ${m.content}`)
        .join('\n')
      const previewText = buildModelSharingPreviewText(policy, {
        dataSummary,
        stepsSummary,
        userMessage: pendingText ?? input,
        extraSections: historyText ? [{ title: t('chat.egress.history'), text: historyText }] : [],
        lang: i18n.language && i18n.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      })
      return { policy, dataSummary, stepsSummary, dataContext, previewText }
    },
    [dataset, profile, steps, datasetFingerprint, messages, input, t, i18n.language]
  )

  // 发送前预览（与首次告知共用同一份 buildEgressPayload 输出；不在弹窗/面板打开时不构造）
  const egressPreviewText = useMemo(
    () => (previewOpen || egressOpen ? buildEgressPayload().previewText : ''),
    [previewOpen, egressOpen, buildEgressPayload]
  )

  const handleSend = async () => {
    const trimmed = input.trim()
    if (!trimmed || isStreaming) return

    // T100：首次向 AI 发送内容前的一次性告知（在清空输入 / 添加消息之前；取消后输入仍保留）
    if (isConfigured && !hasAcknowledgedEgressNotice()) {
      setEgressOpen(true)
      return
    }

    // 添加用户消息
    const userMsg: Message = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: Date.now()
    }
    setMessages((prev) => [...prev, userMsg])
    setInput('')
    setIsStreaming(true)

    // 检查 AI 配置
    if (!isConfigured) {
      const sysMsg: Message = {
        id: `sys-${Date.now()}`,
        role: 'system',
        content: t('chat.needConfig'),
        timestamp: Date.now()
      }
      setMessages((prev) => [...prev, sysMsg])
      setIsStreaming(false)
      return
    }

    // 构建消息历史
    const chatHistory = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))
    chatHistory.push({ role: 'user', content: trimmed })

    // T100/T101：按最新外发策略 + 当前数据/步骤构建上下文（与实际发送是同一份）
    const egress = buildEgressPayload(trimmed)

    // 创建助手消息（用于流式填充）
    const assistantMsg: Message = {
      id: `assistant-${Date.now()}`,
      role: 'assistant',
      content: '',
      timestamp: Date.now()
    }
    setMessages((prev) => [...prev, assistantMsg])

    // 流式获取 AI 响应（可中止 + 60 秒超时，见 aiService.chatStream）
    let fullContent = ''
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const stream = ai.chatStream(chatHistory, egress.dataContext, controller.signal)
      for await (const chunk of stream) {
        fullContent += chunk
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: fullContent } : m
          )
        )
      }
    } catch {
      fullContent = t('chat.error')
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsg.id ? { ...m, content: fullContent } : m
        )
      )
    } finally {
      abortRef.current = null
      setIsStreaming(false)
    }

    // 解析方案声明与 R 代码块（T101：AI 须在 r-execute 前输出 r-plan）
    const plan = parseChatPlan(fullContent) ?? undefined
    const rCodeMatch = fullContent.match(/```r-execute\n([\s\S]*?)```/)
    if (rCodeMatch) {
      const rCode = rCodeMatch[1].trim()
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsg.id ? { ...m, rCode, plan } : m
        )
      )
      // v0.3.0 / T39：自动执行，无需用户再点一次「执行」。
      // 关闭 autoRun 即回到 v0.2.x 的"先看代码再执行"教学流程。
      if (autoRun && hasData && isConfigured) {
        await handleExecuteR(assistantMsg.id, rCode, { plan })
      }
    }
  }

  /** 停止生成（AI 流） */
  const handleStop = () => {
    abortRef.current?.abort()
  }

  /** T105：停止正在运行的 R（不是停止 AI 生成） */
  const handleStopR = async () => {
    if (!runningRunId) return
    try {
      await window.api?.r?.cancel(runningRunId)
    } catch {
      /* 任务可能刚好结束；最终状态由 execute 的返回更新 */
    }
  }

  // 执行 R 代码（v0.3.7 产物进 AnalysisStep；v0.3.8 加 T101 统一门禁 / 数据指纹 / T105 取消与护栏）
  const handleExecuteR = async (
    msgId: string,
    code: string,
    opts?: { plan?: ChatPlan; allowOverride?: boolean; allowRisky?: boolean }
  ) => {
    const sourceMsg = messages.find((m) => m.id === msgId)
    const plan = opts?.plan ?? sourceMsg?.plan ?? parseChatPlan(sourceMsg?.content || '') ?? undefined

    if (!hasData || !dataset) {
      const step = createAnalysisStep({
        source: 'chat',
        method: plan?.methodKnown ? plan.method : 'unknown',
        planId: createPlanId(plan?.methodKnown ? plan.method : 'unknown'),
        precheck: { methodKnown: false, checked: false, passed: false },
        rCode: code,
        success: false,
        errors: [t('chat.needData')]
      })
      addStep(step)
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, stepId: step.id } : m)))
      return
    }

    // ── T101：执行前统一门禁（与向导同源 checkPreconditions） ──────────────────
    let precheck: StepPrecheck
    let overrideKeys: string[] | undefined
    if (plan?.methodKnown) {
      const input = planToPreconditionInput(plan, dataset)
      const issues = input ? checkPreconditions(input) : []
      if (issues.length > 0) {
        const overridable = canOverrideIssues(issues)
        if (!(opts?.allowOverride && overridable)) {
          // 阻断：不执行 R、不创建 step（T101 验收）；在消息里给出原因与替代建议
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msgId
                ? { ...m, blockedIssues: issues, blockedOverridable: overridable, isExecuting: false, riskHits: undefined }
                : m
            )
          )
          return
        }
        overrideKeys = issues.map((issue) => issue.key)
        precheck = { methodKnown: true, checked: true, passed: false, issueKeys: overrideKeys }
      } else {
        precheck = { methodKnown: true, checked: true, passed: true }
      }
    } else {
      // 未声明 r-plan / 非法 / 未识别：按原逻辑允许执行（自定义代码），但明确标记「未做前提校验」
      precheck = { methodKnown: false, checked: false, passed: false }
    }

    // 标记为执行中（清掉可能残留的拦截 / 风险面板）
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId ? { ...m, isExecuting: true, blockedIssues: undefined, blockedOverridable: undefined, riskHits: undefined } : m
      )
    )

    // 通过 dataCsv 参数传递数据（不在代码中嵌入）
    const csv = datasetToCSV(dataset.headers, dataset.rows)
    const runId = createRunId()
    setRunningRunId(runId)

    // RService.execute 会 reject（IPC 异常 / R 未检测到等）
    let result: AnalysisResult
    try {
      // T105：Chat 路径启用 guard（向导 / PlotViewer 不经过 AI 生成代码，不传 guard）
      result = await RService.execute(code, csv, { runId, guard: true, allowRisky: opts?.allowRisky })
    } catch (err) {
      const message = (err as { message?: string } | null)?.message || String(err)
      result = {
        success: false,
        output: '',
        tables: [],
        plots: [],
        errors: [t('chat.executeError', { error: message })]
      }
    } finally {
      setRunningRunId((cur) => (cur === runId ? null : cur))
    }

    // T105：高危调用护栏拦截 → R 未执行；让用户确认「允许本次 / 取消」
    if (result.blocked) {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, isExecuting: false, riskHits: result.riskHits ?? [] } : m))
      )
      return
    }

    const wasCancelled = result.cancelled === true
    const parsed = result.success && result.output ? parseROutput(result.output, parserTranslator) : null

    // T50/T101：无论成功失败都记录 step —— 失败 / 取消也是一种步骤
    const step = createAnalysisStep({
      source: 'chat',
      method: plan?.methodKnown ? plan.method : parsed?.type || 'unknown',
      params: plan
        ? {
            variables: plan.variables,
            groupVar: plan.groupVar,
            roles: plan.roles,
            options: plan.options,
            texts: plan.texts
          }
        : undefined,
      planId: createPlanId(plan?.methodKnown ? plan.method : 'unknown'),
      datasetFingerprint: datasetFingerprint ?? undefined,
      datasetName: dataset.dataset?.name,
      precheck,
      preconditionOverrides: overrideKeys,
      cancelled: wasCancelled || undefined,
      rCode: code,
      result: result.output,
      success: result.success,
      errors: result.errors,
      warnings: result.warnings ?? [],
      tables: parsed?.tables ?? [],
      diagnostics: parsed?.diagnostics ?? [],
      keyValues: parsed?.keyValues ?? {}
    })
    addStep(step)
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, stepId: step.id, isExecuting: false, interpretLoading: false } : m))
    )

    // 自动触发 AI 解读（有表且已配置 AI；取消 / 失败不解读）
    if (!wasCancelled && result.success && parsed && parsed.tables.length > 0 && isConfigured) {
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, interpretLoading: true } : m)))
      try {
        const interpretation = await generateInterpretation(parsed)
        if (interpretation) updateStep(step.id, { interpretation })
      } catch {
        // 解读失败不影响已产出的步骤 / 表格
      } finally {
        setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, interpretLoading: false } : m)))
      }
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="chat-page">
      {/* 状态栏 */}
      <div
        style={{
          padding: '8px 28px',
          background: 'var(--bg-primary)',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          gap: 16,
          fontSize: 12,
          color: 'var(--text-tertiary)'
        }}
      >
        <span>
          🤖 {t('chat.status.ai')}: {isConfigured ? t('chat.configured') : t('chat.notConfigured')}
        </span>
        <span>
          📊 {t('chat.status.data')}: {hasData ? `✅ ${dataset!.dataset.name}` : `❌ ${t('chat.notLoaded')}`}
        </span>
        <span>
          ⚙️ {t('chat.status.r')}: {rStatus.found
            ? `✅ R ${rStatus.version}`
            : rError
            ? `⚠️ ${rError}`
            : `❌ ${t('chat.notLoaded')}`}
        </span>
        {/* v0.3.8 / T100：发送前可见（同一份 buildEgressPayload 的输出） */}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ fontSize: 11, padding: '2px 8px' }}
          onClick={() => setPreviewOpen((v) => !v)}
          title={t('chat.egress.preview')}
        >
          🔎 {previewOpen ? t('chat.egress.previewHide') : t('chat.egress.preview')}
        </button>
        {/* v0.3.0 / T39：自动执行开关。默认开启（AI 执行者），可关闭回到
            "先看代码再手动执行"的教学模式。切换即时生效并持久化。 */}
        <label
          style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          title={t('chat.autoRun.hint')}
        >
          <input
            type="checkbox"
            checked={autoRun}
            onChange={(e) => {
              const next = e.target.checked
              setAutoRun(next)
              try {
                const raw = localStorage.getItem('rworkbench_settings')
                const s = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
                s.aiAutoRun = next
                localStorage.setItem('rworkbench_settings', JSON.stringify(s))
              } catch {
                /* 持久化失败不影响本次会话 */
              }
            }}
          />
          {t('chat.autoRun')}
        </label>
        {/* v0.3.7 / T53：多分析报告（把本会话步骤导出为一份 Word，含图） */}
        <ReportExportButton style={{ flexShrink: 0 }} />
      </div>

      {/* v0.3.8 / T100：简短外发提示（不只靠 README；详细内容见预览与设置） */}
      <div
        style={{
          padding: '5px 28px',
          fontSize: 11,
          color: 'var(--text-tertiary)',
          background: 'var(--bg-primary)',
          borderBottom: '1px solid var(--border)'
        }}
      >
        🔒 {t('chat.egress.hint')}
      </div>

      {/* v0.3.8 / T100：本次将发送给 AI 的内容（与真实请求同一份 dataSummary/stepsSummary） */}
      {previewOpen && (
        <div
          style={{
            padding: '10px 28px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-secondary, #f8fafc)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <strong style={{ fontSize: 12 }}>🔐 {t('chat.egress.previewTitle')}</strong>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ marginLeft: 'auto', fontSize: 11, padding: '1px 8px' }}
              onClick={() => setPreviewOpen(false)}
            >
              {t('chat.egress.previewHide')}
            </button>
          </div>
          <pre
            style={{
              margin: 0,
              maxHeight: 240,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontSize: 11,
              background: 'var(--bg-primary)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              padding: 8
            }}
          >
            {egressPreviewText}
          </pre>
        </div>
      )}

      {/* v0.3.8 / T106：已恢复上次会话（可清空；stale 步骤卡片会单独提示） */}
      {(stepsRestoredAt || chatRestoredAt) && (
        <div
          style={{
            margin: '8px 28px 0',
            padding: '8px 12px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border)',
            background: 'var(--bg-secondary, #f8fafc)',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap'
          }}
        >
          <span>📂 {t('session.restored', { time: new Date(stepsRestoredAt || chatRestoredAt!).toLocaleString() })}</span>
          {restoredDataset?.name && (
            <span style={{ color: 'var(--text-tertiary)' }}>
              {t('session.restoredDataset', { name: restoredDataset.name })}
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: 'auto', fontSize: 11 }}
            onClick={() => void handleClearSession()}
          >
            🧹 {t('session.clear')}
          </button>
        </div>
      )}

      {/* 消息列表 */}
      <div className="chat-messages">
        {messages.map((msg) => (
          <div key={msg.id} className={`chat-message ${msg.role}`}>
            <div className={`chat-avatar ${msg.role}`}>
              {msg.role === 'assistant' ? 'R' : msg.role === 'user' ? t('chat.me') : '⚡'}
            </div>
            <div className={`chat-bubble ${msg.role}`}>
              {/* 安全文本渲染 — 不使用 dangerouslySetInnerHTML（修复 #4） */}
              {msg.role === 'assistant' ? (
                <SafeMarkdown text={msg.content} />
              ) : (
                msg.content
              )}

              {/* R 代码块（仅尚未执行时显示：autoRun 关闭 / 等待用户点「执行」） */}
              {msg.rCode && !msg.stepId && (
                <div style={{ marginTop: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 4
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        fontWeight: 600
                      }}
                    >
                      📝 {t('chat.code.title').replace('📝 ', '')}
                    </span>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      {msg.isExecuting && runningRunId && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleStopR()}
                          title={t('chat.stopR')}
                        >
                          ⏹️ {t('chat.stopR')}
                        </button>
                      )}
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => handleExecuteR(msg.id, msg.rCode!, { plan: msg.plan })}
                        disabled={msg.isExecuting}
                      >
                        {msg.isExecuting ? `⏳ ${t('chat.code.executing')}` : `▶️ ${t('chat.code.execute')}`}
                      </button>
                    </span>
                  </div>
                  <pre>
                    <code>{msg.rCode}</code>
                  </pre>
                </div>
              )}

              {/* v0.3.8 / T101：执行前预检拦截（不生成 step、不执行 R；硬阻断无出口，软提示可确认继续） */}
              {msg.blockedIssues && msg.blockedIssues.length > 0 && (
                <div
                  role="alert"
                  style={{
                    marginTop: 12,
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--warning)',
                    background: 'var(--warning-bg)',
                    fontSize: 13
                  }}
                >
                  <div style={{ fontWeight: 600 }}>⛔ {t('chat.blocked.title')}</div>
                  <div style={{ color: 'var(--text-secondary)', marginTop: 2, fontSize: 12 }}>{t('chat.blocked.hint')}</div>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
                    {msg.blockedIssues.map((issue, i) => (
                      <li key={`${msg.id}-bi-${i}`}>
                        {t(issue.key, issue.params)}
                        {issue.suggestionKey && (
                          <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                            💡 {t(issue.suggestionKey, issue.suggestionParams)}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                  {msg.blockedOverridable && (
                    <div style={{ marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void handleExecuteR(msg.id, msg.rCode!, { plan: msg.plan, allowOverride: true })}
                      >
                        ⚠️ {t('chat.blocked.override')}
                      </button>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 4, fontSize: 11 }}>
                        {t('chat.blocked.overrideHint')}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* v0.3.8 / T105：高危调用护栏拦截 —— 用户确认后才会执行（allowRisky 仅本次） */}
              {msg.riskHits && msg.riskHits.length > 0 && (
                <div
                  role="alert"
                  style={{
                    marginTop: 12,
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--warning)',
                    background: 'var(--warning-bg)',
                    fontSize: 13
                  }}
                >
                  <div style={{ fontWeight: 600 }}>🛡️ {t('chat.guard.title')}</div>
                  <div style={{ color: 'var(--text-secondary)', marginTop: 2, fontSize: 12 }}>{t('chat.guard.desc')}</div>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
                    {msg.riskHits.map((hit, i) => (
                      <li key={`${msg.id}-rh-${i}`}>
                        <strong>{t(`chat.guard.rule.${hit.rule}`, { defaultValue: hit.message || hit.rule })}</strong>
                        <div style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                          {t('chat.guard.evidence')}: <code>{hit.evidence}</code>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() =>
                        void handleExecuteR(msg.id, msg.rCode!, { plan: msg.plan, allowRisky: true, allowOverride: true })
                      }
                    >
                      ▶️ {t('chat.guard.allow')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, riskHits: undefined } : m)))
                      }
                    >
                      {t('chat.guard.cancel')}
                    </button>
                  </div>
                </div>
              )}

              {/* T50/T51：执行产物统一进 AnalysisStep，用步骤卡片展示
                  （参数 / 代码 / 三线表 / 诊断与警告 / 图表 / AI 解读 / 原始输出） */}
              {msg.stepId && stepMap.get(msg.stepId) && (
                <AnalysisStepCard
                  step={stepMap.get(msg.stepId)!}
                  defaultOpen
                  stale={isStepStale(stepMap.get(msg.stepId)!, datasetFingerprint)}
                  currentFingerprint={datasetFingerprint}
                />
              )}

              {/* AI 解读生成中（完成后回填到卡片内） */}
              {msg.interpretLoading && (
                <div className="result-interpretation" style={{ marginTop: 8 }}>
                  <h4>{t('chat.ai.title')}</h4>
                  <p style={{ opacity: 0.6 }}>{t('chat.ai.generating')}</p>
                </div>
              )}
            </div>
          </div>
        ))}
        {isStreaming && messages[messages.length - 1]?.content === '' && (
          <div className="chat-message assistant">
            <div className="chat-avatar assistant">R</div>
            <div className="chat-bubble assistant">
              <span style={{ opacity: 0.6 }}>{t('chat.thinking')}</span>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* 输入区域 */}
      <div className="chat-input-area">
        <div className="chat-input-wrapper">
          <textarea
            ref={textareaRef}
            className="chat-input"
            placeholder={
              isConfigured
                ? t('chat.inputPlaceholder')
                : t('chat.inputPlaceholderNoConfig')
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={!isConfigured}
          />
          {isStreaming && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={handleStop}
              title={t('chat.stop')}
              style={{ whiteSpace: 'nowrap' }}
            >
              ⏹️ {t('chat.stop')}
            </button>
          )}
          <button
            className="chat-send-btn"
            onClick={handleSend}
            disabled={!input.trim() || isStreaming || !isConfigured}
            title={t('chat.send')}
          >
            →
          </button>
        </div>
      </div>

      {/* v0.3.8 / T100：首次向 AI 发送内容前的一次性告知（确认后不再重复；可取消回设置） */}
      <ModelEgressNotice
        open={egressOpen}
        previewText={egressPreviewText}
        onCancel={() => setEgressOpen(false)}
        onConfirm={() => {
          setEgressOpen(false)
          void handleSend()
        }}
      />
    </div>
  )
}

/**
 * 安全 Markdown 渲染组件（修复 #4 XSS）
 * 不使用 dangerouslySetInnerHTML，纯 React 组件渲染
 */
function SafeMarkdown({ text }: { text: string }) {
  // 移除 R 代码块（r-plan 方案声明也只用于解析，不给用户显示原始 JSON）
  const cleaned = text
    .replace(/```r-execute\n[\s\S]*?```/g, '')
    .replace(/```[ \t]*r-plan[^\n]*\n[\s\S]*?```/gi, '')

  // 按行处理
  const lines = cleaned.split('\n')
  const elements: React.ReactNode[] = []

  lines.forEach((line, i) => {
    if (!line.trim()) {
      elements.push(<br key={i} />)
      return
    }

    // 处理行内格式
    const parts: React.ReactNode[] = []
    const remaining = line
    let partIndex = 0

    // 匹配 **bold**、*italic*、`code`
    const regex = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g
    let match: RegExpExecArray | null
    let lastIdx = 0

    while ((match = regex.exec(remaining)) !== null) {
      // 匹配前的文本
      if (match.index > lastIdx) {
        parts.push(remaining.slice(lastIdx, match.index))
      }

      if (match[2]) {
        parts.push(<strong key={`${i}-${partIndex++}`}>{match[2]}</strong>)
      } else if (match[3]) {
        parts.push(<em key={`${i}-${partIndex++}`}>{match[3]}</em>)
      } else if (match[4]) {
        parts.push(
          <code
            key={`${i}-${partIndex++}`}
            style={{ background: 'var(--bg-tertiary)', padding: '1px 4px', borderRadius: 3, fontSize: 13 }}
          >
            {match[4]}
          </code>
        )
      }

      lastIdx = match.index + match[0].length
    }

    if (lastIdx < remaining.length) {
      parts.push(remaining.slice(lastIdx))
    }

    // 处理列表前缀（S5: 原始文本已含前缀，不重复添加）
    const content: React.ReactNode = parts.length === 1 ? parts[0] : <>{parts}</>
    if (line.startsWith('• ') || line.startsWith('- ')) {
      // 原始文本中的 • / - 已包含在 parts 中，不需再前置
    } else if (/^\d+\.\s/.test(line)) {
      // 有序列表保持原样
    }

    elements.push(
      <span key={i}>
        {content}
        {i < lines.length - 1 && <br />}
      </span>
    )
  })

  return <div>{elements}</div>
}
