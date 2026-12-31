import { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useAI } from '../contexts/AIContext'
import { useR } from '../contexts/RContext'
import { useData } from '../contexts/DataContext'
import { setLanguage, type AppLanguage } from '../i18n'
import { buildDataContextSummary } from '../services/dataContext'
import {
  MAX_PREVIEW_ROWS,
  buildModelSharingPreviewText,
  formatSensitiveColumnsInput,
  getAutoSensitiveColumns,
  getEffectivePreviewRows,
  getEffectiveSensitiveColumns,
  getModelSharingPolicy,
  parseSensitiveColumnsInput,
  resetModelSharingPolicy,
  saveModelSharingPolicy,
  type ModelSharingPolicy
} from '../services/modelSharing'
import {
  OPENCODE_GO_PROVIDER,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_FALLBACK_MODELS,
  fetchGoModels,
  fetchGoUsage,
  type GoModel,
  type GoUsage
} from '../services/opencodeGo'

interface AppSettings {
  aiProvider: string
  aiApiKey: string
  aiBaseUrl: string
  aiModel: string
  fontSize: number
  language: AppLanguage | 'system'
}

/**
 * 预设服务商 — 只提供 API 地址与模型名示例，模型由用户填写。
 *
 * v0.3.1：模型名示例全部更新为当前在售模型。此前写的是 `gpt-4o` / `deepseek-chat`
 * 这类名字，而 DeepSeek 已明确 `deepseek-chat` / `deepseek-reasoner` 于 2026-07-24
 * 弃用（现应使用 `deepseek-flash` / `deepseek-v4-pro`）；OpenAI 侧现役为 GPT-6 世代
 * （`gpt-6-astra` / `gpt-6.1-sol` / `gpt-6-luna`）。
 * **提示过时会直接误导用户填错模型名，导致"连接失败/模型不存在"**。
 *
 * ⚠️ v0.3.5 走查时曾把 OpenAI 一栏「更正」为 `gpt-5.4` 系列——**那是错误的回退**。
 * 当时仅凭二手搜索结果（多个聚合站点仍停留在 GPT-5 世代）就判定原模型名是编造的，
 * 未核对 OpenAI 官方文档。经用户指出并以官方文档核实：GPT-6 Astra / Sol / Luna
 * 均为真实在售模型，原写法本来就正确。已回滚。
 * 教训：**外部事实必须以一手官方来源为准；二手聚合站点的信息可能严重滞后。**
 * 同时也提醒——"看起来不合理"不等于"是错的"，改之前先查一手来源。
 *
 * 注意：这里只是**输入框占位提示**，不做白名单校验——用户仍可填任意模型名，
 * 因为各家模型迭代快，硬编码枚举反而会挡住新模型。
 * 数组 `models` 用于下方「常用模型」的快捷填充按钮。
 */
interface ProviderPreset {
  id: string
  name: string
  nameKey?: string
  baseUrl: string
  placeholder: string
  models: string[]
  /** OpenCode Go：模型目录动态拉取 + 用量面板 + 必须带会话头（v0.3.6） */
  isOpenCodeGo?: boolean
}

const PROVIDERS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    placeholder: 'gpt-6-astra / gpt-6.1-sol / gpt-6-luna ...',
    models: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna']
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    placeholder: 'deepseek-flash / deepseek-v4-pro ...',
    models: ['deepseek-flash', 'deepseek-v4-pro']
  },
  {
    id: 'qwen',
    name: '通义千问',
    nameKey: 'settings.ai.provider.qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    placeholder: 'qwen3.8-max / qwen3.8-flash / qwen3.5-plus ...',
    models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.5-plus']
  },
  {
    id: 'moonshot',
    name: 'Moonshot (Kimi)',
    baseUrl: 'https://api.moonshot.cn/v1',
    placeholder: 'kimi-k3.1-pro / kimi-k3.1-pro-highspeed ...',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k2.7-code']
  },
  {
    // v0.3.6：OpenCode Go 订阅（Go / Go Plus / Go Teams）
    // 它是 OpenAI 兼容接口，但**要求 x-opencode-session 头**（缺了 400 MissingSessionID），
    // 所以必须走 aiService.buildAiHeaders 这个统一出口，不是普通「自定义」服务商。
    id: OPENCODE_GO_PROVIDER,
    name: 'OpenCode Go',
    nameKey: 'settings.ai.provider.opencode-go',
    baseUrl: OPENCODE_GO_BASE_URL,
    placeholder: 'deepseek-v4.1-flash / kimi-k3 / gpt-6-luna ...',
    models: OPENCODE_GO_FALLBACK_MODELS,
    isOpenCodeGo: true
  },
  {
    id: 'custom',
    name: '自定义',
    nameKey: 'settings.ai.provider.custom',
    baseUrl: '',
    placeholder: '',
    models: []
  }
]

const DEFAULT_SETTINGS: AppSettings = {
  aiProvider: 'openai',
  aiApiKey: '',
  aiBaseUrl: PROVIDERS[0].baseUrl,
  aiModel: '',
  fontSize: 14,
  language: 'system'
}

type VerifyStatus = 'idle' | 'testing' | 'success' | 'fail'

/** OpenCode Go 用量重置时间：ISO → 本地时间（解析失败则原样显示） */
function formatGoReset(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString()
}

