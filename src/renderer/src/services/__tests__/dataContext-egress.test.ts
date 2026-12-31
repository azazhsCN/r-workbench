/**
 * v0.3.8 / T100：模型外发控制 —— 数据上下文与结果解读的默认外发行为
 *
 * 这些是**反向断言**测试：不只验证「过滤后的内容还在」，更验证默认策略下
 * 「原始数据行 / 自动标识列的值 / rawOutput 真的不在请求里」。
 *
 * 覆盖验收底线：
 *  - 默认策略（summary_only / 0 行 / 无 rawOutput）：
 *      Chat 数据上下文不含原始行、不含标识列名与取值；
 *      解读 prompt 不含 rawOutput 正文、表格敏感列被移除、keyValues 敏感键被移除；
 *  - 开启预览：只发 policy 允许的 N 行、敏感列整列隐藏；summary_only 下 previewRows=5 也无效；
 *  - 自定义敏感列与自动识别列合并生效；
 *  - 不传 policy 时保持 v0.3.7 旧行为（兼容层，ChatPage 必须显式传策略）；
 *  - `generateInterpretation` 真正传给 `aiService.chat` 的 prompt 已按 policy 处理。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import i18n from '../../i18n'
import { profileDataset } from '../columnProfile'
import { buildDataContextSummary } from '../dataContext'
import { buildInterpretPrompt, generateInterpretation } from '../interpretService'
import { aiService } from '../aiService'
import {
  DEFAULT_MODEL_SHARING_POLICY,
  MODEL_SHARING_STORAGE_KEY,
  type ModelSharingPolicy
} from '../modelSharing'
import type { ParsedAnalysis } from '../resultParser'

function mkPolicy(over: Partial<ModelSharingPolicy> = {}): ModelSharingPolicy {
  return { ...DEFAULT_MODEL_SHARING_POLICY, ...over }
}

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  // 默认模拟「未保存过任何策略」的环境；需要时由单测自行 stub 带值的 localStorage
  vi.stubGlobal('localStorage', undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ── 数据集 fixture ─────────────────────────────────────────────
// 学号 / 姓名 / 手机号 会被自动识别为敏感列；其余为普通分析变量。
const HEADERS = ['学号', '姓名', '手机号', 'q1', 'q2', 'group', 'score', '备注']
const ROWS = Array.from({ length: 10 }, (_, i) => ({
  学号: `S${1000 + i}`,
  姓名: `学生${i}`,
  手机号: `1380000${String(i).padStart(4, '0')}`,
  q1: 1 + (i % 5),
  q2: 2 + (i % 4),
  group: i % 2 === 0 ? 'control' : 'treat',
  score: 60 + i,
  备注: `memo-${i}`
}))
const COLUMN_INFO = HEADERS.map((h) => ({
  name: h,
  type: (h === 'q1' || h === 'q2' || h === 'score' ? 'numeric' : 'string') as
    | 'numeric'
    | 'string',
  missing: 0,
  total: ROWS.length
}))
const PROFILE = profileDataset(HEADERS, ROWS, COLUMN_INFO)
const DATASET = {
  headers: HEADERS,
  rows: ROWS,
  columnInfo: COLUMN_INFO,
  dataset: { name: 'survey.csv', columns: COLUMN_INFO, rowCount: ROWS.length }
}

/** 敏感列名/取值/原始行标记：默认策略与任何预览输出里都不应出现 */
const SENSITIVE_MARKERS = [
  '学号',
  '姓名',
  '手机号',
  'S1000',
  '学生0',
  '13800000000',
  '13800000001'
]

