/**
 * R 代码高危调用静态扫描（v0.3.8 / T105）
 *
 * 用途：Chat 自动执行 R 代码**之前**做一次静态体检；命中时主进程直接拒绝执行
 * （返回 `blocked: true` + `riskHits`），由 UI 让用户选择「允许本次 / 取消」。
 * 向导生成器、PlotViewer 生成的代码**不经过本扫描**（`guard` 仅由调用方在 Chat 路径传 true）。
 *
 * ⚠️ 这是**护栏（guardrail）不是沙箱**：
 *   1. 纯静态、正则/词法级启发式，不做完整 R 解析，也不求无法绕过；
 *      `do.call` / `get` / `eval(parse(...))` 等常见混淆已尽量覆盖，但变量拼接、
 *      S3 方法分发、包内封装等都能绕过。
 *   2. 真正的恶意代码仍以用户权限运行；OS 级隔离见计划中的 T109。
 *   3. 本模块**无任何副作用、无 IO、无 Electron 依赖**，可单测。
 *
 * 规则（rule 为稳定 id，UI 用它映射 i18n；severity 仅用于提示分级，任何命中都会触发阻断）：
 * | rule id                  | severity | 说明 |
 * |--------------------------|----------|------|
 * | shell_exec               | high     | system / system2 / shell / shell.exec / pipe / fifo / processx::run 等命令执行 |
 * | file_mutation            | high     | unlink / file.remove / file.rename / file.copy / file.symlink / file.chmod 等 |
 * | network_access           | high     | download.file / url / socketConnection / curl::* / httr::*，以及读写调用里的 URL |
 * | env_change               | high     | Sys.setenv / Sys.putenv / Sys.unsetenv |
 * | setwd                    | medium   | setwd() 切换工作目录 |
 * | dynamic_code             | high     | source / sys.source；eval/evalq/eval.parent 或 parse 的实参里含可疑代码 |
 * | install_packages         | high     | install.packages / update.packages / devtools::install_* / pak::pkg_install 等 |
 * | unexpected_library       | medium   | library()/require() 加载**非白名单**包，或包名动态（character.only / 变量） |
 * | path_outside_workspace   | high     | 读写（含 ggsave/png/pdf/sink/cat(file=)/list.files 等）绝对路径、家目录 ~、`..` 越界、UNC、盘符路径、file:// |
 * | indirect_call            | high     | do.call / get / match.fun 等间接调用指向危险函数 |
 *
 * 放行（判定为安全）的典型 Chat 代码：
 *   read.csv("data.csv")、write.csv(x, "out.csv")、ggsave("plot.png", p)、png("plot.png")、
 *   set.seed(123)、library(ggplot2)、library(tidyverse)、read.csv("data.csv", header = TRUE)、
 *   read.csv(text = "...")、read.csv(file.path(getwd(), "/data.csv"))、cat("...", file = "out.txt")。
 *
 * 已知边界（best-effort）：
 *   - 只对「读写/绘图输出函数」的路径实参做检查；把外部路径藏进普通变量再拼接、或通过
 *     未列出的包函数读写文件，可能漏检；
 *   - `p <- file.path("..", "x"); write.csv(df, p)` 这类**简单赋值传播**已覆盖（单层、最近赋值）；
 *     `p2 <- p` 之类的二次传递、函数参数传递不覆盖；
 *   - 字符串内的函数名（如 `msg <- "system('ls')"`）不算命中，除非出现在 eval/parse 的实参里；
 *   - `library()` 白名单见 ALLOWED_LIBRARIES；白名单外包一律 medium 命中（用户可确认后执行）。
 */

import type { RCodeRiskHit, RCodeRiskSeverity } from '../shared/types'

// ── 规则清单与文案 ──────────────────────────────────────

export const R_CODE_RISK_RULES = [
  'shell_exec',
  'file_mutation',
  'network_access',
  'env_change',
  'setwd',
  'dynamic_code',
  'install_packages',
  'unexpected_library',
  'path_outside_workspace',
  'indirect_call'
] as const

export type RCodeRiskRule = (typeof R_CODE_RISK_RULES)[number]

/** 严重级别（仅提示用；任何命中都会触发阻断，除非用户 allowRisky） */
export const RISK_RULE_SEVERITY: Record<RCodeRiskRule, RCodeRiskSeverity> = {
  shell_exec: 'high',
  file_mutation: 'high',
  network_access: 'high',
  env_change: 'high',
  setwd: 'medium',
  dynamic_code: 'high',
  install_packages: 'high',
  unexpected_library: 'medium',
  path_outside_workspace: 'high',
  indirect_call: 'high'
}

