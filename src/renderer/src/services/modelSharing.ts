/**
 * v0.3.8 / T100：模型外发控制（Model Egress Policy）
 *
 * ── 为什么需要这个模块 ──
 *
 * v0.3.7 之前，只要配置了 AI 并开始对话/解读，应用就会把：
 *   - `dataContext.ts` 的「列画像 + 分组线索 + **前 5 行原始数据**」；
 *   - `interpretService.ts` 的表格、keyValues、diagnostics 与**截断的 rawOutput**；
 * 发送给用户选择的服务商。而 README 写的是「数据文件从不离开你的电脑」。
 * 第三方 v0.3.7 审查（§3.1）与 T100 都把这一点列为 P0：**外发行为必须显式、可见、可关**。
 *
 * ── 设计原则 ──
 *
 * 1. **默认最小化（fail closed）**：`summary_only`、`previewRows = 0`、
 *    `sendRawOutput = false`。默认只发画像、聚合统计与方法信息；不发原始数据行、
 *    不发原始 R 输出。
 * 2. **单一真相**：策略只存一份（localStorage `rworkbench_model_sharing`），
 *    Settings / Chat / 解读 Prompt / 发送前预览都从同一个类型与 helper 读取。
 *    `dataContext.ts` 与 `interpretService.ts` 只消费这里的纯函数，不各写一套判断。
 * 3. **损坏值安全回退**：localStorage 是用户可编辑的；任何非法/未知版本值都按字段
 *    回退到默认（或整体回退），绝不会因为解析失败而退化成「全量发送」。
 * 4. **纯函数、可单测**：本模块不 import React、i18n 或 Electron API；所有存储访问都
 *    包在安全 helper 里（Node 单测没有 localStorage 时静默返回默认策略）。
 * 5. **这是最小化，不是匿名化保证**：策略能屏蔽「被识别为敏感」的列并默认关闭原始行；
 *    但若用户显式开启预览/rawOutput，或数据本身可从非敏感列反推身份，应用不做保证。
 *    文档与 UI 必须如实说明这一点。
 *
 * ── 关键术语 ──
 *
 * - `mode`：`summary_only` = 仅画像+聚合；`preview` = 允许发送前 N 行原始数据预览。
 * - `previewRows`：预览行数（0–5）。**只有 mode === 'preview' 时才生效**；
 *   `summary_only` 下即使字段是 5 也按 0 处理（见 `getEffectivePreviewRows`）。
 * - `sensitiveColumns`：用户自定义敏感列（精确列名，逐行输入）。
 * - 自动敏感列：`isAutoSensitiveColumn` 的中英文标识列规则（ID / 学号 / 姓名 /
 *   电话 / 身份证 / 邮箱 / 地址 / 病历号 / 受试者编号 …）。
 * - `sendRawOutput`：是否在「结果解读」请求中附带截断后的原始 R 输出（默认否）。
 */

/** 本地存储键：模型外发策略 */
export const MODEL_SHARING_STORAGE_KEY = 'rworkbench_model_sharing'
/** 首次外发告知的确认标记键 */
export const MODEL_EGRESS_NOTICE_KEY = 'rworkbench_model_egress_notice_v1'
/** `MODEL_EGRESS_NOTICE_KEY` 的别名（语义更明确，供不同调用方使用） */
export const MODEL_EGRESS_NOTICE_STORAGE_KEY = MODEL_EGRESS_NOTICE_KEY
/** AI 配置（settings 页）在 localStorage 的键；仅用于读取服务商/模型名，**绝不读取 API Key** */
export const MODEL_SETTINGS_STORAGE_KEY = 'rworkbench_settings'

/** 策略格式版本；不兼容的未来版本会被整体拒绝（回退默认） */
export const MODEL_SHARING_VERSION = 1
/** 预览最多允许的行数（与 Settings 的 1–5 选择器一致） */
export const MAX_PREVIEW_ROWS = 5
/** 自定义敏感列数量上限（防御损坏/滥用存储值） */
export const MAX_SENSITIVE_COLUMNS = 200
/** 单条自定义敏感列名长度上限 */
export const MAX_SENSITIVE_COLUMN_LENGTH = 200

export type ModelSharingMode = 'summary_only' | 'preview'