describe('buildDataContextSummary：默认策略仅汇总，不发原始行', () => {
  it('不传 policy 时保持 v0.3.7 行为（前 5 行预览）——兼容层，不代表 ChatPage 的默认外发', () => {
    const out = buildDataContextSummary(DATASET, PROFILE)
    expect(out).toContain('数据预览（前 5 行）')
    expect(out).toContain('学号 | 姓名 | 手机号 | q1 | q2 | group | score | 备注')
    expect(out).toContain('S1000')
    expect(out).toContain('学生0')
    expect(out).toContain('13800000000')
  })

  it('传入默认策略：明确写「未发送原始行」，不出现数据预览段，敏感列名与取值全部消失', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: DEFAULT_MODEL_SHARING_POLICY
    })
    expect(out).toContain('数据集: survey.csv')
    expect(out).toContain('行数: 10')
    expect(out).toContain('列数: 5（另有 3 个敏感列已隐藏）')
    expect(out).toContain('数据预览: 未发送原始行')
    expect(out).not.toContain('数据预览（前')
    for (const marker of [...SENSITIVE_MARKERS, 'memo-0', 'control', 'q1 | q2']) {
      expect(out, `默认策略不应包含「${marker}」`).not.toContain(marker)
    }
    // 非敏感的画像/分组线索仍可用（不因隐私策略降级为空）
    expect(out).toContain('q1（numeric；有效 10；缺失 0；唯一值 5；均值')
    expect(out).toMatch(/可作分组变量的列: .*group\(2 水平\)/)
    // 自动识别为敏感的分类列不应出现在分组线索里
    expect(out).not.toContain('姓名(≥3 水平)')
    expect(out).not.toContain('手机号(≥3 水平)')
  })

  it('policy 优先于调用方传入的 previewRows（不能靠误传参数绕过外发策略）', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: DEFAULT_MODEL_SHARING_POLICY,
      previewRows: 5
    })
    expect(out).not.toContain('数据预览（前')
    expect(out).not.toContain('memo-0')
    expect(out).not.toContain('S1000')
  })

  it('profile 缺失（.sav 路径）时仍按策略过滤敏感列，不抛错', () => {
    const out = buildDataContextSummary(DATASET, null, {
      policy: mkPolicy({ mode: 'preview', previewRows: 2 })
    })
    expect(out).toContain('q1（numeric；有效 10；缺失 0；唯一值未知）')
    expect(out).toContain('数据预览（前 2 行；已隐藏 3 个敏感列）:')
    for (const marker of SENSITIVE_MARKERS) {
      expect(out, `不应包含「${marker}」`).not.toContain(marker)
    }
  })
})

