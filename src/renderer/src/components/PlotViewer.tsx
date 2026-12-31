import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useData } from '../contexts/DataContext'
import { useAI } from '../contexts/AIContext'
import { RService } from '../services/rService'
import { generatePlotCode, METHOD_PLOT_MAP, type PlotConfig } from '../services/plotService'
import { datasetToCSV } from '../services/dataService'
import ThreeLineTable from './ThreeLineTable'
import { generateInterpretation } from '../services/interpretService'
import { parseROutput } from '../services/resultParser'
import { parserTranslator } from '../services/parserTranslate'

interface PlotViewerProps {
  /** 分析方法 ID */
  methodId: string
  /** 已选变量 */
  variables: string[]
  /** 分组变量 */
  groupVar?: string
  /**
   * v0.3.7 / T51：图生成后回调（WizardPage 把它写进当前 AnalysisStep）。
   * 图表从组件的局部 state 提升为 step 的一部分，才能进步骤卡片与报告。
   */
  onPlot?: (plot: { type: string; label: string; base64: string }) => void
  /**
   * v0.3.7：向导页的结果已经收进 AnalysisStep（含三线表与 AI 解读），
   * 这里只负责画图——不再重复执行分析代码、不再重复调用 AI 解读。
   */
  hideAnalysis?: boolean
}