export interface ModelSharingPolicy {
  version: number
  /** 仅汇总 / 允许数据预览 */
  mode: ModelSharingMode
  /** 预览行数（0–5；`summary_only` 下不生效） */
  previewRows: number
  /** 用户自定义敏感列（精确列名；自动识别的标识列不写在这里） */
  sensitiveColumns: string[]
  /** 是否在结果解读请求中附带截断的原始 R 输出（默认 false） */
  sendRawOutput: boolean
}

/**
 * 默认策略：仅画像+聚合、不发送原始行、不发送 rawOutput、无自定义敏感列。
 *
 * ⚠️ 不要就地修改这个对象；需要变体时用 `{ ...DEFAULT_MODEL_SHARING_POLICY, ... }`。
 * `getModelSharingPolicy()` / `resetModelSharingPolicy()` 返回的是克隆。
 */
export const DEFAULT_MODEL_SHARING_POLICY: ModelSharingPolicy = {
  version: MODEL_SHARING_VERSION,
  mode: 'summary_only',
  previewRows: 0,
  sensitiveColumns: [],
  sendRawOutput: false
}

export interface ModelSharingPolicyValidation {
  /** 输入是否完全合法（无字段回退）。缺省字段视为合法。 */
  valid: boolean
  /** 回退/拒绝原因（英文、面向调试/单测；UI 不直接展示） */
  errors: string[]
  /** 清洗后的策略：无论输入多离谱，返回的都一定是安全可用值 */
  policy: ModelSharingPolicy
}

// ── 存储安全访问 ─────────────────────────────────────────────

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function getStorage(): StorageLike | null {
  try {
    const store = (globalThis as { localStorage?: StorageLike }).localStorage
    return store ?? null
  } catch {
    // 某些环境访问 localStorage 本身就会抛 SecurityError
    return null
  }
}

function readStorage(key: string): string | null {
  try {
    return getStorage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): boolean {
  try {
    const store = getStorage()
    if (!store) return false
    store.setItem(key, value)
    return true
  } catch {
    // 配额满 / 隐私模式 / Node 单测环境：静默失败，调用方继续用内存值
    return false
  }
}

function removeStorage(key: string): void {
  try {
    getStorage()?.removeItem(key)
  } catch {
    // ignore
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneDefaultPolicy(): ModelSharingPolicy {
  return { ...DEFAULT_MODEL_SHARING_POLICY, sensitiveColumns: [] }
}

// ── 敏感列：清洗与校验 ────────────────────────────────────────

/**
 * 清洗用户自定义敏感列数组：
 * 只保留非空字符串，逐项 trim、去重，丢弃超长项与超出数量上限的尾部项。
 * （UI 的 textarea 走 `parseSensitiveColumnsInput`，它也复用本函数。）
 */
export function sanitizeSensitiveColumns(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    if (trimmed.length > MAX_SENSITIVE_COLUMN_LENGTH) continue
    if (out.includes(trimmed)) continue
    out.push(trimmed)
    if (out.length >= MAX_SENSITIVE_COLUMNS) break
  }
  return out
}

function collectSensitiveColumns(input: unknown): { columns: string[]; errors: string[] } {
  if (!Array.isArray(input)) {
    return { columns: [], errors: ['sensitiveColumns must be an array of strings'] }
  }
  const errors: string[] = []
  const columns: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') {
      errors.push('sensitiveColumns contains a non-string entry')
      continue
    }
    const trimmed = item.trim()
    if (!trimmed) continue // 空行（textarea 末尾换行等）合法地忽略
    if (trimmed.length > MAX_SENSITIVE_COLUMN_LENGTH) {
      errors.push(`sensitive column name is longer than ${MAX_SENSITIVE_COLUMN_LENGTH} characters`)
      continue
    }
    if (columns.includes(trimmed)) continue
    columns.push(trimmed)
  }
  if (columns.length > MAX_SENSITIVE_COLUMNS) {
    errors.push(`too many sensitive columns (max ${MAX_SENSITIVE_COLUMNS})`)
    columns.length = MAX_SENSITIVE_COLUMNS
  }
  return { columns, errors }
}

/**
 * 把 Settings 的 textarea 文本解析为敏感列数组：每行一个精确列名。
 * 空行忽略；逐项 trim；去重并保持首次出现顺序。**不**按逗号拆分——
 * 列名本身可能包含逗号，且 UI 明确要求「每行一个」。
 */
export function parseSensitiveColumnsInput(text: string): string[] {
  if (typeof text !== 'string' || !text) return []
  return sanitizeSensitiveColumns(text.split(/\r?\n/))
}

