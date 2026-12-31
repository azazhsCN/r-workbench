/**
 * v0.3.7 / T53：报告实体 —— 多分析 → 一份 Word（含三线表与图片）。
 *
 * 入口按钮 + 对话框：
 *   - 列出本次数据集加载以来所有 AnalysisStep（wizard + chat），可勾选要纳入报告的步骤；
 *   - 每节 = 一个步骤：标题（方法名）/ AI 解读 / 三线表 / 图片（来自 step.plots，含图注）；
 *   - 主进程 `officecli:generateReport` 负责生成 Word（多节 + 图片）；
 *   - officecli 不可用时降级导出 HTML（同样多节含图），不静默失败。
 *
 * 单次分析的原有「导出报告」保留不动（走 generateDocx）；本组件是 T53 新增的「报告实体」。
 */
import { useMemo, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useAnalysisSteps } from '../contexts/AnalysisStepsContext'
import { useData } from '../contexts/DataContext'
import { formatStepParams } from '../services/analysisSteps'
import { buildReportSections, type ReportTranslator } from '../services/reportSections'
import { isStepStale } from '../services/datasetFingerprint'
import { evaluateStepOutput, getStepStatusKey, describeMissingOutputs } from '../services/methodOutputContracts'
import { escapeHtml } from './threeLineTableUtils'
import type { DocxReportRequest, DocxReportSectionInput } from '@shared/docxReport'

interface ReportExportButtonProps {
  className?: string
  style?: CSSProperties
}