describe('buildDataContextSummary：开启预览时仅发允许的行数与列', () => {
  it('预览 2 行：只发前 2 行，敏感列整列隐藏，普通列保留', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: mkPolicy({ mode: 'preview', previewRows: 2 })
    })
    expect(out).toContain('数据预览（前 2 行；已隐藏 3 个敏感列）:')
    // 预览表头只剩非敏感列
    expect(out).toContain('q1 | q2 | group | score | 备注')
    expect(out).toContain('control')
    expect(out).toContain('memo-0')
    expect(out).toContain('memo-1')
    // 第 3 行（memo-2）不应发送
    expect(out).not.toContain('memo-2')
    for (const marker of SENSITIVE_MARKERS) {
      expect(out, `不应包含「${marker}」`).not.toContain(marker)
    }
  })

  it('用户自定义敏感列同样从列画像与预览中排除（精确列名；自动∪自定义合并）', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: mkPolicy({
        mode: 'preview',
        previewRows: 2,
        sensitiveColumns: ['备注', 'score']
      })
    })
    // 自动 3 列（学号/姓名/手机号）+ 自定义 2 列（备注/score）= 5 列隐藏
    expect(out).toContain('列数: 3（另有 5 个敏感列已隐藏）')
    expect(out).toContain('数据预览（前 2 行；已隐藏 5 个敏感列）:')
    expect(out).toContain('q1 | q2 | group')
    for (const marker of ['备注', 'score', 'memo-0', 'memo-1', '学生0', 'S1000']) {
      expect(out, `自定义/自动敏感内容「${marker}」不应出现`).not.toContain(marker)
    }
  })

  it('预览最多 5 行；policy.previewRows 越界也夹到 5', () => {
    for (const rows of [5, 99]) {
      const out = buildDataContextSummary(DATASET, PROFILE, {
        policy: mkPolicy({ mode: 'preview', previewRows: rows })
      })
      expect(out, `previewRows=${rows}`).toContain('数据预览（前 5 行；已隐藏 3 个敏感列）:')
      expect(out).toContain('memo-4')
      expect(out).not.toContain('memo-5')
    }
  })

  it('summary_only 下即使 previewRows=5 也不发送任何原始行', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: mkPolicy({ mode: 'summary_only', previewRows: 5 })
    })
    expect(out).not.toContain('数据预览（前')
    expect(out).toContain('数据预览: 未发送原始行')
    expect(out).not.toContain('memo-0')
    expect(out).not.toContain('control')
  })

  it('全部列都是敏感列时不发预览（连非敏感列的表头也没有，不泄露行内容）', () => {
    const headers = ['学号', '姓名']
    const rows = [
      { 学号: 'S1', 姓名: '张三' },
      { 学号: 'S2', 姓名: '李四' }
    ]
    const columnInfo = headers.map((h) => ({
      name: h,
      type: 'string' as const,
      missing: 0,
      total: rows.length
    }))
    const profile = profileDataset(headers, rows, columnInfo)
    const ds = {
      headers,
      rows,
      columnInfo,
      dataset: { name: 'names.csv', columns: columnInfo, rowCount: rows.length }
    }
    const out = buildDataContextSummary(ds, profile, {
      policy: mkPolicy({ mode: 'preview', previewRows: 5 })
    })
    expect(out).toContain('列数: 0（另有 2 个敏感列已隐藏）')
    expect(out).toContain('数据预览: 未发送原始行（所有列均为敏感列，已隐藏）')
    for (const marker of ['学号', '姓名', 'S1', 'S2', '张三', '李四']) {
      expect(out, `不应包含「${marker}」`).not.toContain(marker)
    }
  })

  it('maxChars 太小时优先保留画像：不发预览行', () => {
    const out = buildDataContextSummary(DATASET, PROFILE, {
      policy: mkPolicy({ mode: 'preview', previewRows: 3 }),
      maxChars: 400
    })
    expect(out).toContain('数据集: survey.csv')
    expect(out).not.toContain('数据预览（前')
    expect(out).not.toContain('memo-0')
    expect(out).not.toContain('S1000')
  })
})

// ── interpretService fixture ───────────────────────────────────
// 表格里同时含敏感列（姓名/手机号）与非敏感列（变量/M/SD）、标题/表注里也提到敏感列名；
// keyValues 的键含敏感列名；rawOutput 有唯一标记与 CONCL 行。
const ANALYSIS: ParsedAnalysis = {
  type: 'descriptive',
  tables: [
    {
      title: '表1 描述性统计（含姓名与手机号）',
      headers: ['变量', '姓名', '手机号', 'M', 'SD'],
      rows: [
        ['q1', '张三', '13800000000', 3.4, 0.8],
        ['q2', '李四', '13900000000', 2.9, 0.7]
      ],
      note: '注：姓名与手机号仅供核对。'
    }
  ],
  keyValues: { 样本量: 10, 姓名: '张三', 手机号: '13800000000', 均值: 3.4 },
  diagnostics: [{ kind: 'assumption', label: '正态性检验', value: 'p = .120' }],
  rawOutput: [
    '=== 描述性统计 ===',
    'DESC|q1|3.4|0.8',
    'RAW_ONLY_MARKER_9F3',
    'CONCL|q1 均值为 3.4'
  ].join('\n')
}