/** 把敏感列数组格式化回 textarea 文本（每行一个） */
export function formatSensitiveColumnsInput(columns: readonly string[]): string {
  return sanitizeSensitiveColumns(columns).join('\n')
}

// ── 自动敏感列识别 ────────────────────────────────────────────

/** 把列名归一化为小写并去掉分隔符（空格、下划线、连字符、点、斜杠） */
function normalizeHeaderKey(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-./\\]+/g, '')
}

/**
 * 英文精确命中（已归一化：小写、无分隔符）。
 * 只列**整名就是标识信息**的词，避免「name」误伤 `filename` / `variable_name`。
 */
const EN_SENSITIVE_EXACT = new Set([
  'id',
  'uid',
  'uuid',
  'guid',
  'openid',
  'unionid',
  'name',
  'fullname',
  'realname',
  'username',
  'nickname',
  'firstname',
  'lastname',
  'surname',
  'givenname',
  'familyname',
  'contact',
  'contactname',
  'contactperson',
  'phone',
  'tel',
  'telephone',
  'telno',
  'telnum',
  'telnumber',
  'mobile',
  'mobileno',
  'mobilenumber',
  'cell',
  'cellno',
  'cellnumber',
  'cellphone',
  'mobilephone',
  'phonenumber',
  'phoneno',
  'contactno',
  'contactnumber',
  'contactphone',
  'email',
  'mail',
  'emailaddress',
  'address',
  'addr',
  'homeaddress',
  'mailingaddress',
  'zipcode',
  'postalcode',
  'idcard',
  'idcardno',
  'idnumber',
  'idno',
  'identitycard',
  'identitynumber',
  'identityno',
  'passport',
  'passportno',
  'passportnumber',
  'ssn',
  'socialsecurity',
  'socialsecuritynumber',
  'bankcard',
  'bankcardno',
  'bankaccount',
  'bankaccountno',
  'accountno',
  'accountnumber',
  'cardno',
  'cardnumber',
  'mrn',
  'medicalrecord',
  'medicalrecordno',
  'medicalrecordnumber',
  'medicalrecordid',
  'wechat',
  'weixin',
  'wechatid',
  'qq',
  'qqnumber',
  'whatsapp',
  'birthdate',
  'birthday',
  'dateofbirth',
  'dob',
  'emergencycontact',
  'emergencycontactname',
  'emergencycontactphone'
])

/**
 * 英文包含命中（已归一化）。覆盖 `phone_number`（→phonenumber）、
 * `patient_email`、`home_address`、`id_card_no` 等组合写法。
 */
const EN_SENSITIVE_CONTAINS = [
  'email',
  'phone',
  'mobile',
  'telephone',
  'address',
  'idcard',
  'identitycard',
  'identitynumber',
  'identityno',
  'passport',
  'socialsecurity',
  'bankcard',
  'bankaccount',
  'accountnumber',
  'cardnumber',
  'wechat',
  'weixin',
  'whatsapp',
  'birthdate',
  'birthday',
  'dateofbirth',
  'contactname'
]

/**
 * 中文包含命中。只列**明确指向个人身份/联系方式**的词：
 * - 「编号」覆盖 学号/工号/受试者编号/患者编号/样本编号/标本编号/病历编号 等；
 * - 「序号」按标识列处理（分析中也不应作为变量）；
 * - 「年龄」「性别」「民族」「组别」「得分」等分析变量**不在**清单内。
 */
const ZH_SENSITIVE_CONTAINS = [
  '学号',
  '工号',
  '员工号',
  '编号',
  '序号',
  '姓名',
  '名字',
  '联系人',
  '户名',
  '用户名',
  '电话',
  '手机',
  '联系方式',
  '座机',
  '固话',
  '身份证',
  '证件号',
  '护照号',
  '护照',
  '社保号',
  '医保号',
  '银行卡',
  '银行账号',
  '卡号',
  '账号',
  '账户',
  '邮箱',
  '邮件',
  '地址',
  '住址',
  '邮编',
  '病历号',
  '病案号',
  '住院号',
  '门诊号',
  '就诊号',
  '出生日期',
  '出生年月',
  '出生年份',
  '生日',
  '微信号',
  '微信',
  'qq号'
]

