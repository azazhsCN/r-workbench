/**
 * v0.3.7 / T51：工具卡片 UI —— 每个 AnalysisStep 可展开查看
 * 参数 / 三线表 / 图表 / 诊断 / AI 解读 / 原始输出 / R 代码。
 *
 * 同一组件同时用于：
 *   - ChatPage：每条执行过代码的 assistant 消息下方（默认展开）
 *   - WizardPage：结果页（默认展开）；`plotSlot` 把 PlotViewer 嵌进「图表」区，
 *     用户生成图表后立刻通过 appendPlot 写回 step，卡片即时显示。
 *
 * 它取代了 v0.3.6 及之前 ChatPage 内联的「表格 + 解读 + 原始输出」重复 JSX；
 * 向导页也改为只渲染这一份（诊断/解读/原始输出不再各写一遍）。
 *
 * 版式（v0.3.7 UI 走查后调整）：向导生成器会产出上百行带注释的 R 代码（fmt_p / num_sig
 * 等辅助函数），若把代码块放在表格之前，一张表都看不到、首屏全是代码。因此**结果优先**：
 * 参数 → 三线表 → 图表 → 诊断 → 解读（+ T55 数字校验）→ 错误；R 代码与原始输出默认折叠。
 */
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import ThreeLineTable from './ThreeLineTable'
import { formatStepParams, type AnalysisStep } from '../services/analysisSteps'
import { verifyInterpretationNumbers } from '../services/numberVerification'

interface AnalysisStepCardProps {
  step: AnalysisStep
  /** 默认是否展开（chat / wizard 都默认展开） */
  defaultOpen?: boolean
  /** 向导页把 PlotViewer 放到「图表」区（生成后即时出现） */
  plotSlot?: ReactNode
}

const sectionTitleStyle = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--text-secondary)',
  marginBottom: 4
} as const

