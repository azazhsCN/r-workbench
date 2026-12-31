/**
 * v0.3.8 / T100：模型外发策略（modelSharing.ts）纯函数测试
 *
 * 覆盖：
 *  1. 默认策略（仅汇总 / 0 行预览 / 不发 rawOutput）；
 *  2. 自动敏感列识别（中英文、大小写/下划线不敏感、不误伤分析变量）；
 *  3. 自动 ∪ 自定义敏感列合并（自定义精确匹配、区分大小写）；
 *  4. localStorage 持久化、恢复默认、损坏/旧值/未知版本安全回退；
 *  5. 预览行数生效规则（summary_only 下一律 0；preview 下 0–5 夹取）；
 *  6. 发送前预览文本 helper、策略指纹、首次告知确认状态、服务商/模型展示信息。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  DEFAULT_MODEL_SHARING_POLICY,
  MAX_PREVIEW_ROWS,
  MAX_SENSITIVE_COLUMNS,
  MODEL_EGRESS_NOTICE_KEY,
  MODEL_EGRESS_NOTICE_STORAGE_KEY,
  MODEL_SETTINGS_STORAGE_KEY,
  MODEL_SHARING_STORAGE_KEY,
  MODEL_SHARING_VERSION,
  acknowledgeEgressNotice,
  buildModelSharingPreviewText,
  formatSensitiveColumnsInput,
  getAutoSensitiveColumns,
  getEffectivePreviewRows,
  getEffectiveSensitiveColumns,
  getModelEgressTarget,
  getModelSharingPolicy,
  getModelSharingPolicyFingerprint,
  hasAcknowledgedEgressNotice,
  isAutoSensitiveColumn,
  isSensitiveColumnName,
  normalizeModelSharingPolicy,
  parseModelSharingPolicy,
  parseSensitiveColumnsInput,
  resetEgressNoticeAcknowledgement,
  resetModelSharingPolicy,
  resolveModelEgressTarget,
  sanitizeSensitiveColumns,
  saveModelSharingPolicy,
  validateModelSharingPolicy,
  type ModelSharingPolicy
} from '../modelSharing'

/** 内存版 localStorage（node 测试环境没有 DOM Storage；键/值语义与浏览器一致） */
function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    getItem: (key: string): string | null => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string): void => {
      map.set(key, String(value))
    },
    removeItem: (key: string): void => {
      map.delete(key)
    },
    clear: (): void => {
      map.clear()
    }
  }
}

function stubStorage(initial: Record<string, string> = {}) {
  const store = createMemoryStorage(initial)
  vi.stubGlobal('localStorage', store)
  return store
}