/**
 * 人名/被试/样本等实体前缀 + 编号/号码后缀（已归一化）。
 * 覆盖 userid / student_id / patientid / sampleno / subject_number / patientcode 等，
 * 同时**不会**把 valid / paid / solid / rapid / humidity 这类普通单词误判为 id。
 */
const ID_ENTITY_PREFIXES = [
  'user',
  'student',
  'subject',
  'patient',
  'sample',
  'specimen',
  'record',
  'medical',
  'hospital',
  'person',
  'people',
  'member',
  'employee',
  'customer',
  'participant',
  'respondent',
  'case',
  'visit',
  'order',
  'test',
  'donor',
  'volunteer',
  'examinee',
  'school',
  'class',
  'staff',
  'doctor',
  'nurse',
  'bed',
  'invoice',
  'account',
  'card',
  'passport',
  'national',
  'identity',
  'row',
  'group',
  'team',
  'org',
  'device',
  'client',
  'teacher',
  'parent',
  'guardian',
  'child',
  'infant',
  'mother',
  'father',
  'worker',
  'resident',
  'citizen'
]
const ID_ENTITY_SUFFIX_RE = new RegExp(
  `^(?:${ID_ENTITY_PREFIXES.join('|')})(?:id|no|num|number|code)$`
)

// 原始列名上的模式（不依赖归一化，处理分隔符/大小写/驼峰/中文混合写法）
/** `id` 本身，或「任意前缀 + 分隔符（下划线/连字符/点/空白/斜杠）+ id」（valid 不会命中） */
const ID_RAW_SUFFIX_RE = /(?:^|[\s_./\\-])id$/i
/** 「id + 分隔符（下划线/连字符/点/空白/斜杠）+ 任意后缀」 */
const ID_RAW_PREFIX_RE = /^id[\s_./\\-]/i
/** `id1` / `id_01` 之类纯数字编号 */
const ID_DIGIT_RE = /^id[\s_-]*\d+$/i
/** 驼峰：`userId` / `userID` / `subjectId` */
const ID_CAMEL_RE = /[a-z0-9][A-Z][dD]$/
/** 中文 + id：`患者ID` / `用户id` / `受试者ID` */
const ZH_ID_SUFFIX_RE = /[\u4e00-\u9fff][\s_-]*id$/i
/** `ID号` / `id 号` */
const ID_HAO_RE = /id\s*号/i

/**
 * 判断单个列名是否属于自动识别的标识列（中英文、大小写/下划线不敏感）。
 *
 * 规则（任一命中即敏感）：
 * 1. 英文精确命中（id / name / phone / email / address / id_card …）；
 * 2. 英文包含命中（*email* / *phone* / *address* / *passport* …）；
 * 3. 中文包含命中（学号 / 姓名 / 电话 / 身份证 / 邮箱 / 地址 / 病历号 / 编号 …）；
 * 4. `*_id`、`id_*`、`userId`、`患者ID` 等标识符写法；
 * 5. 已知实体前缀 + id/no/number/code（userid / patientno / subjectcode …）。
 *
 * 不会命中的常见分析变量：age / gender / group / score / q1 / q2 / valid /
 * paid / solid / filename / variable_name / 年龄 / 性别 / 组别 / 得分。
 */
export function isAutoSensitiveColumn(name: string): boolean {
  const raw = String(name ?? '').trim()
  if (!raw) return false

  if (
    ID_RAW_SUFFIX_RE.test(raw) ||
    ID_RAW_PREFIX_RE.test(raw) ||
    ID_DIGIT_RE.test(raw) ||
    ID_CAMEL_RE.test(raw) ||
    ZH_ID_SUFFIX_RE.test(raw) ||
    ID_HAO_RE.test(raw)
  ) {
    return true
  }

  const norm = normalizeHeaderKey(raw)
  if (!norm) return false
  if (EN_SENSITIVE_EXACT.has(norm)) return true
  if (EN_SENSITIVE_CONTAINS.some((k) => norm.includes(k))) return true
  if (ZH_SENSITIVE_CONTAINS.some((k) => norm.includes(k))) return true
  if (ID_ENTITY_SUFFIX_RE.test(norm)) return true
  return false
}

/**
 * 返回 headers 中所有自动识别的敏感列（保持原列名与顺序，去重）。
 * 用于 Settings 展示「自动识别的标识列」，以及 dataContext 的过滤。
 */
