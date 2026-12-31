import { contextBridge, ipcRenderer } from 'electron'
import type { DocxReportRequest, DocxReportResult } from '../shared/docxReport'
import type { RExecuteResult, RPlotResult, RRunOptions } from '../shared/types'
import type {
  SessionClearResult,
  SessionPatch,
  SessionPatchResult,
  SessionSnapshot
} from '../shared/session'

/**
 * 注意：IPC 返回值经过 Electron 的结构化克隆，`Buffer` **不会**保留（到渲染进程是 `Uint8Array`）。
 * 因此这里一律声明为 `Uint8Array` —— 旧声明写 `Buffer` 会让渲染层误用 `Buffer` 专有 API 而运行期崩溃。
 */
const api = {
  // ── 文件操作 ──
  dialog: {
    openFile: (options?: { filters?: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke('dialog:openFile', options),
    /**
     * 始终返回**原始字节**（`buffer`），由渲染进程按 BOM / 严格 UTF-8 / GB18030 / Big5 解码。
     * `content` 恒为 null；`asText` 已废弃（保留仅为兼容旧调用方，行为不再变化）。
     *
     * @deprecated 请使用 `buffer` + 渲染进程编码探测（见 renderer services/decode.ts）
     */
    readFile: (options?: { asText?: boolean }) =>
      ipcRenderer.invoke('dialog:readFile', options) as Promise<{
        filePath: string
        fileName: string
        ext: string
        content: string | null
        buffer: Uint8Array | null
      } | null>,
    saveFile: (options?: { defaultName?: string; filters?: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke('dialog:saveFile', options) as Promise<string | null>
  },

  fs: {
    readFile: (filePath: string) =>
      ipcRenderer.invoke('fs:readFile', filePath) as Promise<Uint8Array>,
    /** 固定按 UTF-8 解码：需要 GBK/GB18030 时请改用 `fs.readFile` + 渲染进程探测 */
    readFileText: (filePath: string) =>
      ipcRenderer.invoke('fs:readFileText', filePath) as Promise<string>,
    writeFile: (filePath: string, content: string) =>
      ipcRenderer.invoke('fs:writeFile', filePath, content) as Promise<boolean>
  },

  // ── R 环境 ──
  r: {
    detect: () =>
      ipcRenderer.invoke('r:detect') as Promise<{
        found: boolean; path: string; version: string; searched?: string[]
      }>,
    /**
     * 执行 R 代码（T105 起支持可选第 3 参）。
     * - 旧调用 `execute(code, dataCsv)` 完全兼容（不带 runId 则不可取消、不带 guard 则不做扫描）；
     * - `options.runId`：配合 `r.cancel(runId)` 取消；
     * - `options.guard: true`：先做高危扫描，命中且未 `allowRisky` 时返回 `{ blocked: true, riskHits }` 且不执行；
     * - `options.allowRisky: true`：用户确认后跳过阻断（命中仍附在返回的 `riskHits` 上）。
     * 返回类型见 `@shared/types` 的 `RExecuteResult`（新增 `cancelled / blocked / riskHits`）。
     */
    execute: (code: string, dataCsv?: string, options?: RRunOptions) =>
      ipcRenderer.invoke('r:execute', code, dataCsv, options) as Promise<RExecuteResult>,
    /**
     * 绘图（T105 起支持可选第 3 参）。options 仅 `runId` 生效（用于取消）；`r:plot` 不做 guard。
     * 返回类型见 `@shared/types` 的 `RPlotResult`（新增 `cancelled` 等）。
     */
    plot: (code: string, dataCsv?: string, options?: RRunOptions) =>
      ipcRenderer.invoke('r:plot', code, dataCsv, options) as Promise<RPlotResult>,
    /**
     * 取消正在运行的 R 任务（r:execute / r:plot 通用，按 runId）。
     * - `{ ok: true }`：找到任务并已 abort；对应 execute/plot 的 Promise 随后返回 `cancelled: true`；
     * - `{ ok: false }`：runId 非法或任务不存在（已结束 / 已取消 / 被同 runId 的新任务覆盖）。
     */
    cancel: (runId: string) =>
      ipcRenderer.invoke('r:cancel', runId) as Promise<{ ok: boolean }>,
    packages: (names: string[]) =>
      ipcRenderer.invoke('r:packages', names) as Promise<{ installed: string[] }>,
    install: (packageName: string) =>
      ipcRenderer.invoke('r:install', packageName) as Promise<{
        success: boolean; output: string; stderr?: string; error: string | null
      }>
  },

  // ── 数据解析 ──
  data: {
    parseSav: (filePath: string) =>
      ipcRenderer.invoke('data:parseSav', filePath) as Promise<{
        success: boolean; headers?: string[]; rows?: Record<string, unknown>[]
        columnInfo?: Array<{ name: string; type: string; missing: number; total: number }>
        /** 是否因超过 20 万行上限被截断 */
        truncated?: boolean
        /** 截断时给用户看的中文提示（未截断为 null） */
        truncationNotice?: string | null
        rowCount?: number
        totalRows?: number | null
        declaredRows?: number | null
        maxRows?: number
        meta?: { name: string; rowCount: number; columnCount: number; product: string }
        error?: string
      }>
  },

  // ── 安全配置存储 ──
  config: {
    saveApiKey: (provider: string, apiKey: string) =>
      ipcRenderer.invoke('config:saveApiKey', provider, apiKey) as Promise<{
        success: boolean; encrypted?: boolean; warning?: string; error?: string
      }>,
    loadApiKey: (provider: string) =>
      ipcRenderer.invoke('config:loadApiKey', provider) as Promise<string | null>
  },

  // ── 会话持久化（T106） ──
  session: {
    /** 读取上次会话；无会话 / 文件损坏 / 失败均返回 null（不抛） */
    load: () => ipcRenderer.invoke('session:load') as Promise<SessionSnapshot | null>,
    /** 顶层浅合并补丁（messages / steps 整体替换）；返回 { ok, error? }，失败不破坏旧文件 */
    patch: (patch: SessionPatch) =>
      ipcRenderer.invoke('session:patch', patch) as Promise<SessionPatchResult>,
    /** 清空会话（删除 userData/session-v1.json；不删损坏备份） */
    clear: () => ipcRenderer.invoke('session:clear') as Promise<SessionClearResult>
  },

  // ── 剪贴板 ──
  clipboard: {
    writeHtml: (html: string, plainText: string) =>
      ipcRenderer.invoke('clipboard:writeHtml', html, plainText) as Promise<{ success: boolean; error?: string }>
  },

  // ── OfficeCLI ──
  officecli: {
    detect: () =>
      ipcRenderer.invoke('officecli:detect') as Promise<{
        found: boolean; version: string; path: string; searched?: string[]
      }>,
    generateDocx: (data: {
      title: string
      tables: Array<{ title: string; headers: string[]; rows: (string | number)[][]; note?: string }>
      interpretation?: string
      savePath: string
    }) =>
      ipcRenderer.invoke('officecli:generateDocx', data) as Promise<{
        success: boolean; path?: string; error?: string
        tableCount?: number; commandCount?: number; processCount?: number; warnings?: string[]
      }>,
    /**
     * T53 多节报告导出：多分析 → 一份 Word（含图片）。
     *
     * 入参 / 返回类型见 `@shared/docxReport`（`DocxReportRequest` / `DocxReportResult`）。
     * 成功：`{ success: true, path, sectionCount, tableCount, imageCount, commandCount, processCount: 3, warnings }`；
     * 失败：`{ success: false, error }`（中文可读错误，含「第 X 节第 Y 张图/表」定位）。
     * 图片为 PNG data URL（`data:image/png;base64,...`），单张解码后 ≤ 8MB、全报告 ≤ 30 张；
     * 由主进程写入临时目录（image-1.png…）后以绝对路径插入 docx，调用方无需落盘。
     */
    generateReport: (data: DocxReportRequest) =>
      ipcRenderer.invoke('officecli:generateReport', data) as Promise<DocxReportResult>
  },

  // ── 应用信息 ──
  app: {
    getPath: () =>
      ipcRenderer.invoke('app:getPath') as Promise<{ userData: string; temp: string; documents: string }>,
    getInfo: () =>
      ipcRenderer.invoke('app:getInfo') as Promise<{
        platform: string; arch: string; version: string; electronVersion: string; nodeVersion: string
      }>,
    /** 把当前界面语言推给主进程 → 重建原生菜单（返回归一化后的语言） */
    setLanguage: (lng: string) =>
      ipcRenderer.invoke('app:setLanguage', lng) as Promise<'zh-CN' | 'en-US'>
  }
}

contextBridge.exposeInMainWorld('api', api)

export type AppAPI = typeof api
