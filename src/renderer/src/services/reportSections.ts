/**
 * v0.3.7 / T53：从选中的 AnalysisStep 列表构建 Word 报告节（纯函数，便于单测）。
 *
 * 组件 ReportExportButton 负责「勾选哪些步骤 / 保存路径 / IPC」，本模块只负责
 * 「step → DocxReportSectionInput」的映射：
 *   - 每个步骤一节，标题形如 `1. 描述性统计`（编号由 renderer 决定，主进程原样写入）；
 *   - tables 原样带过去（title / headers / rows / note）；
 *   - plots → images：`data:image/png;base64,<base64>` + 图注「图 {step}-{n}：{label}」；
 *   - interpretation 原样带过去（主进程按行拆段）。
 *
 * 与主进程契约共享 `@shared/docxReport` 的类型；不做安全校验（主进程仍会逐项校验）。
 */
import type { DocxReportSectionInput } from '@shared/docxReport'
import type { AnalysisStep } from './analysisSteps'

/** 与 i18next `t` 兼容的最小子集 */
export type ReportTranslator = (key: string, params?: Record<string, string | number>) => string

export function buildReportSections(steps: AnalysisStep[], t: ReportTranslator): DocxReportSectionInput[] {
  return steps.map((step, idx) => {
    const methodLabel =
      step.method === 'unknown'
        ? t('step.methodUnknown')
        : t(`wizard.method.${step.method}`, { defaultValue: step.method })
    return {
      heading: t('report.sectionHeading', { index: idx + 1, method: methodLabel }),
      interpretation: step.interpretation || '',
      tables: step.tables.map((tb) => ({
        title: tb.title,
        headers: tb.headers,
        rows: tb.rows,
        note: tb.note
      })),
      images: step.plots.map((plot, pi) => ({
        dataUrl: `data:image/png;base64,${plot.base64}`,
        caption: t('report.figureCaption', { step: idx + 1, n: pi + 1, label: plot.label })
      }))
    }
  })
}