export function getAutoSensitiveColumns(headers: readonly string[]): string[] {
  if (!Array.isArray(headers)) return []
  const out: string[] = []
  for (const h of headers) {
    if (typeof h !== 'string') continue
    if (!isAutoSensitiveColumn(h)) continue
    if (!out.includes(h)) out.push(h)
  }
  return out
}

/**
 * 合并「自动识别 ∪ 用户自定义」敏感列，仅返回 headers 中实际存在的列（保持顺序）。
 * 自定义项按**精确列名**匹配（区分大小写、不做子串匹配）；
 * 不在 headers 中的自定义列不会出现在返回值里，但仍会被 `isSensitiveColumnName`
 * 用于解读表格 / keyValues 的屏蔽。
 */
export function getEffectiveSensitiveColumns(
  headers: readonly string[],
  policy?: Pick<ModelSharingPolicy, 'sensitiveColumns'> | null
): string[] {
  if (!Array.isArray(headers)) return []
  const custom = sanitizeSensitiveColumns(policy?.sensitiveColumns)
  const out: string[] = []
  for (const h of headers) {
    if (typeof h !== 'string') continue
    if (!isAutoSensitiveColumn(h) && !custom.includes(h)) continue
    if (!out.includes(h)) out.push(h)
  }
  return out
}

/**
 * 判断任意标签（表格列名、keyValues 键名等）在当前策略下是否敏感。
 * 自动识别规则 + 自定义精确列名。用于 interpretService：它拿不到数据集 headers，
 * 但能拿到表格列名与 keyValues 键名，于是对它们逐个套用同一套规则。
 */
export function isSensitiveColumnName(
  name: string,
  policy?: Pick<ModelSharingPolicy, 'sensitiveColumns'> | null
): boolean {
  const raw = String(name ?? '').trim()
  if (!raw) return false
  if (isAutoSensitiveColumn(raw)) return true
  return sanitizeSensitiveColumns(policy?.sensitiveColumns).includes(raw)
}

// ── 策略校验 / 归一化 / 持久化 ─────────────────────────────────

/**
 * 校验并归一化策略。字段级 fail-closed：
 * - 非对象 / 未知版本 → 整体回退默认策略；
 * - mode 非法 → `summary_only`；
 * - previewRows 非法（非整数、<0、>5、字符串等）→ 0（而不是夹到 5）；
 * - sendRawOutput 非布尔 → false；
 * - sensitiveColumns 非数组 → []；非字符串/超长/超出上限的项被丢弃并记错。
 *
 * 缺失字段（如旧版本只存了 mode/sensitiveColumns）视为合法，采用默认值并补全 version。
 * 返回的 `policy` 永远是安全可用值；`valid` 表示输入是否完全无回退。
 */
export function validateModelSharingPolicy(input: unknown): ModelSharingPolicyValidation {
  if (!isRecord(input)) {
    return {
      valid: false,
      errors: ['policy must be a plain object'],
      policy: cloneDefaultPolicy()
    }
  }

  const errors: string[] = []

  // 版本：缺省允许（向后兼容旧值/手工值）；存在但不合法或高于当前版本 → 整体回退默认
  if (input.version !== undefined) {
    const v = input.version
    if (typeof v !== 'number' || !Number.isFinite(v) || v !== MODEL_SHARING_VERSION) {
      return {
        valid: false,
        errors: [`unsupported policy version: ${String(v)}`],
        policy: cloneDefaultPolicy()
      }
    }
  }

  let mode: ModelSharingMode = DEFAULT_MODEL_SHARING_POLICY.mode
  if (input.mode !== undefined) {
    if (input.mode === 'summary_only' || input.mode === 'preview') {
      mode = input.mode
    } else {
      errors.push('mode must be "summary_only" or "preview"')
    }
  }

  let previewRows = 0
  if (input.previewRows !== undefined) {
    const n = input.previewRows
    if (
      typeof n === 'number' &&
      Number.isFinite(n) &&
      Number.isInteger(n) &&
      n >= 0 &&
      n <= MAX_PREVIEW_ROWS
    ) {
      previewRows = n
    } else {
      errors.push(`previewRows must be an integer between 0 and ${MAX_PREVIEW_ROWS}`)
    }
  }

  let sendRawOutput = false
  if (input.sendRawOutput !== undefined) {
    if (typeof input.sendRawOutput === 'boolean') {
      sendRawOutput = input.sendRawOutput
    } else {
      errors.push('sendRawOutput must be a boolean')
    }
  }

  let sensitiveColumns: string[] = []
  if (input.sensitiveColumns !== undefined) {
    const collected = collectSensitiveColumns(input.sensitiveColumns)
    sensitiveColumns = collected.columns
    errors.push(...collected.errors)
  }

  return {
    valid: errors.length === 0,
    errors,
    policy: {
      version: MODEL_SHARING_VERSION,
      mode,
      previewRows,
      sensitiveColumns,
      sendRawOutput
    }
  }
}