/** 模拟「没有 localStorage」的 node 环境（storage 访问不可用） */
function noStorage(): void {
  vi.stubGlobal('localStorage', undefined)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('默认策略（T100 验收底线）', () => {
  it('仅汇总、0 行预览、不发送 rawOutput、无自定义敏感列', () => {
    expect(DEFAULT_MODEL_SHARING_POLICY.mode).toBe('summary_only')
    expect(DEFAULT_MODEL_SHARING_POLICY.previewRows).toBe(0)
    expect(DEFAULT_MODEL_SHARING_POLICY.sendRawOutput).toBe(false)
    expect(DEFAULT_MODEL_SHARING_POLICY.sensitiveColumns).toEqual([])
    expect(DEFAULT_MODEL_SHARING_POLICY.version).toBe(MODEL_SHARING_VERSION)
    // 默认策略下生效预览行数必须为 0（任何组合都不能默认发出原始行）
    expect(getEffectivePreviewRows(DEFAULT_MODEL_SHARING_POLICY)).toBe(0)
  })

  it('没有 localStorage 时 getModelSharingPolicy 返回默认策略的克隆（不抛错、不共享引用）', () => {
    noStorage()
    const a = getModelSharingPolicy()
    const b = getModelSharingPolicy()
    expect(a).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(a).not.toBe(b)
    expect(a.sensitiveColumns).not.toBe(b.sensitiveColumns)
    a.sensitiveColumns.push('不应影响默认值')
    expect(DEFAULT_MODEL_SHARING_POLICY.sensitiveColumns).toEqual([])
    expect(getModelSharingPolicy().sensitiveColumns).toEqual([])
  })

  it('未保存过策略时读取返回默认', () => {
    stubStorage()
    expect(getModelSharingPolicy()).toEqual(DEFAULT_MODEL_SHARING_POLICY)
  })
})

describe('策略校验与归一化（fail closed）', () => {
  it('合法策略校验通过且原样保留', () => {
    const policy: ModelSharingPolicy = {
      version: 1,
      mode: 'preview',
      previewRows: 3,
      sensitiveColumns: ['姓名', 'memo'],
      sendRawOutput: true
    }
    const result = validateModelSharingPolicy(policy)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.policy).toEqual(policy)
  })

  it('缺省字段（旧版本/手工值）合法，并补全 version 与默认值', () => {
    const result = validateModelSharingPolicy({ mode: 'summary_only' })
    expect(result.valid).toBe(true)
    expect(result.policy).toEqual({
      version: MODEL_SHARING_VERSION,
      mode: 'summary_only',
      previewRows: 0,
      sensitiveColumns: [],
      sendRawOutput: false
    })
  })

  it('非对象输入整体回退默认', () => {
    for (const input of [null, undefined, 'preview', 42, ['preview']]) {
      const result = validateModelSharingPolicy(input)
      expect(result.valid).toBe(false)
      expect(result.policy).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    }
  })

  it('未知/不兼容版本整体回退默认（即使其余字段是"允许发送"）', () => {
    const result = validateModelSharingPolicy({
      version: 999,
      mode: 'preview',
      previewRows: 5,
      sensitiveColumns: [],
      sendRawOutput: true
    })
    expect(result.valid).toBe(false)
    expect(result.policy).toEqual(DEFAULT_MODEL_SHARING_POLICY)
  })

  it('字段级非法值安全回退：mode→summary_only、previewRows→0、sendRawOutput→false、sensitiveColumns→[]', () => {
    const result = validateModelSharingPolicy({
      version: 1,
      mode: 'send_everything',
      previewRows: 99,
      sensitiveColumns: 'name',
      sendRawOutput: 'true'
    })
    expect(result.valid).toBe(false)
    expect(result.errors.length).toBeGreaterThanOrEqual(4)
    expect(result.policy).toEqual(DEFAULT_MODEL_SHARING_POLICY)
  })

  it('previewRows 只接受 0–5 的整数（字符串/负数/小数/超上限都回退 0，而不是夹到 5）', () => {
    for (const bad of ['3', -1, 2.5, 6, 100, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = validateModelSharingPolicy({ version: 1, mode: 'preview', previewRows: bad })
      expect(result.valid, `previewRows=${String(bad)}`).toBe(false)
      expect(result.policy.previewRows, `previewRows=${String(bad)}`).toBe(0)
      expect(result.policy.mode).toBe('preview')
    }
    for (const good of [0, 1, 5]) {
      expect(validateModelSharingPolicy({ version: 1, mode: 'preview', previewRows: good }).valid).toBe(true)
    }
  })

  it('sensitiveColumns 清洗：trim、去空、去重、丢弃非字符串与超长项，并保留其余合法字段', () => {
    const longName = 'x'.repeat(201)
    const result = validateModelSharingPolicy({
      version: 1,
      mode: 'preview',
      previewRows: 2,
      sensitiveColumns: [' 姓名 ', '姓名', '', 123, 'memo', longName],
      sendRawOutput: true
    })
    expect(result.valid).toBe(false) // 含非字符串/超长项 → 记录错误
    expect(result.errors.length).toBe(2)
    expect(result.policy.mode).toBe('preview')
    expect(result.policy.previewRows).toBe(2)
    expect(result.policy.sendRawOutput).toBe(true)
    expect(result.policy.sensitiveColumns).toEqual(['姓名', 'memo'])
  })

  it('自定义敏感列数量超过上限时截断并报错', () => {
    const many = Array.from({ length: MAX_SENSITIVE_COLUMNS + 5 }, (_, i) => `col_${i}`)
    const result = validateModelSharingPolicy({ version: 1, sensitiveColumns: many })
    expect(result.valid).toBe(false)
    expect(result.policy.sensitiveColumns).toHaveLength(MAX_SENSITIVE_COLUMNS)
    expect(result.policy.sensitiveColumns[MAX_SENSITIVE_COLUMNS - 1]).toBe(`col_${MAX_SENSITIVE_COLUMNS - 1}`)
  })

  it('normalizeModelSharingPolicy 等价于 validate(...).policy', () => {
    const input = { mode: 'preview', previewRows: 2, sensitiveColumns: ['a'], sendRawOutput: true }
    expect(normalizeModelSharingPolicy(input)).toEqual(validateModelSharingPolicy(input).policy)
  })

  it('parseSensitiveColumnsInput：每行一个，trim、去空、去重，不按逗号拆分', () => {
    expect(parseSensitiveColumnsInput(' 姓名 \n\n学号\r\n姓名\n')).toEqual(['姓名', '学号'])
    expect(parseSensitiveColumnsInput('a,b\nc')).toEqual(['a,b', 'c'])
    expect(parseSensitiveColumnsInput('')).toEqual([])
    expect(formatSensitiveColumnsInput(['姓名', '学号'])).toBe('姓名\n学号')
    expect(sanitizeSensitiveColumns([' a ', 'a', '', 1])).toEqual(['a'])
  })
})

describe('localStorage 持久化（rworkbench_model_sharing）', () => {
  it('保存→读取往返一致，键名与 JSON 内容正确', () => {
    const store = stubStorage()
    const saved = saveModelSharingPolicy({
      version: 1,
      mode: 'preview',
      previewRows: 3,
      sensitiveColumns: [' 姓名 ', '姓名', '', 'memo'],
      sendRawOutput: true
    })
    expect(saved).toEqual({
      version: 1,
      mode: 'preview',
      previewRows: 3,
      sensitiveColumns: ['姓名', 'memo'],
      sendRawOutput: true
    })
    expect(store.getItem(MODEL_SHARING_STORAGE_KEY)).toBe(JSON.stringify(saved))
    expect(JSON.parse(store.getItem(MODEL_SHARING_STORAGE_KEY)!)).toEqual(saved)
    expect(getModelSharingPolicy()).toEqual(saved)
  })

  it('保存非法策略时落盘的是归一化后的安全值（不会把 previewRows:99 原样写入）', () => {
    const store = stubStorage()
    const saved = saveModelSharingPolicy({ mode: 'preview', previewRows: 99, sendRawOutput: 'yes' })
    expect(saved.previewRows).toBe(0)
    expect(saved.sendRawOutput).toBe(false)
    expect(JSON.parse(store.getItem(MODEL_SHARING_STORAGE_KEY)!)).toEqual(saved)
  })

  it('resetModelSharingPolicy 删除持久化键并返回默认；不影响告知确认标记', () => {
    const store = stubStorage({
      [MODEL_SHARING_STORAGE_KEY]: JSON.stringify({
        version: 1,
        mode: 'preview',
        previewRows: 5,
        sensitiveColumns: ['姓名'],
        sendRawOutput: true
      }),
      [MODEL_EGRESS_NOTICE_KEY]: JSON.stringify({ acknowledged: true, version: 1, at: 1 })
    })
    const reset = resetModelSharingPolicy()
    expect(reset).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(store.getItem(MODEL_SHARING_STORAGE_KEY)).toBeNull()
    expect(getModelSharingPolicy()).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(hasAcknowledgedEgressNotice()).toBe(true)
  })

  it('损坏 JSON / 空串 → 默认策略（不抛错）', () => {
    for (const raw of ['{not json', 'null', '[]', '"preview"', '']) {
      const store = stubStorage({ [MODEL_SHARING_STORAGE_KEY]: raw })
      expect(getModelSharingPolicy(), `raw=${raw}`).toEqual(DEFAULT_MODEL_SHARING_POLICY)
      expect(store.getItem(MODEL_SHARING_STORAGE_KEY)).toBe(raw) // 读取不主动改写旧值
    }
  })

  it('旧值/部分合法值保留合法字段，非法字段回退默认（不用整份丢弃）', () => {
    stubStorage({
      [MODEL_SHARING_STORAGE_KEY]: JSON.stringify({
        mode: 'preview',
        previewRows: 2,
        sensitiveColumns: ['姓名', '姓名', ' 备注 '],
        sendRawOutput: true
      })
    })
    expect(getModelSharingPolicy()).toEqual({
      version: 1,
      mode: 'preview',
      previewRows: 2,
      sensitiveColumns: ['姓名', '备注'],
      sendRawOutput: true
    })
  })

  it('未知版本值 → 默认策略', () => {
    stubStorage({
      [MODEL_SHARING_STORAGE_KEY]: JSON.stringify({
        version: 99,
        mode: 'preview',
        previewRows: 5,
        sendRawOutput: true,
        sensitiveColumns: []
      })
    })
    expect(getModelSharingPolicy()).toEqual(DEFAULT_MODEL_SHARING_POLICY)
  })

  it('parseModelSharingPolicy 对 null/undefined/损坏值安全回退', () => {
    expect(parseModelSharingPolicy(null)).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(parseModelSharingPolicy(undefined)).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(parseModelSharingPolicy('oops')).toEqual(DEFAULT_MODEL_SHARING_POLICY)
    expect(parseModelSharingPolicy(JSON.stringify({ mode: 'preview', previewRows: 1 })).mode).toBe('preview')
  })

  it('localStorage.setItem 抛错时 save 不抛错，仍返回归一化策略', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded')
      },
      removeItem: () => {}
    })
    expect(() => saveModelSharingPolicy({ mode: 'preview', previewRows: 2 })).not.toThrow()
    expect(saveModelSharingPolicy({ mode: 'preview', previewRows: 2 }).previewRows).toBe(2)
  })
})

