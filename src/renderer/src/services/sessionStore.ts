/**
 * 渲染层会话持久化包装（v0.3.8 / T106）
 *
 * 只做一件事：把 preload 暴露的 `window.api.session` 包成**永不抛异常**的异步函数，
 * 供 App / ChatPage / AnalysisStepsContext 做启动恢复与 autosave。
 * 真正的合并、原子写、大小上限、敏感字段剔除都在主进程 `src/main/sessionStore.ts`。
 *
 * 契约：
 * - `loadSession()` → `SessionSnapshot | null`；无 preload API（浏览器回退 / 测试环境）、
 *   IPC 异常、返回值不是对象 → 一律返回 null（启动恢复不能因为存储问题把页面打崩）；
 * - `patchSession(patch)` → `{ ok, error? }`；失败不抛，`error` 为中文可读原因
 *   （无 API 时为 `SESSION_API_UNAVAILABLE_MESSAGE`）；
 * - `clearSession()` → `{ ok, error? }`；失败不抛。
 *
 * 典型用法（Lead 接线参考）：
 * ```ts
 * import { loadSession, patchSession, clearSession } from '../services/sessionStore'
 * // 启动：
 * const snap = await loadSession()   // 可能为 null
 * // 自动保存（顶层浅合并；messages / steps 整体替换）：
 * await patchSession({ currentPage: 'chat', messages, steps, dataset, modelSharingPolicy })
 * // 清空：
 * await clearSession()
 * ```
 * 注意：
 * - `patch` 是**顶层浅合并**，`modelSharingPolicy` 等嵌套对象需整体传入；
 * - 主进程会剔除 `apiKey / secret / password` 等敏感键，但**不要**把 API Key 放进 payload；
 * - 体积控制（裁剪长 R 代码 / 大结果）由调用方负责，主进程仅在超过 100MB 时拒绝写入。
 */

import type {
  SessionClearResult,
  SessionPatch,
  SessionPatchResult,
  SessionSnapshot
} from '@shared/session'

// 供页面直接 `import type { SessionSnapshot } from '../services/sessionStore'`
export type {
  SessionClearResult,
  SessionData,
  SessionDatasetRef,
  SessionLoadResult,
  SessionPatch,
  SessionPatchResult,
  SessionSnapshot
} from '@shared/session'

/** 无 preload 会话 API 时的统一错误文案（浏览器回退 / 旧 preload） */
export const SESSION_API_UNAVAILABLE_MESSAGE = '会话存储不可用'

interface SessionApi {
  load: () => Promise<SessionSnapshot | null>
  patch: (patch: SessionPatch) => Promise<SessionPatchResult>
  clear: () => Promise<SessionClearResult>
}

function getSessionApi(): SessionApi | null {
  if (typeof window === 'undefined') return null
  // 老版本 preload / 测试 stub 可能没有 session 字段 → 按可选处理
  const api = (window as unknown as { api?: { session?: Partial<SessionApi> } }).api
  const session = api?.session
  if (
    !session ||
    typeof session.load !== 'function' ||
    typeof session.patch !== 'function' ||
    typeof session.clear !== 'function'
  ) {
    return null
  }
  return session as SessionApi
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.length > 0) return message
  }
  return String(error)
}

/** 会话持久化是否可用（`window.api.session` 存在）。可选：页面据此决定是否启用 autosave */
export function isSessionStoreAvailable(): boolean {
  return getSessionApi() !== null
}

/**
 * 读取上次会话快照。任何失败都返回 null，不抛异常——启动恢复不应阻塞页面。
 */
export async function loadSession(): Promise<SessionSnapshot | null> {
  const api = getSessionApi()
  if (!api) return null
  try {
    const snapshot = await api.load()
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
    return snapshot
  } catch {
    return null
  }
}

/**
 * 保存补丁（顶层浅合并；`messages` / `steps` 等整体替换）。
 * 失败不抛异常：返回 `{ ok: false, error }`，旧会话文件由主进程保证不被破坏。
 */
export async function patchSession(patch: SessionPatch): Promise<SessionPatchResult> {
  const api = getSessionApi()
  if (!api) return { ok: false, error: SESSION_API_UNAVAILABLE_MESSAGE }
  try {
    const result = await api.patch(patch)
    if (!result || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
      return { ok: false, error: '会话保存失败：返回值异常' }
    }
    return result
  } catch (error) {
    return { ok: false, error: `会话保存失败：${errorMessage(error)}` }
  }
}

/**
 * 清空会话（主进程删除 `userData/session-v1.json`；损坏备份不删）。
 * 失败不抛异常：返回 `{ ok: false, error }`。
 */
export async function clearSession(): Promise<SessionClearResult> {
  const api = getSessionApi()
  if (!api) return { ok: false, error: SESSION_API_UNAVAILABLE_MESSAGE }
  try {
    const result = await api.clear()
    if (!result || typeof result !== 'object' || typeof (result as { ok?: unknown }).ok !== 'boolean') {
      return { ok: false, error: '清空会话失败：返回值异常' }
    }
    return result
  } catch (error) {
    return { ok: false, error: `清空会话失败：${errorMessage(error)}` }
  }
}
