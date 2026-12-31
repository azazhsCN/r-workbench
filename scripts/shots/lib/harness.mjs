/**
 * v0.3.8 / T113：真实 Electron + CDP 走查脚本公共工具。
 *
 * 设计目标（对应 DEVELOPMENT_PLAN §7 T113）：
 *   - **不改产品源码**：以 `--remote-debugging-port` 启动构建产物（out/），通过 CDP 驱动真实渲染进程；
 *   - **不碰用户真实配置**：每次运行创建独立临时 `--user-data-dir`，结束自动删除（`--keep-user-data` 可保留）；
 *   - **不联网 / 不写真实 Key**：AI 用例在页面内替换 `window.fetch`（`installAiFetchMock`），
 *     所有请求只落到内存里的 mock，请求体/请求头可被断言；API Key 固定使用假的 `sk-mock-key`；
 *   - **失败可排错**：断言逐条打印，失败时保留截图与 Electron 日志路径；退出码非 0；
 *   - **可参数化**：Electron 路径、端口、user-data-dir、超时倍率、输出目录均可用 CLI/环境变量指定
 *     （Linux CI 走 xvfb-run，见 `.github/workflows/ci.yml` 的 `ui-smoke` job）。
 *
 * 本文件只含工具与 v0.3.8 的通用操作（导航 / 加载示例 / 向导操作 / fetch mock / 会话文件读取），
 * 具体断言留在各 `verify-*.mjs`，便于按稳定性拆分与单独运行。
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** 仓库根目录（scripts/shots/lib → 仓库根） */
export const ROOT = path.resolve(HERE, '..', '..', '..')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 侧栏导航顺序（Sidebar.tsx 的 navItems；用索引而不是文案，避免语言差异） */
export const NAV_INDEX = { welcome: 0, chat: 1, wizard: 2, data: 3, settings: 4 }
/** 各页面根元素 class */
export const PAGE_ROOT = {
  welcome: '.welcome-page',
  chat: '.chat-page',
  wizard: '.wizard-page',
  data: '.data-page',
  settings: '.settings-page'
}

/** 首次外发告知的 localStorage 键（与 services/modelSharing.ts 保持一致） */
export const EGRESS_NOTICE_KEY = 'rworkbench_model_egress_notice_v1'
export const SHARING_STORAGE_KEY = 'rworkbench_model_sharing'

function camelFlag(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
}

/**
 * 解析 `--flag value` / `--flag`（布尔）。支持 `--electron`、`--port`、`--user-data-dir`、
 * `--out`、`--keep-user-data`、`--scale`、`--no-screenshots`、`--help`。
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      out._.push(arg)
      continue
    }
    const key = camelFlag(arg.slice(2))
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next
      i++
    } else {
      out[key] = true
    }
  }
  return out
}

export function usage(scriptName, extra = '') {
  return [
    `用法：node scripts/shots/${scriptName} [选项]`,
    '',
    '选项：',
    '  --electron <path>         Electron 可执行文件（默认 node_modules/electron/dist/electron[.exe]，或环境变量 RWB_ELECTRON）',
    '  --port <n>                固定 CDP 端口（默认自动选空闲端口）',
    '  --user-data-dir <dir>     指定 user-data-dir（默认每次新建临时目录；脚本自动清理自己创建的目录）',
    '  --out <dir>               截图 / Electron 日志输出目录（默认系统临时目录下 rwb-shots/<脚本>-<时间戳>）',
    '  --scale <n>               等待超时倍率（默认 1；CI 可设 2；或环境变量 RWB_TIMEOUT_SCALE）',
    '  --keep-user-data          结束后保留临时 user-data-dir（排错用）',
    '  --no-screenshots          不截图（仍保留日志）',
    '  --help                    显示本帮助',
    extra ? `\n${extra}` : ''
  ]
    .filter((line) => line !== undefined)
    .join('\n')
}

export function resolveElectronPath(explicit) {
  const exe = process.platform === 'win32' ? 'electron.exe' : 'electron'
  const candidate = explicit || process.env.RWB_ELECTRON || path.join(ROOT, 'node_modules', 'electron', 'dist', exe)
  const resolved = path.resolve(candidate)
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `未找到 Electron 可执行文件：${resolved}\n` +
        '请先运行 `npm ci`（或 `npm install`），或用 --electron / RWB_ELECTRON 指定路径。'
    )
  }
  return resolved
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(data))
        } catch (error) {
          reject(error)
        }
      })
    })
    req.setTimeout(2000, () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/** 兼容 Windows 终止整棵进程树（Electron 会拉起 GPU/渲染/R 子进程） */
function killTree(child) {
  if (!child || child.exitCode !== null) return
  try {
    child.kill()
  } catch {
    /* 已退出 */
  }
}

function forceKillTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      /* 忽略 */
    }
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      /* 忽略 */
    }
  }
}

/** 极简 CDP 客户端（WebSocket 用 Node 24 自带的全局 WebSocket） */
class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 0
    this.pending = new Map()
    this.listeners = new Set()
    ws.addEventListener('message', (event) => {
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        return
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(`CDP ${msg.error.code ?? ''} ${msg.error.message ?? JSON.stringify(msg.error)}`))
        else resolve(msg.result)
        return
      }
      for (const listener of this.listeners) {
        try {
          listener(msg)
        } catch {
          /* 事件监听失败不影响主流程 */
        }
      }
    })
  }

  onEvent(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  send(method, params = {}) {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }
}

/** 对页面做一次求值；`fn` 可以是函数（可带可序列化参数）或原始表达式字符串 */
function normalizeExpression(fn, args) {
  if (typeof fn === 'string') return fn
  const serialized = args.map((arg) => JSON.stringify(arg)).join(', ')
  return `(${fn.toString()})(${serialized})`
}

