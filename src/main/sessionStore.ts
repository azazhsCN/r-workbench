/**
 * 会话持久化存储（v0.3.8 / T106）
 *
 * 纯 Node 逻辑（不 import electron），`dir` 由调用方传入（生产环境 = `app.getPath('userData')`，
 * 测试 = 临时目录），因此可在 vitest 里直接测。
 *
 * 文件：`<dir>/session-v1.json`（本身即一个 JSON 对象，`version: 1`）。
 *
 * 行为契约：
 * - `load()`：返回 `SessionSnapshot | null`。文件不存在 / 损坏 / 结构不合法 / 超上限 → 返回 null，
 *   **不抛异常**；损坏文件会先被 rename 成 `session-v1.corrupt-<ts>.json`（超上限为 `session-v1.oversize-*`）
 *   备份保留，绝不静默删除。读取失败（权限等）也返回 null。
 * - `patch(patch)`：**顶层浅合并**（`messages` / `steps` 等整体替换；未知顶层字段保留），
 *   `version` 强制为 1，`savedAt` 更新为当前时间（`now` 可注入）。`patch` 里的 `version` / `savedAt`
 *   被忽略；值为 `undefined` 的键视为「不修改」；`null` 会写入。写盘失败 / 超上限时返回
 *   `{ ok: false, error }`，**旧文件保持原样**（先写同目录临时文件，再 rename 原子替换）。
 * - `clear()`：删除会话文件；文件本来就不存在也返回 `{ ok: true }`。
 * - **串行队列**：load / patch / clear 全部排队执行，避免并发 patch 互相覆盖（读-改-写丢更新）。
 * - **大小上限**：序列化后 UTF-8 JSON 超过 `maxBytes`（默认 100MB）→ patch 拒绝写盘；
 *   load 遇到超过上限的文件按损坏处理（备份后返回 null）。
 * - **API Key 不入会话**：patch 与 load 都会递归剔除键名匹配
 *   `apiKey / api_key / secret / password / passwd / accessToken / refreshToken / authorization / privateKey`
 *   （大小写不敏感、允许 `-`/`_` 分隔）的字段；`__proto__` 键会被丢弃。
 *   注意：这是**按键名**的防御，不扫描字符串值；调用方仍不应把密钥放进会话 payload。
 *   会话文件不是密钥存储——API Key 由 `config:saveApiKey` 走 safeStorage 单独保存。
 *
 * 边界：
 * - 合并是浅合并：`modelSharingPolicy` 等嵌套对象会被整体替换（调用方需传完整对象）；
 * - 不裁剪消息 / 步骤内容：体积控制由调用方（Lead 的 autosave 裁剪）负责，store 只做上限保护；
 * - 损坏备份不自动清理（保留现场，用户可手动删除）；`clear()` 只删主文件，不删备份；
 * - 文件权限：POSIX 下临时文件以 0600 写入后 rename（Windows 上忽略 mode）。
 */

import { mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  MAX_SESSION_BYTES,
  SESSION_FILE_NAME,
  SESSION_SNAPSHOT_VERSION,
  type SessionClearResult,
  type SessionPatchResult,
  type SessionSnapshot
} from '../shared/session'

export interface SessionStoreOptions {
  /** 上限（UTF-8 字节），默认 `MAX_SESSION_BYTES`（100MB）；测试可注入小值 */
  maxBytes?: number
  /** 时钟注入（测试用），默认 `() => new Date()` */
  now?: () => Date
}

export interface SessionStore {
  /** 会话文件的绝对路径（`<dir>/session-v1.json`） */
  readonly filePath: string
  load(): Promise<SessionSnapshot | null>
  patch(patch: unknown): Promise<SessionPatchResult>
  clear(): Promise<SessionClearResult>
}

/** 键名命中即递归剔除（API Key / 口令 / 令牌 / 授权 / 私钥） */
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token|authorization|private[_-]?key)/i

const CORRUPT_PREFIX = 'session-v1.corrupt-'
const OVERSIZE_PREFIX = 'session-v1.oversize-'

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.length > 0) return message
  }
  return String(error)
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === code)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * 递归剔除敏感键名与 `__proto__`。
 * - 数组逐项处理；普通对象逐键复制（跳过敏感键）；
 * - Date / Buffer 等非普通对象原样返回（交给 JSON.stringify；它们不会携带敏感键）；
 * - 不修改入参（返回新对象/新数组）。
 */
function stripSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripSensitive(item))
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      if (key === '__proto__') continue
      if (SENSITIVE_KEY_RE.test(key)) continue
      out[key] = stripSensitive(value[key])
    }
    return out
  }
  return value
}

function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/**
 * 创建会话存储。
 * @param dir 会话文件所在目录（生产环境传 `app.getPath('userData')`）
 */