export default function SettingsPage() {
  const { t, i18n } = useTranslation()
  const { refreshConfig, service: ai } = useAI()
  const { status: rStatus, detecting: rDetecting, error: rError, detect: rDetect } = useR()
  const { dataset, profile } = useData()
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [saved, setSaved] = useState(false)
  /** 输入框里的 Key 是否来自本机安全存储（而非用户刚刚输入） */
  const [keyLoaded, setKeyLoaded] = useState(false)

  /**
   * v0.3.8 / T100：「AI 可见数据」（模型外发策略）独立于 `settings` state，
   * 存到自己的 localStorage 键（`rworkbench_model_sharing`），不碰 API Key。
   * `sensitiveInput` 是 textarea 原始文本；保存/预览时解析为精确列名数组。
   */
  const [sharingPolicy, setSharingPolicy] = useState<ModelSharingPolicy>(() =>
    getModelSharingPolicy()
  )
  const [sensitiveInput, setSensitiveInput] = useState<string>(() =>
    formatSensitiveColumnsInput(sharingPolicy.sensitiveColumns)
  )
  const [sharingSaved, setSharingSaved] = useState(false)
  const [sharingPreviewOpen, setSharingPreviewOpen] = useState(false)

  const isEn = (i18n.language || '').startsWith('en')
  /** 带中英文兜底的取词：Lead 补齐 locale 前也能按界面语言显示（补 key 后以 locale 为准） */
  const tx = (key: string, zh: string, en: string, opts?: Record<string, unknown>): string =>
    t(key, { ...(opts ?? {}), defaultValue: isEn ? en : zh })

  /** 当前草稿（含未保存的 textarea 自定义敏感列），用于预览与保存 */
  const draftSharingPolicy = useMemo<ModelSharingPolicy>(
    () => ({ ...sharingPolicy, sensitiveColumns: parseSensitiveColumnsInput(sensitiveInput) }),
    [sharingPolicy, sensitiveInput]
  )
  const autoSensitiveColumns = useMemo(
    () => getAutoSensitiveColumns(dataset?.headers ?? []),
    [dataset]
  )
  const effectiveSensitiveColumns = useMemo(
    () => getEffectiveSensitiveColumns(dataset?.headers ?? [], draftSharingPolicy),
    [dataset, draftSharingPolicy]
  )
  /** 「查看本次将发送给 AI 的内容」：用当前 dataset/profile 构造真实的数据上下文示例（不真正发请求） */
  const sharingPreviewText = useMemo(() => {
    if (!sharingPreviewOpen || !dataset) return ''
    const dataSummary = buildDataContextSummary(dataset, profile, {
      policy: draftSharingPolicy
    })
    return buildModelSharingPreviewText(draftSharingPolicy, {
      dataSummary,
      lang: isEn ? 'en' : 'zh'
    })
  }, [sharingPreviewOpen, dataset, profile, draftSharingPolicy, isEn])

  const persistSharingPolicy = (): ModelSharingPolicy => {
    const persisted = saveModelSharingPolicy(draftSharingPolicy)
    setSharingPolicy(persisted)
    setSensitiveInput(formatSensitiveColumnsInput(persisted.sensitiveColumns))
    setSharingSaved(true)
    setTimeout(() => setSharingSaved(false), 2000)
    return persisted
  }

  const handleResetSharing = (): void => {
    // 「恢复默认」立即落盘：默认仅汇总、0 行预览、不发送 rawOutput、无自定义敏感列
    const defaults = resetModelSharingPolicy()
    setSharingPolicy(defaults)
    setSensitiveInput('')
    setSharingSaved(true)
    setTimeout(() => setSharingSaved(false), 2000)
  }

  const setSharingMode = (mode: ModelSharingPolicy['mode']): void => {
    setSharingSaved(false)
    setSharingPolicy((prev) => ({
      ...prev,
      mode,
      // 打开预览时若行数为 0，默认给 3 行；关闭预览时归零，避免下次误开
      previewRows: mode === 'preview' ? (prev.previewRows > 0 ? prev.previewRows : 3) : 0
    }))
  }

  const setSharingPreviewRows = (rows: number): void => {
    setSharingSaved(false)
    setSharingPolicy((prev) => ({
      ...prev,
      previewRows: Math.max(1, Math.min(MAX_PREVIEW_ROWS, Math.trunc(rows) || 1))
    }))
  }

  const setSharingRawOutput = (enabled: boolean): void => {
    setSharingSaved(false)
    setSharingPolicy((prev) => ({ ...prev, sendRawOutput: enabled }))
  }

  // 验证状态
  const [verifyStatus, setVerifyStatus] = useState<VerifyStatus>('idle')
  const [verifyMsg, setVerifyMsg] = useState('')

  // OpenCode Go：模型目录（动态拉取）与用量（v0.3.6）
  const [goModels, setGoModels] = useState<GoModel[]>([])
  const [goModelsLoading, setGoModelsLoading] = useState(false)
  const [goModelsError, setGoModelsError] = useState('')
  const [goUsage, setGoUsage] = useState<GoUsage | null>(null)
  const [goUsageLoading, setGoUsageLoading] = useState(false)
  const [goUsageError, setGoUsageError] = useState('')

  /** 拉取 OpenCode Go 模型目录（Key 可选；失败只提示，不阻断手动填写模型名） */
  const loadGoModels = useCallback(async (apiKey?: string) => {
    setGoModelsLoading(true)
    setGoModelsError('')
    try {
      const models = await fetchGoModels(apiKey || undefined)
      setGoModels(models)
    } catch (e) {
      setGoModels([])
      setGoModelsError((e as { message?: string })?.message || 'error')
    } finally {
      setGoModelsLoading(false)
    }
  }, [])

  /** 查询 OpenCode Go 用量（5 小时滚动 / 每周 / 每月） */
  const handleGoUsage = async () => {
    if (!settings.aiApiKey) {
      setGoUsageError(t('settings.ai.test.fillFirst'))
      return
    }
    setGoUsageLoading(true)
    setGoUsageError('')
    try {
      setGoUsage(await fetchGoUsage(settings.aiApiKey))
    } catch (e) {
      setGoUsage(null)
      setGoUsageError((e as { message?: string })?.message || 'error')
    } finally {
      setGoUsageLoading(false)
    }
  }

  // 语言选项
  const languageOptions: { value: AppLanguage | 'system'; labelKey: string }[] = [
    { value: 'system', labelKey: 'settings.language.system' },
    { value: 'zh-CN', labelKey: 'settings.language.zhCN' },
    { value: 'en-US', labelKey: 'settings.language.enUS' }
  ]

  useEffect(() => {
    let cancelled = false
    const loadStoredSettings = async () => {
      let stored: AppSettings = DEFAULT_SETTINGS
      const raw = localStorage.getItem('rworkbench_settings')
      if (raw) {
        try {
          stored = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) }
        } catch {
          // ignore
        }
      }
      if (cancelled) return
      setSettings(stored)

      // 恢复的配置是 OpenCode Go → 自动拉取模型目录（目录公开，不需等 Key）
      if (stored.aiProvider === OPENCODE_GO_PROVIDER) {
        void loadGoModels()
      }

      // handleSave 不会把 API Key 写进 localStorage（只进 safeStorage），
      // 因此这里必须主动读回来：否则每次重启后「验证连接」都必定失败，
      // 提示"请先填写完整的 API Key"，即使 key 已安全保存。
      if (!stored.aiApiKey && window.api?.config) {
        try {
          const key = await window.api.config.loadApiKey(stored.aiProvider)
          if (!cancelled && key) {
            setSettings((prev) => ({ ...prev, aiApiKey: key }))
            setKeyLoaded(true)
          }
        } catch {
          // safeStorage 不可用（如缺少密钥环）时静默回退到手动输入
        }
      }
    }
    void loadStoredSettings()
    return () => {
      cancelled = true
    }
  }, [loadGoModels])

  const handleSave = async () => {
    // S1: 不将 aiApiKey 写入 localStorage，避免明文残留
    const { aiApiKey, ...safeSettings } = settings
    localStorage.setItem('rworkbench_settings', JSON.stringify(safeSettings))

    // v0.3.8 / T100：底部「保存设置」也一并保存「AI 可见数据」策略
    // （独立保存按钮走同一个 persistSharingPolicy；两者都写 rworkbench_model_sharing）
    persistSharingPolicy()

    // API Key 仅通过 safeStorage 加密存储
    if (window.api?.config && aiApiKey) {
      await window.api.config.saveApiKey(settings.aiProvider, aiApiKey)
    }
    // 应用语言选择
    setLanguage(settings.language)
    // 通知 AIContext 刷新配置，让对话页面立即可用
    await refreshConfig()
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const handleProviderChange = async (providerId: string) => {
    const provider = PROVIDERS.find((p) => p.id === providerId)
    const isCustom = providerId === 'custom'
    setSettings((prev) => ({
      ...prev,
      aiProvider: providerId,
      // 自定义服务商必须清空地址：保留上一服务商的 URL（旧的
      // `provider?.baseUrl || prev.aiBaseUrl`）会让用户以为指向本地服务，
      // 实际仍把 API Key 发往 DeepSeek。
      aiBaseUrl: isCustom ? '' : provider?.baseUrl ?? '',
      aiModel: '' // 切换服务商清空模型名，让用户重新填写
    }))
    setVerifyStatus('idle')
    setVerifyMsg('')
    setKeyLoaded(false)

    // OpenCode Go：重置用量显示，并拉取模型目录（目录公开，不需要 Key）
    setGoUsage(null)
    setGoUsageError('')
    if (providerId === OPENCODE_GO_PROVIDER) {
      void loadGoModels()
    } else {
      setGoModels([])
      setGoModelsError('')
    }

    // 换服务商后重新载入该服务商自己的 Key（不同服务商的 Key 不通用）
    if (window.api?.config) {
      try {
        const key = await window.api.config.loadApiKey(providerId)
        setSettings((prev) => ({ ...prev, aiApiKey: key || '' }))
        setKeyLoaded(Boolean(key))
      } catch {
        setSettings((prev) => ({ ...prev, aiApiKey: '' }))
      }
    } else {
      setSettings((prev) => ({ ...prev, aiApiKey: '' }))
    }
  }

  /** 验证 AI 连接是否可用（v0.3.6：走 aiService，统一带 OpenCode Go 的会话头） */
  const handleVerify = async () => {
    if (!settings.aiApiKey || !settings.aiBaseUrl || !settings.aiModel) {
      setVerifyStatus('fail')
      setVerifyMsg(t('settings.ai.test.fillFirst'))
      return
    }

    setVerifyStatus('testing')
    setVerifyMsg(t('settings.ai.testing'))

    const res = await ai.verifyConnection({
      provider: settings.aiProvider,
      apiKey: settings.aiApiKey,
      baseUrl: settings.aiBaseUrl,
      model: settings.aiModel
    })

    if (res.status === 'ok') {
      setVerifyStatus('success')
      setVerifyMsg(t('settings.ai.test.modelOk', { model: settings.aiModel }))
      return
    }
    if (res.status === 'rateLimited') {
      // 429 说明 Key / 模型是通的，只是额度用完了 —— 判为"连接成功但被限额"
      setVerifyStatus('success')
      setVerifyMsg(
        `⚠️ ${t(
          settings.aiProvider === OPENCODE_GO_PROVIDER
            ? 'settings.ai.test.goRateLimit'
            : 'settings.ai.test.rateLimit'
        )}`
      )
      return
    }

    setVerifyStatus('fail')
    switch (res.kind) {
      case 'auth':
        setVerifyMsg(`❌ ${t('settings.ai.test.keyInvalid')}`)
        break
      case 'entitlement':
        setVerifyMsg(`❌ ${t('settings.ai.test.goEntitlement')}`)
        break
      case 'modelNotFound':
        setVerifyMsg(`❌ ${t('settings.ai.test.modelNotFound')}`)
        break
      case 'responseAbnormal':
        setVerifyMsg(`⚠️ ${t('settings.ai.test.responseAbnormal')}`)
        break
      case 'network':
        setVerifyMsg(
          `❌ ${t('settings.ai.test.networkError')}${res.detail || t('settings.ai.test.checkNetwork')}`
        )
        break
      default:
        setVerifyMsg(
          `❌ ${res.detail || `${t('settings.ai.test.genericFail')} (${res.httpStatus ?? '?'})`}`
        )
    }
  }

  const currentProvider = PROVIDERS.find((p) => p.id === settings.aiProvider)
  const providerName = (p: (typeof PROVIDERS)[number]) => (p.name as string) || t(p.nameKey || '')

  return (
    <div className="settings-page">
      <div className="page-header">
        <h1>⚙️ {t('settings.title')}</h1>
        <p>{t('settings.subtitle')}</p>
      </div>

      <div className="page-body">
        {/* ── 语言 ── */}
        <div className="settings-section">
          <div className="settings-section-title">🌐 {t('settings.section.language')}</div>
          <div className="settings-desc" style={{ marginBottom: 12 }}>
            {t('settings.language.desc')}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {languageOptions.map((opt) => (
              <button
                key={opt.value}
                className={`btn btn-sm ${settings.language === opt.value ? 'active' : 'btn-secondary'}`}
                onClick={() => setSettings((prev) => ({ ...prev, language: opt.value }))}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>
        </div>

        {/* ── AI 配置 ── */}
        <div className="settings-section">
          <div className="settings-section-title">🤖 {t('settings.section.ai')}</div>

          {/* 服务商选择 */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                className={`btn btn-sm ${settings.aiProvider === p.id ? 'active' : 'btn-secondary'}`}
                onClick={() => handleProviderChange(p.id)}
              >
                {providerName(p)}
              </button>
            ))}
          </div>

          {/* API Key */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label">{t('settings.ai.apiKey')}</label>
            <div className="settings-desc" style={{ marginBottom: 6 }}>
              {t('settings.ai.apiKey.localOnly')}
            </div>
            <input
              type="password"
              style={{ width: '100%' }}
              placeholder="sk-..."
              value={settings.aiApiKey}
              onChange={(e) => {
                setSettings((prev) => ({ ...prev, aiApiKey: e.target.value }))
                setKeyLoaded(false)
                setVerifyStatus('idle')
              }}
            />
            {keyLoaded && (
              <div style={{ fontSize: 12, color: 'var(--success)', marginTop: 4 }}>
                {t('settings.ai.apiKey.loaded')}
              </div>
            )}
          </div>

          {/* API Base URL */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label">{t('settings.ai.baseUrl')}</label>
            <div className="settings-desc" style={{ marginBottom: 6 }}>
              {settings.aiProvider === 'custom'
                ? t('settings.ai.model.customUrl')
                : `${providerName(currentProvider!)} ${t('settings.ai.model.providerDefault')}`}
            </div>
            <input
              style={{ width: '100%' }}
              placeholder="https://api.openai.com/v1"
              value={settings.aiBaseUrl}
              onChange={(e) => {
                setSettings((prev) => ({ ...prev, aiBaseUrl: e.target.value }))
                setVerifyStatus('idle')
              }}
            />
          </div>

          {/* 模型名称 — 统一文本输入 */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label">{t('settings.ai.model')}</label>
            <div className="settings-desc" style={{ marginBottom: 6 }}>
              {t('settings.ai.model.desc')}
            </div>

            {/* OpenCode Go：模型目录来自 /v1/models（动态，不写死；下拉 + 下方仍可手填） */}
            {settings.aiProvider === OPENCODE_GO_PROVIDER && (
              <div style={{ marginBottom: 10 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 6,
                    fontSize: 12,
                    color: 'var(--text-tertiary)'
                  }}
                >
                  <span>{t('settings.ai.go.modelLabel')}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void loadGoModels(settings.aiApiKey)}
                    disabled={goModelsLoading}
                    style={{ fontSize: 12, padding: '2px 8px' }}
                  >
                    {goModelsLoading
                      ? t('settings.ai.go.loadingModels')
                      : `🔄 ${t('settings.ai.go.refreshModels')}`}
                  </button>
                </div>
                <select
                  aria-label={t('settings.ai.go.modelLabel')}
                  style={{ width: '100%' }}
                  value={goModels.some((m) => m.id === settings.aiModel) ? settings.aiModel : ''}
                  onChange={(e) => {
                    setSettings((prev) => ({ ...prev, aiModel: e.target.value }))
                    setVerifyStatus('idle')
                  }}
                  disabled={goModelsLoading || goModels.length === 0}
                >
                  <option value="">{t('settings.ai.go.selectModel')}</option>
                  {goModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} — {m.id}
                      {typeof m.monthlyAllowanceGo === 'number'
                        ? ` · ${t('settings.ai.go.monthlyAllowance', { amount: m.monthlyAllowanceGo })}`
                        : ''}
                    </option>
                  ))}
                </select>
                {goModelsError && (
                  <div style={{ fontSize: 12, color: 'var(--warning)', marginTop: 6 }}>
                    {t('settings.ai.go.modelsFailed', { error: goModelsError })}
                  </div>
                )}
              </div>
            )}

            <input
              style={{ width: '100%' }}
              placeholder={currentProvider?.placeholder || t('settings.ai.model.placeholder')}
              value={settings.aiModel}
              onChange={(e) => {
                setSettings((prev) => ({ ...prev, aiModel: e.target.value.trim() }))
                setVerifyStatus('idle')
              }}
            />
            {/* 快捷填写提示：点一下直接填入模型名，避免手打出错 */}
            {settings.aiProvider !== 'custom' && (currentProvider?.models.length ?? 0) > 0 && (
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 6 }}>
                <div style={{ marginBottom: 4 }}>{t('settings.ai.model.commonModels')}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(currentProvider?.models ?? []).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setSettings((prev) => ({ ...prev, aiModel: m }))
                        setVerifyStatus('idle')
                      }}
                      style={{ fontSize: 12, padding: '2px 8px' }}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 验证按钮 + 状态 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              className="btn btn-secondary"
              onClick={handleVerify}
              disabled={verifyStatus === 'testing'}
            >
              {verifyStatus === 'testing' ? `⏳ ${t('settings.ai.testing')}` : `🔍 ${t('settings.ai.test')}`}
            </button>
            {verifyMsg && (
              <span
                style={{
                  fontSize: 13,
                  color:
                    verifyStatus === 'success'
                      ? 'var(--success)'
                      : verifyStatus === 'fail'
                      ? 'var(--error)'
                      : 'var(--text-secondary)'
                }}
              >
                {verifyMsg}
              </span>
            )}
          </div>
          {/* OpenCode Go 用量（5 小时滚动 / 每周 / 每月；官方 /v1/usage） */}
          {settings.aiProvider === OPENCODE_GO_PROVIDER && (
            <div
              style={{
                marginTop: 18,
                paddingTop: 14,
                borderTop: '1px dashed var(--border, #e5e7eb)'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleGoUsage()}
                  disabled={goUsageLoading || !settings.aiApiKey}
                >
                  {goUsageLoading
                    ? `⏳ ${t('settings.ai.go.usageLoading')}`
                    : `📊 ${t('settings.ai.go.usage')}`}
                </button>
                <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                  {t('settings.ai.go.docsHint')}
                </span>
              </div>
              {goUsageError && (
                <div style={{ fontSize: 12, color: 'var(--error)', marginTop: 6 }}>
                  {t('settings.ai.go.usageFailed', { error: goUsageError })}
                </div>
              )}
              {goUsage && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    {t('settings.ai.go.usageTitle')}
                  </div>
                  {(['rolling', 'weekly', 'monthly'] as const).map((k) => {
                    const meter = goUsage[k]
                    const limited = meter.status !== 'ok'
                    return (
                      <div
                        key={k}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 12,
                          marginBottom: 5
                        }}
                      >
                        <span style={{ width: 96, color: 'var(--text-secondary)', flexShrink: 0 }}>
                          {t(`settings.ai.go.usage.${k}`)}
                        </span>
                        <span
                          style={{
                            flex: 1,
                            height: 6,
                            background: 'var(--bg-tertiary)',
                            borderRadius: 3,
                            overflow: 'hidden',
                            minWidth: 80
                          }}
                        >
                          <span
                            style={{
                              display: 'block',
                              width: `${meter.percent}%`,
                              height: '100%',
                              background: limited ? 'var(--error)' : 'var(--primary)'
                            }}
                          />
                        </span>
                        <span
                          style={{
                            width: 110,
                            textAlign: 'right',
                            color: limited ? 'var(--error)' : 'var(--text-secondary)',
                            flexShrink: 0
                          }}
                        >
                          {meter.percent}%{limited ? ` · ${t('settings.ai.go.usage.rateLimited')}` : ''}
                        </span>
                        {meter.resetsAt && (
                          <span
                            style={{
                              minWidth: 150,
                              color: 'var(--text-tertiary)',
                              flexShrink: 0
                            }}
                          >
                            {t('settings.ai.go.usage.resets', { time: formatGoReset(meter.resetsAt) })}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--text-tertiary)',
                  marginTop: 8,
                  lineHeight: 1.6
                }}
              >
                {t('settings.ai.go.privacy')}
              </div>
            </div>
          )}
        </div>

        {/* ── AI 可见数据（v0.3.8 / T100 模型外发控制） ── */}
        <div className="settings-section">
          <div className="settings-section-title">
            🔐 {tx('settings.section.sharing', 'AI 可见数据', 'Data visible to AI')}
          </div>
          <div className="settings-desc" style={{ marginBottom: 14, lineHeight: 1.7 }}>
            {tx(
              'settings.sharing.desc',
              '统计分析在本机 R 中执行；使用 AI 对话或结果解读时，以下所选内容会发送给你配置的 AI 服务商。默认仅发送数据画像与聚合统计，不发送原始数据行，也不发送原始 R 输出。',
              'Statistical analysis runs in local R. When you use AI chat or result interpretation, the content selected below is sent to your AI provider. By default only data profiles and aggregate statistics are sent — no raw data rows and no raw R output.'
            )}
            <br />
            {tx(
              'settings.sharing.notAnonymized',
              '这是最小化发送，不是匿名化保证；若数据可从其余列反推身份，请勿交给 AI 服务商。',
              'This is data minimisation, not an anonymisation guarantee. If identities can be inferred from the remaining columns, do not share the data with an AI provider.'
            )}
          </div>

          {/* 外发模式 */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label">
              {tx('settings.sharing.mode.label', '外发模式', 'Sharing mode')}
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
              <button
                type="button"
                className={`btn btn-sm ${
                  draftSharingPolicy.mode === 'summary_only' ? 'active' : 'btn-secondary'
                }`}
                onClick={() => setSharingMode('summary_only')}
              >
                {tx(
                  'settings.sharing.mode.summaryOnly',
                  '仅汇总（不发送原始行）',
                  'Summary only (no raw rows)'
                )}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${
                  draftSharingPolicy.mode === 'preview' ? 'active' : 'btn-secondary'
                }`}
                onClick={() => setSharingMode('preview')}
              >
                {tx('settings.sharing.mode.preview', '允许数据预览', 'Allow data preview')}
              </button>
            </div>
            <div className="settings-desc" style={{ marginTop: 6, lineHeight: 1.7 }}>
              {tx(
                'settings.sharing.mode.hint',
                '默认「仅汇总」：只发送列画像、聚合统计与已执行步骤摘要。选择「允许数据预览」后，才会发送下方指定行数的原始数据（敏感列仍隐藏）。',
                'Default “Summary only”: only column profiles, aggregates and executed-step summaries are sent. “Allow data preview” sends the number of raw rows selected below (sensitive columns are still hidden).'
              )}
            </div>
          </div>

          {/* 预览行数 */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label">
              {tx('settings.sharing.previewRows.label', '预览行数', 'Preview rows')}
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
              {Array.from({ length: MAX_PREVIEW_ROWS }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`btn btn-sm ${
                    draftSharingPolicy.mode === 'preview' && draftSharingPolicy.previewRows === n
                      ? 'active'
                      : 'btn-secondary'
                  }`}
                  disabled={draftSharingPolicy.mode !== 'preview'}
                  onClick={() => setSharingPreviewRows(n)}
                >
                  {n} {tx('settings.sharing.previewRows.unit', '行', 'row(s)')}
                </button>
              ))}
              <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
                {draftSharingPolicy.mode === 'preview'
                  ? tx(
                      'settings.sharing.previewRows.effective',
                      `当前生效：最多发送 ${getEffectivePreviewRows(draftSharingPolicy)} 行原始数据`,
                      `Effective: up to ${getEffectivePreviewRows(draftSharingPolicy)} raw row(s)`,
                      { rows: getEffectivePreviewRows(draftSharingPolicy) }
                    )
                  : tx(
                      'settings.sharing.previewRows.off',
                      '当前未开启预览：发送 0 行原始数据',
                      'Preview is off: 0 raw rows sent'
                    )}
              </span>
            </div>
          </div>

          {/* 自定义敏感列 */}
          <div style={{ marginBottom: 16 }}>
            <label className="settings-label" htmlFor="sharing-sensitive-columns">
              {tx('settings.sharing.sensitive.label', '自定义敏感列', 'Custom sensitive columns')}
            </label>
            <div className="settings-desc" style={{ marginBottom: 6, lineHeight: 1.7 }}>
              {tx(
                'settings.sharing.sensitive.hint',
                '每行一个精确列名（区分大小写）。这些列的列名与取值不会出现在发给 AI 的数据上下文和解读表格中。',
                'One exact column name per line (case-sensitive). Their names and values are excluded from the data context and interpretation tables sent to AI.'
              )}
            </div>
            <textarea
              id="sharing-sensitive-columns"
              value={sensitiveInput}
              onChange={(e) => {
                setSensitiveInput(e.target.value)
                setSharingSaved(false)
              }}
              placeholder={tx(
                'settings.sharing.sensitive.placeholder',
                '例如：\n姓名\n学号\n家庭住址',
                'e.g.\nname\nstudent_id\nhome_address'
              )}
              rows={4}
              style={{
                width: '100%',
                resize: 'vertical',
                fontFamily: 'inherit',
                fontSize: 13,
                lineHeight: 1.6,
                padding: '8px 10px',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-md)'
              }}
            />
          </div>

          {/* 自动识别 / 当前有效敏感列 */}
          <div
            style={{
              marginBottom: 16,
              padding: '10px 12px',
              background: 'var(--bg-tertiary)',
              borderRadius: 'var(--radius-md)',
              fontSize: 12,
              lineHeight: 1.8
            }}
          >
            <div>
              <span style={{ fontWeight: 600 }}>
                {tx(
                  'settings.sharing.sensitive.autoLabel',
                  '自动识别的标识列',
                  'Auto-detected identifier columns'
                )}
                {isEn ? ': ' : '：'}
              </span>
              {!dataset
                ? tx(
                    'settings.sharing.sensitive.autoNoData',
                    '导入数据后自动识别（ID / 学号 / 姓名 / 电话 / 身份证 / 邮箱 / 地址 等）',
                    'Detected after importing data (ID, student number, name, phone, ID card, email, address, etc.)'
                  )
                : autoSensitiveColumns.length > 0
                ? autoSensitiveColumns.join(isEn ? ', ' : '、')
                : tx(
                    'settings.sharing.sensitive.autoNone',
                    '当前数据中未识别到标识列',
                    'No identifier columns detected in the current dataset'
                  )}
            </div>
            <div>
              <span style={{ fontWeight: 600 }}>
                {tx(
                  'settings.sharing.sensitive.effectiveLabel',
                  '当前有效敏感列（不会发送给 AI）',
                  'Effective sensitive columns (never sent to AI)'
                )}
                {isEn ? ': ' : '：'}
              </span>
              {!dataset
                ? tx(
                    'settings.sharing.sensitive.effectiveNoData',
                    '未导入数据：保存后仅对解读表格中的同名列与自定义列生效',
                    'No dataset loaded: the saved list applies to matching names in interpretation tables'
                  )
                : effectiveSensitiveColumns.length > 0
                ? effectiveSensitiveColumns.join(isEn ? ', ' : '、')
                : tx('settings.sharing.sensitive.effectiveNone', '无', 'None')}
            </div>
          </div>

          {/* 原始 R 输出 */}
          <div style={{ marginBottom: 16 }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <input
                type="checkbox"
                checked={draftSharingPolicy.sendRawOutput}
                onChange={(e) => setSharingRawOutput(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>
                {tx(
                  'settings.sharing.rawOutput.label',
                  '发送原始 R 输出（结果解读）',
                  'Send raw R output (for result interpretation)'
                )}
              </span>
            </label>
            <div className="settings-desc" style={{ marginTop: 6, lineHeight: 1.7 }}>
              {tx(
                'settings.sharing.rawOutput.hint',
                '默认关闭。开启后，结果解读请求会附带截断后的原始 R 输出（可能包含变量名与运行日志）；敏感列的表格列与关键数值屏蔽仍然生效。',
                'Off by default. When enabled, result interpretation requests include the truncated raw R output (which may contain variable names and run logs). Sensitive table columns and key values are still masked.'
              )}
            </div>
          </div>

          {/* 查看本次将发送的内容 */}
          <div style={{ marginBottom: 8 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setSharingPreviewOpen((v) => !v)}
            >
              👁️{' '}
              {sharingPreviewOpen
                ? tx('settings.sharing.preview.hide', '收起预览', 'Hide preview')
                : tx(
                    'settings.sharing.preview.button',
                    '查看本次将发送给 AI 的内容',
                    'Preview what will be sent to AI'
                  )}
            </button>
          </div>
          {sharingPreviewOpen && (
            <div style={{ marginBottom: 16 }}>
              {!dataset ? (
                <div className="settings-desc">
                  {tx(
                    'settings.sharing.preview.noData',
                    '尚未导入数据：导入后这里会显示实际将发送的数据上下文示例。',
                    'No dataset loaded yet: once you import data, an example of the data context to be sent will appear here.'
                  )}
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    {tx(
                      'settings.sharing.preview.title',
                      '本次将发送给 AI 的内容（数据上下文示例）',
                      'Content that would be sent to AI (data-context example)'
                    )}
                  </div>
                  <pre
                    style={{
                      margin: 0,
                      padding: 10,
                      background: 'var(--bg-tertiary)',
                      borderRadius: 'var(--radius-md)',
                      fontSize: 12,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: 320,
                      overflow: 'auto'
                    }}
                  >
                    {sharingPreviewText}
                  </pre>
                  <div className="settings-desc" style={{ marginTop: 6, lineHeight: 1.7 }}>
                    {tx(
                      'settings.sharing.preview.note',
                      '以上为按当前（未保存）设置生成的数据上下文；实际请求还会包含固定系统提示词与你在对话中的提问，结果解读请求还会包含结果表格与关键数值（同样受敏感列策略约束）。此处只展示文本，不会真正发送。',
                      'Generated from the current (unsaved) settings. A real request also includes the fixed system prompt and your chat messages; interpretation requests also include result tables and key values (subject to the same sensitive-column policy). Nothing is actually sent here.'
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 保存 / 恢复默认 */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={persistSharingPolicy}>
              {sharingSaved
                ? tx('settings.sharing.saved', '✅ 已保存', '✅ Saved')
                : `💾 ${tx(
                    'settings.sharing.save',
                    '保存 AI 可见数据设置',
                    'Save data-visible-to-AI settings'
                  )}`}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleResetSharing}>
              {tx('settings.sharing.reset', '恢复默认', 'Reset to defaults')}
            </button>
            <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              {tx(
                'settings.sharing.saveHint',
                '保存后立即生效；底部「保存设置」也会一并保存本策略。',
                'Saved settings take effect immediately; the bottom “Save settings” button also saves this policy.'
              )}
            </span>
          </div>
        </div>

        {/* ── R 环境 ── */}
        <div className="settings-section">
          <div className="settings-section-title">📊 {t('settings.section.r')}</div>

          <div className="settings-row">
            <div>
              <div className="settings-label">
                <span
                  className={`status-dot ${rStatus.found ? 'success' : 'error'}`}
                  style={{ marginRight: 8 }}
                />
                {t('settings.r.status')}
              </div>
              <div className="settings-desc">
                {rError
                  ? `⚠️ ${t('settings.r.detectError', { error: rError })}`
                  : rStatus.found
                  ? t('settings.r.detectedWith', { version: rStatus.version, path: rStatus.path })
                  : t('settings.r.notDetectedHint')}
              </div>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={rDetect}
              disabled={rDetecting}
            >
              {rDetecting ? t('settings.r.detecting') : t('settings.r.redetect')}
            </button>
          </div>

          {/* R 检测过程失败：与"未安装 R"区分开，否则会误导用户重装一个正常的 R */}
          {rError && (
            <div
              style={{
                background: 'var(--error-bg)',
                border: '1px solid var(--error)',
                borderRadius: 'var(--radius-md)',
                padding: 12,
                marginTop: 12,
                fontSize: 13,
                color: 'var(--error)'
              }}
            >
              {t('settings.r.detectError', { error: rError })}
            </div>
          )}

          {!rStatus.found && !rError && (
            <div
              style={{
                background: 'var(--warning-bg)',
                border: '1px solid var(--warning)',
                borderRadius: 'var(--radius-md)',
                padding: 12,
                marginTop: 12,
                fontSize: 13
              }}
            >
              {t('settings.r.noEnvWarning')}
              <br />
              {t('settings.r.noEnvDesc', { url: '' })}
              <a
                href="https://cran.r-project.org/bin/windows/base/"
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--primary)' }}
              >
                CRAN
              </a>
            </div>
          )}
        </div>

        {/* ── R 包管理 ── */}
        {rStatus.found && (
          <div className="settings-section">
            <div className="settings-section-title">📦 {t('settings.r.packages')}</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {t('settings.r.packages.desc')}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[
                { name: 'ggplot2', descKey: 'settings.r.package.ggplot2' },
                { name: 'psych', descKey: 'settings.r.package.psych' },
                { name: 'lavaan', descKey: 'settings.r.package.lavaan' },
                { name: 'mediation', descKey: 'settings.r.package.mediation' },
                { name: 'pROC', descKey: 'settings.r.package.pROC' },
                { name: 'survival', descKey: 'settings.r.package.survival' },
              ].map((pkg) => (
                <RPackageCard key={pkg.name} name={pkg.name} desc={t(pkg.descKey)} />
              ))}
            </div>
          </div>
        )}

        {/* 保存按钮 */}
        <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
          <button className="btn btn-primary" onClick={handleSave}>
            {saved ? t('settings.ai.saved') : `💾 ${t('settings.ai.save')}`}
          </button>
        </div>
      </div>
    </div>
  )
}

/** R 包状态卡片 */
function RPackageCard({ name, desc }: { name: string; desc: string }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<'unknown' | 'installed' | 'missing' | 'installing'>('unknown')
  const [checking, setChecking] = useState(false)

  const checkInstalled = async () => {
    if (!window.api) return
    setChecking(true)
    try {
      const result = await window.api.r.packages([name])
      setStatus(result.installed.includes(name) ? 'installed' : 'missing')
    } catch {
      setStatus('unknown')
    } finally {
      setChecking(false)
    }
  }

  // S4+S5: useEffect + name 依赖
  useEffect(() => {
    checkInstalled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name])

  const handleInstall = async () => {
    if (!window.api) return
    setStatus('installing')
    try {
      const result = await window.api.r.install(name)
      setStatus(result.success ? 'installed' : 'missing')
    } catch {
      setStatus('missing')
    }
  }

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 8,
      padding: '8px 12px', border: '1px solid var(--border)',
      borderRadius: 'var(--radius-md)', fontSize: 13, minWidth: 180
    }}>
      <span style={{ fontWeight: 500 }}>{name}</span>
      <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>{desc}</span>
      <span style={{ marginLeft: 'auto' }}>
        {status === 'installed' && <span style={{ color: 'var(--success)' }}>✓</span>}
        {status === 'missing' && (
          <button className="btn btn-sm btn-secondary" onClick={handleInstall} style={{ padding: '2px 8px', fontSize: 12 }}>
            {t('settings.r.install')}
          </button>
        )}
        {status === 'installing' && <span style={{ color: 'var(--text-tertiary)' }}>⏳</span>}
        {checking && <span style={{ color: 'var(--text-tertiary)' }}>...</span>}
      </span>
    </div>
  )
}
