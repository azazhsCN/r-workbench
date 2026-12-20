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
import { formatStepParams } from '../services/analysisSteps'
import { buildReportSections, type ReportTranslator } from '../services/reportSections'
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
  const { t } = useTranslation()
  const { steps } = useAnalysisSteps()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const methodLabel = (m: string) => t(`wizard.method.${m}`, { defaultValue: m })

  // 默认勾选所有有内容的步骤（表格/解读/图任一）
  const openDialog = () => {
    const defaults = new Set(
      steps.filter((s) => s.tables.length > 0 || s.interpretation || s.plots.length > 0).map((s) => s.id)
    )
    setSelected(defaults.size > 0 ? defaults : new Set(steps.map((s) => s.id)))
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

  const selectedSteps = useMemo(() => steps.filter((s) => selected.has(s.id)), [steps, selected])

  const handleExport = async () => {
    setError('')
    if (selectedSteps.length === 0) {
      setError(t('report.pickAtLeastOne'))
      return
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>
                {t('report.stepsLabel', { count: steps.length })}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setSelected(new Set(steps.map((s) => s.id)))}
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
                return (
                  <label
                    key={s.id}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'flex-start',
                      padding: '8px 10px',
                      borderBottom: '1px solid var(--border)',
                      cursor: 'pointer',
                      fontSize: 13
                    }}
                  >
                    <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} style={{ marginTop: 3 }} />
                    <span style={{ flex: 1 }}>
                      <span style={{ fontWeight: 600 }}>{methodLabel(s.method)}</span>{' '}
                      <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                        {s.source === 'wizard' ? t('step.source.wizard') : t('step.source.chat')}
                        {' · '} {t('step.count.tables', { count: s.tables.length })}
                        {' · '} {t('step.count.plots', { count: s.plots.length })}
                        {!s.success ? ` · ${t('step.failed')}` : ''}
                      </span>
                      {params && (
                        <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>{params}</div>
                      )}
                    </span>
                  </label>
                )
              })}
            </div>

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
                {busy ? t('report.exporting') : t('report.exportAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
