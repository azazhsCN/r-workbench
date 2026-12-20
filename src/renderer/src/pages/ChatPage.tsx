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
import { buildStepsContext, createAnalysisStep } from '../services/analysisSteps'
import AnalysisStepCard from '../components/AnalysisStepCard'
import ReportExportButton from '../components/ReportExportButton'
import type { AnalysisResult } from '../services/rService'

/** 消息类型（v0.3.7：执行产物统一进 AnalysisStep，消息只保留 stepId 引用） */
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
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const { service: ai, isConfigured } = useAI()
  const { dataset, hasData, profile } = useData()
  const { status: rStatus, error: rError } = useR()
  const { steps, addStep, updateStep } = useAnalysisSteps()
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

  /**
   * 数据 + 增量分析上下文（v0.3.7 / T52，含 D20）。
   *
   * 旧实现只传 name/type/有效样本数，模型看不到分布、也没有数据预览；
   * 而 v0.3.5 的 DatasetProfile 已经算好、只是没接（D20）。
   * 另外，之前执行过的 AnalysisStep 摘要也一并注入：下一轮 AI 能看到上轮 t 值 / p 值 /
   * 诊断警告，从而「基于上轮结果继续分析」——这是 v0.3.7「增量分析」的核心。
   */
  const getDataContext = useCallback((): string | undefined => {
    if (!dataset) return undefined
    const dataSummary = buildDataContextSummary(dataset, profile)
    const stepsSummary = buildStepsContext(steps)
    return [dataSummary, stepsSummary].filter(Boolean).join('\n\n') || undefined
  }, [dataset, profile, steps])

  const handleSend = async () => {
    const trimmed = input.trim()
    if (!trimmed || isStreaming) return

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
      const stream = ai.chatStream(chatHistory, getDataContext(), controller.signal)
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

    // 解析 R 代码块
    const rCodeMatch = fullContent.match(/```r-execute\n([\s\S]*?)```/)
    if (rCodeMatch) {
      const rCode = rCodeMatch[1].trim()
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsg.id ? { ...m, rCode } : m
        )
      )
      // v0.3.0 / T39：自动执行，无需用户再点一次「执行」。
      // 关闭 autoRun 即回到 v0.2.x 的"先看代码再执行"教学流程。
      if (autoRun && hasData && isConfigured) {
        await handleExecuteR(assistantMsg.id, rCode)
      }
    }
  }

  /** 停止生成 */
  const handleStop = () => {
    abortRef.current?.abort()
  }

  // 执行 R 代码（v0.3.7：产物统一收进 AnalysisStep，供步骤卡片 / 增量上下文 / 报告使用）
  const handleExecuteR = async (msgId: string, code: string) => {
    if (!hasData) {
      const step = createAnalysisStep({
        source: 'chat',
        method: 'unknown',
        rCode: code,
        success: false,
        errors: [t('chat.needData')]
      })
      addStep(step)
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, stepId: step.id } : m)))
      return
    }

    // 标记为执行中
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, isExecuting: true } : m))
    )

    // 通过 dataCsv 参数传递数据（不在代码中嵌入）
    const csv = datasetToCSV(dataset!.headers, dataset!.rows)

    // RService.execute 会 reject（IPC 异常 / R 未检测到等），旧实现没有 try/finally
    // → isExecuting 永远为 true，按钮永久停在"⏳ 执行中..."且异常无人处理。
    let result: AnalysisResult
    try {
      result = await RService.execute(code, csv)
    } catch (err) {
      const message = (err as { message?: string } | null)?.message || String(err)
      result = {
        success: false,
        output: '',
        tables: [],
        plots: [],
        errors: [t('chat.executeError', { error: message })]
      }
    }

    // 解析（成功且有输出时）
    const parsed = result.success && result.output ? parseROutput(result.output, parserTranslator) : null

    // T50：无论成功失败都记录 step —— 失败也是一种步骤，下一轮 AI 能看到错误并修正
    const step = createAnalysisStep({
      source: 'chat',
      method: parsed?.type || 'unknown',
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
      prev.map((m) => (m.id === msgId ? { ...m, stepId: step.id, isExecuting: false } : m))
    )

    // 自动触发 AI 解读（有表且已配置 AI）——生成后回填到同一个 step 上
    if (result.success && parsed && parsed.tables.length > 0 && isConfigured) {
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
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleExecuteR(msg.id, msg.rCode!)}
                      disabled={msg.isExecuting}
                    >
                      {msg.isExecuting ? `⏳ ${t('chat.code.executing')}` : `▶️ ${t('chat.code.execute')}`}
                    </button>
                  </div>
                  <pre>
                    <code>{msg.rCode}</code>
                  </pre>
                </div>
              )}

              {/* T50/T51：执行产物统一进 AnalysisStep，用步骤卡片展示
                  （参数 / 代码 / 三线表 / 诊断与警告 / 图表 / AI 解读 / 原始输出） */}
              {msg.stepId && stepMap.get(msg.stepId) && (
                <AnalysisStepCard step={stepMap.get(msg.stepId)!} defaultOpen />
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
    </div>
  )
}

/**
 * 安全 Markdown 渲染组件（修复 #4 XSS）
 * 不使用 dangerouslySetInnerHTML，纯 React 组件渲染
 */
function SafeMarkdown({ text }: { text: string }) {
  // 移除 R 代码块
  const cleaned = text.replace(/```r-execute\n[\s\S]*?```/g, '')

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