/** 校验并返回归一化后的策略（等价于 `validateModelSharingPolicy(input).policy`） */
export function normalizeModelSharingPolicy(input: unknown): ModelSharingPolicy {
  return validateModelSharingPolicy(input).policy
}

/**
 * 解析 localStorage 里的原始字符串。null / 空串 / 非 JSON / 非对象 → 默认策略。
 * 未知版本或字段非法 → 按 `validateModelSharingPolicy` 的 fail-closed 规则回退。
 */
export function parseModelSharingPolicy(raw: string | null | undefined): ModelSharingPolicy {
  if (typeof raw !== 'string' || !raw.trim()) return cloneDefaultPolicy()
  try {
    return normalizeModelSharingPolicy(JSON.parse(raw))
  } catch {
    return cloneDefaultPolicy()
  }
}

/**
 * 读取当前策略。任何读取/解析异常都回退默认策略（仅画像+聚合，不发原始行/rawOutput）。
 * 返回的是克隆，调用方可安全修改。
 */
export function getModelSharingPolicy(): ModelSharingPolicy {
  const raw = readStorage(MODEL_SHARING_STORAGE_KEY)
  if (raw === null) return cloneDefaultPolicy()
  return parseModelSharingPolicy(raw)
}

/**
 * 保存策略（先校验/归一化再写入）。返回实际写入的归一化策略；
 * localStorage 不可用或写入失败时不抛错，仍返回归一化策略（本会话内调用方可用内存值）。
 */
export function saveModelSharingPolicy(policy: unknown): ModelSharingPolicy {
  const normalized = normalizeModelSharingPolicy(policy)
  writeStorage(MODEL_SHARING_STORAGE_KEY, JSON.stringify(normalized))
  return normalized
}

/** 恢复默认：删除持久化键，返回默认策略克隆。不影响首次告知的确认标记。 */
export function resetModelSharingPolicy(): ModelSharingPolicy {
  removeStorage(MODEL_SHARING_STORAGE_KEY)
  return cloneDefaultPolicy()
}

/**
 * 生效的预览行数：只有 `mode === 'preview'` 才可能 > 0；
 * 其余情况一律 0（即使传入的 previewRows 是 5）。越界值按 0–5 夹取。
 * dataContext / preview helper / Settings 都通过它判断「到底发几行」。
 */
export function getEffectivePreviewRows(
  policy?: Pick<ModelSharingPolicy, 'mode' | 'previewRows'> | null
): number {
  if (!policy || policy.mode !== 'preview') return 0
  const n = policy.previewRows
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0
  return Math.max(0, Math.min(MAX_PREVIEW_ROWS, Math.trunc(n)))
}

/**
 * 策略指纹：供缓存键 / 历史重放判断「策略是否变过」。
 * 内容包含版本、模式、行数、rawOutput 与排序后的自定义敏感列；顺序不同但集合相同 → 同指纹。
 * 策略变更后指纹必变 → 调用方可用它使旧缓存失效（见 notes 的 ChatPage 接线说明）。
 */
export function getModelSharingPolicyFingerprint(policy: unknown): string {
  const p = normalizeModelSharingPolicy(policy)
  return JSON.stringify({
    version: p.version,
    mode: p.mode,
    previewRows: p.previewRows,
    sendRawOutput: p.sendRawOutput,
    sensitiveColumns: [...p.sensitiveColumns].sort()
  })
}

// ── 发送前预览 helper ─────────────────────────────────────────

export interface ModelSharingPreviewSection {
  title: string
  text: string
}