/** 带 CDP 的页面对象：封装求值 / 等待 / 点击 / 输入 / 截图 */
export class Page {
  constructor({ cdp, ws, outDir, label, timeoutScale, screenshots }) {
    this.cdp = cdp
    this.ws = ws
    this.outDir = outDir
    this.label = label || 'main'
    this.timeoutScale = timeoutScale || 1
    this.screenshots = screenshots
    this.captureScreenshots = true
    this.shotSeq = 0
    this.exceptions = []
    this.consoleErrors = []
    cdp.onEvent((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.exceptions.push(d?.exception?.description || d?.text || 'unknown exception')
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push(
          (msg.params.args || [])
            .map((a) => a.value ?? a.description ?? '')
            .join(' ')
            .slice(0, 500)
        )
      }
    })
  }

  /** 超时倍率（CI 较慢时由 --scale 放大） */
  scaled(ms) {
    return Math.max(1, Math.round(ms * this.timeoutScale))
  }

  async ev(fn, ...args) {
    const expression = normalizeExpression(fn, args)
    const result = await this.cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    })
    if (result.exceptionDetails) {
      const d = result.exceptionDetails
      throw new Error(
        `页面求值异常：${d.exception?.description || d.text || 'unknown'}${d.url ? ` @ ${d.url}:${d.lineNumber}` : ''}`
      )
    }
    return result.result?.value
  }

  /** 页面是否完成首屏挂载 */
  async waitAppReady(timeoutMs = 30000) {
    await this.waitFor(
      () => {
        const layout = document.querySelector('.app-layout')
        const navs = document.querySelectorAll('.sidebar .nav-item')
        return Boolean(layout && layout.getClientRects().length > 0 && navs.length >= 5)
      },
      { label: '应用首屏挂载', timeout: this.scaled(timeoutMs) }
    )
    await sleep(250)
  }

  async reload() {
    await this.cdp.send('Page.reload', { ignoreCache: false })
    await sleep(400)
    await this.waitAppReady()
  }

  /**
   * 轮询直到 `predicate` 为真；返回其真值。
   * `predicate` 可为函数（配合 `args`）或原始布尔表达式；求值异常（如元素尚未出现）按 false 继续等。
   */
  async waitFor(predicate, { args = [], timeout = 10000, interval = 150, label = 'condition' } = {}) {
    const expression = normalizeExpression(predicate, args)
    const deadline = Date.now() + this.scaled(timeout)
    let lastError = null
    while (Date.now() < deadline) {
      try {
        const result = await this.cdp.send('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise: true,
          userGesture: true
        })
        if (!result.exceptionDetails && result.result?.value) return result.result.value
        if (result.exceptionDetails) lastError = result.exceptionDetails.text || 'exception'
      } catch (error) {
        lastError = error
      }
      await sleep(interval)
    }
    throw new Error(`等待超时（${label}，${Math.round(this.scaled(timeout) / 1000)}s）${lastError ? `：${lastError}` : ''}`)
  }

  async waitForAbsent(predicate, options = {}) {
    const expression = normalizeExpression(predicate, options.args || [])
    const deadline = Date.now() + this.scaled(options.timeout ?? 10000)
    while (Date.now() < deadline) {
      const result = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (!result.exceptionDetails && !result.result?.value) return true
      await sleep(options.interval ?? 150)
    }
    throw new Error(`等待元素消失超时（${options.label ?? 'absent'}）`)
  }

  /** 仅返回**当前可见**元素（`display:none` 的保活页面不算）的 innerText */
  async text(selector) {
    return this.ev((sel) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0)
      return el ? el.innerText || '' : ''
    }, selector)
  }

  /** 所有匹配元素的 innerText（含隐藏页面；用于检查保活页面状态） */
  async textContent(selector) {
    return this.ev((sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent || '').join('\n'), selector)
  }

  async count(selector, { visibleOnly = true } = {}) {
    return this.ev(
      (sel, vis) => {
        const all = [...document.querySelectorAll(sel)]
        return vis ? all.filter((e) => e.getClientRects().length > 0).length : all.length
      },
      selector,
      visibleOnly
    )
  }

  async isVisible(selector) {
    return this.ev((sel) => {
      const el = document.querySelector(sel)
      return Boolean(el && el.getClientRects().length > 0)
    }, selector)
  }

  /** 按选择器点击第一个可见元素；返回是否点到 */
  async click(selector) {
    const clicked = await this.ev((sel) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0)
      if (!el) return false
      el.click()
      return true
    }, selector)
    return clicked
  }

  /**
   * 在 `scope`（可见页面/弹窗）内按文案点击元素。
   * 默认包含匹配（按钮常带 emoji 前缀）；`exact: true` 时做 trim 后全等。
   */
  async clickByText(scope, text, { exact = false, tags = 'button,[role=button]', nth = 0 } = {}) {
    const clicked = await this.ev(
      (scopeSel, wanted, exactMatch, tagSel, index) => {
        const roots = [...document.querySelectorAll(scopeSel)].filter((e) => e.getClientRects().length > 0)
        if (roots.length === 0) return false
        const root = roots[0]
        const els = [...root.querySelectorAll(tagSel)].filter((e) => e.getClientRects().length > 0)
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim()
        const matches = els.filter((e) => {
          const t = norm(e.innerText)
          return exactMatch ? t === norm(wanted) : t.includes(norm(wanted))
        })
        const target = matches[index]
        if (!target) return false
        target.click()
        return true
      },
      scope,
      text,
      exact,
      tags,
      nth
    )
    return clicked
  }

  /** 用原生 setter 写入受控 textarea/input，并派发 input 事件（触发 React onChange） */
  async setValue(selector, value) {
    const ok = await this.ev(
      (sel, val) => {
        const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0)
        if (!el) return false
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
        if (!setter) return false
        setter.call(el, val)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return true
      },
      selector,
      value
    )
    if (!ok) throw new Error(`未找到可输入元素：${selector}`)
    await sleep(120)
  }

  /** 截图（默认写到 outDir；失败时也会被 finish() 调用） */
  async screenshot(name) {
    if (!this.captureScreenshots) return null
    try {
      const { data } = await this.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      const safe = String(name).replace(/[^\w.-]+/g, '-')
      const file = path.join(this.outDir, `${this.label}-${safe}.png`)
      fs.writeFileSync(file, Buffer.from(data, 'base64'))
      this.screenshots.push(file)
      this.shotSeq += 1
      return file
    } catch {
      return null
    }
  }

  async close() {
    try {
      this.ws?.close()
    } catch {
      /* 忽略 */
    }
  }
}