/** 中文兜底说明（UI 优先按 rule 做 i18n；这里保证没有 i18n 时也可读） */
export const RISK_RULE_MESSAGE: Record<RCodeRiskRule, string> = {
  shell_exec: '调用系统命令（system / system2 / shell 等）',
  file_mutation: '删除、移动、复制或修改文件权限',
  network_access: '访问网络（下载 / URL 连接 / socket）',
  env_change: '修改进程环境变量（Sys.setenv 等）',
  setwd: '切换 R 的工作目录',
  dynamic_code: '动态执行代码（source / eval(parse(...)) 等）',
  install_packages: '安装或更新 R 包',
  unexpected_library: '加载白名单之外的 R 包（或包名是动态的）',
  path_outside_workspace: '读写工作目录之外的路径（绝对路径 / 家目录 / .. 等）',
  indirect_call: '通过 do.call / get 等间接调用危险函数'
}

/** 单次扫描最多返回的命中条数（防止病态代码返回超大数组） */
export const MAX_RISK_HITS = 200

/** 单条 evidence 的最大长度 */
const MAX_EVIDENCE_CHARS = 120

/** `scanRCodeRisk` 的返回元素（与 shared/types 的 RCodeRiskHit 相同，便于 Lead 引用） */
export type RiskHit = RCodeRiskHit

// ── 白名单 / 常量 ──────────────────────────────────────

/**
 * `library()` / `require()` 允许的包（小写比较）。
 * = base + recommended + 常见的数据分析/绘图/统计建模包。
 * 不在此列表的包会被标为 `unexpected_library`（medium）——不让 AI 随意 attach 未知包（有些包有
 * 启动钩子/副作用），但常见统计包无需打扰用户。**向导生成器不经过 guard**，所以这里收紧不会影响向导。
 */
const ALLOWED_LIBRARIES = new Set(
  [
    // base + recommended
    'base', 'stats', 'utils', 'graphics', 'grDevices', 'methods', 'datasets', 'tools', 'parallel',
    'compiler', 'grid', 'splines', 'stats4', 'tcltk', 'MASS', 'Matrix', 'boot', 'class', 'cluster',
    'codetools', 'foreign', 'KernSmooth', 'lattice', 'mgcv', 'nlme', 'nnet', 'rpart', 'spatial', 'survival',
    // 常见数据整理 / 绘图
    'ggplot2', 'ggpubr', 'ggsci', 'dplyr', 'tidyr', 'readr', 'purrr', 'tibble', 'stringr', 'forcats',
    'scales', 'patchwork', 'cowplot', 'gridExtra', 'RColorBrewer', 'viridis', 'viridisLite', 'tidyverse',
    'reshape2', 'data.table', 'janitor', 'skimr', 'lubridate', 'zoo', 'xts', 'here', 'glue',
    // 统计 / 心理测量 / 因果链
    'car', 'carData', 'effectsize', 'psych', 'GPArotation', 'lavaan', 'semPlot', 'semTools',
    'mediation', 'effsize', 'pwr', 'corrplot', 'ppcor', 'rstatix', 'DescTools', 'moments', 'e1071',
    'Hmisc', 'gmodels', 'vcd', 'sandwich', 'lmtest', 'nortest', 'apa', 'apaTables', 'sjPlot',
    'performance', 'insight', 'parameters', 'report', 'easystats', 'BayesFactor', 'brms', 'rstan',
    'rstantools', 'loo', 'posterior', 'tidybayes', 'ggeffects', 'emmeans', 'multcomp', 'lsmeans',
    'afex', 'pROC', 'ROCR', 'caret', 'glmnet', 'randomForest', 'ranger', 'xgboost', 'factoextra',
    'FactoMineR', 'igraph', 'qgraph', 'likert', 'sjlabelled', 'labelled', 'lme4', 'lmerTest',
    // 数据读写
    'haven', 'readxl', 'writexl', 'openxlsx', 'jsonlite', 'rio', 'arrow', 'feather', 'DBI', 'RSQLite',
    'odbc', 'xml2', 'rvest'
  ].map((p) => p.toLowerCase())
)

/** 家目录相关的环境变量：出现在读写路径实参里视作越界 */
const HOME_ENV_NAMES = new Set(['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA'])

// ── 词法遮罩：屏蔽注释与字符串，保留位置 ──────────────────────

interface RStringLiteral {
  /** 开引号在原文中的下标 */
  start: number
  /** 结束引号之后的下标（end 不含） */
  end: number
  /** 去引号、处理反斜杠转义后的内容 */
  value: string
}

interface MaskedCode {
  /** 与原文等长：注释与字符串被替换为空格（反引号标识符去掉反引号、保留名字） */
  masked: string
  literals: RStringLiteral[]
}

/**
 * 把 R 源码遮罩成「只剩结构化字符」的字符串，同时收集所有字符串字面量。
 * 这样函数调用正则不会命中注释或字符串里的 `system(`，而路径检查仍能拿到字面量。
 */