export default function AnalysisStepCard({ step, defaultOpen = true, plotSlot }: AnalysisStepCardProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)

  const methodLabel =
    step.method === 'unknown' ? t('step.methodUnknown') : t(`wizard.method.${step.method}`, { defaultValue: step.method })
  const paramsText = formatStepParams(step.params)
  const sourceLabel = step.source === 'wizard' ? t('step.source.wizard') : t('step.source.chat')
  const timeText = useMemo(() => new Date(step.timestamp).toLocaleTimeString(), [step.timestamp])
  const codeLines = useMemo(() => (step.rCode ? step.rCode.split(/\r?\n/).length : 0), [step.rCode])

  // T55：AI 数字校验（只依赖事实型字段；不修改解读原文）
  const verification = useMemo(() => {
    if (!step.interpretation) return null
    return verifyInterpretationNumbers(step.interpretation, {
      tables: step.tables,
      keyValues: step.keyValues,
      diagnostics: step.diagnostics
    })
  }, [step.interpretation, step.tables, step.keyValues, step.diagnostics])

  const hasDiagnostics = step.diagnostics.length > 0 || step.warnings.length > 0
  const hasRaw = Boolean(step.result || step.errors.length > 0)

  /** 保存单张图为 PNG（图表已从 PlotViewer 提升进 step，保存入口随图走） */
  const savePlot = (base64: string, label: string) => {
    const link = document.createElement('a')
    link.href = `data:image/png;base64,${base64}`
    link.download = `${label || 'plot'}.png`
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  return (
    <details
      className="step-card"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      style={{
        marginTop: 12,
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-lg)',
        background: 'var(--bg-primary)',
        overflow: 'hidden'
      }}
    >
      <summary
        style={{
          cursor: 'pointer',
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          fontSize: 13,
          background: 'var(--bg-secondary, #f8fafc)',
          userSelect: 'none'
        }}
      >
        <span aria-hidden="true">{step.source === 'wizard' ? '🧭' : '💬'}</span>
        <strong>{methodLabel}</strong>
        <span
          style={{
            fontSize: 11,
            padding: '1px 6px',
            borderRadius: 999,
            border: '1px solid var(--border)',
            color: 'var(--text-tertiary)'
          }}
        >
          {sourceLabel} · {timeText}
        </span>
        <span
          style={{
            fontSize: 11,
            padding: '1px 6px',
            borderRadius: 999,
            color: step.success ? 'var(--success)' : 'var(--error)',
            border: `1px solid ${step.success ? 'var(--success)' : 'var(--error)'}`
          }}
        >
          {step.success ? t('step.success') : t('step.failed')}
        </span>
        <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
          {t('step.count.tables', { count: step.tables.length })} · {t('step.count.plots', { count: step.plots.length })}
        </span>
      </summary>

      <div style={{ padding: '4px 14px 14px' }}>
        {/* 参数 */}
        <div style={{ marginTop: 10 }}>
          <div style={sectionTitleStyle}>{t('step.params.title')}</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            {paramsText || t('step.params.none')}
          </div>
        </div>

        {/* 三线表（结果优先：放在 R 代码之前） */}
        {step.tables.length > 0 && (
          <div style={{ marginTop: 12 }}>
            {step.tables.map((table, i) => (
              <ThreeLineTable
                key={`${step.id}-t${i}`}
                title={table.title}
                headers={table.headers}
                rows={table.rows}
                note={table.note}
              />
            ))}
          </div>
        )}

        {/* 图表（T51：图从 PlotViewer 提升到 step）
            向导页：plotSlot（PlotViewer 的图型按钮）在上，已生成的图在下面统一以 step.plots 展示；
            chat 无 plotSlot，只有 step.plots（目前通常为空）。 */}
        {(step.plots.length > 0 || plotSlot) && (
          <div style={{ marginTop: 14 }}>
            <div style={{ ...sectionTitleStyle, marginBottom: 6 }}>{t('step.plots.title')}</div>
            {plotSlot}
            {step.plots.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: plotSlot ? 10 : 0 }}>
                {step.plots.map((p, i) => (
                  <figure
                    key={`${step.id}-p${i}-${p.type}`}
                    style={{
                      margin: 0,
                      flex: '1 1 320px',
                      maxWidth: '100%',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-md)',
                      padding: 8,
                      background: 'var(--bg-primary)'
                    }}
                  >
                    <img
                      src={`data:image/png;base64,${p.base64}`}
                      alt={p.label}
                      style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 4 }}
                    />
                    <figcaption
                      style={{
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        marginTop: 4,
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        gap: 8
                      }}
                    >
                      <span>{p.label}</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ fontSize: 11, padding: '1px 6px' }}
                        onClick={() => savePlot(p.base64, p.label)}
                      >
                        💾 {t('step.plots.save')}
                      </button>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 诊断 / 警告 */}
        {hasDiagnostics && (
          <div className="result-diagnostics" style={{ marginTop: 12 }}>
            <h4>{t('step.diagnostics.title')}</h4>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.8 }}>
              {step.diagnostics.map((d, i) => (
                <li key={`${step.id}-d${i}`} className={`diag-${d.kind}`}>
                  <strong>{d.label}：</strong>
                  <span>{d.value}</span>
                </li>
              ))}
              {step.warnings.map((w, i) => (
                <li key={`${step.id}-w${i}`} className="diag-warning">
                  <strong>⚠️ R:</strong> <span>{w}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* AI 解读 + T55 数字校验 */}
        {step.interpretation && (
          <div className="result-interpretation" style={{ marginTop: 12 }}>
            <h4>{t('step.interpretation.title')}</h4>
            <p style={{ whiteSpace: 'pre-wrap' }}>{step.interpretation}</p>
            {verification && verification.mismatches.length > 0 && (
              <div
                role="alert"
                style={{
                  marginTop: 8,
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--warning)',
                  background: 'var(--warning-bg)',
                  fontSize: 12
                }}
              >
                <div style={{ fontWeight: 600 }}>
                  {t('step.verify.mismatch', { count: verification.mismatches.length })}
                </div>
                <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{t('step.verify.hint')}</div>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
                  {verification.mismatches.map((m, i) => (
                    <li key={`${step.id}-m${i}`}>
                      <code>{m.token}</code> — {t('step.verify.context')}: {m.context}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {verification && verification.mismatches.length === 0 && verification.checked > 0 && (
              <div style={{ marginTop: 6, fontSize: 12, color: 'var(--success)' }}>
                ✓ {t('step.verify.ok', { count: verification.checked })}
              </div>
            )}
          </div>
        )}

        {/* 错误 */}
        {!step.success && step.errors.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div style={{ ...sectionTitleStyle, color: 'var(--error)' }}>{t('step.errors.title')}</div>
            <pre
              style={{
                margin: 0,
                background: '#1a0000',
                color: '#fecaca',
                borderRadius: 'var(--radius-md)',
                padding: '10px 12px',
                fontSize: 12,
                whiteSpace: 'pre-wrap'
              }}
            >
              <code>{step.errors.join('\n')}</code>
            </pre>
          </div>
        )}

        {/* R 代码（默认折叠：生成器会产出上百行带注释的代码，不应压过结果） */}
        {step.rCode && (
          <details style={{ marginTop: 12 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-tertiary)' }}>
              {t('step.code.summary', { lines: codeLines })}
            </summary>
            <pre
              style={{
                marginTop: 6,
                background: '#0f172a',
                color: '#e2e8f0',
                borderRadius: 'var(--radius-md)',
                padding: '10px 12px',
                fontSize: 12,
                overflowX: 'auto'
              }}
            >
              <code>{step.rCode}</code>
            </pre>
          </details>
        )}

        {/* 原始输出（折叠） */}
        {hasRaw && (
          <details style={{ marginTop: 8 }}>
            <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--text-tertiary)' }}>
              {t('step.rawOutput')}
            </summary>
            <pre
              style={{
                marginTop: 6,
                background: step.success ? '#0f172a' : '#1a0000',
                color: step.success ? '#e2e8f0' : '#fecaca',
                borderRadius: 'var(--radius-md)',
                padding: '10px 12px',
                fontSize: 12,
                whiteSpace: 'pre-wrap'
              }}
            >
              <code>{step.result || step.errors.join('\n')}</code>
            </pre>
          </details>
        )}
      </div>
    </details>
  )
}
