/**
 * v0.3.8 / T100：首次外发一次性告知（ModelEgressNotice）
 *
 * ── 为什么需要它 ──
 *
 * 「数据不出本机」只对**统计分析**成立：配置 AI 后，数据画像、允许的预览行、
 * 已执行步骤摘要、你的问题与结果解读上下文都会发送给所选服务商。第三方 v0.3.7
 * 审查（§3.1）指出，仅靠 README 的一句提示不足以构成知情同意——UI 里必须
 * 在**第一次真正外发之前**把「发什么、发给谁、去哪里改」讲清楚，确认后才继续。
 *
 * ── 接入方式（Lead 在 ChatPage 接线）──
 *
 * ```tsx
 * const [egressOpen, setEgressOpen] = useState(false)
 * const [pendingSend, setPendingSend] = useState(false)
 * // 首次发送前：
 * if (!hasAcknowledgedEgressNotice()) { setEgressOpen(true); return }
 * // JSX：
 * <ModelEgressNotice
 *   open={egressOpen}
 *   previewText={previewText}            // buildModelSharingPreviewText(...) 的输出
 *   onCancel={() => { setEgressOpen(false); setPendingSend(false) }}
 *   onConfirm={() => { setEgressOpen(false); if (pendingSend) doSend() }}
 * />
 * ```
 *
 * - 组件在用户勾选「我已阅读并了解」并点击确认按钮时**自动调用
 *   `acknowledgeEgressNotice()`**（写 localStorage），再回调 `onConfirm`；
 *   之后 `hasAcknowledgedEgressNotice()` 返回 true，不再重复弹出。
 * - 服务商 / 模型名：优先用 props；否则从 `rworkbench_settings` 读取
 *   aiProvider / aiModel / aiBaseUrl。**不读取、不展示 API Key**。
 * - 文案 key 见 `_notes_v038_t100.md`；locale 未补齐时使用按语言区分的
 *   `defaultValue` 兜底（与 `interpretService.requireWarnings` 同一做法，
 *   Lead 补 locale 后自动切到正式文案）。
 *
 * 确认状态相关 helper 定义在 `services/modelSharing.ts`（纯函数、可在 node 单测），
 * 这里 re-export，方便 ChatPage 只从组件文件导入。
 */
/* eslint-disable react-refresh/only-export-components -- 本文件同时 re-export 首次告知确认 helper，供 ChatPage 单点导入 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MODEL_EGRESS_NOTICE_KEY,
  MODEL_EGRESS_NOTICE_STORAGE_KEY,
  acknowledgeEgressNotice,
  getEffectivePreviewRows,
  getModelEgressTarget,
  getModelSharingPolicy,
  hasAcknowledgedEgressNotice,
  resetEgressNoticeAcknowledgement,
  type ModelSharingPolicy
} from '../services/modelSharing'

export {
  MODEL_EGRESS_NOTICE_KEY,
  MODEL_EGRESS_NOTICE_STORAGE_KEY,
  acknowledgeEgressNotice,
  hasAcknowledgedEgressNotice,
  resetEgressNoticeAcknowledgement
}

export interface ModelEgressNoticeProps {
  /** 是否显示（由 ChatPage 控制） */
  open: boolean
  /** 用户勾选并确认后回调；组件已在此前写入确认标记 */
  onConfirm: () => void
  /** 取消 / 点击遮罩 / 按 Esc（可选；不传则只能确认） */
  onCancel?: () => void
  /** 本次将发送的内容预览（建议直接传 `buildModelSharingPreviewText(...)` 的输出） */
  previewText?: string
  /** 接收服务商显示名（不传则从 rworkbench_settings 读取） */
  providerName?: string
  /** 模型名（不传则从 rworkbench_settings 读取） */
  modelName?: string
  /** 服务商地址（仅显示主机名；不传则从 rworkbench_settings 读取，不展示 API Key） */
  baseUrl?: string
  /** 覆盖当前策略（默认读取 `getModelSharingPolicy()`） */
  policy?: ModelSharingPolicy
}