export interface ModelSharingPreviewOptions {
  /**
   * 数据上下文（**必须与实际传给 `aiService.chat` / `chatStream` 的 dataContext 完全一致**）。
   * 通常是 `buildDataContextSummary(dataset, profile, { policy })` 的输出。
   */
  dataSummary?: string
  /** 已执行步骤摘要，通常是 `buildStepsContext(steps)` 的输出 */
  stepsSummary?: string
  /** 结果解读 prompt，通常是 `buildInterpretPrompt(analysis, policy)` 的输出 */
  interpretPrompt?: string
  /** 本轮用户输入 */
  userMessage?: string
  /** 额外小节（如对话历史；标题由调用方本地化） */
  extraSections?: ModelSharingPreviewSection[]
  /** 结构性提示语的语言（默认 zh） */
  lang?: 'zh' | 'en'
}

/**
 * 生成「本次将发送给 AI 的内容」预览文本（纯文本，供 ChatPage 折叠面板 / Settings 示例 /
 * ModelEgressNotice 的 previewText 使用）。
 *
 * ⚠️ 预览必须与实际请求同源：调用方应把**同一份** dataSummary / stepsSummary / interpretPrompt
 * 既传给预览、也传给 `aiService.chat` / `chatStream`。本函数不会重新构造或截断内容。
 * 系统提示词（固定指令+方法清单）不含用户数据，这里不展开，只在结尾注明。
 *
 * 策略行会明确写出：模式、生效预览行数、是否发送原始 R 输出、自定义敏感列。
 */
export function buildModelSharingPreviewText(
  policy: ModelSharingPolicy,
  options: ModelSharingPreviewOptions = {}
): string {
  const p = normalizeModelSharingPolicy(policy)
  const zh = (options.lang ?? 'zh') !== 'en'
  const rows = getEffectivePreviewRows(p)
  const lines: string[] = []

  lines.push(zh ? '【AI 可见数据策略】' : '[AI data sharing policy]')
  if (rows > 0) {
    lines.push(
      zh
        ? `模式：允许数据预览（最多 ${rows} 行；敏感列仍会隐藏）`
        : `Mode: data preview allowed (up to ${rows} rows; sensitive columns are still hidden)`
    )
  } else {
    lines.push(
      zh
        ? '模式：仅汇总（不发送原始数据行）'
        : 'Mode: summary only (no raw data rows are sent)'
    )
  }
  lines.push(
    zh
      ? `原始 R 输出：${p.sendRawOutput ? '发送（截断后）' : '不发送'}`
      : `Raw R output: ${p.sendRawOutput ? 'sent (truncated)' : 'not sent'}`
  )
  if (p.sensitiveColumns.length > 0) {
    lines.push(
      zh
        ? `自定义敏感列（精确列名）：${p.sensitiveColumns.join('、')}`
        : `Custom sensitive columns (exact names): ${p.sensitiveColumns.join(', ')}`
    )
  }
  lines.push(
    zh
      ? '自动识别的标识列与上述自定义敏感列的列名、取值都不会发送。'
      : 'Names and values of auto-detected identifier columns and the custom sensitive columns above are never sent.'
  )

  const sections: ModelSharingPreviewSection[] = []
  if (options.dataSummary && options.dataSummary.trim()) {
    sections.push({
      title: zh ? '数据上下文（数据画像与聚合）' : 'Data context (profile & aggregates)',
      text: options.dataSummary
    })
  }
  if (options.stepsSummary && options.stepsSummary.trim()) {
    sections.push({
      title: zh ? '已执行步骤摘要' : 'Executed step summary',
      text: options.stepsSummary
    })
  }
  if (options.interpretPrompt && options.interpretPrompt.trim()) {
    sections.push({
      title: zh ? '结果解读请求' : 'Result interpretation request',
      text: options.interpretPrompt
    })
  }
  if (options.userMessage && options.userMessage.trim()) {
    sections.push({ title: zh ? '你的问题' : 'Your message', text: options.userMessage })
  }
  for (const extra of options.extraSections ?? []) {
    if (extra && typeof extra.text === 'string' && extra.text.trim()) {
      sections.push({ title: extra.title, text: extra.text })
    }
  }

  if (sections.length === 0) {
    lines.push(
      '',
      zh
        ? '（本次没有可展示的数据上下文内容）'
        : '(No data-context content to preview for this request)'
    )
  } else {
    for (const section of sections) {
      lines.push('', `—— ${section.title} ——`, section.text)
    }
  }

  lines.push(
    '',
    zh
      ? '说明：以上是将发送给 AI 的用户数据内容；固定系统提示词（含方法清单）也会发送，但不含你的数据。API Key 不会出现在发给模型的消息里。'
      : 'Note: the above is the user data content that will be sent to the AI. The fixed system prompt (including the method list) is also sent but contains no data of yours. Your API key never appears in messages sent to the model.'
  )
  return lines.join('\n')
}