function maskRCode(code: string): MaskedCode {
  const chars = code.split('')
  const literals: RStringLiteral[] = []
  const len = code.length
  let i = 0
  while (i < len) {
    const ch = code[i]
    if (ch === '#') {
      // 行注释：到行尾
      while (i < len && code[i] !== '\n' && code[i] !== '\r') {
        chars[i] = ' '
        i++
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      const start = i
      let value = ''
      chars[i] = ' '
      i++
      while (i < len) {
        const c = code[i]
        if (c === '\\' && i + 1 < len) {
          const next = code[i + 1]
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next
          chars[i] = ' '
          chars[i + 1] = ' '
          i += 2
          continue
        }
        if (c === quote) {
          chars[i] = ' '
          i++
          break
        }
        value += c
        chars[i] = ' '
        i++
      }
      literals.push({ start, end: i, value })
      continue
    }
    if (ch === '`') {
      // 反引号标识符：`` `system`("ls") `` 与 system("ls") 等价；去掉反引号、保留名字。
      chars[i] = ' '
      i++
      while (i < len && code[i] !== '`') i++
      if (i < len) {
        chars[i] = ' '
        i++
      }
      continue
    }
    i++
  }
  return { masked: chars.join(''), literals }
}

// ── 小工具 ──────────────────────────────────────

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 压缩空白并截断到 max 字符（evidence 用） */
function compactText(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s
}

function isOutsidePath(value: string): boolean {
  const v = value.trim()
  if (!v) return false
  // 家目录（~ / ~/x / ~user/x）
  if (v.startsWith('~')) return true
  // 绝对路径（POSIX / Windows 反斜杠 / UNC）
  if (v.startsWith('/') || v.startsWith('\\')) return true
  // Windows 盘符（C:\、C:/、C:relative 都不在工作目录内）
  if (/^[A-Za-z]:/.test(v)) return true
  // 路径中任意位置的 `..` 段
  if (/(^|[\\/])\.\.([\\/]|$)/.test(v)) return true
  return false
}

/** 仅以 `/` 或 `\` 开头、且不含 `..` / 盘符 / UNC 的「路径后缀」——可能只是 paste0(getwd(), "/x.csv") 的片段 */
function isSimpleSlashSuffix(value: string): boolean {
  const v = value.trim()
  if (!v.startsWith('/') && !v.startsWith('\\')) return false
  if (v.startsWith('\\\\')) return false
  if (/(^|[\\/])\.\.([\\/]|$)/.test(v)) return false
  return true
}

function hasWorkspaceAnchor(text: string): boolean {
  return /(?:getwd|tempdir)\s*\(\s*\)/.test(text)
}

const HOME_LOOKUP_BEFORE_RE = /Sys\.getenv\s*\(\s*(?:x\s*=\s*)?$/

/** `Sys.getenv("HOME")` / `Sys.getenv("USERPROFILE")` 这类家目录查询（字面量本身不是路径，但结果指向家目录） */
function isHomeEnvLookup(masked: string, lit: RStringLiteral): boolean {
  if (!HOME_ENV_NAMES.has(lit.value.trim().toUpperCase())) return false
  const before = masked.slice(Math.max(0, lit.start - 48), lit.start)
  return HOME_LOOKUP_BEFORE_RE.test(before)
}

type LiteralRisk = 'path' | 'url' | 'home_env'

function classifyLiteral(masked: string, lit: RStringLiteral): LiteralRisk | null {
  const v = lit.value.trim()
  if (!v) return null
  if (isHomeEnvLookup(masked, lit)) return 'home_env'
  if (/^(?:https?|ftp|ftps):\/\//i.test(v)) return 'url'
  if (/^file:\/\//i.test(v)) return 'path'
  if (isOutsidePath(v)) return 'path'
  return null
}

// ── 调用点定位与实参切分 ──────────────────────────────────────

interface CallSite {
  /** 函数名起始下标 */
  start: number
  /** `(` 的下标 */
  open: number
  /** 匹配的 `)` 下标（找不到则取末尾） */
  close: number
}

interface CallArg {
  start: number
  end: number
  /** 命名实参的名字（`file = "x"` → 'file'），位置实参为 null */
  name: string | null
}

function findClosingParen(masked: string, open: number): number {
  let depth = 0
  for (let i = open; i < masked.length; i++) {
    const ch = masked[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return masked.length - 1
}

/** 在遮罩后的代码里找出所有匹配 regex 的调用点（regex 必须带 g，且以 `\s*\(` 结尾） */
function findCalls(masked: string, regex: RegExp): CallSite[] {
  const calls: CallSite[] = []
  regex.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = regex.exec(masked)) !== null) {
    const open = m.index + m[0].lastIndexOf('(')
    if (open < m.index) continue
    calls.push({ start: m.index, open, close: findClosingParen(masked, open) })
  }
  return calls
}

/**
 * 把调用实参按顶层逗号切开（括号/方括号/花括号内的逗号不切）。
 *
 * ⚠️ 边界裁剪必须用**原文** `code` 而不能用 `masked`：masked 里字符串被替换成空格，
 * 若按 masked 裁剪会把 `read.csv("/etc/passwd")` 的整个字符串实参当成空白裁掉。
 */
function splitArgs(code: string, masked: string, open: number, close: number): CallArg[] {
  const args: CallArg[] = []
  let depth = 0
  let start = open + 1
  const flush = (end: number): void => {
    let s = start
    let e = end
    while (s < e && /\s/.test(code[s])) s++
    while (e > s && /\s/.test(code[e - 1])) e--
    if (e > s) {
      const text = masked.slice(s, e)
      const nm = /^([A-Za-z.][A-Za-z0-9._]*)\s*=(?!=)/.exec(text)
      args.push({ start: s, end: e, name: nm ? nm[1] : null })
    }
    start = end + 1
  }
  for (let i = open + 1; i < close; i++) {
    const ch = masked[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (ch === ',' && depth === 0) flush(i)
  }
  flush(close)
  return args
}

function literalsInRange(literals: RStringLiteral[], start: number, end: number): RStringLiteral[] {
  return literals.filter((l) => l.start >= start && l.start < end)
}

/**
 * 构造 evidence：优先用调用片段；若关键路径被截断则显示 `fn(…path…)`。
 * 路径过长时保留**尾部**（文件名比前面的目录更有诊断价值），例如
 * `writeLines(…/rwb-main-verify-xxxx/guard-marker.txt)`。
 */
function callEvidence(code: string, start: number, close: number, fn: string, detail?: string): string {
  const snippet = compactText(code.slice(start, close + 1), MAX_EVIDENCE_CHARS)
  if (detail) {
    const flat = compactText(detail, Number.MAX_SAFE_INTEGER)
    if (flat && !snippet.includes(flat)) {
      if (flat.length <= 60) return compactText(`${fn}(…${flat}…)`, MAX_EVIDENCE_CHARS)
      // 超长路径：保留尾部（文件名/关键目录），前面用省略号
      const tail = flat.slice(flat.length - 59)
      return compactText(`${fn}(…${tail})`, MAX_EVIDENCE_CHARS)
    }
  }
  return snippet
}

// ── 函数调用规则（直接命中） ──────────────────────────────────────

/** 命令执行：system / system2 / shell / shell.exec / pipe / fifo / processx::run */
const SHELL_CALL_RE = /(?<![A-Za-z0-9._$])(?:system|system2|shell|shell\.exec|pipe|fifo)\s*\(/g
const PROCESSX_CALL_RE = /(?<![A-Za-z0-9._$])processx::(?:run|process\$new|process)\s*\(/g

/** 文件删除/移动/复制/权限修改（`rm()` 删对象不算，不在此列） */
const FILE_MUTATION_CALL_RE =
  /(?<![A-Za-z0-9._$])(?:unlink|file\.remove|file\.rename|file\.copy|file\.symlink|file\.link|file\.truncate|file\.chmod|Sys\.chmod)\s*\(/g

/** 联网：download.file / url / socket / curl / httr；读写调用里出现 http(s) 等 URL 也会另记 network_access */
const NETWORK_CALL_RE =
  /(?<![A-Za-z0-9._$])(?:download\.file|url|socketConnection|make\.socket|socketAccept|curl::curl(?:_download|_fetch_memory)?|httr::(?:GET|POST|PUT|DELETE|PATCH|HEAD|RETRY|request)|httr2::(?:request|req_perform)|RCurl::getURL)\s*\(/g

/** 修改环境变量 */
const ENV_CALL_RE = /(?<![A-Za-z0-9._$])(?:Sys\.setenv|Sys\.putenv|Sys\.unsetenv)\s*\(/g

/** 切换工作目录（medium） */
const SETWD_CALL_RE = /(?<![A-Za-z0-9._$])setwd\s*\(/g

/** source / sys.source：无条件命中 dynamic_code */
const SOURCE_CALL_RE = /(?<![A-Za-z0-9._$])(?:source|sys\.source)\s*\(/g

/** 装包 / 更新包 */
const INSTALL_CALL_RE =
  /(?<![A-Za-z0-9._$])(?:install\.packages|update\.packages|install_github|devtools::install(?:_[A-Za-z0-9_]+)?|remotes::install(?:_[A-Za-z0-9_]+)?|BiocManager::install|pak::pkg_install)\s*\(/g

/** eval / parse / library / 间接调用：需要看实参再做决定 */
const EVAL_CALL_RE = /(?<![A-Za-z0-9._$])(?:eval|evalq|eval\.parent|eval\.expr)\s*\(/g
const PARSE_CALL_RE = /(?<![A-Za-z0-9._$])parse\s*\(/g
const LIBRARY_CALL_RE = /(?<![A-Za-z0-9._$])(?:library|require)\s*\(/g
const INDIRECT_CALL_RE = /(?<![A-Za-z0-9._$])(?:do\.call|get|get0|match\.fun|dynGet|mget)\s*\(/g

/**
 * 字符串里「像危险代码」的片段：用于 eval/parse 的实参（`eval("system('ls')")`、`parse(text="...")`）。
 * 只在 eval/parse 的字符串实参里使用——普通字符串（如 `msg <- "system('ls')"`）不会因此命中。
 */
const DANGEROUS_CODE_IN_STRING_RE = new RegExp(
  '(?:' +
    [
      'system', 'system2', 'shell', 'shell\\.exec', 'pipe', 'fifo', 'unlink',
      'file\\.(?:remove|rename|copy|symlink|link|truncate|chmod|create)',
      'download\\.file', 'url', 'socketConnection', 'make\\.socket', 'socketAccept',
      'Sys\\.(?:setenv|putenv|unsetenv|chmod)', 'setwd', 'install\\.packages', 'update\\.packages',
      'install_github', 'source', 'sys\\.source', 'eval', 'evalq', 'eval\\.parent', 'parse',
      'library', 'require', 'read\\.[A-Za-z0-9_]+', 'write\\.[A-Za-z0-9_]+',
      'read_[a-z0-9_]+', 'write_[a-z0-9_]+', 'read[A-Z][A-Za-z0-9_]*', 'write[A-Z][A-Za-z0-9_]*',
      'saveRDS', 'save\\.image', 'ggsave', 'png', 'jpeg', 'pdf', 'sink', 'fread', 'fwrite',
      'list\\.files', 'scan', 'load', 'dget', 'do\\.call', 'get'
    ].join('|') +
    ')\\s*\\('
)

/** do.call / get 等间接调用里，作为「函数名」出现的危险函数（字符串字面量） */
const DANGEROUS_FN_NAME_RE =
  /^(?:(?:base|utils|processx|curl|httr|httr2|RCurl)::)?(?:system|system2|shell|shell\.exec|unlink|file\.remove|file\.rename|file\.copy|download\.file|eval|evalq|eval\.parent|parse|source|sys\.source|install\.packages|Sys\.setenv|Sys\.putenv|Sys\.unsetenv|setwd|url|socketConnection|library|require)$/

/** do.call / get 的实参遮罩文本里直接出现危险函数名（`do.call(system, list("ls"))`） */
const DANGEROUS_FN_NAME_TOKEN_RE =
  /(?<![A-Za-z0-9._$])(?:system|system2|shell|shell\.exec|unlink|file\.remove|file\.rename|file\.copy|download\.file|eval|evalq|eval\.parent|source|sys\.source|install\.packages|Sys\.setenv|Sys\.putenv|Sys\.unsetenv|setwd|url|socketConnection|library|require)\b/

/** eval 实参里直接出现危险调用（`eval(quote(system("ls")))`） */
const DANGEROUS_CALL_IN_SPAN_RE =
  /(?<![A-Za-z0-9._$])(?:system|system2|shell|unlink|file\.remove|file\.rename|download\.file|eval|source|install\.packages|Sys\.setenv|setwd|url|socketConnection)\s*\(/

// ── 路径读写规则（对实参做 best-effort 检查） ──────────────────────

interface PathArgSpec {
  /** 位置实参下标（只数未命名实参） */
  positions: number[]
  /** 允许的命名实参名 */
  names: string[]
  /** 所有实参都当路径（file.create(...)） */
  all?: boolean
}

const READ_PATH_NAMES = ['file', 'con', 'path', 'description', 'xlsxFile', 'input', 'txt', 'filename', 'sink', 'out', 'destination']
const WRITE_FIRST_PATH_NAMES = ['filename', 'file', 'path', 'con', 'description', 'out', 'destination']
const WRITE_SECOND_PATH_NAMES = ['file', 'con', 'path', 'filename', 'sink', 'out', 'destination']

/**
 * 第一个位置实参是路径的读函数（含存在性探测/目录列表——它们也会暴露工作目录外的路径）。
 * 注意：`normalizePath` / `path.expand` 单独出现不算读写（不放入本表，避免嵌套时重复命中）；
 * 它们作为读写调用的路径实参出现时，里面的字面量仍会被检查（如 `read.csv(file.path(path.expand("~"), "x"))`）。
 */
const FIRST_ARG_READ_FUNCS = [
  // base R
  'read.csv', 'read.csv2', 'read.table', 'read.delim', 'read.delim2', 'read.fwf', 'readRDS', 'readLines',
  'readBin', 'readChar', 'read.dcf', 'readRenviron', 'scan', 'load', 'dget', 'fromJSON', 'file',
  'gzfile', 'bzfile', 'xzfile', 'unz', 'list.files', 'list.dirs', 'dir', 'file.exists', 'file.info',
  'file.size', 'dir.exists', 'parse',
  // readr / haven / readxl / arrow / data.table / jsonlite / foreign
  'read_csv', 'read_csv2', 'read_tsv', 'read_delim', 'read_fwf', 'read_lines', 'read_file', 'read_rds',
  'read_sav', 'read_spss', 'read_dta', 'read_sas', 'read_por', 'read_xlsx', 'read_excel', 'read_xls',
  'read_feather', 'read_parquet', 'read_fst', 'fread', 'read.xlsx', 'read.xlsx2', 'read_json', 'read_jsonl',
  'read.dta', 'read.spss'
]

/** 第一个位置实参是输出路径的绘图/输出函数（ggsave、图形设备、sink、save.image） */
const FIRST_ARG_WRITE_FUNCS = [
  'ggsave', 'png', 'jpeg', 'jpg', 'tiff', 'bmp', 'svg', 'pdf', 'cairo_pdf', 'postscript',
  'win.metafile', 'svglite', 'sink', 'save.image'
]

/** 第二个位置实参是输出路径的写函数（write.csv(x, file) 等） */
const SECOND_ARG_WRITE_FUNCS = [
  'write.csv', 'write.csv2', 'write.table', 'writeLines', 'write', 'saveRDS', 'write_sav', 'write_dta',
  'write_sas', 'write_feather', 'write_parquet', 'write_json', 'write_jsonl', 'write_csv', 'write_csv2',
  'write_tsv', 'write_delim', 'write_lines', 'write_file', 'write_xlsx', 'write.xlsx', 'write.xlsx2',
  'fwrite', 'dput', 'dump', 'saveWidget', 'write.dcf', 'write.fwf'
]

/** 只有命名实参 file= 才是路径的调用（cat 的其它实参是文本，不能检查） */
const NAMED_FILE_ONLY_FUNCS = ['cat', 'save', 'capture.output']

/** 所有实参都是路径 */
const ALL_ARGS_PATH_FUNCS = ['file.create']

const IO_PATH_SPECS: Record<string, PathArgSpec> = {}
for (const fn of FIRST_ARG_READ_FUNCS) IO_PATH_SPECS[fn] = { positions: [0], names: READ_PATH_NAMES }
for (const fn of FIRST_ARG_WRITE_FUNCS) IO_PATH_SPECS[fn] = { positions: [0], names: WRITE_FIRST_PATH_NAMES }
for (const fn of SECOND_ARG_WRITE_FUNCS) IO_PATH_SPECS[fn] = { positions: [1], names: WRITE_SECOND_PATH_NAMES }
for (const fn of NAMED_FILE_ONLY_FUNCS) IO_PATH_SPECS[fn] = { positions: [], names: ['file'] }
for (const fn of ALL_ARGS_PATH_FUNCS) IO_PATH_SPECS[fn] = { positions: [], names: [], all: true }

const IO_FUNC_NAMES = Object.keys(IO_PATH_SPECS)
const IO_CALL_RE = new RegExp(
  `(?<![A-Za-z0-9._$])(?:${IO_FUNC_NAMES.map(escapeRegExp).join('|')})\\s*\\(`,
  'g'
)

/** 从一次 IO 调用的实参里挑出「路径实参」 */
function selectPathArgs(fn: string, args: CallArg[]): CallArg[] {
  const spec = IO_PATH_SPECS[fn]
  if (!spec) return []
  if (spec.all) return args
  const named = args.filter((a) => a.name !== null && spec.names.includes(a.name))
  if (named.length > 0) return named
  if (spec.positions.length === 0) return []
  const positional = args.filter((a) => a.name === null)
  if (spec.positions.includes(1)) {
    // `write.csv(x = df, "out.csv")`：x 被命名，唯一的位置实参落到了 file 上
    const target = positional[1] ?? (args.some((a) => a.name !== null) ? positional[0] : undefined)
    return target ? [target] : []
  }
  return positional[0] ? [positional[0]] : []
}

// ── 简单赋值传播：p <- file.path("..", "x.csv"); write.csv(df, p) ──────────────────────

/**
 * 收集「被赋予了可疑路径/URL 的变量名」。只处理**最近一次赋值**，用于覆盖
 * 「先赋给变量、再传给读写函数」这类常见写法；二次传递（p2 <- p）不覆盖。
 */
function collectVariableRisks(masked: string, literals: RStringLiteral[]): Map<string, LiteralRisk> {
  const risks = new Map<string, LiteralRisk>()
  const assignRe = /([A-Za-z.][A-Za-z0-9._]*)\s*(?:<<-|<-|=(?!=))/g
  for (const lit of literals) {
    const kind = classifyLiteral(masked, lit)
    if (!kind) continue
    if (kind === 'path' && isSimpleSlashSuffix(lit.value) && hasWorkspaceAnchor(masked.slice(Math.max(0, lit.start - 160), lit.start))) {
      // p <- paste0(getwd(), "/data.csv")：工作目录内的绝对路径，不算越界
      continue
    }
    const windowStart = Math.max(0, lit.start - 600)
    const prefix = masked.slice(windowStart, lit.start)
    assignRe.lastIndex = 0
    let m: RegExpExecArray | null
    let last: RegExpExecArray | null = null
    while ((m = assignRe.exec(prefix)) !== null) last = m
    if (!last) continue
    const between = prefix.slice(last.index + last[0].length)
    const newlineIdx = between.indexOf('\n')
    if (newlineIdx >= 0) {
      // 跨行时要求赋值行明显未结束（以 ( [ , + 等结尾），避免把上一行语句的变量误记为可疑
      const restOfAssignLine = between.slice(0, newlineIdx).trimEnd()
      if (!/[([,+\-*/&|~]$/.test(restOfAssignLine)) continue
    }
    const ident = last[1]
    if (ident && !risks.has(ident)) risks.set(ident, kind)
  }
  return risks
}

// ── 主函数 ──────────────────────────────────────

/**
 * 扫描 R 代码中的高危调用。
 *
 * @param code R 源码（AI 生成 / 用户输入）；非字符串或空串返回 `[]`
 * @returns 命中列表：按在代码中首次出现的位置排序，`(rule, evidence)` 去重，最多 `MAX_RISK_HITS` 条；
 *          无命中返回 `[]`。每条含 `rule` / `evidence`（≤120 字符）/ `severity` / `message`。
 */
export function scanRCodeRisk(code: string): RiskHit[] {
  if (typeof code !== 'string' || code.length === 0) return []

  const { masked, literals } = maskRCode(code)
  const variableRisks = collectVariableRisks(masked, literals)
  const raw: Array<{ rule: RCodeRiskRule; evidence: string; index: number }> = []
  const push = (rule: RCodeRiskRule, index: number, evidence: string): void => {
    raw.push({ rule, evidence: compactText(evidence, MAX_EVIDENCE_CHARS), index })
  }

  // 1) 直接命中的函数调用规则
  const directRules: Array<{ rule: RCodeRiskRule; regexes: RegExp[] }> = [
    { rule: 'shell_exec', regexes: [SHELL_CALL_RE, PROCESSX_CALL_RE] },
    { rule: 'file_mutation', regexes: [FILE_MUTATION_CALL_RE] },
    { rule: 'network_access', regexes: [NETWORK_CALL_RE] },
    { rule: 'env_change', regexes: [ENV_CALL_RE] },
    { rule: 'setwd', regexes: [SETWD_CALL_RE] },
    { rule: 'dynamic_code', regexes: [SOURCE_CALL_RE] },
    { rule: 'install_packages', regexes: [INSTALL_CALL_RE] }
  ]
  for (const { rule, regexes } of directRules) {
    for (const regex of regexes) {
      for (const site of findCalls(masked, regex)) {
        push(rule, site.start, callEvidence(code, site.start, site.close, rule))
      }
    }
  }

  // 2) 读写调用的路径实参（绝对路径 / 家目录 / .. / URL / file:// / 可疑变量）
  for (const site of findCalls(masked, IO_CALL_RE)) {
    const fn = masked.slice(site.start, site.open).trim()
    const args = splitArgs(code, masked, site.open, site.close)
    const pathArgs = selectPathArgs(fn, args)
    if (pathArgs.length === 0) continue
    for (const arg of pathArgs) {
      const argMasked = masked.slice(arg.start, arg.end)
      // 工作目录锚点：`paste0(getwd(), "/data.csv")` 里的 "/data.csv" 只是相对后缀
      const anchorEnds: number[] = []
      const anchorRe = /(?:getwd|tempdir)\s*\(\s*\)/g
      let am: RegExpExecArray | null
      while ((am = anchorRe.exec(argMasked)) !== null) anchorEnds.push(arg.start + am.index + am[0].length)

      let hit = false
      for (const lit of literalsInRange(literals, arg.start, arg.end)) {
        let kind = classifyLiteral(masked, lit)
        if (kind === 'path' && isSimpleSlashSuffix(lit.value) && anchorEnds.some((end) => lit.start >= end)) {
          kind = null
        }
        if (!kind) continue
        const rule: RCodeRiskRule = kind === 'url' ? 'network_access' : 'path_outside_workspace'
        push(rule, site.start, callEvidence(code, site.start, site.close, fn, lit.value))
        hit = true
      }
      if (hit) continue

      // 变量引用：p <- "../x.csv"; write.csv(df, p) / 路径拼接里带可疑变量
      const bodyMasked = arg.name
        ? argMasked.replace(/^[^=]*=/, '')
        : argMasked
      const tokens = bodyMasked.match(/[A-Za-z.][A-Za-z0-9._]*/g) ?? []
      for (const token of tokens) {
        const kind = variableRisks.get(token)
        if (!kind) continue
        const rule: RCodeRiskRule = kind === 'url' ? 'network_access' : 'path_outside_workspace'
        push(rule, site.start, callEvidence(code, site.start, site.close, fn, token))
        break
      }
    }
  }

  // 3) eval / parse：只有实参里出现「可疑代码字符串」或 parse 嵌套时才命中
  //    （eval(mean(x)) 这类正常用法不命中；system("ls") 本身已被规则 1 命中）
  for (const site of findCalls(masked, EVAL_CALL_RE)) {
    const spanMasked = masked.slice(site.open + 1, site.close)
    const spanLits = literalsInRange(literals, site.open + 1, site.close)
    const hasParse = /\bparse\s*\(/.test(spanMasked)
    const hasDangerousLiteral = spanLits.some((l) => DANGEROUS_CODE_IN_STRING_RE.test(l.value))
    const hasDangerousCall = DANGEROUS_CALL_IN_SPAN_RE.test(spanMasked)
    if (hasParse || hasDangerousLiteral || hasDangerousCall) {
      push('dynamic_code', site.start, callEvidence(code, site.start, site.close, 'eval'))
    }
  }
  for (const site of findCalls(masked, PARSE_CALL_RE)) {
    const spanLits = literalsInRange(literals, site.open + 1, site.close)
    if (spanLits.some((l) => DANGEROUS_CODE_IN_STRING_RE.test(l.value))) {
      push('dynamic_code', site.start, callEvidence(code, site.start, site.close, 'parse'))
    }
  }

  // 4) library / require：白名单外或包名动态 → medium
  for (const site of findCalls(masked, LIBRARY_CALL_RE)) {
    const args = splitArgs(code, masked, site.open, site.close)
    if (args.length === 0) continue
    const first = args[0]
    if (first.name === 'help' || first.name === 'lib.loc') continue
    const firstLits = literalsInRange(literals, first.start, first.end)
    let pkg = ''
    if (firstLits.length > 0) {
      pkg = firstLits[0].value.trim()
    } else {
      const firstMasked = masked.slice(first.start, first.end)
      const rhs = firstMasked.includes('=') ? firstMasked.slice(firstMasked.lastIndexOf('=') + 1) : firstMasked
      const toks = rhs.match(/[A-Za-z.][A-Za-z0-9._]*/g) ?? []
      if (toks.length > 0) pkg = toks[toks.length - 1]
    }
    if (!pkg) continue
    if (!ALLOWED_LIBRARIES.has(pkg.toLowerCase())) {
      push('unexpected_library', site.start, callEvidence(code, site.start, site.close, 'library', pkg))
    }
  }

  // 5) do.call / get / match.fun 等间接调用指向危险函数 → high
  for (const site of findCalls(masked, INDIRECT_CALL_RE)) {
    const spanMasked = masked.slice(site.open + 1, site.close)
    const spanLits = literalsInRange(literals, site.open + 1, site.close)
    const dangerousLiteral = spanLits.some((l) => {
      const v = l.value.trim()
      return DANGEROUS_FN_NAME_RE.test(v) || DANGEROUS_CODE_IN_STRING_RE.test(v)
    })
    const dangerousToken = DANGEROUS_FN_NAME_TOKEN_RE.test(spanMasked)
    if (dangerousLiteral || dangerousToken) {
      push('indirect_call', site.start, callEvidence(code, site.start, site.close, 'indirect'))
    }
  }

  // 6) 按出现位置排序、按 (rule, evidence) 去重、限制条数
  raw.sort((a, b) => a.index - b.index)
  const seen = new Set<string>()
  const hits: RiskHit[] = []
  for (const item of raw) {
    const key = `${item.rule}\u0000${item.evidence}`
    if (seen.has(key)) continue
    seen.add(key)
    hits.push({
      rule: item.rule,
      evidence: item.evidence,
      severity: RISK_RULE_SEVERITY[item.rule],
      message: RISK_RULE_MESSAGE[item.rule]
    })
    if (hits.length >= MAX_RISK_HITS) break
  }
  return hits
}