/** 取 URL 主机名用于展示；解析失败/空串返回 ''（不展示可能含凭据的完整 URL） */
function safeHost(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export default function ModelEgressNotice({
  open,
  onConfirm,
  onCancel,
  previewText,
  providerName,
  modelName,
  baseUrl,
  policy
}: ModelEgressNoticeProps) {
  const { t, i18n } = useTranslation()
  const isEn = (i18n.language || '').startsWith('en')
  /** 带中英文兜底的取词（Lead 补 locale 后以 locale 为准） */
  const tx = (key: string, zh: string, en: string, opts?: Record<string, unknown>): string =>
    t(key, { ...(opts ?? {}), defaultValue: isEn ? en : zh })

  const [checked, setChecked] = useState(false)

  // 每次重新打开都要求重新勾选（避免上一次的勾选状态被复用）
  useEffect(() => {
    if (open) setChecked(false)
  }, [open])

  // Esc 取消（仅当调用方提供 onCancel）
  useEffect(() => {
    if (!open || !onCancel) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  if (!open) return null

  const activePolicy = policy ?? getModelSharingPolicy()
  const rows = getEffectivePreviewRows(activePolicy)
  const target = getModelEgressTarget(isEn ? 'en' : 'zh')
  const providerLabel = providerName || (target.configured ? target.providerName : '')
  const modelLabel = modelName ?? (target.configured ? target.model : '')
  const host = safeHost(baseUrl ?? (target.configured ? target.baseUrl : ''))

  const title = tx(
    'egressNotice.title',
    '发送前请确认：AI 可见数据',
    'Before you send: data visible to AI'
  )

  const confirm = (): void => {
    if (!checked) return
    // 组件负责落盘确认标记（幂等）；即使调用方也调用一次也无害
    acknowledgeEgressNotice()
    onConfirm()
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel?.()
      }}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15,23,42,0.45)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24
      }}
    >
      <div
        style={{
          background: 'var(--bg-primary)',
          borderRadius: 'var(--radius-lg)',
          padding: 20,
          width: 'min(720px, 100%)',
          maxHeight: '88vh',
          overflow: 'auto',
          boxShadow: '0 20px 50px rgba(0,0,0,.3)'
        }}
      >
        <h3 style={{ marginTop: 0, marginBottom: 8 }}>🔐 {title}</h3>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12, lineHeight: 1.7 }}>
          {tx(
            'egressNotice.intro',
            '统计分析在本机 R 中执行；使用 AI 对话或结果解读时，下列内容会发送给你配置的 AI 服务商。请确认你了解将要外发的内容。',
            'Statistical analysis runs in local R. When you use AI chat or result interpretation, the following content is sent to the AI provider you configured. Please make sure you understand what leaves your machine.'
          )}
        </div>

        {/* 当前策略 */}
        <div
          style={{
            background: 'var(--bg-tertiary)',
            borderRadius: 'var(--radius-md)',
            padding: '10px 12px',
            fontSize: 13,
            lineHeight: 1.7,
            marginBottom: 12
          }}
        >
          <div>
            {rows > 0
              ? tx(
                  'egressNotice.policy.preview',
                  `当前策略：允许发送前 ${rows} 行原始数据（敏感列仍会隐藏）`,
                  `Current policy: up to ${rows} raw data row(s) may be sent (sensitive columns are still hidden)`,
                  { rows }
                )
              : tx(
                  'egressNotice.policy.summaryOnly',
                  '当前策略：仅发送数据画像与聚合统计，不发送原始数据行',
                  'Current policy: only data profiles and aggregate statistics are sent; no raw data rows'
                )}
          </div>
          <div>
            {activePolicy.sendRawOutput
              ? tx(
                  'egressNotice.policy.rawOn',
                  '原始 R 输出：允许发送（截断后）',
                  'Raw R output: sent (truncated)'
                )
              : tx(
                  'egressNotice.policy.rawOff',
                  '原始 R 输出：不发送',
                  'Raw R output: not sent'
                )}
          </div>
        </div>

        {/* 接收方 */}
        <div style={{ fontSize: 13, marginBottom: 12, lineHeight: 1.7 }}>
          <span style={{ fontWeight: 600 }}>
            {tx('egressNotice.recipient', '接收方', 'Recipient')}
            {isEn ? ': ' : '：'}
          </span>
          {providerLabel || modelLabel ? (
            <>
              {providerLabel}
              {host ? `（${host}）` : ''}
              {modelLabel ? ` · ${tx('egressNotice.model', '模型', 'Model')} ${modelLabel}` : ''}
            </>
          ) : (
            <span style={{ color: 'var(--text-secondary)' }}>
              {tx(
                'egressNotice.recipientUnknown',
                '尚未配置 AI 服务商（将发送到你在设置中配置的服务商）',
                'No AI provider configured yet (content will be sent to the provider you configure in Settings)'
              )}
            </span>
          )}
        </div>

        {/* 内容清单 */}
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
          {tx('egressNotice.whatWillBeSent', '会发送的内容', 'What will be sent')}
        </div>
        <ul style={{ margin: '0 0 12px', paddingLeft: 20, fontSize: 13, lineHeight: 1.8 }}>
          <li>
            {tx(
              'egressNotice.bullet.profile',
              '数据画像与聚合统计（列名、类型、缺失、均值/SD/偏度等；敏感列除外）',
              'Data profiles and aggregate statistics (column names, types, missingness, mean/SD/skew, etc.; sensitive columns excluded)'
            )}
          </li>
          <li>
            {rows > 0
              ? tx(
                  'egressNotice.bullet.previewOn',
                  `前 ${rows} 行原始数据（仅非敏感列；当前已开启预览）`,
                  `The first ${rows} raw data row(s) (non-sensitive columns only; preview currently enabled)`,
                  { rows }
                )
              : tx(
                  'egressNotice.bullet.previewOff',
                  '原始数据行：不发送（当前已关闭预览）',
                  'Raw data rows: not sent (preview currently disabled)'
                )}
          </li>
          <li>
            {tx(
              'egressNotice.bullet.steps',
              '已执行分析步骤的摘要（方法、参数、关键数值、诊断）',
              'Summaries of executed analysis steps (method, parameters, key values, diagnostics)'
            )}
          </li>
          <li>
            {tx(
              'egressNotice.bullet.chat',
              '你在对话中输入的问题与历史消息',
              'Your questions and message history in the conversation'
            )}
          </li>
          <li>
            {tx(
              'egressNotice.bullet.interpret',
              '结果解读时的结果表格、关键数值与诊断（敏感列已屏蔽）',
              'Result tables, key values and diagnostics for interpretation (sensitive columns masked)'
            )}
          </li>
          <li>
            {activePolicy.sendRawOutput
              ? tx(
                  'egressNotice.bullet.rawOn',
                  '截断后的原始 R 输出（当前已开启；可能包含变量名与运行日志）',
                  'Truncated raw R output (currently enabled; may contain variable names and run logs)'
                )
              : tx(
                  'egressNotice.bullet.rawOff',
                  '原始 R 输出：不发送（当前已关闭）',
                  'Raw R output: not sent (currently disabled)'
                )}
          </li>
        </ul>

        {/* 本次预览 */}
        {previewText && previewText.trim() && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
              {tx('egressNotice.previewTitle', '本次将发送的内容', 'Content to be sent this time')}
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
                maxHeight: 220,
                overflow: 'auto'
              }}
            >
              {previewText}
            </pre>
          </div>
        )}

        <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.7, marginBottom: 8 }}>
          {tx(
            'egressNotice.adjustHint',
            '你可以随时在「设置 → AI 可见数据」中调整：外发模式、预览行数、自定义敏感列与原始 R 输出开关。',
            'You can adjust this at any time in Settings → Data visible to AI: sharing mode, preview rows, custom sensitive columns and raw R output.'
          )}
        </div>
        <div
          style={{
            background: 'var(--warning-bg)',
            border: '1px solid var(--warning)',
            borderRadius: 'var(--radius-md)',
            padding: '8px 10px',
            fontSize: 12,
            lineHeight: 1.7,
            marginBottom: 12
          }}
        >
          {tx(
            'egressNotice.notAnonymized',
            '这是最小化发送，不是匿名化保证：若数据可从其余列反推身份，或你显式开启预览/原始输出，应用不做匿名化承诺；服务商的数据留存与训练政策适用其自身条款。请勿发送你不愿交给服务商的数据。',
            'This is data minimisation, not an anonymisation guarantee: if identities can be inferred from remaining columns, or if you explicitly enable preview or raw output, the app cannot promise anonymisation; your provider’s own retention and training policies apply. Do not send data you are not willing to share with the provider.'
          )}
        </div>

        <label
          htmlFor="egress-notice-ack"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 13,
            lineHeight: 1.6,
            marginBottom: 12,
            cursor: 'pointer'
          }}
        >
          <input
            id="egress-notice-ack"
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            style={{ marginTop: 3 }}
          />
          <span>
            {tx(
              'egressNotice.checkbox',
              '我已阅读并了解上述说明，确认继续将内容发送给 AI 服务商',
              'I have read and understood the above, and confirm sending the content to the AI provider'
            )}
          </span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {onCancel && (
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              {tx('egressNotice.cancel', '取消', 'Cancel')}
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={!checked} onClick={confirm}>
            {tx('egressNotice.confirm', '我已了解，继续发送', 'I understand, continue')}
          </button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 8, textAlign: 'right' }}>
          {tx(
            'egressNotice.ackHint',
            '确认后不再重复提示；可随时在设置中查看将发送的内容。',
            'You will not be prompted again after confirming; you can always preview the payload in Settings.'
          )}
        </div>
      </div>
    </div>
  )
}