/** 浏览器下载一份 HTML 报告（officecli 缺失时的降级路径） */
function downloadReportHtml(title: string, sections: DocxReportSectionInput[]): void {
  const esc = escapeHtml
  let body = ''
  sections.forEach((sec, si) => {
    body += `<h2>${esc(sec.heading)}</h2>`
    for (const line of (sec.interpretation || '').split(/\r?\n/)) {
      if (line.trim()) body += `<p class="interp">${esc(line)}</p>`
    }
    for (const t of sec.tables ?? []) {
      if (t.title) body += `<p class="title">${esc(t.title)}</p>`
      body += '<table><thead><tr>'
      for (const h of t.headers) body += `<th>${esc(h)}</th>`
      body += '</tr></thead><tbody>'
      for (const row of t.rows) {
        body += '<tr>'
        for (const cell of row) body += `<td>${esc(String(cell))}</td>`
        body += '</tr>'
      }
      body += '</tbody></table>'
      if (t.note) body += `<p class="note">${esc(t.note)}</p>`
    }
    for (const img of sec.images ?? []) {
      // dataUrl 由本应用生成的 PNG data URL；仍做转义以防注入
      body += `<figure><img src="${esc(img.dataUrl)}" alt="" /><figcaption>${esc(img.caption || '')}</figcaption></figure>`
    }
    if (si < sections.length - 1) body += '<hr/>'
  })
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font-family:SimSun,"宋体",serif;font-size:12pt;line-height:1.8;max-width:900px;margin:24px auto;padding:0 16px}
table{border-collapse:collapse;margin:12pt auto;min-width:60%} th,td{padding:4pt 10pt;text-align:center}
thead tr{border-top:2pt solid #000} thead th{border-bottom:1pt solid #000} tbody tr:last-child{border-bottom:2pt solid #000}
.title{text-align:center;font-weight:bold} .note{font-size:10pt;color:#666} .interp{text-indent:2em}
img{max-width:100%} figure{text-align:center} figcaption{font-size:10pt;color:#555;margin-bottom:12px}
</style></head><body><h1>${esc(title)}</h1>${body}</body></html>`
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title}.html`
  a.click()
  URL.revokeObjectURL(url)
}

export default function ReportExportButton({ className, style }: ReportExportButtonProps) {
  const { t, i18n } = useTranslation()
  const { steps } = useAnalysisSteps()
  const { datasetFingerprint } = useData()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [includeStale, setIncludeStale] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const methodLabel = (m: string) => t(`wizard.method.${m}`, { defaultValue: m })
  const locale: 'zh-CN' | 'en-US' = i18n.language && i18n.language.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'

  // v0.3.8 / T101：stale = 与当前数据集指纹不一致（或当前无数据）
  const staleIds = useMemo(
    () => new Set(steps.filter((s) => isStepStale(s, datasetFingerprint)).map((s) => s.id)),
    [steps, datasetFingerprint]
  )
  const activeSteps = useMemo(() => steps.filter((s) => !staleIds.has(s.id)), [steps, staleIds])

  // 默认勾选所有「未过期且有内容」的步骤（表格 / 解读 / 图任一）；过期步骤默认不选
  const openDialog = () => {
    const defaults = new Set(
      activeSteps
        .filter((s) => s.tables.length > 0 || s.interpretation || s.plots.length > 0 || s.diagnostics.length > 0)
        .map((s) => s.id)
    )
    setSelected(defaults.size > 0 ? defaults : new Set(activeSteps.map((s) => s.id)))
    setIncludeStale(false)
    setTitle(t('report.defaultTitle'))
    setError('')
    setOpen(true)
  }

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 当前允许勾选的步骤：过期步骤需显式打开「仍要包含已过期的步骤」 */
  const selectableSteps = useMemo(
    () => steps.filter((s) => includeStale || !staleIds.has(s.id)),
    [steps, includeStale, staleIds]
  )

  const selectedSteps = useMemo(() => steps.filter((s) => selected.has(s.id)), [steps, selected])

  // v0.3.8 / T102 + T101：导出前评估——缺失输出 / 诊断失败 / 未做预检 / 已确认风险 / 过期步骤
  const selectedAssessments = useMemo(
    () => selectedSteps.map((s) => ({ step: s, a: evaluateStepOutput(s) })),
    [selectedSteps]
  )
  const incompleteItems = selectedAssessments
    .filter(({ a }) => a.completeness === 'incomplete')
    .map(({ step, a }) => ({
      name: methodLabel(step.method),
      missing: describeMissingOutputs(a, locale)
    }))
  const diagnosticFailedCount = selectedAssessments.filter(({ a }) => a.diagnosticQuality === 'failed').length
  const untestedCount = selectedAssessments.filter(
    ({ step }) => step.precheck && (!step.precheck.methodKnown || !step.precheck.checked)
  ).length
  const overriddenCount = selectedAssessments.filter(
    ({ step }) =>
      (step.preconditionOverrides?.length ?? 0) > 0 ||
      Boolean(step.precheck && step.precheck.checked && !step.precheck.passed)
  ).length
  const staleSelected = selectedSteps.filter((s) => staleIds.has(s.id))
  const hasIncomplete = incompleteItems.length > 0

  const handleExport = async () => {
    setError('')
    if (selectedSteps.length === 0) {
      setError(t('report.pickAtLeastOne'))
      return
    }
    // 显式确认（T101：默认不选 stale；若用户勾选并导出，再次确认混用旧数据）
    if (staleSelected.length > 0 && typeof window.confirm === 'function') {
      if (!window.confirm(t('step.stale.includeConfirm'))) return
    }
    const reportTitle = title.trim() || t('report.defaultTitle')
    const sections = buildReportSections(selectedSteps, t as unknown as ReportTranslator)
    setBusy(true)
    try {
      if (window.api?.officecli) {
        const cli = await window.api.officecli.detect()
        if (cli.found) {
          const savePath = await window.api.dialog.saveFile({
            defaultName: t('report.defaultName'),
            filters: [{ name: t('report.filterWord'), extensions: ['docx'] }]
          })
          if (!savePath) return
          const req: DocxReportRequest = { title: reportTitle, savePath, sections }
          const res = await window.api.officecli.generateReport(req)
          if (res.success) {
            alert(
              t('report.saved', {
                path: res.path || savePath,
                tables: res.tableCount ?? 0,
                images: res.imageCount ?? 0
              })
            )
            setOpen(false)
          } else {
            setError(t('report.failed', { error: res.error || '' }))
          }
          return
        }
      }
      // 降级：HTML（多节 + 表 + 图）
      downloadReportHtml(reportTitle, sections)
      alert(t('report.officecliOffline'))
      setOpen(false)
    } catch (e) {
      setError(t('report.failed', { error: (e as Error)?.message || String(e) }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={className || 'btn btn-secondary btn-sm'}
        style={style}
        onClick={openDialog}
        disabled={steps.length === 0}
        title={steps.length === 0 ? t('report.emptyHint') : t('report.export')}
      >
        📑 {t('report.export')}
      </button>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('report.dialogTitle')}
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setOpen(false)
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
              width: 'min(680px, 100%)',
              maxHeight: '86vh',
              overflow: 'auto',
              boxShadow: '0 20px 50px rgba(0,0,0,.3)'
            }}
          >
            <h3 style={{ marginTop: 0, marginBottom: 8 }}>📑 {t('report.dialogTitle')}</h3>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {t('report.dialogHint')}
            </div>

            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
              {t('report.titleLabel')}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              style={{
                width: '100%',
                padding: '6px 10px',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-md)',
                marginBottom: 14
              }}
            />

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>
                {t('report.stepsLabel', { count: steps.length })}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelected(new Set(selectableSteps.map((s) => s.id)))}
                style={{ fontSize: 12, padding: '2px 8px' }}
              >
                {t('report.selectAll')}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelected(new Set())}
                style={{ fontSize: 12, padding: '2px 8px' }}
              >
                {t('report.selectNone')}
              </button>
            </div>

            {/* v0.3.8 / T101：过期步骤默认不选、不进报告；可显式覆盖（二次确认） */}
            {staleIds.size > 0 && (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <span>⚠️ {t('report.staleExcluded', { count: staleIds.size })}</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeStale}
                    onChange={(e) => {
                      const next = e.target.checked
                      setIncludeStale(next)
                      if (!next) {
                        setSelected((prev) => new Set([...prev].filter((id) => !staleIds.has(id))))
                      }
                    }}
                  />
                  {t('report.staleInclude')}
                </label>
              </div>
            )}

            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-md)',
                maxHeight: 320,
                overflow: 'auto',
                marginBottom: 12
              }}
            >
              {steps.map((s) => {
                const params = formatStepParams(s.params)
                const isStaleRow = staleIds.has(s.id)
                const canSelect = !isStaleRow || includeStale
                const assessment = evaluateStepOutput(s)
                const statusLabel = s.cancelled ? t('r.cancelled') : t(getStepStatusKey(assessment))
                const untested = Boolean(s.precheck && (!s.precheck.methodKnown || !s.precheck.checked))
                return (
                  <label
                    key={s.id}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'flex-start',
                      padding: '8px 10px',
                      borderBottom: '1px solid var(--border)',
                      cursor: canSelect ? 'pointer' : 'not-allowed',
                      opacity: canSelect ? 1 : 0.55,
                      fontSize: 13
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={canSelect && selected.has(s.id)}
                      disabled={!canSelect}
                      onChange={() => toggle(s.id)}
                      style={{ marginTop: 3 }}
                    />
                    <span style={{ flex: 1 }}>
                      <span style={{ fontWeight: 600 }}>{methodLabel(s.method)}</span>{' '}
                      <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                        {s.source === 'wizard' ? t('step.source.wizard') : t('step.source.chat')}
                        {' · '} {t('step.count.tables', { count: s.tables.length })}
                        {' · '} {t('step.count.plots', { count: s.plots.length })}
                      </span>
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {statusLabel}
                        {isStaleRow ? ` · ⚠️ ${t('step.stale')}` : ''}
                        {untested ? ` · ${t('step.untested')}` : ''}
                        {s.precheck && s.precheck.checked && !s.precheck.passed
                          ? ` · ${t('step.precheck.failedOverridden')}`
                          : ''}
                      </div>
                      {params && (
                        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{params}</div>
                      )}
                    </span>
                  </label>
                )
              })}
            </div>

            {/* v0.3.8 / T102 + T101：导出前提示（缺失输出 / 诊断失败 / 未做预检 / 已确认风险 / 过期步骤） */}
            {(hasIncomplete || diagnosticFailedCount > 0 || untestedCount > 0 || overriddenCount > 0 || staleSelected.length > 0) && (
              <div
                role="note"
                style={{
                  fontSize: 12,
                  border: '1px solid var(--warning)',
                  background: 'var(--warning-bg)',
                  borderRadius: 'var(--radius-md)',
                  padding: '8px 10px',
                  marginBottom: 12,
                  lineHeight: 1.7
                }}
              >
                {hasIncomplete && (
                  <div>
                    <strong>⚠️ {t('analysis.report.incompleteTitle')}</strong>
                    <ul style={{ margin: '2px 0 4px', paddingLeft: 18 }}>
                      {incompleteItems.map((item, i) => (
                        <li key={`inc-${i}`}>
                          {item.name}：{item.missing.join('；') || t('analysis.missing.failedStep')}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {diagnosticFailedCount > 0 && (
                  <div>❌ {t('analysis.report.diagnosticFailure')} ({diagnosticFailedCount})</div>
                )}
                {untestedCount > 0 && <div>ℹ️ {t('report.untestedWarning', { count: untestedCount })}</div>}
                {overriddenCount > 0 && <div>⚠️ {t('report.overriddenWarning', { count: overriddenCount })}</div>}
                {staleSelected.length > 0 && (
                  <div>
                    ⚠️ {t('report.staleIncludeWarning', {
                      count: staleSelected.length,
                      names: staleSelected.map((s) => methodLabel(s.method)).join(' / ')
                    })}
                  </div>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                style={{
                  fontSize: 13,
                  color: 'var(--error)',
                  background: 'var(--error-bg)',
                  border: '1px solid var(--error)',
                  borderRadius: 'var(--radius-md)',
                  padding: '8px 10px',
                  marginBottom: 12
                }}
              >
                {error}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)} disabled={busy}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void handleExport()} disabled={busy}>
                {busy ? t('report.exporting') : hasIncomplete ? t('analysis.report.exportAnyway') : t('report.exportAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