/**
 * 走查运行器：创建临时 user-data-dir 与输出目录、管理 Electron 进程、记录断言、汇总退出码。
 */
export class Runner {
  constructor(name, argv = process.argv.slice(2)) {
    this.name = name
    this.args = parseArgs(argv)
    if (this.args.help) {
      console.log(usage(name))
      process.exit(0)
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    this.outDir = path.resolve(
      typeof this.args.out === 'string'
        ? this.args.out
        : path.join(os.tmpdir(), 'rwb-shots', `${name}-${stamp}`)
    )
    fs.mkdirSync(this.outDir, { recursive: true })
    const createdUserData = !this.args.userDataDir
    this.userDataDir = this.args.userDataDir
      ? path.resolve(this.args.userDataDir)
      : fs.mkdtempSync(path.join(os.tmpdir(), `rwb-${name}-`))
    this.createdUserData = createdUserData
    this.keepUserData = Boolean(this.args.keepUserData)
    this.timeoutScale = Number(this.args.scale || process.env.RWB_TIMEOUT_SCALE || 1) || 1
    this.electronPath = resolveElectronPath(typeof this.args.electron === 'string' ? this.args.electron : undefined)
    this.screenshots = []
    this.checks = []
    this.children = []
    this.logs = []
    this.currentPage = null
    this.currentChild = null
    this.startedAt = Date.now()
  }

  header(lines = []) {
    console.log(`\n=== ${this.name} ===`)
    console.log(`Electron: ${this.electronPath}`)
    console.log(`user-data-dir: ${this.userDataDir}${this.createdUserData ? '（临时，结束自动清理）' : ''}`)
    console.log(`输出目录: ${this.outDir}`)
    for (const line of lines) console.log(line)
    console.log('')
  }

  section(title) {
    console.log(`\n── ${title} ──`)
  }

  /** 超时倍率（与 Page.scaled 一致；CI 较慢时由 --scale 放大） */
  scaled(ms) {
    return Math.max(1, Math.round(ms * this.timeoutScale))
  }

  /** 记录一条断言；失败不中断（由脚本决定是否继续），最终 exitCode=1 */
  check(label, condition, detail = '') {
    const ok = Boolean(condition)
    this.checks.push({ label, ok, detail })
    if (ok) {
      console.log(`  ✓ ${label}`)
    } else {
      console.log(`  ✗ ${label}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
    }
    return ok
  }

  /** 文本包含断言（打印截断后的实际文本片段，便于排错） */
  checkIncludes(label, haystack, needle, { absent = false } = {}) {
    const text = String(haystack ?? '')
    const has = text.includes(needle)
    const ok = absent ? !has : has
    let detail = ''
    if (!ok) {
      if (absent) detail = `不应包含「${needle}」，实际文本片段：${clipText(text)}`
      else detail = `未找到「${needle}」；实际文本片段：${clipText(text)}`
    }
    return this.check(label, ok, detail)
  }

  /** 软失败：记录断言并抛错（用于后续步骤依赖的关键条件） */
  must(label, condition, detail = '') {
    const ok = this.check(label, condition, detail)
    if (!ok) throw new Error(`关键断言失败：${label}${detail ? ` — ${detail}` : ''}`)
    return ok
  }

  async launch({ label = 'main', userDataDir, extraArgs = [], logLabel } = {}) {
    const dataDir = userDataDir || this.userDataDir
    fs.mkdirSync(dataDir, { recursive: true })
    const port = this.args.port ? Number(this.args.port) : await findFreePort()
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${dataDir}`,
      '--no-sandbox',
      ...(process.platform === 'linux'
        ? ['--disable-gpu', '--disable-dev-shm-usage', '--password-store=basic']
        : []),
      ...extraArgs,
      '.'
    ]
    // 某些环境会预设 ELECTRON_RUN_AS_NODE，会让 electron.exe 按 Node 模式解析参数
    const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
    delete env.ELECTRON_RUN_AS_NODE
    console.log(`启动 Electron（${label}，端口 ${port}）…`)
    const child = spawn(this.electronPath, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.children.push(child)
    this.currentChild = child
    let log = ''
    child.stdout.on('data', (d) => (log += d))
    child.stderr.on('data', (d) => (log += d))
    this.logs.push({ label: logLabel || label, log: () => log })

    const deadline = Date.now() + 60000 * this.timeoutScale
    let target = null
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Electron 提前退出（code=${child.exitCode}）。日志：\n${clipText(log, 2500)}`)
      }
      try {
        const list = await getJson(`http://127.0.0.1:${port}/json/list`)
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        if (target) break
      } catch {
        /* 还没起来 */
      }
      await sleep(300)
    }
    if (!target) {
      throw new Error(`等待 CDP 目标超时（端口 ${port}）。日志：\n${clipText(log, 2500)}`)
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket 连接失败：${e?.message || 'error'}`)), {
        once: true
      })
    })
    const cdp = new CdpClient(ws)
    const page = new Page({
      cdp,
      ws,
      outDir: this.outDir,
      label,
      timeoutScale: this.timeoutScale,
      screenshots: this.screenshots
    })
    page.captureScreenshots = !this.args.noScreenshots
    this.currentPage = page
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    // 固定视口，截图/布局稳定（与 BrowserWindow 默认 1400x900 一致）
    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1400,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false
      })
    } catch {
      /* 某些平台不支持时忽略 */
    }
    await page.waitAppReady()
    return page
  }

  async stop({ label } = {}) {
    const page = this.currentPage
    const child = this.currentChild
    // 先尝试优雅关闭窗口（window-all-closed → app.quit），让 Chromium 把 localStorage/LevelDB 落盘；
    // 超时仍未退出再强杀（R 进程树由 main 的退出/取消逻辑负责清理）。
    if (child && child.exitCode === null && page) {
      try {
        await Promise.race([
          page.ev(() => {
            window.close()
            return true
          }),
          sleep(1500)
        ])
      } catch {
        /* 窗口关闭时目标可能立即断开，忽略 */
      }
      const graceful = await Promise.race([
        new Promise((resolve) => child.once('exit', () => resolve(true))),
        sleep(5000)
      ])
      if (!graceful) killTree(child)
    }
    if (page) await page.close()
    this.currentPage = null
    this.currentChild = null
    if (child) {
      if (child.exitCode === null) {
        const exited = await Promise.race([
          new Promise((resolve) => child.once('exit', () => resolve(true))),
          sleep(2000)
        ])
        if (!exited) forceKillTree(child)
      }
      // 等进程真正退出，避免同一 user-data-dir 第二次启动时撞上 SingletonLock
      const waitDeadline = Date.now() + 5000
      while (child.exitCode === null && Date.now() < waitDeadline) await sleep(100)
    }
    // 日志落盘（保留失败现场）
    for (const item of this.logs) {
      const file = path.join(this.outDir, `electron-${item.label}.log`)
      try {
        fs.writeFileSync(file, item.log())
      } catch {
        /* 忽略 */
      }
    }
    this.logs = []
    await sleep(300)
    if (label) console.log(`已停止 Electron（${label}）`)
  }

  /** 读取主进程写入的会话文件（T106）；不存在或损坏返回 null */
  readSession() {
    const file = path.join(this.userDataDir, 'session-v1.json')
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'))
    } catch {
      return null
    }
  }

  async waitSession(predicate, { label = '会话文件条件', timeout = 8000 } = {}) {
    const deadline = Date.now() + this.scaled(timeout)
    let last = null
    while (Date.now() < deadline) {
      last = this.readSession()
      try {
        if (last && predicate(last)) return last
      } catch {
        /* 继续等 */
      }
      await sleep(150)
    }
    throw new Error(`等待会话文件失败（${label}）；当前：${clipText(JSON.stringify(last), 500)}`)
  }

  async waitSessionFile({ label = '会话文件存在', timeout = 8000 } = {}) {
    return this.waitSession(() => true, { label, timeout })
  }

  /** 以与脚本相同的方式注入初始 localStorage（语言 / 告知确认 / mock AI 配置）并重载 */
  async prepare(page, { lang = 'zh-CN', ackNotice = false, ai = false } = {}) {
    await page.ev(
      (opts) => {
        localStorage.setItem('rworkbench_language', opts.lang)
        if (opts.ackNotice) {
          localStorage.setItem(
            'rworkbench_model_egress_notice_v1',
            JSON.stringify({ acknowledged: true, version: 1, at: Date.now() })
          )
        }
        if (opts.ai) {
          let current = {}
          try {
            current = JSON.parse(localStorage.getItem('rworkbench_settings') || '{}')
          } catch {
            current = {}
          }
          localStorage.setItem(
            'rworkbench_settings',
            JSON.stringify({
              ...current,
              aiProvider: 'openai',
              aiBaseUrl: 'http://mock.ai/v1',
              aiModel: 'mock-model',
              aiAutoRun: true
            })
          )
        }
      },
      { lang, ackNotice, ai }
    )
    if (ai) {
      const saved = await page.ev(async () => {
        return await window.api.config.saveApiKey('openai', 'sk-mock-key')
      })
      if (!saved || saved.success !== true) {
        throw new Error(`保存 mock API Key 失败：${JSON.stringify(saved)}`)
      }
    }
    await page.reload()
    await page.waitAppReady()
  }

  /** 汇总、清理、设置退出码；脚本 finally 中调用 */
  async finish() {
    // 若还有运行中的 Electron，先停掉
    if (this.currentChild || this.currentPage) await this.stop()
    const passed = this.checks.filter((c) => c.ok).length
    const failed = this.checks.filter((c) => !c.ok)
    console.log(`\n=== 结果：${passed} 通过 / ${failed.length} 失败（共 ${this.checks.length} 项）===`)
    if (failed.length > 0) {
      console.log('失败项：')
      for (const item of failed) console.log(`  ✗ ${item.label}${item.detail ? ` — ${item.detail}` : ''}`)
    }
    if (this.screenshots.length > 0) {
      console.log(`截图（${this.screenshots.length} 张）：${this.outDir}`)
    } else {
      console.log(`输出目录：${this.outDir}`)
    }
    const seconds = ((Date.now() - this.startedAt) / 1000).toFixed(1)
    console.log(`耗时：${seconds}s`)
    if (failed.length > 0) process.exitCode = 1
    if (this.createdUserData && !this.keepUserData) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
        console.log(`已清理临时 user-data-dir：${this.userDataDir}`)
      } catch {
        console.log(`清理临时 user-data-dir 失败（可手动删除）：${this.userDataDir}`)
      }
    } else {
      console.log(`保留 user-data-dir：${this.userDataDir}`)
    }
    return { passed, failed: failed.length, total: this.checks.length }
  }

  /** 统一处理脚本异常：截图失败现场 + 记录诊断 + 置退出码 */
  async handleFailure(page, error, label = 'unexpected-error') {
    const message = error?.stack || error?.message || String(error)
    console.error(`\n脚本异常：${message}`)
    if (page) {
      try {
        const file = await page.screenshot(`FAIL-${label}`)
        if (file) console.error(`失败截图：${file}`)
        if (page.exceptions.length > 0) console.error(`页面异常：${page.exceptions.slice(-3).join(' | ')}`)
      } catch {
        /* 截图失败不掩盖原始错误 */
      }
    }
    this.check(`脚本无未捕获异常（${label}）`, false, String(error?.message || error))
  }
}

export function clipText(text, max = 700) {
  const flat = String(text ?? '')
    .replace(/\r/g, '')
    .replace(/\n+/g, ' ¶ ')
  return flat.length > max ? `${flat.slice(0, max)}…（截断，共 ${flat.length} 字符）` : flat
}

/* ══════════════════════════════════════════════════════════════════════
 * 页面操作（与 v0.3.8 文案/结构对齐；文案变化时集中改这里）
 * ══════════════════════════════════════════════════════════════════════ */

/** 点击侧栏导航并等待对应页面可见 */
export async function gotoPage(page, id) {
  const idx = NAV_INDEX[id]
  const clicked = await page.ev((i) => {
    const btn = document.querySelectorAll('.sidebar .nav-item')[i]
    if (!btn) return false
    btn.click()
    return true
  }, idx)
  if (!clicked) throw new Error(`未找到侧栏导航项：${id}（index ${idx}）`)
  const root = PAGE_ROOT[id]
  await page.waitFor(
    (sel) => {
      const el = document.querySelector(sel)
      return Boolean(el && el.getClientRects().length > 0)
    },
    { args: [root], label: `页面可见：${id}` }
  )
  await sleep(250)
}

/** 等待应用检测到 R（聊天页状态栏显示 ✅ R <version>） */
export async function waitRDetected(page, timeout = 20000) {
  await page.waitFor(
    () => {
      const chat = document.querySelector('.chat-page')
      return Boolean(chat && /✅ R\s/.test(chat.textContent || ''))
    },
    { label: '检测到 R 环境', timeout }
  )
}

/** 等待 AI 配置生效（聊天页状态栏显示 ✅ 已配置） */
export async function waitAiConfigured(page, timeout = 15000) {
  await page.waitFor(
    () => {
      const chat = document.querySelector('.chat-page')
      const text = chat ? chat.textContent || '' : ''
      return text.includes('✅ 已配置') || text.includes('✅ Configured')
    },
    { label: 'AI 配置已加载', timeout }
  )
}

/**
 * 从首页加载示例数据（点击欢迎页示例卡片）。`name` 是中文示例名（默认语言 zh-CN）。
 * 加载后自动跳到向导页；若向导仍停留在旧结果/配置页，调用方需再调用 ensureWizardSelect。
 */
export async function loadSample(page, name, { waitName } = {}) {
  await gotoPage(page, 'welcome')
  await page.waitFor(
    () => {
      const w = document.querySelector('.welcome-page')
      return Boolean(w && w.getClientRects().length > 0 && w.querySelectorAll('.welcome-card').length >= 3)
    },
    { label: '首页示例卡片' }
  )
  const clicked = await page.ev((wanted) => {
    const cards = [...document.querySelectorAll('.welcome-page .welcome-card')]
    const card = cards.find((c) => (c.innerText || '').includes(wanted))
    if (!card) return false
    card.click()
    return true
  }, name)
  if (!clicked) throw new Error(`未找到示例数据卡片：${name}`)
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      return Boolean(w && w.getClientRects().length > 0)
    },
    { label: `示例数据「${name}」加载后跳到向导` }
  )
  const datasetName = waitName || `${name}.csv`
  await page.waitFor(
    (ds) => {
      const chat = document.querySelector('.chat-page')
      return Boolean(chat && (chat.textContent || '').includes(`✅ ${ds}`))
    },
    { args: [datasetName], label: `数据集已加载：${datasetName}` }
  )
  await sleep(300)
}

/** 在数据页通过「手动输入」导入一份临时 CSV（T111 的 2×2 低期望频数用例） */
export async function loadManualCsv(page, csvText, { datasetName = '手动输入数据' } = {}) {
  await gotoPage(page, 'data')
  const opened = await page.clickByText('.data-page', '手动输入', { exact: false })
  if (!opened) throw new Error('数据页未找到「手动输入」按钮')
  await page.waitFor(
    () => {
      const d = document.querySelector('.data-page')
      return Boolean(d && [...d.querySelectorAll('textarea')].some((t) => t.getClientRects().length > 0))
    },
    { label: '手动输入文本域出现' }
  )
  await page.setValue('.data-page textarea', csvText)
  const imported = await page.clickByText('.data-page', '导入', { exact: true })
  if (!imported) throw new Error('手动输入区未找到「导入」按钮')
  await page.waitFor(
    (ds) => {
      const chat = document.querySelector('.chat-page')
      return Boolean(chat && (chat.textContent || '').includes(`✅ ${ds}`))
    },
    { args: [datasetName], label: `手动数据已加载：${datasetName}` }
  )
  await sleep(300)
}

/** 确保向导处于「选择方法」步骤：若停在结果/配置页，点「重新分析 / 返回选择」 */
export async function ensureWizardSelect(page) {
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      return Boolean(w && w.getClientRects().length > 0)
    },
    { label: '向导页可见' }
  )
  const hasCards = async () => page.ev(() => document.querySelectorAll('.wizard-page .wizard-card').length > 0)
  if (await hasCards()) return
  // 结果页 → 「重新分析」；配置页 → 「返回选择」；执行中 → 等它出结果
  let clicked = await page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const btn = [...w.querySelectorAll('button')].find((b) =>
      /重新分析|返回选择|Re-?analyze|Back to select/i.test(b.innerText || '')
    )
    if (!btn) return ''
    btn.click()
    return (btn.innerText || '').trim()
  })
  if (!clicked) {
    // 执行中：等结果页出现再返回
    await page.waitFor(() => Boolean(document.querySelector('.wizard-page .step-card')), {
      label: '等待向导执行结束',
      timeout: 30000
    })
    clicked = await page.ev(() => {
      const w = document.querySelector('.wizard-page')
      const btn = [...w.querySelectorAll('button')].find((b) => /重新分析|Re-?analyze/i.test(b.innerText || ''))
      if (!btn) return ''
      btn.click()
      return (btn.innerText || '').trim()
    })
  }
  if (!clicked) throw new Error('向导页既无方法卡片，也找不到「重新分析 / 返回选择」按钮')
  await page.waitFor(() => document.querySelectorAll('.wizard-page .wizard-card').length > 0, {
    label: '向导返回方法选择'
  })
  await sleep(250)
}

/** 在向导选择方法卡片（按中文方法名精确匹配 `.wizard-card-name`） */
export async function wizardSelectMethod(page, methodName) {
  await ensureWizardSelect(page)
  const clicked = await page.ev((wanted) => {
    const cards = [...document.querySelectorAll('.wizard-page .wizard-card')]
    const card = cards.find((c) => (c.querySelector('.wizard-card-name')?.textContent || '').trim() === wanted)
    if (!card) return false
    card.click()
    return true
  }, methodName)
  if (!clicked) throw new Error(`未找到向导方法卡片：${methodName}`)
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      return Boolean(
        w && w.querySelectorAll('.var-section').length > 0 && /开始分析|Start Analysis/i.test(w.innerText || '')
      )
    },
    { label: `进入配置页：${methodName}` }
  )
  await sleep(200)
}

/**
 * 在向导配置页选择因变量 / 分组变量。
 * 因变量精确点击对应 `.var-tag`；分组变量在「选择分组变量」区块内点击。
 */
export async function wizardSelectVars(page, { vars = [], group } = {}) {
  for (const name of vars) {
    const clicked = await page.ev((wanted) => {
      const w = document.querySelector('.wizard-page')
      const sections = [...w.querySelectorAll('.var-section')]
      // 因变量区块：排除分组 / 相关系数类型区块
      const target = sections.find((s) => {
        const title = (s.querySelector('.var-section-title')?.textContent || '').trim()
        return !/分组|group(?:ing)?\s*variable|相关系数|correlation method/i.test(title)
      })
      if (!target) return false
      const tag = [...target.querySelectorAll('.var-tag')].find((t) => (t.textContent || '').trim() === wanted)
      if (!tag) return false
      tag.click()
      return true
    }, name)
    if (!clicked) throw new Error(`向导配置页未找到变量：${name}`)
    await sleep(180)
  }
  if (group) {
    const clicked = await page.ev((wanted) => {
      const w = document.querySelector('.wizard-page')
      const section = [...w.querySelectorAll('.var-section')].find((s) => {
        const title = (s.querySelector('.var-section-title')?.textContent || '').trim()
        return /分组|group(?:ing)?\s*variable/i.test(title)
      })
      if (!section) return false
      const tag = [...section.querySelectorAll('.var-tag')].find((t) => (t.textContent || '').trim() === wanted)
      if (!tag) return false
      tag.click()
      return true
    }, group)
    if (!clicked) throw new Error(`向导配置页未找到分组变量：${group}`)
    await sleep(180)
  }
}

/** 点击「开始分析」（等按钮可用后再点） */
export async function wizardStart(page) {
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      if (!w) return false
      const btn = [...w.querySelectorAll('button')].find((b) => /开始分析|Start Analysis/i.test(b.innerText || ''))
      return Boolean(btn && !btn.disabled && btn.getClientRects().length > 0)
    },
    { label: '「开始分析」按钮可用', timeout: 5000 }
  )
  const clicked = await page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const btn = [...(w?.querySelectorAll('button') || [])].find(
      (b) => b.getClientRects().length > 0 && /开始分析|Start Analysis/i.test(b.innerText || '')
    )
    if (!btn) return false
    btn.click()
    return true
  })
  if (!clicked) throw new Error('未找到「开始分析 / Start Analysis」按钮')
}

/** 等待向导结果页的步骤卡片出现，并返回其文本 */
export async function waitWizardResult(page, timeout = 30000) {
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      if (!w || w.getClientRects().length === 0) return false
      const card = w.querySelector('.step-card')
      return Boolean(card && card.getClientRects().length > 0)
    },
    { label: '向导结果步骤卡片', timeout }
  )
  await sleep(350)
  return page.text('.wizard-page .step-card')
}

/** 读取向导页配置区的 `[role=alert]` 文本（执行前检查面板） */
export async function wizardAlertText(page) {
  return page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const alerts = [...(w?.querySelectorAll('[role=alert]') || [])].filter((e) => e.getClientRects().length > 0)
    return alerts.map((e) => e.innerText || '').join('\n')
  })
}

/** 等待向导页出现「执行前检查」面板，返回其文本 */
export async function waitWizardPreconditionAlert(page, timeout = 10000) {
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      if (!w || w.getClientRects().length === 0) return false
      const alerts = [...w.querySelectorAll('[role=alert]')].filter((e) => e.getClientRects().length > 0)
      return alerts.some((a) => /执行前检查|Pre-check/i.test(a.innerText || ''))
    },
    { label: '向导执行前检查面板', timeout }
  )
  await sleep(200)
  return wizardAlertText(page)
}

/** 展开向导结果卡片的「原始 R 输出」details，返回其文本（T111 FISHER 检查等） */
export async function expandWizardRawOutput(page) {
  const opened = await page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const card = w?.querySelector('.step-card')
    if (!card) return false
    const details = [...card.querySelectorAll('details')].find((d) =>
      /原始 R 输出|Raw R output/i.test(d.querySelector('summary')?.innerText || '')
    )
    if (!details) return false
    details.open = true
    details.dispatchEvent(new Event('toggle', { bubbles: false }))
    return true
  })
  if (!opened) throw new Error('未找到步骤卡片的「原始 R 输出」折叠区')
  await sleep(200)
  return page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const card = w?.querySelector('.step-card')
    const details = [...(card?.querySelectorAll('details') || [])].find((d) =>
      /原始 R 输出|Raw R output/i.test(d.querySelector('summary')?.innerText || '')
    )
    return details ? details.innerText || '' : ''
  })
}

/** 展开向导结果卡片的「R 代码」details，返回其文本 */
export async function expandWizardRCode(page) {
  const opened = await page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const card = w?.querySelector('.step-card')
    if (!card) return false
    const details = [...card.querySelectorAll('details')].find((d) =>
      /R 代码（|R code \(/.test(d.querySelector('summary')?.innerText || '')
    )
    if (!details) return false
    details.open = true
    details.dispatchEvent(new Event('toggle', { bubbles: false }))
    return true
  })
  if (!opened) throw new Error('未找到步骤卡片的「R 代码」折叠区')
  await sleep(200)
  return page.ev(() => {
    const w = document.querySelector('.wizard-page')
    const card = w?.querySelector('.step-card')
    const details = [...(card?.querySelectorAll('details') || [])].find((d) =>
      /R 代码（|R code \(/.test(d.querySelector('summary')?.innerText || '')
    )
    return details ? details.innerText || '' : ''
  })
}

/* ══════════════════════════════════════════════════════════════════════
 * AI fetch mock（不联网、不消耗 token、不写真实 Key）
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 在页面内替换 `window.fetch`：
 *   - 仅允许 `http://mock.ai/`（其它 URL 直接拒绝，保证不会误打真实网络）；
 *   - 流式请求（body.stream === true）返回 SSE（`data: {...delta...}\n\n` + `data: [DONE]\n\n`），
 *     回复内容依次从 `__rwbAiMock.streamQueue` 取；
 *   - 非流式请求（结果解读 `ai.chat`）返回 `{choices:[{message:{content: interpretReply}}]}`；
 *   - 每个请求的 url / body / headers 记录在 `window.__rwbAiMock.requests`，供断言。
 *
 * 必须在页面加载后、首次发送前调用（T100 流程里在 reload 之后调用一次即可）。
 */
export async function installAiFetchMock(page, { interpretReply = 'MOCK_INTERPRETATION: 这是 mock 结果解读。' } = {}) {
  await page.ev(
    function installMock(interpretDefault) {
      if (window.__rwbAiMock && window.__rwbAiMock.installed) return
      const mock = {
        installed: true,
        requests: [],
        unexpected: [],
        streamQueue: [],
        defaultStreamReply: 'MOCK_DEFAULT_REPLY',
        interpretReply: interpretDefault,
        clear() {
          this.requests.length = 0
        }
      }
      window.__rwbAiMock = mock
      window.fetch = async function mockFetch(url, init = {}) {
        const urlStr = String(url)
        let body = null
        try {
          body = init.body ? JSON.parse(String(init.body)) : null
        } catch {
          body = init.body ?? null
        }
        const record = {
          index: mock.requests.length,
          url: urlStr,
          method: init.method || 'GET',
          stream: Boolean(body && body.stream === true),
          model: body?.model ?? null,
          messages: Array.isArray(body?.messages) ? body.messages : [],
          rawBody: typeof init.body === 'string' ? init.body : null,
          headers: { ...(init.headers || {}) },
          time: Date.now()
        }
        mock.requests.push(record)
        if (!urlStr.startsWith('http://mock.ai/')) {
          mock.unexpected.push(urlStr)
          throw new TypeError(`RWB mock 阻断了非 mock 请求：${urlStr}`)
        }
        if (!record.stream) {
          return new Response(
            JSON.stringify({
              id: 'mock-chatcmpl',
              object: 'chat.completion',
              choices: [{ index: 0, message: { role: 'assistant', content: mock.interpretReply }, finish_reason: 'stop' }]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        let reply = mock.defaultStreamReply
        if (mock.streamQueue.length > 0) reply = mock.streamQueue.shift()
        else if (typeof mock.onStreamRequest === 'function') {
          const fromHandler = mock.onStreamRequest(record)
          if (typeof fromHandler === 'string') reply = fromHandler
        }
        const encoder = new TextEncoder()
        const sse =
          'data: ' +
          JSON.stringify({ id: 'mock-chatcmpl', object: 'chat.completion.chunk', choices: [{ delta: { content: reply } }] }) +
          '\n\n' +
          'data: [DONE]\n\n'
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sse))
            controller.close()
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
        })
      }
    },
    interpretReply
  )
}

/** 向 mock 的流式回复队列追加一条（下一次 `stream:true` 请求使用） */
export async function mockQueueReply(page, text) {
  const queued = await page.ev((reply) => {
    const mock = window.__rwbAiMock
    if (!mock) return -1
    mock.streamQueue.push(reply)
    return mock.streamQueue.length
  }, text)
  if (queued < 0) throw new Error('AI fetch mock 尚未安装')
  return queued
}

export async function mockSetInterpretReply(page, text) {
  await page.ev((reply) => {
    const mock = window.__rwbAiMock
    if (mock) mock.interpretReply = reply
  }, text)
}

/** 读取 mock 已记录的请求（去掉超大字段以外的内容，保留完整 messages 供断言） */
export async function mockRequests(page) {
  return page.ev(() => {
    const mock = window.__rwbAiMock
    if (!mock) return []
    return mock.requests.map((r) => ({
      index: r.index,
      url: r.url,
      method: r.method,
      stream: r.stream,
      model: r.model,
      messages: r.messages,
      rawBody: r.rawBody,
      headers: r.headers,
      time: r.time
    }))
  })
}

export async function mockClearRequests(page) {
  await page.ev(() => {
    if (window.__rwbAiMock) window.__rwbAiMock.requests.length = 0
  })
}

export async function mockPendingQueue(page) {
  return page.ev(() => (window.__rwbAiMock ? window.__rwbAiMock.streamQueue.length : -1))
}

export async function mockUnexpected(page) {
  return page.ev(() => (window.__rwbAiMock ? [...window.__rwbAiMock.unexpected] : []))
}

/**
 * 取一条请求里的「数据上下文」系统消息（`aiService` 固定把它放在 system prompt 之后）。
 * 返回 `{ full, dataSummary }`：`dataSummary` 已去掉外层模板与追加的步骤摘要，
 * 便于直接断言数据画像/预览行/敏感列。
 */
export function extractDataContext(request) {
  const messages = Array.isArray(request?.messages) ? request.messages : []
  const systemMessages = messages.filter((m) => m && m.role === 'system')
  const full = systemMessages.length >= 2 ? String(systemMessages[1].content || '') : ''
  let dataSummary = full
  // 去掉固定模板前缀：`当前已加载的数据集信息：\n…`
  const prefixMatch = /^\s*[^\n]*\n/.exec(full)
  if (prefixMatch) dataSummary = full.slice(prefixMatch[0].length)
  // 步骤摘要由 ChatPage 追加在数据摘要之后（buildStepsContext 的固定抬头）
  const stepsIdx = dataSummary.indexOf('此前已执行的分析步骤')
  if (stepsIdx >= 0) dataSummary = dataSummary.slice(0, stepsIdx)
  // 步骤全部因敏感列被省略时，ChatPage 只追加一句说明（T100）：`（另有 N 个步骤因涉及敏感列未发送摘要）`
  // 它属于步骤摘要而非数据画像，切掉后再比较/断言数据上下文。
  const omittedIdx = dataSummary.search(/\n+（另有 \d+ 个步骤因涉及敏感列未发送摘要）/)
  if (omittedIdx >= 0) dataSummary = dataSummary.slice(0, omittedIdx)
  // 去掉模板结尾（“请基于这些数据生成分析代码…”）
  const tailIdx = dataSummary.indexOf('\n\n请基于这些数据生成分析代码')
  if (tailIdx >= 0) dataSummary = dataSummary.slice(0, tailIdx)
  return { full, dataSummary: dataSummary.trim() }
}

/** 取一条请求里最后一条 user 消息（用于识别本轮提问 / 解读 prompt） */
export function lastUserMessage(request) {
  const messages = Array.isArray(request?.messages) ? request.messages : []
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return String(messages[i].content || '')
  }
  return ''
}

/** 在 chat 页输入框输入并点击发送按钮（不按 Enter，避免键盘事件在无头环境中的不确定性） */
export async function chatSend(page, text) {
  await page.setValue('.chat-page textarea.chat-input', text)
  const clicked = await page.click('.chat-page .chat-send-btn')
  if (!clicked) throw new Error('未找到聊天发送按钮')
}

/** 等待 chat 页出现某条助手/用户消息（按文本包含） */
export async function waitChatContains(page, text, { timeout = 15000, label } = {}) {
  await page.waitFor(
    (wanted) => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes(wanted))
    },
    { args: [text], label: label || `聊天页出现「${text}」`, timeout }
  )
}

/** 读取 chat 页消息气泡文本列表 */
export async function chatMessages(page) {
  return page.ev(() =>
    [...document.querySelectorAll('.chat-page .chat-message')].map((m) => ({
      role: /assistant|user|system/.exec(m.className)?.[0] || '',
      text: m.innerText || ''
    }))
  )
}

/** 读取当前可见的步骤卡片文本列表（chat 或 wizard 页面内） */
export async function stepCardTexts(page, scope = '') {
  return page.ev((sel) => {
    const roots = sel ? [...document.querySelectorAll(sel)] : [document]
    const out = []
    for (const root of roots) {
      const cards = [...root.querySelectorAll('.step-card')].filter((e) => e.getClientRects().length > 0)
      for (const c of cards) out.push({ summary: c.querySelector('summary')?.innerText || '', text: c.innerText || '' })
    }
    return out
  }, scope)
}

/** 读取 mock 请求摘要（日志用，不含完整 messages） */
export function summarizeRequests(requests) {
  return requests.map((r) => {
    const data = extractDataContext(r)
    return {
      index: r.index,
      url: r.url,
      stream: r.stream,
      model: r.model,
      messages: r.messages.length,
      dataSummaryChars: data.dataSummary.length,
      lastUserChars: lastUserMessage(r).length
    }
  })
}