// ── AI 目标（服务商 / 模型）展示信息 ────────────────────────────

export interface ModelEgressTarget {
  providerId: string
  providerName: string
  model: string
  baseUrl: string
  /** 是否已配置到「可发起请求」所需的最少字段（baseUrl + model）；不涉及 API Key */
  configured: boolean
}

const PROVIDER_DISPLAY_NAMES: Record<string, { zh: string; en: string }> = {
  openai: { zh: 'OpenAI', en: 'OpenAI' },
  deepseek: { zh: 'DeepSeek', en: 'DeepSeek' },
  qwen: { zh: '通义千问', en: 'Qwen (Tongyi Qianwen)' },
  moonshot: { zh: 'Moonshot (Kimi)', en: 'Moonshot (Kimi)' },
  'opencode-go': { zh: 'OpenCode Go', en: 'OpenCode Go' },
  custom: { zh: '自定义', en: 'Custom' }
}

/**
 * 从 `rworkbench_settings` 的原始 JSON 解析「外发给谁」：
 * 只取 aiProvider / aiModel / aiBaseUrl，**绝不读取或返回 aiApiKey**。
 * 解析失败返回未配置占位。
 */
export function resolveModelEgressTarget(
  settingsRaw: string | null | undefined,
  lang: 'zh' | 'en' = 'zh'
): ModelEgressTarget {
  const unconfigured: ModelEgressTarget = {
    providerId: '',
    providerName: lang === 'en' ? 'Not configured' : '未配置',
    model: '',
    baseUrl: '',
    configured: false
  }
  if (typeof settingsRaw !== 'string' || !settingsRaw.trim()) return unconfigured
  let parsed: unknown
  try {
    parsed = JSON.parse(settingsRaw)
  } catch {
    return unconfigured
  }
  if (!isRecord(parsed)) return unconfigured

  const providerId =
    typeof parsed.aiProvider === 'string' && parsed.aiProvider.trim()
      ? parsed.aiProvider.trim()
      : 'openai'
  const model = typeof parsed.aiModel === 'string' ? parsed.aiModel.trim() : ''
  const baseUrl = typeof parsed.aiBaseUrl === 'string' ? parsed.aiBaseUrl.trim() : ''
  const names = PROVIDER_DISPLAY_NAMES[providerId] ?? { zh: providerId, en: providerId }
  return {
    providerId,
    providerName: lang === 'en' ? names.en : names.zh,
    model,
    baseUrl,
    configured: Boolean(model && baseUrl)
  }
}

/** 读取当前 settings 并解析目标（只读非密钥字段；无 localStorage 时返回未配置） */
export function getModelEgressTarget(lang: 'zh' | 'en' = 'zh'): ModelEgressTarget {
  return resolveModelEgressTarget(readStorage(MODEL_SETTINGS_STORAGE_KEY), lang)
}

// ── 首次外发告知的确认状态 ─────────────────────────────────────

/**
 * 是否已确认过首次外发告知。
 * 仅在明确读到 `{ acknowledged: true }`（或旧值 `'1'`/`'true'`）时返回 true；
 * 读取异常/损坏时返回 false（宁可再提示一次，也不静默放行）。
 */
export function hasAcknowledgedEgressNotice(): boolean {
  const raw = readStorage(MODEL_EGRESS_NOTICE_KEY)
  if (raw === null) return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed === '1' || trimmed === 'true') return true
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) && parsed.acknowledged === true
  } catch {
    return false
  }
}

/**
 * 记录「已确认首次外发告知」。返回是否成功写入 localStorage。
 * 确认后不再重复弹出（直到用户清除应用数据或调用 reset）。
 */
export function acknowledgeEgressNotice(at: number = Date.now()): boolean {
  return writeStorage(
    MODEL_EGRESS_NOTICE_KEY,
    JSON.stringify({ acknowledged: true, version: 1, at })
  )
}

/** 清除确认标记（设置「恢复默认」不调用它；单测/将来「重新查看告知」可用） */
export function resetEgressNoticeAcknowledgement(): void {
  removeStorage(MODEL_EGRESS_NOTICE_KEY)
}