export function createSessionStore(dir: string, options: SessionStoreOptions = {}): SessionStore {
  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : MAX_SESSION_BYTES
  const now = options.now ?? (() => new Date())
  const filePath = join(dir, SESSION_FILE_NAME)

  // 串行队列：load / patch / clear 都从这里过，保证「读-改-写」不会被并发 patch 打断。
  let tail: Promise<unknown> = Promise.resolve()
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** 把损坏 / 超上限文件改名备份（保留现场，不删除）。rename 失败时原文件留在原地。 */
  async function quarantine(kind: 'corrupt' | 'oversize'): Promise<void> {
    const prefix = kind === 'corrupt' ? CORRUPT_PREFIX : OVERSIZE_PREFIX
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const backup = join(dir, `${prefix}${suffix}.json`)
    try {
      await rename(filePath, backup)
    } catch {
      // 备份失败（权限 / 文件已不存在）：不影响「返回 null」的容错语义
    }
  }

  /**
   * 读取并校验当前快照。
   * - 不存在 → null；损坏 / 结构不合法 / 超上限 → 备份后 null；
   * - 其它 IO 错误（权限等）**抛出**：load 会吞掉返回 null，patch 则返回失败而不覆盖旧文件。
   */
  async function readSnapshot(): Promise<SessionSnapshot | null> {
    let info
    try {
      info = await stat(filePath)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return null
      throw error
    }
    if (!info.isFile()) {
      throw new Error('会话路径不是普通文件')
    }
    if (info.size > maxBytes) {
      await quarantine('oversize')
      return null
    }
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return null
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await quarantine('corrupt')
      return null
    }
    if (
      !isPlainRecord(parsed) ||
      parsed.version !== SESSION_SNAPSHOT_VERSION ||
      typeof parsed.savedAt !== 'string'
    ) {
      await quarantine('corrupt')
      return null
    }
    // 旧文件里如果混入了密钥字段，读出来之前也剔掉（纵深防御）
    const clean = stripSensitive(parsed) as Record<string, unknown>
    clean.version = SESSION_SNAPSHOT_VERSION
    clean.savedAt = parsed.savedAt
    return clean as unknown as SessionSnapshot
  }

  /** 原子写：先写同目录临时文件，再 rename 覆盖；失败时清理临时文件、旧文件不动 */
  async function writeAtomic(json: string): Promise<void> {
    await mkdir(dir, { recursive: true })
    const tmp = join(
      dir,
      `.${SESSION_FILE_NAME}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    )
    try {
      await writeFile(tmp, json, { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, filePath)
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {})
      throw error
    }
  }

  async function load(): Promise<SessionSnapshot | null> {
    try {
      return await enqueue(() => readSnapshot())
    } catch {
      return null
    }
  }

  async function patch(patchValue: unknown): Promise<SessionPatchResult> {
    return enqueue(async (): Promise<SessionPatchResult> => {
      try {
        if (!isPlainRecord(patchValue)) {
          return { ok: false, error: '无效的会话补丁：必须是普通对象' }
        }
        const current = await readSnapshot()

        // 1) 合并：顶层浅合并；忽略 version / savedAt / undefined / __proto__
        const merged: Record<string, unknown> = current ? { ...current } : {}
        for (const key of Object.keys(patchValue)) {
          if (key === 'version' || key === 'savedAt' || key === '__proto__') continue
          const value = patchValue[key]
          if (value === undefined) continue
          merged[key] = value
        }

        // 2) version / savedAt 只能由 store 维护
        const savedAt = now().toISOString()
        merged.version = SESSION_SNAPSHOT_VERSION
        merged.savedAt = savedAt

        // 3) 剔除敏感字段（顶层 + 嵌套 + 数组内对象）
        const clean = stripSensitive(merged) as Record<string, unknown>
        clean.version = SESSION_SNAPSHOT_VERSION
        clean.savedAt = savedAt

        // 4) 序列化 + 大小保护（不写盘即返回失败，旧文件保持有效）
        let json: string | undefined
        try {
          json = JSON.stringify(clean)
        } catch (error) {
          return { ok: false, error: `会话序列化失败：${errorMessage(error)}` }
        }
        if (typeof json !== 'string') {
          return { ok: false, error: '会话序列化失败：结果不是 JSON 文本' }
        }
        const bytes = Buffer.byteLength(json, 'utf8')
        if (bytes > maxBytes) {
          return {
            ok: false,
            error: `会话数据过大（${formatMb(bytes)}，上限 ${formatMb(maxBytes)}），本次未保存`
          }
        }

        // 5) 原子替换
        await writeAtomic(json)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: `会话保存失败：${errorMessage(error)}` }
      }
    })
  }

  async function clear(): Promise<SessionClearResult> {
    return enqueue(async (): Promise<SessionClearResult> => {
      try {
        await unlink(filePath)
        return { ok: true }
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return { ok: true }
        return { ok: false, error: `清空会话失败：${errorMessage(error)}` }
      }
    })
  }

  return { filePath, load, patch, clear }
}