describe('buildInterpretPrompt：默认策略不发 rawOutput，敏感列/关键数值被屏蔽', () => {
  it('默认（不传 policy，读全局默认）：rawOutput 正文不进入 prompt，表格列与 keyValues 键被移除', () => {
    const prompt = buildInterpretPrompt(ANALYSIS)
    // 基本结构仍在
    expect(prompt).toContain('分析类型：')
    expect(prompt).toContain('假设检验诊断：')
    expect(prompt).toContain('正态性检验: p = .120')
    // rawOutput 默认不发：唯一标记与 CONCL 行都不在 prompt 里
    expect(prompt).toContain('原始 R 输出：\n（原始 R 输出未发送')
    expect(prompt).not.toContain('RAW_ONLY_MARKER_9F3')
    expect(prompt).not.toContain('DESC|q1|3.4|0.8')
    expect(prompt).not.toContain('CONCL|q1 均值为 3.4')
    // 敏感列名与取值都不出现
    for (const marker of ['姓名', '手机号', '张三', '李四', '13800000000', '13900000000']) {
      expect(prompt, `默认解读 prompt 不应包含「${marker}」`).not.toContain(marker)
    }
    // 非敏感表格内容仍在，并附屏蔽说明
    expect(prompt).toContain('表1 描述性统计（含***与***）')
    expect(prompt).toContain('变量\tM\tSD')
    expect(prompt).toContain('q1\t3.4\t0.8')
    expect(prompt).toContain('q2\t2.9\t0.7')
    expect(prompt).toContain('注：***与***仅供核对。')
    expect(prompt).toContain('已按隐私策略移除 2 个敏感列')
    // keyValues：敏感键移除，其余保留，并附说明
    expect(prompt).toContain('样本量 = 10')
    expect(prompt).toContain('均值 = 3.4')
    expect(prompt).not.toContain('姓名 = 张三')
    expect(prompt).not.toContain('手机号 = 13800000000')
    expect(prompt).toContain('已按隐私策略移除 2 个敏感关键数值')
  })

  it('sendRawOutput=true 才包含截断 rawOutput；表格/关键数值的敏感列屏蔽仍然生效', () => {
    const prompt = buildInterpretPrompt(ANALYSIS, mkPolicy({ sendRawOutput: true }))
    // 显式开启后 rawOutput 标记与 CONCL 进入 prompt
    expect(prompt).toContain('RAW_ONLY_MARKER_9F3')
    expect(prompt).toContain('DESC|q1|3.4|0.8')
    expect(prompt).toContain('CONCL|q1 均值为 3.4')
    // 敏感列依然不进表格/keyValues/标题/表注
    expect(prompt).toContain('变量\tM\tSD')
    expect(prompt).not.toContain('姓名')
    expect(prompt).not.toContain('手机号')
    expect(prompt).not.toContain('张三')
    expect(prompt).not.toContain('13800000000')
    expect(prompt).not.toContain('姓名 = 张三')
    expect(prompt).toContain('已按隐私策略移除 2 个敏感列')
  })

  it('自定义敏感列（精确列名）同样从表格列、标题、表注与 keyValues 中移除', () => {
    const custom: ParsedAnalysis = {
      type: 'descriptive',
      tables: [
        {
          title: '表1 备注核对',
          headers: ['变量', '备注', 'M'],
          rows: [['q1', '内部备注-甲', 3.4]],
          note: '注：备注为内部字段。'
        }
      ],
      keyValues: { 备注: '内部备注-甲', 样本量: 10 },
      diagnostics: [],
      rawOutput: 'CONCL|ok'
    }
    const prompt = buildInterpretPrompt(custom, mkPolicy({ sensitiveColumns: ['备注'] }))
    expect(prompt).not.toContain('备注')
    expect(prompt).not.toContain('内部备注-甲')
    expect(prompt).toContain('变量\tM')
    expect(prompt).toContain('q1\t3.4')
    expect(prompt).toContain('样本量 = 10')
    expect(prompt).toContain('已按隐私策略移除 1 个敏感列')
    expect(prompt).toContain('已按隐私策略移除 1 个敏感关键数值')
  })

  it('仅含敏感列的表整表省略（连标题都不发）', () => {
    const allSensitive: ParsedAnalysis = {
      type: 'descriptive',
      tables: [
        {
          title: '表1 姓名与手机号',
          headers: ['姓名', '手机号'],
          rows: [['张三', '13800000000']],
          note: ''
        }
      ],
      keyValues: {},
      diagnostics: [],
      rawOutput: ''
    }
    const prompt = buildInterpretPrompt(allSensitive)
    expect(prompt).not.toContain('姓名')
    expect(prompt).not.toContain('手机号')
    expect(prompt).not.toContain('张三')
    expect(prompt).not.toContain('13800000000')
    expect(prompt).not.toContain('表1 姓名与手机号')
    expect(prompt).toContain('已按隐私策略省略 1 张仅含敏感列的表')
  })

  it('I-9 兜底保留：diagnostics 为空时只从 rawOutput 提取 *_WARN/*_NOTE 行，不发整段 rawOutput', () => {
    const fallback: ParsedAnalysis = {
      type: 'sem',
      tables: [],
      keyValues: {},
      diagnostics: [],
      rawOutput: [
        '=== 结构方程模型 (SEM) ===',
        'SEM_NOTE|多起点一致性 3/3',
        'CONCL|结构模型整体可接受'
      ].join('\n')
    }
    const prompt = buildInterpretPrompt(fallback)
    const diagSection = prompt.split('假设检验诊断：')[1]?.split('三线表数据：')[0] ?? ''
    expect(diagSection).toContain('SEM_NOTE: 多起点一致性 3/3')
    expect(diagSection).not.toContain('（无）')
    // rawOutput 正文（含 CONCL 行）不发送
    expect(prompt).not.toContain('CONCL|结构模型整体可接受')
    expect(prompt).toContain('原始 R 输出：\n（原始 R 输出未发送')
  })

  it('不传 policy 时默认读取 getModelSharingPolicy()（localStorage 中开启 rawOutput 后生效）', () => {
    vi.stubGlobal('localStorage', {
      getItem: (k: string): string | null =>
        k === MODEL_SHARING_STORAGE_KEY
          ? JSON.stringify({
              version: 1,
              mode: 'preview',
              previewRows: 2,
              sensitiveColumns: [],
              sendRawOutput: true
            })
          : null,
      setItem: () => {},
      removeItem: () => {}
    })
    const prompt = buildInterpretPrompt(ANALYSIS)
    expect(prompt).toContain('RAW_ONLY_MARKER_9F3')
    // 即使开启 rawOutput，表格敏感列仍被屏蔽
    expect(prompt).not.toContain('姓名')
    expect(prompt).not.toContain('张三')
    expect(prompt).not.toContain('13800000000')
    expect(prompt).toContain('变量\tM\tSD')
  })
})