export default function PlotViewer({ methodId, variables, groupVar, onPlot, hideAnalysis }: PlotViewerProps) {
  const { t } = useTranslation()
  const { dataset } = useData()
  const { isConfigured } = useAI()
  const [plotSrc, setPlotSrc] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** v0.3.8 / T105：取消不是失败——用 warning 色提示，不当作 error */
  const [cancelled, setCancelled] = useState(false)
  const [selectedType, setSelectedType] = useState<string | null>(null)
  const runIdRef = useRef<string | null>(null)
  const [interpretation, setInterpretation] = useState('')
  const [interpretLoading, setInterpretLoading] = useState(false)
  const [parsedTables, setParsedTables] = useState<Array<{ title?: string; headers: string[]; rows: (string | number)[][]; note?: string }>>([])

  const plots = METHOD_PLOT_MAP[methodId] || []

  // 图表类型标签中文 → i18n key 映射
  const plotLabelKey: Record<string, string> = {
    '直方图': 'plot.label.histogram',
    '箱线图': 'plot.label.boxplot',
    '分组箱线图': 'plot.label.grouped_boxplot',
    '配对趋势图': 'plot.label.paired_line',
    '均值柱状图': 'plot.label.mean_bar',
    '频数柱状图': 'plot.label.freq_bar',
    '散点图': 'plot.label.scatter',
    '散点图+回归线': 'plot.label.scatter_regression',
    '条目均值图': 'plot.label.item_bar',
    '核密度图': 'plot.label.density',
    // v0.3.2：因果链方法复用折线图看趋势。缺这一行英文界面会直接显示中文字面量
    // 「折线图」（v0.3.0 的 efa 就是这样漏出中文的）。
    '折线图': 'plot.label.line'
  }

  if (plots.length === 0) return null

  /** v0.3.8 / T105：停止当前绘图/配套分析的 R 任务 */
  const handleCancelPlot = async () => {
    const runId = runIdRef.current
    if (!runId) return
    try {
      await window.api?.r?.cancel(runId)
    } catch {
      /* 竞态：任务可能刚好结束；最终状态以 plot/execute 返回为准 */
    }
  }

  const handleGeneratePlot = async (type: string) => {
    if (!dataset) return
    setSelectedType(type)
    setLoading(true)
    setError(null)
    setCancelled(false)
    setPlotSrc(null)

    try {
      const config: PlotConfig = {
        type,
        variables,
        groupVar,
        width: 6,
        height: 4
      }

      const code = generatePlotCode(config, 'data.csv')
      const csv = datasetToCSV(dataset.headers, dataset.rows)

      if (!window.api) {
        setError(t('plot.error.noApi'))
        return
      }

      const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      runIdRef.current = runId
      const result = await window.api.r.plot(code, csv, { runId })
      if (result.cancelled) {
        setCancelled(true)
        return
      }

      if (result.success && result.base64) {
        setPlotSrc(`data:image/png;base64,${result.base64}`)

        // v0.3.7 / T51：把图提升给上层 AnalysisStep（步骤卡片 / 报告消费）
        if (onPlot) {
          const meta = plots.find((p) => p.type === type)
          onPlot({
            type,
            label: t(plotLabelKey[meta?.label || ''] || meta?.label || type),
            base64: result.base64
          })
        }

        // 同时执行分析获取结果（S5: 复用 rService 生成器，与向导页保持一致）。
        // v0.3.7：向导页的结果已在 step 里（表 + 解读），hideAnalysis 时跳过——避免重复跑 R 与重复调 AI。
        if (!hideAnalysis) {
          const analysisCode = generateAnalysisCode(methodId, variables, groupVar)
          if (analysisCode) {
            const analysisRunId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
            runIdRef.current = analysisRunId
            const analysisRes = await RService.execute(analysisCode, csv, { runId: analysisRunId })
            if (analysisRes.cancelled) {
              setCancelled(true)
              return
            }
            if (analysisRes.success && analysisRes.output) {
              const parsed = parseROutput(analysisRes.output, parserTranslator)
              setParsedTables(parsed.tables)
              if (parsed.tables.length > 0 && isConfigured) {
                setInterpretLoading(true)
                try {
                  const interp = await generateInterpretation(parsed)
                  setInterpretation(interp)
                } catch {
                  setInterpretation('')
                } finally {
                  setInterpretLoading(false)
                }
              }
            }
          }
        }
      } else {
        setError(result.error || t('plot.error.generate'))
      }
    } catch (e: unknown) {
      setError((e as Error).message || t('plot.error.fail'))
    } finally {
      runIdRef.current = null
      setLoading(false)
    }
  }

  return (
    <div style={{ marginTop: 20 }}>
      {/* 图表类型选择 */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        {plots.map((p) => (
          <button
            key={p.type}
            className={`btn btn-sm ${selectedType === p.type ? 'active' : 'btn-secondary'}`}
            onClick={() => handleGeneratePlot(p.type)}
            disabled={loading}
          >
            📊 {t(plotLabelKey[p.label] || p.label)}
          </button>
        ))}
        {loading && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleCancelPlot()}>
            ⏹️ {t('r.cancel')}
          </button>
        )}
      </div>

      {/* 已取消（T105：不是失败，用提示色而非错误红） */}
      {cancelled && (
        <div
          style={{
            background: 'var(--warning-bg)',
            border: '1px solid var(--warning)',
            borderRadius: 'var(--radius-md)',
            padding: 12,
            marginBottom: 16,
            fontSize: 13
          }}
        >
          ⏹️ {t('r.cancelled')}
        </div>
      )}

      {/* 加载状态 */}
      {loading && (
        <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-tertiary)' }}>
          <div style={{ animation: 'spin 1s linear infinite', display: 'inline-block', fontSize: 24, marginBottom: 8 }}>⏳</div>
          <div>{t('plot.loading')}</div>
        </div>
      )}

      {/* 错误 */}
      {error && (
        <div style={{
          background: 'var(--error-bg)', border: '1px solid var(--error)',
          borderRadius: 'var(--radius-md)', padding: 12, marginBottom: 16, fontSize: 13, color: 'var(--error)'
        }}>
          ❌ {error}
        </div>
      )}

      {/* 图表展示（hideAnalysis：向导页已把图回写进 step.plots，由 AnalysisStepCard 统一展示，
          避免同一张图在这里和卡片里各出现一次；图表类型按钮仍保留在这个组件里） */}
      {plotSrc && !hideAnalysis && (
        <div className="animate-slide-up">
          <div style={{
            background: 'var(--bg-primary)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-lg)', padding: 16, textAlign: 'center'
          }}>
            <img
              src={plotSrc}
              alt={t('plot.alt.chart')}
              style={{ maxWidth: '100%', height: 'auto', borderRadius: 'var(--radius-sm)' }}
            />
          </div>

          {/* 导出按钮 */}
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => {
                const link = document.createElement('a')
                link.download = `${methodId}_${selectedType}.png`
                link.href = plotSrc
                link.click()
              }}
            >
              💾 {t('plot.saveImage')}
            </button>
          </div>

          {/* 统计结果 */}
          {parsedTables.length > 0 && (
            <div style={{ marginTop: 20 }}>
              {parsedTables.map((table, i) => (
                <ThreeLineTable
                  key={i}
                  title={table.title}
                  headers={table.headers}
                  rows={table.rows}
                  note={table.note}
                />
              ))}
            </div>
          )}

          {/* AI 解读 */}
          {interpretLoading && (
            <div className="result-interpretation" style={{ marginTop: 12 }}>
              <h4>{t('plot.interpretation.title')}</h4>
              <p style={{ opacity: 0.6 }}>{t('plot.interpretation.generating')}</p>
            </div>
          )}
          {interpretation && !interpretLoading && (
            <div className="result-interpretation" style={{ marginTop: 12 }}>
              <h4>{t('plot.interpretation.title')}</h4>
              <p>{interpretation}</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 为图表配套生成分析代码（S5: 复用 rService 生成器，与向导页保持一致）.
 *
 * `methodId` 是 `methodRegistry.METHODS[].id`（不是 `resultParser` 里的分析类型名）。
 * v0.3.0 这里写的是 `case 'chi_square'`，而注册表 id 是 `chisquare` —— 卡方图表
 * 配的统计表/解读因此永远走 default 分支静默返回 null，用户只看到图没有表。
 */
function generateAnalysisCode(methodId: string, variables: string[], groupVar?: string): string | null {
  if (variables.length < 1) return null

  switch (methodId) {
    case 'descriptive':
      return RService.descriptiveCode(variables)
    case 'correlation':
      if (variables.length < 2) return null
      return RService.correlationCode(variables[0], variables[1])
    case 'ttest_independent':
      if (!groupVar || variables.length < 1) return null
      return RService.tTestIndependentCode(variables[0], groupVar)
    case 'ttest_paired':
      if (variables.length < 2) return null
      return RService.tTestPairedCode(variables[0], variables[1])
    case 'anova':
      if (!groupVar || variables.length < 1) return null
      return RService.anovaCode(variables[0], groupVar)
    case 'chisquare':
      if (variables.length < 2) return null
      return RService.chiSquareCode(variables[0], variables[1])
    case 'regression':
      if (variables.length < 2) return null
      return RService.regressionCode(variables[0], variables.slice(1))
    case 'reliability':
      return RService.reliabilityCode(variables)
    case 'efa':
      return RService.efaCode(variables)
    case 'cfa':
      return RService.cfaCode(variables)
    case 'cvi':
      return RService.cviCode(variables)
    case 'harman':
      return RService.harmanCode(variables)
    case 'frequency':
      return RService.frequencyCode(variables)
    /* ── v0.3.2 因果链五方法 ────────────────────────────────────────────────
     * 这五个方法**故意**返回 null，不是一个待办的遗漏。
     *
     * 原因：`generateAnalysisCode(methodId, variables, groupVar)` 的签名里没有角色信息。
     * 中介需要 (x, m, y)、调节需要 (x, w, y)、有调节的中介需要 (x, m, y, w)、
     * SEM 需要因子结构文本 —— 而这里只拿到一个扁平的 `variables[]`。
     *
     * 用位置去猜（例如 mediation 就取 variables[0..2]）是**危险的**：
     * PlotViewer 的 variables 是 registry 角色顺序，看起来"通常对"，
     * 但 M 与 Y 调换后得到的是一份完全不同、且看起来正常的分析结果。
     * v0.3.2 改造的全部理由就是消灭这种静默错配，所以这里宁可不出表：
     * 用户在向导页已经拿到过带角色的完整统计表，这里只补一张可视化的通用图。
     *
     * 若将来要让图表侧也出表，正确做法是给本函数加一个
     * `roleVars?: Record<string, string>` 参数（由 WizardPage 传入），
     * 而不是在这里按位置反推。
     * ──────────────────────────────────────────────────────────────────── */
    case 'mediation':
    case 'moderation':
    case 'moderated_mediation':
    case 'path_analysis':
    case 'sem':
      return null
    default:
      return null
  }
}
