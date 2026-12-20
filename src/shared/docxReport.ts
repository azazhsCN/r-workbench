/**
 * 多节 Word 报告（T53）的共享 IPC 契约。
 *
 * 主进程 `officecli:generateReport`、preload `window.api.officecli.generateReport` 与渲染层
 * 共用这一份类型；校验与命令构造在 `src/main/savImport.ts`（纯函数），IPC 在 `src/main/ipc.ts`。
 *
 * 数据流：
 *   renderer  <DocxReportRequest>  →  preload  →  main
 *     main: validateReportPayload → 图片 data URL 解码落盘 → buildReportBatchCommands
 *           → officecli create / batch / close / copy
 *   main  →  <DocxReportResult>  →  renderer
 */

/** 一张图：PNG data URL（PlotViewer 的产物就是 `data:image/png;base64,...`）+ 可选图注 */
export interface DocxReportImageInput {
  /** PNG data URL，必须以 `data:image/png;base64,` 开头（不接受 jpeg/webp/svg 等） */
  dataUrl: string
  /**
   * 图注（可选）。非空时显示在图片下方（斜体 10pt）。
   * 文案原样写入，不自动加「图：」前缀——需要编号时由调用方自己拼（如 `图 1 碎石图`）。
   */
  caption?: string
}

/** 报告里的表格：字段与单次导出一致（officecli 三线表） */
export interface DocxReportTableInput {
  /** 表题（可选），显示在表格上方（粗体 14pt） */
  title?: string
  headers: string[]
  /** 单元格按 `toDocxText` 归一化（数字转字符串，null/undefined → 空串）；允许参差行 */
  rows: (string | number)[][]
  /** 表注（可选），显示在表格下方（斜体 10pt） */
  note?: string
}

/** 报告的一节 = 一个分析步骤（method） */
export interface DocxReportSectionInput {
  /** 节标题（必填非空），渲染为粗体 16pt 段落。编号（如「一、」）由调用方决定是否加 */
  heading: string
  /** 解读文本（可选）：按行拆段，空行跳过 */
  interpretation?: string
  /** 表格（可选，缺省 []）；整份报告总表数 ≤ 50（含全文档单元格上限，与单次导出一致） */
  tables?: DocxReportTableInput[]
  /** 图片（可选，缺省 []）；单张解码后 ≤ 8MB，整份报告 ≤ 30 张 */
  images?: DocxReportImageInput[]
}

/** `officecli:generateReport` 入参 */
export interface DocxReportRequest {
  /** 报告标题（必填非空），渲染为粗体 18pt 段落 */
  title: string
  /** 目标 .docx 路径（必填；必须位于 userData/documents/desktop/temp/downloads 之一，与单次导出相同） */
  savePath: string
  /** 1..30 节 */
  sections: DocxReportSectionInput[]
}

/** `officecli:generateReport` 返回（成功与失败统一形状；失败时仅 success=false + error） */
export interface DocxReportResult {
  success: boolean
  /** 实际写出的绝对路径（成功时） */
  path?: string
  /** 中文可读错误（失败时） */
  error?: string
  /** 节数（成功时） */
  sectionCount?: number
  /** 表格总数（跨节，成功时） */
  tableCount?: number
  /** 图片总数（跨节，成功时） */
  imageCount?: number
  /** batch 命令条数（成功时） */
  commandCount?: number
  /** officecli 子进程调用次数：固定 3（create / batch / close，成功时） */
  processCount?: number
  /** officecli batch 返回的 warning（成功时，可能为空数组） */
  warnings?: string[]
}

/**
 * 报告校验上限的单一来源（`savImport.ts` 的 `MAX_REPORT_*` 常量直接引用这里）。
 * 渲染层可用它做前置提示，但**不要**把它当安全边界：主进程 `validateReportPayload` 仍会逐项拒绝。
 */
export const DOCX_REPORT_LIMITS = {
  /** 最多节数 */
  maxSections: 30,
  /** 全报告最多图片数 */
  maxImages: 30,
  /** 单张图片解码后的字节上限（8MB） */
  maxImageBytes: 8 * 1024 * 1024,
  /** 图注最大字符数（超出截断） */
  maxCaptionChars: 500,
  /** 节标题最大字符数（超出截断） */
  maxHeadingChars: 500,
  /** 全报告最多表格数（与单次导出的 MAX_DOCX_TABLES 保持一致） */
  maxTables: 50
} as const