describe('generateInterpretation：真正传给 aiService.chat 的 prompt 已按 policy 过滤', () => {
  it('默认策略：请求不含 rawOutput、敏感列取值；显式 sendRawOutput=true 才带上 rawOutput', async () => {
    vi.spyOn(aiService, 'isConfigured').mockReturnValue(true)
    const chat = vi.spyOn(aiService, 'chat').mockResolvedValue({ content: '解读结果' })

    // 1) 默认策略（不传 policy，读全局默认）
    const out = await generateInterpretation(ANALYSIS)
    expect(out).toBe('解读结果')
    expect(chat).toHaveBeenCalledTimes(1)
    const messages = chat.mock.calls[0][0]
    expect(messages).toHaveLength(1)
    const prompt = messages[0].content
    expect(prompt).toContain('分析类型：')
    expect(prompt).not.toContain('RAW_ONLY_MARKER_9F3')
    expect(prompt).not.toContain('CONCL|q1 均值为 3.4')
    expect(prompt).not.toContain('张三')
    expect(prompt).not.toContain('李四')
    expect(prompt).not.toContain('13800000000')
    expect(prompt).not.toContain('姓名')
    expect(prompt).not.toContain('手机号')
    expect(prompt).toContain('变量\tM\tSD')

    // 2) 显式开启 rawOutput：请求带上 rawOutput，但敏感表格列仍被移除
    chat.mockClear()
    const out2 = await generateInterpretation(ANALYSIS, mkPolicy({ sendRawOutput: true }))
    expect(out2).toBe('解读结果')
    expect(chat).toHaveBeenCalledTimes(1)
    const prompt2 = chat.mock.calls[0][0][0].content
    expect(prompt2).toContain('RAW_ONLY_MARKER_9F3')
    expect(prompt2).toContain('CONCL|q1 均值为 3.4')
    expect(prompt2).not.toContain('张三')
    expect(prompt2).not.toContain('13800000000')
    expect(prompt2).not.toContain('姓名')
    expect(prompt2).toContain('变量\tM\tSD')
  })
})