describe('自动敏感列识别（中英文，大小写/下划线不敏感）', () => {
  const AUTO_SENSITIVE = [
    // 英文 ID / *_id 及变体
    'id',
    'ID',
    'Id',
    'user_id',
    'User_ID',
    'USER_ID',
    'userId',
    'userID',
    'USERID',
    'subject_id',
    'patient_id',
    'sample_id',
    'student_no',
    'patient_number',
    'id_card',
    'IDNumber',
    'id_01',
    '患者ID',
    'ID号',
    // 英文个人/联系信息
    'full_name',
    'Full_Name',
    'name',
    'username',
    'phone',
    'Phone_Number',
    'mobile',
    'mobile_number',
    'tel_number',
    'contact_number',
    'cell_phone',
    'e-mail',
    'email',
    'home_address',
    'address',
    'zipcode',
    'zip_code',
    'birth_date',
    'date_of_birth',
    'passport_no',
    'bank_account',
    'wechat_id',
    // 中文标识/联系信息
    '学号',
    '工号',
    '姓名',
    '患者姓名',
    '联系电话',
    '手机号',
    '身份证号',
    '电子邮箱',
    '家庭住址',
    '病历号',
    '住院号',
    '受试者编号',
    '患者编号',
    '样本编号',
    '序号'
  ]

  const AUTO_NON_SENSITIVE = [
    'q1',
    'q2',
    'item3',
    'age',
    'gender',
    'group',
    'score',
    'total',
    'valid',
    'paid',
    'solid',
    'rapid',
    'humidity',
    'android',
    'candidate',
    'hotel',
    'grid',
    'filename',
    'file_name',
    'variable_name',
    'column_name',
    'group_name',
    '年龄',
    '性别',
    '组别',
    '得分',
    '总分',
    '班级',
    '量表题项',
    '备注'
  ]

  it('标识列/联系方式命中自动清单', () => {
    for (const h of AUTO_SENSITIVE) {
      expect(isAutoSensitiveColumn(h), `${h} 应被识别为敏感列`).toBe(true)
    }
  })

  it('普通分析变量不被误伤（尤其 valid/paid/filename/variable_name 等以 id/name 结尾的词）', () => {
    for (const h of AUTO_NON_SENSITIVE) {
      expect(isAutoSensitiveColumn(h), `${h} 不应被识别为敏感列`).toBe(false)
    }
  })

  it('getAutoSensitiveColumns 保持原列名、原顺序并去重', () => {
    const headers = ['q1', '学号', 'Name', 'score', 'user_id', 'age', 'ID', 'group', 'Name']
    expect(getAutoSensitiveColumns(headers)).toEqual(['学号', 'Name', 'user_id', 'ID'])
    expect(getAutoSensitiveColumns([])).toEqual([])
  })
})

