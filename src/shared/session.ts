/**
 * 会话快照的共享类型（T106）。
 *
 * 主进程 `sessionStore.ts` 负责落盘到 `userData/session-v1.json`；
 * preload 通过 `window.api.session` 暴露 load / patch / clear；
 * 渲染层 `services/sessionStore.ts` 做一层不抛异常的包装。
 *
 * 设计要点：
 * - **只在主进程写盘**：渲染层只传 patch，主进程负责合并、剔除敏感键、大小保护、原子替换；
 * - **宽松字段**：`messages` / `steps` / `modelSharingPolicy` 用 `unknown` 承载，
 *   避免 shared 层反向依赖 ChatPage 的 Message / AnalysisStep 类型；
 * - **向前兼容**：未知顶层字段原样保留；`version` 固定为 1（写入时由 store 强制）；
 * - **API Key 不入会话**：store 递归剔除键名含 apiKey / secret / password 等的字段（见 sessionStore.ts）。
 */

/** 会话文件格式版本（当前唯一支持的版本） */
export const SESSION_SNAPSHOT_VERSION = 1 as const

/** 父目录中的会话文件名（由 `createSessionStore(dir)` 拼接） */
export const SESSION_FILE_NAME = 'session-v1.json'

/** 数据集标识：用于恢复时判断「当前数据是否仍是上次那份」（指纹算法见 renderer datasetFingerprint.ts） */
export interface SessionDatasetRef {
  name: string
  fingerprint: string
}

/**
 * 会话内容（可被 patch 的部分）。
 * 已知字段给出显式类型，同时保留 `[key: string]: unknown` 以容纳未来字段。
 */
export interface SessionData {
  /** 上次停留的页面标识（Lead 自定义，如 'chat' / 'wizard' / 'data'） */
  currentPage?: string
  /** ChatPage 的消息列表（原样 JSON 序列化；建议 Lead 裁剪超长 rCode / 大结果后再 patch） */
  messages?: unknown[]
  /** AnalysisStepsContext 的步骤列表（原样 JSON 序列化） */
  steps?: unknown[]
  /** 当前数据集标识；无数据时为 null 或省略 */
  dataset?: SessionDatasetRef | null
  /** 模型外发策略（T100 的 policy 对象；store 不解释其结构） */
  modelSharingPolicy?: unknown
  /** 其余未知字段原样保留 */
  [key: string]: unknown
}

/** 完整快照：`version` 与 `savedAt` 由 store 维护，patch 不能覆盖 */
export interface SessionSnapshot extends SessionData {
  version: typeof SESSION_SNAPSHOT_VERSION
  /** ISO 8601 时间戳；每次成功 patch 由 store 更新（测试可注入时钟） */
  savedAt: string
}

/**
 * 顶层补丁：只做**顶层浅合并**（`messages` / `steps` 等整体替换，不做深合并）。
 * - 值为 `undefined` 的键视为「不修改」（不会删除已有字段）；
 * - 值为 `null` 的键会写入 `null`（例如 `dataset: null` 表示清空数据标识）；
 * - `version` / `savedAt` 会被 store 忽略并强制重写。
 */
export type SessionPatch = Partial<SessionData>

/** `session:load` 的返回：没有会话 / 文件损坏 / 读写失败时返回 null（不抛异常） */
export type SessionLoadResult = SessionSnapshot | null

/** `session:patch` 的返回；失败时 error 为中文可读原因，旧文件保持有效 */
export interface SessionPatchResult {
  ok: boolean
  error?: string
}

/** `session:clear` 的返回 */
export interface SessionClearResult {
  ok: boolean
  error?: string
}

/**
 * 默认的会话保存上限（字节，UTF-8 序列化后的 JSON 长度）。
 * 超过上限时 `patch` 返回 `{ ok: false, error }` 且**不写盘**（旧文件保持有效）；
 * `load` 遇到超过上限的文件按损坏处理（备份为 `session-v1.corrupt-*.json` 后返回 null）。
 */
export const MAX_SESSION_BYTES = 100 * 1024 * 1024