describe('有效敏感列 = 自动识别 ∪ 用户自定义（精确列名）', () => {
  it('合并自动列与自定义列，仅返回 headers 中存在的列并保持 headers 顺序', () => {
    const policy: ModelSharingPolicy = {
      ...DEFAULT_MODEL_SHARING_POLICY,
      sensitiveColumns: ['q1', 'memo', '姓名', '不存在的列']
    }
    const headers = ['q1', 'q10', '姓名', 'Name', 'score', 'memo', 'memo2', 'age']
    expect(getEffectiveSensitiveColumns(headers, policy)).toEqual(['q1', '姓名', 'Name', 'memo'])
    // 自定义项不存在的也不会出现在「有效列」里
    expect(getEffectiveSensitiveColumns(headers, policy)).not.toContain('不存在的列')
  })

  it('自定义项按精确列名匹配：不做子串、区分大小写', () => {
    const policy: ModelSharingPolicy = {
      ...DEFAULT_MODEL_SHARING_POLICY,
      sensitiveColumns: ['q1', 'Score']
    }
    const headers = ['q1', 'q10', 'score', 'Score', 'SCORE']
    // q1 精确命中 q1，不命中 q10；Score 精确命中 Score，不命中 score/SCORE；score 也不在自动清单里
    expect(getEffectiveSensitiveColumns(headers, policy)).toEqual(['q1', 'Score'])
  })

  it('isSensitiveColumnName：自动规则 + 自定义精确命中，用于解读表格/keyValues', () => {
    const policy: ModelSharingPolicy = {
      ...DEFAULT_MODEL_SHARING_POLICY,
      sensitiveColumns: ['memo']
    }
    expect(isSensitiveColumnName('姓名', policy)).toBe(true)
    expect(isSensitiveColumnName('patient_id', policy)).toBe(true)
    expect(isSensitiveColumnName('memo', policy)).toBe(true)
    expect(isSensitiveColumnName('memo2', policy)).toBe(false)
    expect(isSensitiveColumnName('score', policy)).toBe(false)
    expect(isSensitiveColumnName('', policy)).toBe(false)
  })

  it('不传 policy 时仅按自动规则识别', () => {
    expect(getEffectiveSensitiveColumns(['学号', 'q1', 'memo'])).toEqual(['学号'])
    expect(getEffectiveSensitiveColumns(['学号', 'q1', 'memo'], null)).toEqual(['学号'])
  })
})

describe('生效预览行数（summary_only 一律 0）', () => {
  it('summary_only 即使 previewRows=5 也为 0', () => {
    expect(
      getEffectivePreviewRows({ mode: 'summary_only', previewRows: 5 })
    ).toBe(0)
  })

  it('preview 模式：0→0，1–5 原样，超上限夹到 5，负数/NaN→0', () => {
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: 0 })).toBe(0)
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: 1 })).toBe(1)
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: 5 })).toBe(5)
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: 99 })).toBe(MAX_PREVIEW_ROWS)
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: -2 })).toBe(0)
    expect(getEffectivePreviewRows({ mode: 'preview', previewRows: Number.NaN })).toBe(0)
    expect(getEffectivePreviewRows(null)).toBe(0)
  })
})

describe('发送前预览 helper（buildModelSharingPreviewText）', () => {
  it('默认策略：明确写「仅汇总 / 不发送原始数据行 / 原始 R 输出：不发送」', () => {
    const text = buildModelSharingPreviewText(DEFAULT_MODEL_SHARING_POLICY, {
      dataSummary: '数据集: demo.csv\n行数: 10',
      lang: 'zh'
    })
    expect(text).toContain('【AI 可见数据策略】')
    expect(text).toContain('模式：仅汇总（不发送原始数据行）')
    expect(text).not.toContain('允许数据预览')
    expect(text).toContain('原始 R 输出：不发送')
    expect(text).toContain('数据上下文（数据画像与聚合）')
    expect(text).toContain('数据集: demo.csv')
    // 不传 dataSummary 时不应凭空出现原始行/其他数据
    expect(text).not.toContain('数据预览（前')
  })

  it('预览模式：写明允许行数；dataSummary/stepsSummary/userMessage 各节按原样展示', () => {
    const policy: ModelSharingPolicy = {
      ...DEFAULT_MODEL_SHARING_POLICY,
      mode: 'preview',
      previewRows: 3,
      sensitiveColumns: ['姓名']
    }
    const text = buildModelSharingPreviewText(policy, {
      dataSummary: 'DATA_SUMMARY_MARKER',
      stepsSummary: 'STEPS_SUMMARY_MARKER',
      interpretPrompt: 'INTERPRET_PROMPT_MARKER',
      userMessage: '帮我做独立样本 t 检验',
      extraSections: [{ title: '对话历史', text: 'HISTORY_MARKER' }],
      lang: 'zh'
    })
    expect(text).toContain('模式：允许数据预览（最多 3 行；敏感列仍会隐藏）')
    expect(text).toContain('自定义敏感列（精确列名）：姓名')
    expect(text).toContain('DATA_SUMMARY_MARKER')
    expect(text).toContain('STEPS_SUMMARY_MARKER')
    expect(text).toContain('INTERPRET_PROMPT_MARKER')
    expect(text).toContain('帮我做独立样本 t 检验')
    expect(text).toContain('HISTORY_MARKER')
    expect(text).toContain('已执行步骤摘要')
    expect(text).toContain('固定系统提示词')
  })

  it('summary_only + previewRows=5 时预览仍写「不发送原始数据行」', () => {
    const text = buildModelSharingPreviewText(
      { ...DEFAULT_MODEL_SHARING_POLICY, previewRows: 5 },
      { dataSummary: 'x' }
    )
    expect(text).toContain('模式：仅汇总（不发送原始数据行）')
    expect(text).not.toContain('最多 5 行')
  })

  it('sendRawOutput 开关在预览策略行中如实反映', () => {
    expect(
      buildModelSharingPreviewText({ ...DEFAULT_MODEL_SHARING_POLICY, sendRawOutput: true })
    ).toContain('原始 R 输出：发送（截断后）')
    expect(buildModelSharingPreviewText(DEFAULT_MODEL_SHARING_POLICY)).toContain(
      '原始 R 输出：不发送'
    )
  })

  it('没有任何可展示数据时给出占位说明；英文模式使用英文结构提示', () => {
    const zh = buildModelSharingPreviewText(DEFAULT_MODEL_SHARING_POLICY)
    expect(zh).toContain('（本次没有可展示的数据上下文内容）')
    const en = buildModelSharingPreviewText(DEFAULT_MODEL_SHARING_POLICY, {
      dataSummary: 'x',
      lang: 'en'
    })
    expect(en).toContain('Mode: summary only (no raw data rows are sent)')
    expect(en).toContain('Raw R output: not sent')
    expect(en).toContain('Data context (profile & aggregates)')
  })
})

describe('策略指纹（供缓存失效/历史重放判断）', () => {
  it('相同语义策略指纹稳定；敏感列顺序不同但集合相同 → 同指纹', () => {
    const a = getModelSharingPolicyFingerprint({
      ...DEFAULT_MODEL_SHARING_POLICY,
      sensitiveColumns: ['b', 'a']
    })
    const b = getModelSharingPolicyFingerprint({
      ...DEFAULT_MODEL_SHARING_POLICY,
      sensitiveColumns: ['a', 'b']
    })
    expect(a).toBe(b)
  })

  it('模式、行数、rawOutput、敏感列任一变化 → 指纹变化', () => {
    const base = getModelSharingPolicyFingerprint(DEFAULT_MODEL_SHARING_POLICY)
    expect(
      getModelSharingPolicyFingerprint({ ...DEFAULT_MODEL_SHARING_POLICY, mode: 'preview' })
    ).not.toBe(base)
    expect(
      getModelSharingPolicyFingerprint({ ...DEFAULT_MODEL_SHARING_POLICY, previewRows: 1 })
    ).not.toBe(base)
    expect(
      getModelSharingPolicyFingerprint({ ...DEFAULT_MODEL_SHARING_POLICY, sendRawOutput: true })
    ).not.toBe(base)
    expect(
      getModelSharingPolicyFingerprint({
        ...DEFAULT_MODEL_SHARING_POLICY,
        sensitiveColumns: ['姓名']
      })
    ).not.toBe(base)
  })
})

describe('首次外发告知确认状态', () => {
  it('键常量与别名一致', () => {
    expect(MODEL_EGRESS_NOTICE_STORAGE_KEY).toBe(MODEL_EGRESS_NOTICE_KEY)
    expect(MODEL_EGRESS_NOTICE_KEY).toContain('rworkbench')
  })

  it('默认未确认；确认后返回 true；重置后回到 false', () => {
    const store = stubStorage()
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    expect(acknowledgeEgressNotice(12345)).toBe(true)
    expect(hasAcknowledgedEgressNotice()).toBe(true)
    const raw = JSON.parse(store.getItem(MODEL_EGRESS_NOTICE_KEY)!)
    expect(raw).toMatchObject({ acknowledged: true, version: 1, at: 12345 })
    resetEgressNoticeAcknowledgement()
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    expect(store.getItem(MODEL_EGRESS_NOTICE_KEY)).toBeNull()
  })

  it('旧值/损坏值：只有明确的已确认标记才算确认', () => {
    stubStorage({ [MODEL_EGRESS_NOTICE_KEY]: '1' })
    expect(hasAcknowledgedEgressNotice()).toBe(true)
    stubStorage({ [MODEL_EGRESS_NOTICE_KEY]: 'true' })
    expect(hasAcknowledgedEgressNotice()).toBe(true)
    stubStorage({ [MODEL_EGRESS_NOTICE_KEY]: JSON.stringify({ acknowledged: false }) })
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    stubStorage({ [MODEL_EGRESS_NOTICE_KEY]: '{broken' })
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    stubStorage({ [MODEL_EGRESS_NOTICE_KEY]: 'maybe' })
    expect(hasAcknowledgedEgressNotice()).toBe(false)
  })

  it('没有 localStorage / 写入失败时：未确认返回 false，确认不抛错', () => {
    noStorage()
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    expect(acknowledgeEgressNotice()).toBe(false)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {}
    })
    expect(hasAcknowledgedEgressNotice()).toBe(false)
    expect(acknowledgeEgressNotice()).toBe(false)
  })
})

describe('服务商/模型展示信息（不读 API Key）', () => {
  it('从 rworkbench_settings 解析服务商、模型与地址，且结果不包含 API Key', () => {
    const raw = JSON.stringify({
      aiProvider: 'deepseek',
      aiModel: 'deepseek-v4-pro',
      aiBaseUrl: 'https://api.deepseek.com',
      aiApiKey: 'sk-super-secret-should-not-leak'
    })
    const target = resolveModelEgressTarget(raw, 'zh')
    expect(target).toMatchObject({
      providerId: 'deepseek',
      providerName: 'DeepSeek',
      model: 'deepseek-v4-pro',
      baseUrl: 'https://api.deepseek.com',
      configured: true
    })
    expect(JSON.stringify(target)).not.toContain('sk-super-secret')
    expect(target).not.toHaveProperty('apiKey')
    expect(target).not.toHaveProperty('aiApiKey')
  })

  it('服务商显示名随语言变化；自定义与未知服务商回退到 id', () => {
    const qwen = JSON.stringify({
      aiProvider: 'qwen',
      aiModel: 'qwen3.8-max',
      aiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    })
    expect(resolveModelEgressTarget(qwen, 'zh').providerName).toBe('通义千问')
    expect(resolveModelEgressTarget(qwen, 'en').providerName).toContain('Qwen')

    const custom = JSON.stringify({
      aiProvider: 'custom',
      aiModel: 'local-llm',
      aiBaseUrl: 'http://localhost:11434/v1'
    })
    expect(resolveModelEgressTarget(custom, 'en').providerName).toBe('Custom')
    expect(resolveModelEgressTarget(custom, 'zh').configured).toBe(true)

    const unknown = JSON.stringify({
      aiProvider: 'my-gateway',
      aiModel: 'm',
      aiBaseUrl: 'https://gw.example/v1'
    })
    expect(resolveModelEgressTarget(unknown, 'zh').providerName).toBe('my-gateway')
  })

  it('缺少 baseUrl 或 model / 损坏 JSON / 空值 → configured=false 且不抛错', () => {
    expect(resolveModelEgressTarget(null).configured).toBe(false)
    expect(resolveModelEgressTarget('{bad').configured).toBe(false)
    expect(resolveModelEgressTarget(JSON.stringify({ aiProvider: 'openai' })).configured).toBe(false)
    expect(
      resolveModelEgressTarget(JSON.stringify({ aiProvider: 'openai', aiModel: 'gpt-6-astra' }))
        .configured
    ).toBe(false)
  })

  it('getModelEgressTarget 从 localStorage 的 rworkbench_settings 读取', () => {
    stubStorage({
      [MODEL_SETTINGS_STORAGE_KEY]: JSON.stringify({
        aiProvider: 'moonshot',
        aiModel: 'kimi-k3.1-pro',
        aiBaseUrl: 'https://api.moonshot.cn/v1'
      })
    })
    const target = getModelEgressTarget('zh')
    expect(target.providerName).toBe('Moonshot (Kimi)')
    expect(target.model).toBe('kimi-k3.1-pro')
    expect(target.configured).toBe(true)
  })
})
