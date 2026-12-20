import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, statSync } from 'fs'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import {
  MAX_DOCX_TABLES,
  MAX_DOCX_TABLE_COLS,
  MAX_REPORT_CAPTION_CHARS,
  MAX_REPORT_HEADING_CHARS,
  MAX_REPORT_IMAGE_BYTES,
  MAX_REPORT_IMAGES,
  MAX_REPORT_SECTIONS,
  MAX_REPORT_TABLES,
  PNG_DATA_URL_PREFIX,
  buildReportBatchCommands,
  countReportImages,
  countReportTables,
  decodePngDataUrl,
  flattenReportImages,
  parseOfficecliEnvelope,
  planReportExport,
  validateReportPayload,
  type NormalizedReportPayload,
  type OfficecliBatchCommand
} from '../savImport'
import { DOCX_REPORT_LIMITS } from '../../shared/docxReport'

/**
 * T53（报告实体）主进程侧测试：多节 Word 报告 + 图片。
 *
 * 覆盖三层：
 *   1) `validateReportPayload`：多节/表/图/图注的正例与逐项拒绝（错误信息须能定位到第几节第几张）。
 *   2) `buildReportBatchCommands`：段落计数（图片锚点 `/body/p[N]`）、跨节连续表序号、图注段、无图无 picture。
 *   3) 真实 officecli 端到端（`resources/bin/officecli.exe` 存在且两张真实截图存在时才跑）：
 *      与 IPC 相同的落盘/命令/三进程流程 → 检查 docx ZIP 内 media 图片、OpenXML validate、文档结构。
 */

/* ═══════════════════════════════════════════════════════════════
 * 测试夹具
 * ═══════════════════════════════════════════════════════════════ */

/** 构造带合法 PNG magic（89 50 4E 47）的字节串；validator 只按契约检查 magic 前 4 字节 */
function pngBytes(size = 64): Buffer {
  const buf = Buffer.alloc(Math.max(size, 8))
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(buf)
  for (let i = 4; i < buf.length; i++) buf[i] = i % 251
  return buf
}

function pngDataUrl(buf: Buffer = pngBytes()): string {
  return PNG_DATA_URL_PREFIX + buf.toString('base64')
}

const TINY_PNG = pngDataUrl()

function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: '综合分析报告',
    savePath: 'C:/tmp/report.docx',
    sections: [{ heading: '一、描述统计' }],
    ...overrides
  }
}

type AddParagraphProps = Record<string, string>

/** 取出所有在 `/` 上追加的段落命令的 props（顺序即 /body/p[1..N]） */
function rootParagraphs(cmds: OfficecliBatchCommand[]): AddParagraphProps[] {
  return cmds
    .filter((c) => c.command === 'add' && c.parent === '/' && c.type === 'paragraph')
    .map((c) => c.props as AddParagraphProps)
}

function pictureCommands(cmds: OfficecliBatchCommand[]): OfficecliBatchCommand[] {
  return cmds.filter((c) => c.command === 'add' && c.type === 'picture')
}

function setPaths(cmds: OfficecliBatchCommand[]): string[] {
  return cmds.filter((c) => c.command === 'set').map((c) => String(c.path ?? ''))
}

/* ═══════════════════════════════════════════════════════════════
 * 一、validateReportPayload
 * ═══════════════════════════════════════════════════════════════ */

describe('validateReportPayload 正例（归一化与上限）', () => {
  it('accepts a minimal report and fills empty defaults', () => {
    const out = validateReportPayload(basePayload())
    expect(out.title).toBe('综合分析报告')
    expect(out.savePath).toBe('C:/tmp/report.docx')
    expect(out.sections).toHaveLength(1)
    expect(out.sections[0]).toEqual({ heading: '一、描述统计', interpretation: '', tables: [], images: [] })
    expect(flattenReportImages(out)).toEqual([])
    expect(countReportImages(out)).toBe(0)
    expect(countReportTables(out)).toBe(0)
  })

  it('normalizes a multi-section report: tables (reusable table rules), interpretation, images + captions', () => {
    const out = validateReportPayload({
      title: '综合报告',
      savePath: 'C:/tmp/report.docx',
      sections: [
        {
          heading: '一、描述统计',
          interpretation: '第一行\n\n第二行',
          tables: [
            { title: '表1 描述统计', headers: ['变量', 'N'], rows: [['成绩', 10], ['人数']], note: '注：N=10' },
            { headers: ['a', 'b'], rows: [[1, 2]] }
          ],
          images: [
            { dataUrl: pngDataUrl(pngBytes(64)), caption: '  图 1 直方图  ' },
            { dataUrl: pngDataUrl(pngBytes(128)) }
          ]
        },
        { heading: '二、相关分析', tables: [], images: [] }
      ]
    })

    expect(out.sections).toHaveLength(2)
    expect(out.sections[0].interpretation).toBe('第一行\n\n第二行')
    expect(out.sections[0].tables).toHaveLength(2)

    // 表格沿用单次导出归一化：数字 → 字符串；参差行保持原样（只写该行真实存在的单元格，
    // 缺的列由 officecli 空单元格表现）；cols = max(headers, 最长行)
    const [t1, t2] = out.sections[0].tables
    expect(t1.title).toBe('表1 描述统计')
    expect(t1.note).toBe('注：N=10')
    expect(t1.headers).toEqual(['变量', 'N'])
    expect(t1.rows).toEqual([['成绩', '10'], ['人数']])
    expect(t1).toMatchObject({ cols: 2, tableRows: 3 })
    expect(t2).toMatchObject({ title: '', note: '', cols: 2, tableRows: 2 })
    expect(t2.headers).toEqual(['a', 'b'])
    expect(t2.rows).toEqual([['1', '2']])

    // 图注去首尾空白；无 caption → ''；bytes 为解码后长度
    expect(out.sections[0].images[0]).toMatchObject({ caption: '图 1 直方图', bytes: 64 })
    expect(out.sections[0].images[0].dataUrl).toBe(pngDataUrl(pngBytes(64)))
    expect(out.sections[0].images[1]).toMatchObject({ caption: '', bytes: 128 })

    // flatten 顺序 = 节顺序 → 节内图片顺序
    expect(flattenReportImages(out).map((i) => i.caption)).toEqual(['图 1 直方图', ''])
    expect(countReportImages(out)).toBe(2)
    expect(countReportTables(out)).toBe(2)
  })

  it('treats missing or null optional fields (interpretation/tables/images/caption) as empty', () => {
    const out = validateReportPayload({
      title: 't',
      savePath: 'x.docx',
      sections: [
        { heading: 'h', interpretation: null, tables: null, images: null },
        { heading: 'h2', interpretation: '', tables: [], images: [{ dataUrl: TINY_PNG, caption: null }] }
      ]
    })
    expect(out.sections[0]).toEqual({ heading: 'h', interpretation: '', tables: [], images: [] })
    expect(out.sections[1].images[0].caption).toBe('')
  })

  it('truncates over-long captions and headings instead of rejecting', () => {
    const longCaption = `图 ${'注'.repeat(MAX_REPORT_CAPTION_CHARS + 50)}`
    const longHeading = `一、${'标'.repeat(MAX_REPORT_HEADING_CHARS + 50)}`
    const out = validateReportPayload({
      title: 't',
      savePath: 'x.docx',
      sections: [{ heading: longHeading, images: [{ dataUrl: TINY_PNG, caption: longCaption }] }]
    })
    expect(out.sections[0].heading).toHaveLength(MAX_REPORT_HEADING_CHARS)
    expect(out.sections[0].images[0].caption).toHaveLength(MAX_REPORT_CAPTION_CHARS)
    expect(out.sections[0].images[0].caption.startsWith('图 注')).toBe(true)
  })

  it('accepts the boundaries: 30 sections, 30 images, exactly 8MB PNG, 50 tables', () => {
    expect(DOCX_REPORT_LIMITS.maxSections).toBe(MAX_REPORT_SECTIONS)
    expect(DOCX_REPORT_LIMITS.maxImages).toBe(MAX_REPORT_IMAGES)
    expect(DOCX_REPORT_LIMITS.maxImageBytes).toBe(MAX_REPORT_IMAGE_BYTES)
    expect(DOCX_REPORT_LIMITS.maxCaptionChars).toBe(MAX_REPORT_CAPTION_CHARS)
    expect(DOCX_REPORT_LIMITS.maxHeadingChars).toBe(MAX_REPORT_HEADING_CHARS)
    expect(MAX_REPORT_TABLES).toBe(MAX_DOCX_TABLES)
    expect(DOCX_REPORT_LIMITS.maxTables).toBe(MAX_DOCX_TABLES)

    // 30 节 + 30 图（同一节）
    const sections = Array.from({ length: 30 }, (_, i) => ({
      heading: `第 ${i + 1} 节`,
      ...(i === 0 ? { images: Array.from({ length: 30 }, () => ({ dataUrl: TINY_PNG })) } : {})
    }))
    const atLimit = validateReportPayload({ title: '上限', savePath: 'x.docx', sections })
    expect(atLimit.sections).toHaveLength(30)
    expect(countReportImages(atLimit)).toBe(30)

    // 单张解码后恰好 8MB：允许（≤ 8MB）
    const exact = validateReportPayload({
      title: 't',
      savePath: 'x.docx',
      sections: [{ heading: 'h', images: [{ dataUrl: pngDataUrl(pngBytes(MAX_REPORT_IMAGE_BYTES)) }] }]
    })
    expect(exact.sections[0].images[0].bytes).toBe(MAX_REPORT_IMAGE_BYTES)
    expect(decodePngDataUrl(exact.sections[0].images[0].dataUrl).length).toBe(MAX_REPORT_IMAGE_BYTES)

    // 50 张表（跨两节 26 + 24）
    const mkTables = (n: number): Array<Record<string, unknown>> =>
      Array.from({ length: n }, () => ({ headers: ['h'], rows: [['1']] }))
    const manyTables = validateReportPayload({
      title: 't',
      savePath: 'x.docx',
      sections: [
        { heading: '一', tables: mkTables(26) },
        { heading: '二', tables: mkTables(24) }
      ]
    })
    expect(countReportTables(manyTables)).toBe(MAX_REPORT_TABLES)
  })
})

describe('validateReportPayload 拒绝（中文错误 + 第几节/第几张定位）', () => {
  it('rejects invalid top-level shapes and fields', () => {
    expect(() => validateReportPayload(null)).toThrow('导出请求必须是对象')
    expect(() => validateReportPayload('x')).toThrow('导出请求必须是对象')
    expect(() => validateReportPayload([])).toThrow('导出请求必须是对象')
    expect(() => validateReportPayload(basePayload({ title: 42 }))).toThrow('title 必须是字符串')
    expect(() => validateReportPayload(basePayload({ title: '' }))).toThrow('title 不能为空')
    expect(() => validateReportPayload(basePayload({ title: '   ' }))).toThrow('title 不能为空')
    expect(() => validateReportPayload(basePayload({ savePath: 42 }))).toThrow('savePath 必须是字符串')
    expect(() => validateReportPayload(basePayload({ savePath: '' }))).toThrow('savePath 必须是字符串')
    expect(() => validateReportPayload(basePayload({ sections: undefined }))).toThrow('sections 必须是数组')
    expect(() => validateReportPayload(basePayload({ sections: 'nope' }))).toThrow('sections 必须是数组')
    expect(() => validateReportPayload(basePayload({ sections: [] }))).toThrow('sections 不能为空')
  })

  it('rejects > 30 sections with the actual count', () => {
    const sections = Array.from({ length: MAX_REPORT_SECTIONS + 1 }, (_, i) => ({ heading: `第${i + 1}节` }))
    expect(() => validateReportPayload({ title: 't', savePath: 'x.docx', sections })).toThrow(
      `节数超限（${MAX_REPORT_SECTIONS + 1} > ${MAX_REPORT_SECTIONS}）`
    )
  })

  it('rejects malformed sections and points at the section index', () => {
    expect(() => validateReportPayload(basePayload({ sections: [null] }))).toThrow('第 1 节：section 必须是对象')
    expect(() => validateReportPayload(basePayload({ sections: [{}] }))).toThrow('第 1 节：heading 必须是字符串')
    expect(() => validateReportPayload(basePayload({ sections: [{ heading: '  ' }] }))).toThrow(
      '第 1 节：heading 不能为空'
    )
    expect(() =>
      validateReportPayload(basePayload({ sections: [{ heading: 'ok' }, { heading: '  ' }] }))
    ).toThrow('第 2 节：heading 不能为空')
    expect(() =>
      validateReportPayload(basePayload({ sections: [{ heading: 'ok', interpretation: 42 }] }))
    ).toThrow('第 1 节：interpretation 必须是字符串')
    expect(() =>
      validateReportPayload(basePayload({ sections: [{ heading: 'ok', tables: 'nope' }] }))
    ).toThrow('第 1 节：tables 必须是数组')
    expect(() =>
      validateReportPayload(basePayload({ sections: [{ heading: 'ok', images: 42 }] }))
    ).toThrow('第 1 节：images 必须是数组')
  })

  it('reuses table validation and localizes errors to 第 X 节第 Y 张表', () => {
    const second = (tables: unknown): Record<string, unknown> => ({
      title: 't',
      savePath: 'x.docx',
      sections: [{ heading: '一、有效节' }, { heading: '二、问题节', tables }]
    })
    expect(() => validateReportPayload(second([null]))).toThrow('第 2 节第 1 张表：表格必须是对象')
    expect(() => validateReportPayload(second([{ headers: 'x', rows: [] }]))).toThrow(
      '第 2 节第 1 张表：headers 必须是数组'
    )
    expect(() => validateReportPayload(second([{ headers: ['a'] }]))).toThrow(
      '第 2 节第 1 张表：rows 必须是数组'
    )
    expect(() => validateReportPayload(second([{ headers: ['a'], rows: [['1'], 'bad'] }]))).toThrow(
      '第 2 节第 1 张表：rows 的元素必须是数组'
    )
    expect(() => validateReportPayload(second([{ headers: [], rows: [] }]))).toThrow(
      '第 2 节第 1 张表：表头与数据行都为空'
    )
    // 第二张表的问题要指向第 2 张
    expect(() =>
      validateReportPayload(second([{ headers: ['a'], rows: [['1']] }, { headers: [], rows: [] }]))
    ).toThrow('第 2 节第 2 张表：表头与数据行都为空')

    // 列数上限：表头 61 列
    expect(() =>
      validateReportPayload(second([{ headers: Array.from({ length: MAX_DOCX_TABLE_COLS + 1 }, (_, i) => `c${i}`), rows: [] }]))
    ).toThrow(`第 2 节第 1 张表：列数超限（${MAX_DOCX_TABLE_COLS + 1} > ${MAX_DOCX_TABLE_COLS}）`)
    // 列数上限：数据行 61 列（headers 只有 1 列时 cols = max = 61）
    expect(() =>
      validateReportPayload(second([{ headers: ['a'], rows: [Array.from({ length: MAX_DOCX_TABLE_COLS + 1 }, () => '1')] }]))
    ).toThrow(`第 2 节第 1 张表：列数超限（${MAX_DOCX_TABLE_COLS + 1} > ${MAX_DOCX_TABLE_COLS}）`)
    // 行数上限：1000 数据行 + 表头 > 1000
    expect(() =>
      validateReportPayload(second([{ headers: ['a'], rows: Array.from({ length: 1000 }, () => ['1']) }]))
    ).toThrow('第 2 节第 1 张表：行数超限（1000 + 表头 > 1000）')
  })

  it('rejects > 50 tables across sections and > 60000 cells document-wide', () => {
    const mk = (n: number): Array<Record<string, unknown>> =>
      Array.from({ length: n }, () => ({ headers: ['h'], rows: [['1']] }))
    expect(() =>
      validateReportPayload({
        title: 't',
        savePath: 'x.docx',
        sections: [
          { heading: '一', tables: mk(26) },
          { heading: '二', tables: mk(25) }
        ]
      })
    ).toThrow('表格数量超限（51 > 50）')
    expect(() =>
      validateReportPayload({
        title: 't',
        savePath: 'x.docx',
        sections: [{ heading: '一', tables: mk(51) }]
      })
    ).toThrow('表格数量超限（51 > 50）')

    // 1000 行 × 60 列 = 60060 单元格（单表）→ 超 60000 总量；用两个 500×60 表跨节累计验证
    const wide = (rows: number): Record<string, unknown> => ({
      headers: Array.from({ length: 60 }, (_, i) => `h${i}`),
      rows: Array.from({ length: rows }, () => Array.from({ length: 60 }, () => 'x'))
    })
    // 500 行 × 60 列 × 1 表 = 30060；两表 = 60120 > 60000（各自都未超单表上限）
    expect(() =>
      validateReportPayload({
        title: 't',
        savePath: 'x.docx',
        sections: [
          { heading: '一', tables: [wide(500)] },
          { heading: '二', tables: [wide(500)] }
        ]
      })
    ).toThrow('单元格总量超限（> 60000）')
  })

  it('rejects non-PNG / malformed / bad-magic image data URLs with 第 X 节第 Y 张图', () => {
    const second = (images: unknown): Record<string, unknown> => ({
      title: 't',
      savePath: 'x.docx',
      sections: [{ heading: '一、有效节', images: [{ dataUrl: TINY_PNG }] }, { heading: '二、问题节', images }]
    })
    expect(() => validateReportPayload(second([null]))).toThrow('第 2 节第 1 张图：图片必须是对象')
    expect(() => validateReportPayload(second([{ dataUrl: 42 }]))).toThrow(
      '第 2 节第 1 张图：仅支持 PNG data URL'
    )
    // jpeg data URL 不支持
    expect(() =>
      validateReportPayload(second([{ dataUrl: 'data:image/jpeg;base64,' + pngBytes().toString('base64') }]))
    ).toThrow('第 2 节第 1 张图：仅支持 PNG data URL')
    // 大小写变体 / 前缀有空白也不接受
    expect(() =>
      validateReportPayload(second([{ dataUrl: 'DATA:IMAGE/PNG;BASE64,' + pngBytes().toString('base64') }]))
    ).toThrow('仅支持 PNG data URL')
    // 空 payload
    expect(() => validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX }]))).toThrow(
      '第 2 节第 1 张图：PNG base64 数据为空'
    )
    // 非法字符 / 长度 % 4 === 1 / 非法尾比特 / 内嵌填充
    expect(() =>
      validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX + 'not-base64!!!' }]))
    ).toThrow('第 2 节第 1 张图：PNG base64 数据无效')
    expect(() => validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX + 'AAAA=' }]))).toThrow(
      '第 2 节第 1 张图：PNG base64 数据无效'
    )
    // 'AB==' 解码后为 00，重新编码是 'AA==' → 非规范尾比特，必须拒绝（不能洗白成"合法 base64"）
    expect(() => validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX + 'AB==' }]))).toThrow(
      '第 2 节第 1 张图：PNG base64 数据无效'
    )
    // 合法 base64 但不是 PNG（magic 不符）
    expect(() =>
      validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX + Buffer.from('not a png at all').toString('base64') }]))
    ).toThrow('第 2 节第 1 张图：不是有效的 PNG 图片')
    // 只有 4 字节 magic 但总长不足 4 → 同样不是合法 PNG
    expect(() =>
      validateReportPayload(second([{ dataUrl: PNG_DATA_URL_PREFIX + Buffer.from([0x89, 0x50]).toString('base64') }]))
    ).toThrow('不是有效的 PNG 图片')
    // 错误定位精确到「第 2 节第 2 张图」
    expect(() =>
      validateReportPayload(second([{ dataUrl: TINY_PNG }, { dataUrl: PNG_DATA_URL_PREFIX + 'AAAA' }]))
    ).toThrow('第 2 节第 2 张图：不是有效的 PNG 图片')
    // caption 类型
    expect(() =>
      validateReportPayload(second([{ dataUrl: TINY_PNG, caption: 123 }]))
    ).toThrow('第 2 节第 1 张图：caption 必须是字符串')
  })

  it('rejects an image larger than 8MB decoded and accepts 8MB', () => {
    const tooBig = pngDataUrl(pngBytes(MAX_REPORT_IMAGE_BYTES + 1))
    expect(() =>
      validateReportPayload({
        title: 't',
        savePath: 'x.docx',
        sections: [{ heading: '一', images: [{ dataUrl: TINY_PNG }] }, { heading: '二', images: [{ dataUrl: tooBig }] }]
      })
    ).toThrow(`第 2 节第 1 张图：图片过大（解码后 ${MAX_REPORT_IMAGE_BYTES + 1} 字节，上限 ${MAX_REPORT_IMAGE_BYTES} 字节）`)

    // 远超上限：走早拒分支（不分配/不完整解码），仍是可读的「图片过大」
    const wayTooBig = PNG_DATA_URL_PREFIX + 'A'.repeat(4 * Math.ceil((MAX_REPORT_IMAGE_BYTES + 3) / 3) + 4)
    expect(() =>
      validateReportPayload({ title: 't', savePath: 'x.docx', sections: [{ heading: '一', images: [{ dataUrl: wayTooBig }] }] })
    ).toThrow(/第 1 节第 1 张图：图片过大/)
  })

  it('rejects > 30 images across sections with the actual count', () => {
    const many = (n: number): Array<{ dataUrl: string }> => Array.from({ length: n }, () => ({ dataUrl: TINY_PNG }))
    expect(() =>
      validateReportPayload({
        title: 't',
        savePath: 'x.docx',
        sections: [
          { heading: '一', images: many(16) },
          { heading: '二', images: many(15) }
        ]
      })
    ).toThrow(`图片数量超限（31 > ${MAX_REPORT_IMAGES}）`)
    expect(() =>
      validateReportPayload({ title: 't', savePath: 'x.docx', sections: [{ heading: '一', images: many(31) }] })
    ).toThrow(`图片数量超限（31 > ${MAX_REPORT_IMAGES}）`)
  })
})

describe('decodePngDataUrl', () => {
  it('decodes a valid PNG data URL back to the exact bytes', () => {
    const png = pngBytes(257)
    expect(decodePngDataUrl(pngDataUrl(png))).toEqual(png)
  })

  it('accepts unpadded base64 (equivalent standard encoding) and reports label-prefixed errors', () => {
    const png = pngBytes(64) // 64 字节 → base64 末尾可能带 '='；去掉填充仍应等价
    const padded = png.toString('base64')
    const unpadded = padded.replace(/=+$/, '')
    expect(decodePngDataUrl(PNG_DATA_URL_PREFIX + unpadded)).toEqual(png)
    expect(() => decodePngDataUrl('data:image/png;base64,', '第 3 张图')).toThrow(/^第 3 张图：/)
    expect(() => decodePngDataUrl(pngDataUrl(png).replace('data:image/png', 'data:image/gif'))).toThrow(
      '仅支持 PNG data URL'
    )
  })

  it('allows overriding maxBytes for small-boundary checks', () => {
    const png = pngBytes(100)
    expect(decodePngDataUrl(pngDataUrl(png), '图', 100)).toHaveLength(100)
    expect(() => decodePngDataUrl(pngDataUrl(png), '图', 99)).toThrow('图片过大')
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 二、buildReportBatchCommands（段落计数 / 表序号 / 图片锚点）
 * ═══════════════════════════════════════════════════════════════ */

/**
 * 3 节报告夹具（与真实 T53 验收形态一致：3 个分析、3 张表、3 张图、其中 2 张带图注）：
 *
 * 段落序号（/body/p[N]）：
 *   1 报告标题
 *   2 一、描述统计（heading）
 *   3 表1 描述统计（表题）          ← 表题占段落
 *   4 注：N=6（表注）               ← 表注占段落
 *   5 第一行解读
 *   6 第二行解读（空行跳过，不占段）
 *   7 ' ' 占位段 ← 图1 的 picture parent = /body/p[7]
 *   8 图 1 直方图（图注）
 *   9 ' ' 占位段 ← 图2（无图注）的 picture parent = /body/p[9]
 *  10 二、相关分析（heading）
 *  11 表3 相关矩阵（表题；表2 无表题不占段）
 *  12 ' ' 占位段 ← 图3 的 picture parent = /body/p[12]
 *  13 图 2 散点图（图注）
 *  14 三、结论（heading）
 *  15 结论行
 * 表格序号（跨节连续）：tbl[1] 表1、tbl[2] 表2、tbl[3] 表3
 */
function reportFixture(): { payload: NormalizedReportPayload; imagePaths: string[] } {
  const payload = validateReportPayload({
    title: '综合报告',
    savePath: 'C:/tmp/report.docx',
    sections: [
      {
        heading: '一、描述统计',
        interpretation: '第一行\n\n第二行',
        tables: [
          { title: '表1 描述统计', headers: ['变量', 'N'], rows: [['成绩', '88.50'], ['人数', '6']], note: '注：N=6' },
          { headers: ['a', 'b'], rows: [['1', '2']] }
        ],
        images: [
          { dataUrl: TINY_PNG, caption: '图 1 直方图' },
          { dataUrl: TINY_PNG }
        ]
      },
      {
        heading: '二、相关分析',
        tables: [{ title: '表3 相关矩阵', headers: ['变量', 'r'], rows: [['x', '.45']] }],
        images: [{ dataUrl: TINY_PNG, caption: '图 2 散点图' }]
      },
      { heading: '三、结论', interpretation: '  \n结论行' }
    ]
  })
  return {
    payload,
    imagePaths: ['C:\\tmp\\rwb-report\\image-1.png', 'C:\\tmp\\rwb-report\\image-2.png', 'C:\\tmp\\rwb-report\\image-3.png']
  }
}

describe('buildReportBatchCommands（命令序列、段落计数、跨节表序号）', () => {
  it('emits the exact paragraph sequence: title / heading / table title+note / interpretation / image placeholder / caption', () => {
    const { payload, imagePaths } = reportFixture()
    const cmds = buildReportBatchCommands(payload, imagePaths)
    expect(rootParagraphs(cmds)).toEqual([
      { text: '综合报告', bold: 'true', size: '18' },
      { text: '一、描述统计', bold: 'true', size: '16' },
      { text: '表1 描述统计', bold: 'true', size: '14' },
      { text: '注：N=6', italic: 'true', size: '10' },
      { text: '第一行' },
      { text: '第二行' },
      { text: ' ' },
      { text: '图 1 直方图', italic: 'true', size: '10' },
      { text: ' ' },
      { text: '二、相关分析', bold: 'true', size: '16' },
      { text: '表3 相关矩阵', bold: 'true', size: '14' },
      { text: ' ' },
      { text: '图 2 散点图', italic: 'true', size: '10' },
      { text: '三、结论', bold: 'true', size: '16' },
      { text: '结论行' }
    ])
    // 首条命令必须是标题段；没有任何表题/表注以外的段落被漏计
    expect(cmds[0]).toEqual({
      command: 'add',
      parent: '/',
      type: 'paragraph',
      props: { text: '综合报告', bold: 'true', size: '18' }
    })
    expect(rootParagraphs(cmds)).toHaveLength(15)
  })

  it('anchors each picture on the placeholder paragraph: parent === /body/p[N], N = paragraphs added so far (7 / 9 / 12)', () => {
    const { payload, imagePaths } = reportFixture()
    const cmds = buildReportBatchCommands(payload, imagePaths)
    const pics = pictureCommands(cmds)
    expect(pics).toHaveLength(3)
    expect(pics.map((p) => p.parent)).toEqual(['/body/p[7]', '/body/p[9]', '/body/p[12]'])
    expect(pics.map((p) => p.props)).toEqual(
      imagePaths.map((src) => ({ src, width: '6in' }))
    )
    for (const p of pics) {
      expect(p.command).toBe('add')
      expect(p.type).toBe('picture')
    }

    // 与实现无关的不变量遍历：任何 picture 的 parent 必须等于「此刻此前已追加的根段落数」，
    // 且前一条命令必须是那个占位段（text=' '）。
    let paragraphsSeen = 0
    const anchors: number[] = []
    cmds.forEach((cmd, idx) => {
      if (cmd.command === 'add' && cmd.parent === '/' && cmd.type === 'paragraph') {
        paragraphsSeen += 1
        return
      }
      if (cmd.command === 'add' && cmd.type === 'picture') {
        const expected = `/body/p[${paragraphsSeen}]`
        expect(cmd.parent).toBe(expected)
        anchors.push(paragraphsSeen)
        const prev = cmds[idx - 1]
        expect(prev).toMatchObject({ command: 'add', parent: '/', type: 'paragraph', props: { text: ' ' } })
      }
    })
    expect(anchors).toEqual([7, 9, 12])
    expect(paragraphsSeen).toBe(15)

    // 图注紧跟 picture 命令（p8 / p13），无图注的图2 后面直接是下一节 heading（不产生空 caption 段）
    const caption1 = cmds.find(
      (c) => c.command === 'add' && c.type === 'paragraph' && (c.props as AddParagraphProps).text === '图 1 直方图'
    )
    expect(caption1?.props).toEqual({ text: '图 1 直方图', italic: 'true', size: '10' })
    const fig2CaptionIdx = cmds.findIndex((c) => (c.props as AddParagraphProps | undefined)?.text === '图 2 散点图')
    const fig2PicIdx = cmds.findIndex((c) => c.type === 'picture' && (c.props as { src: string }).src === imagePaths[2])
    expect(fig2CaptionIdx).toBe(fig2PicIdx + 1)
    // 无图注的图2（占位段 p9）之后的下一条根段落命令就是第二节 heading（p10）
    const afterPic2 = cmds.slice(cmds.findIndex((c) => c.type === 'picture' && (c.props as { src: string }).src === imagePaths[1]) + 1)
    expect(afterPic2.find((c) => c.command === 'add' && c.parent === '/' && c.type === 'paragraph')?.props).toEqual({
      text: '二、相关分析',
      bold: 'true',
      size: '16'
    })
  })

  it('keeps table indices continuous across sections (tbl[1], tbl[2], tbl[3]) and reuses the single-export three-line table commands', () => {
    const { payload, imagePaths } = reportFixture()
    const cmds = buildReportBatchCommands(payload, imagePaths)

    // 表级 set（三线表边框）/ 单元格 set 引用的表序号：严格 1,2,3，无重复、无越界
    const tableIdxSet = new Set<number>()
    const cellTableIdx: number[] = []
    for (const p of setPaths(cmds)) {
      const m = /^\/body\/tbl\[(\d+)\](?:\/tr\[(\d+)\]\/(?:tc\[(\d+)\])?)?$/.exec(p)
      expect(m, `unexpected set path: ${p}`).not.toBeNull()
      if (!m) continue
      const k = Number(m[1])
      tableIdxSet.add(k)
      if (m[2]) cellTableIdx.push(k)
    }
    expect([...tableIdxSet].sort()).toEqual([1, 2, 3])

    // 第二节的表（第三张表，tbl[3]）确实落在跨节连续的序号上：tbl[3] 有 2 列 × 2 行，表头 + 数据
    expect(cellTableIdx).toContain(3)
    const thirdTablePaths = setPaths(cmds).filter((p) => p.startsWith('/body/tbl[3]'))
    expect(thirdTablePaths).toContain('/body/tbl[3]')
    expect(thirdTablePaths).toContain('/body/tbl[3]/tr[1]/tc[1]')
    expect(thirdTablePaths).toContain('/body/tbl[3]/tr[1]/tc[2]')
    expect(thirdTablePaths).toContain('/body/tbl[3]/tr[2]/tc[1]')
    expect(thirdTablePaths).toContain('/body/tbl[3]/tr[2]/tc[2]')
    // 不存在的表序号绝不能出现
    expect(cellTableIdx.every((k) => k >= 1 && k <= 3)).toBe(true)

    // 三线表：tbl[1] 边框 + 表头粗体 + 表头底部细线 + 数据写入（与单次导出一致的三条命令形态）
    // 同一路径可能有多条 set（表头单元格先设底部细线、再设 text/bold），需合并 props 后断言。
    const setProps = (path: string): Record<string, unknown> => {
      const merged: Record<string, unknown> = {}
      for (const c of cmds) {
        if (c.command === 'set' && c.path === path) Object.assign(merged, c.props as Record<string, unknown>)
      }
      return merged
    }
    expect(setProps('/body/tbl[1]')).toMatchObject({
      'border.top': 'single',
      'border.bottom': 'single',
      'border.insideH': 'none',
      'border.insideV': 'none'
    })
    expect(setProps('/body/tbl[1]/tr[1]/tc[1]')).toMatchObject({
      text: '变量',
      bold: 'true',
      'border.bottom': 'single'
    })
    expect(setProps('/body/tbl[1]/tr[1]/tc[2]')).toMatchObject({ text: 'N', bold: 'true', 'border.bottom': 'single' })
    expect(setProps('/body/tbl[1]/tr[2]/tc[1]')).toMatchObject({ text: '成绩' })

    // 建表命令：表 1/2 在第一节、表 3 在第二节；rows/cols 取自归一化结果
    const addTables = cmds.filter((c) => c.command === 'add' && c.type === 'table')
    expect(addTables.map((c) => c.props)).toEqual([
      { rows: '3', cols: '2' },
      { rows: '2', cols: '2' },
      { rows: '2', cols: '2' }
    ])
    // 第二节的 heading（p10）出现在表 3 的建表命令之前、表 2 的建表命令之后
    const heading2Idx = cmds.findIndex(
      (c) => c.command === 'add' && c.parent === '/' && c.type === 'paragraph' && (c.props as AddParagraphProps).text === '二、相关分析'
    )
    const tblAddIndexes = cmds.map((c, i) => (c.command === 'add' && c.type === 'table' ? i : -1)).filter((i) => i >= 0)
    expect(tblAddIndexes).toHaveLength(3)
    expect(tblAddIndexes[2]).toBeGreaterThan(heading2Idx)
    expect(tblAddIndexes[1]).toBeLessThan(heading2Idx)
  })

  it('does not emit any picture command when the report has no images, and respects captions only when present', () => {
    const payload = validateReportPayload(basePayload({ sections: [{ heading: '只有标题' }] }))
    const cmds = buildReportBatchCommands(payload, [])
    expect(pictureCommands(cmds)).toEqual([])
    expect(rootParagraphs(cmds)).toEqual([
      { text: '综合分析报告', bold: 'true', size: '18' },
      { text: '只有标题', bold: 'true', size: '16' }
    ])

    const withEmptyCaption = validateReportPayload({
      title: 't',
      savePath: 'x.docx',
      sections: [{ heading: 'h', images: [{ dataUrl: TINY_PNG, caption: '   ' }] }]
    })
    expect(withEmptyCaption.sections[0].images[0].caption).toBe('')
    const cmds2 = buildReportBatchCommands(withEmptyCaption, ['C:\\tmp\\image-1.png'])
    expect(rootParagraphs(cmds2)).toEqual([
      { text: 't', bold: 'true', size: '18' },
      { text: 'h', bold: 'true', size: '16' },
      { text: ' ' }
    ])
    expect(pictureCommands(cmds2).map((p) => p.parent)).toEqual(['/body/p[3]'])
  })

  it('rejects imagePaths/count mismatches and empty paths (builder never silently mis-anchors)', () => {
    const { payload, imagePaths } = reportFixture()
    expect(() => buildReportBatchCommands(payload, imagePaths.slice(0, 2))).toThrow(
      'imagePaths 数量（2）与报告图片数量（3）不一致'
    )
    expect(() =>
      buildReportBatchCommands(validateReportPayload(basePayload()), ['C:\\tmp\\unexpected.png'])
    ).toThrow('imagePaths 数量（1）与报告图片数量（0）不一致')
    expect(() =>
      buildReportBatchCommands(payload, [imagePaths[0], '  ', imagePaths[2]])
    ).toThrow('第 2 张图片的落盘路径无效')
  })

  it('plans a constant 3 subprocesses (create / batch / close) and commandCount === commands.length', () => {
    const { payload, imagePaths } = reportFixture()
    const plan = planReportExport(payload, imagePaths)
    expect(plan.processCount).toBe(3)
    expect(plan.commands).toEqual(buildReportBatchCommands(payload, imagePaths))
    expect(plan.commandCount).toBe(plan.commands.length)
    expect(plan.commandCount).toBeGreaterThan(15)
  })
})

/* ═══════════════════════════════════════════════════════════════
 * 三、真实 officecli 端到端（有二进制 + 真实截图才运行，否则 skip）
 * ═══════════════════════════════════════════════════════════════ */

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(__dirname, '..', '..', '..')
const CLI_PATH = join(REPO_ROOT, 'resources', 'bin', 'officecli.exe')
const E2E_IMAGE_FILES = ['welcome.png', 'wizard.png'].map((f) => join(REPO_ROOT, 'docs', 'screenshots', f))
const HAS_E2E = existsSync(CLI_PATH) && E2E_IMAGE_FILES.every((f) => existsSync(f))
const describeE2E = HAS_E2E ? describe : describe.skip

interface ZipEntryInfo {
  name: string
  size: number
  compressedSize: number
  method: number
}

/** 读取 ZIP 中央目录（只取文件名/大小；docx 很小，不涉及 ZIP64） */
function listZipEntries(buf: Buffer): ZipEntryInfo[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是合法 ZIP：找不到 EOCD')
  const total = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  const entries: ZipEntryInfo[] = []
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('ZIP 中央目录损坏')
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const size = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    entries.push({
      name: buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8'),
      size,
      compressedSize,
      method
    })
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

describeE2E('真实 officecli 端到端（T53 验收形态：3 个分析 → 3 表 + 2 图）', () => {
  it(
    'validate → 图片落盘 image-1/2.png → create/batch/close → docx 含 2 张 media PNG + 3 表，OpenXML validate 通过',
    async () => {
      const work = await mkdtemp(join(tmpdir(), 'rwb-t53-e2e-'))
      const docxPath = join(work, 'report.docx')
      const run = (args: string[]) =>
        execFileAsync(CLI_PATH, args, { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 })

      try {
        // 真实 PNG 文件 → data URL（与 renderer 的 PlotViewer 产物同形：data:image/png;base64,...）
        const pngDataUrls = E2E_IMAGE_FILES.map(
          (f) => PNG_DATA_URL_PREFIX + readFileSync(f).toString('base64')
        )
        expect(readFileSync(E2E_IMAGE_FILES[0]).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))

        // 3 个分析（section）、3 张表、2 张图（第 1 节与第 2 节各 1 张，第 3 节无图）
        const payload = validateReportPayload({
          title: 'T53 端到端验证报告',
          savePath: docxPath,
          sections: [
            {
              heading: '一、描述统计',
              interpretation: '第一行解读\n\n第二行解读',
              tables: [
                {
                  title: '表1 描述统计',
                  headers: ['变量', 'M', 'SD'],
                  rows: [['成绩', '88.50', '12.34'], ['人数', '6', '-']],
                  note: '注：示例数据。'
                }
              ],
              images: [{ dataUrl: pngDataUrls[0], caption: '图 1 工作台欢迎页' }]
            },
            {
              heading: '二、相关分析',
              tables: [
                {
                  title: '表2 相关分析',
                  headers: ['变量', 'r', 'p'],
                  rows: [['x–y', '.45', '.012']],
                  note: '注：p < .05。'
                }
              ],
              images: [{ dataUrl: pngDataUrls[1], caption: '图 2 向导页' }]
            },
            {
              heading: '三、回归分析',
              tables: [
                {
                  title: '表3 回归系数',
                  headers: ['预测变量', 'B', 'SE', 'β'],
                  rows: [['x', '0.45', '0.12', '0.42']],
                  note: '注：示例数据，仅用于验证。'
                }
              ],
              interpretation: '综合以上结果，模型整体可接受。'
            }
          ]
        })
        expect(payload.sections).toHaveLength(3)
        expect(countReportTables(payload)).toBe(3)
        expect(countReportImages(payload)).toBe(2)

        // 与 IPC handler 相同的落盘方式：临时目录下 image-1.png / image-2.png，绝对路径传给 builder
        const flat = flattenReportImages(payload)
        const imagePaths: string[] = []
        for (let i = 0; i < flat.length; i++) {
          const p = join(work, `image-${i + 1}.png`)
          await writeFile(p, decodePngDataUrl(flat[i].dataUrl))
          imagePaths.push(p)
        }
        const plan = planReportExport(payload, imagePaths)
        expect(plan.processCount).toBe(3)
        // 段落锚点：p7（图1）、p12（图2）——见下方 17 段文本断言
        expect(pictureCommands(plan.commands).map((p) => p.parent)).toEqual(['/body/p[7]', '/body/p[12]'])

        const commandsPath = join(work, 'commands.json')
        await writeFile(commandsPath, JSON.stringify(plan.commands), 'utf-8')

        // 真实 3 进程：create → batch --input → close（与 runDocxBatch 一致）
        await run(['create', docxPath])
        const batch = await run(['batch', docxPath, '--input', commandsPath, '--json', '--stop-on-error'])
        const envelope = parseOfficecliEnvelope(String(batch.stdout))
        expect(envelope.error).toBeNull()
        expect(envelope.success).toBe(true)
        await run(['close', docxPath])

        // ① ZIP 内必须真的有两张图片：officecli 1.0.155 把媒体写到包根 media/（media/image.png、media/image2.png），
        //    不是 word/media/；两种布局都接受，但必须恰有 2 个 PNG media 条目且字节数 = 原图大小。
        const docxBuf = await readFile(docxPath)
        expect(docxBuf.length).toBeGreaterThan(500_000)
        const entries = listZipEntries(docxBuf)
        const media = entries.filter((e) => /^(?:word\/)?media\/.+\.png$/i.test(e.name))
        expect(media).toHaveLength(2)
        expect(media.map((e) => e.size)).toEqual(E2E_IMAGE_FILES.map((f) => statSync(f).size))
        expect(entries.some((e) => e.name === 'word/document.xml')).toBe(true)

        // ② OpenXML schema 校验：success=true 且 Validation passed（无 errors）
        const valRes = await run(['validate', docxPath, '--json'])
        const valJson = JSON.parse(String(valRes.stdout)) as { success?: boolean; data?: string }
        expect(valJson.success).toBe(true)
        expect(String(valJson.data)).toMatch(/Validation passed/i)
        const valText = await run(['validate', docxPath])
        expect(String(valText.stdout)).toMatch(/Validation passed/i)

        // ③ 文档结构：3 张表（tbl[1..3] 跨节连续）+ 17 个段落（表题/表注/占位段/图注都算段落）
        const bodyRes = await run(['get', docxPath, '/body', '--depth', '1', '--json'])
        const body = JSON.parse(String(bodyRes.stdout)) as {
          data: { results: Array<{ children: Array<{ type: string; path: string; text?: string; childCount: number }> }> }
        }
        const children = body.data.results[0].children
        const paragraphs = children.filter((c) => c.type === 'paragraph')
        const tables = children.filter((c) => c.type === 'table')
        expect(tables.map((t) => t.path)).toEqual(['/body/tbl[1]', '/body/tbl[2]', '/body/tbl[3]'])
        expect(paragraphs).toHaveLength(17)
        expect(paragraphs.map((p) => p.text ?? '')).toEqual([
          'T53 端到端验证报告',
          '一、描述统计',
          '表1 描述统计',
          '注：示例数据。',
          '第一行解读',
          '第二行解读',
          ' ',
          '图 1 工作台欢迎页',
          '二、相关分析',
          '表2 相关分析',
          '注：p < .05。',
          ' ',
          '图 2 向导页',
          '三、回归分析',
          '表3 回归系数',
          '注：示例数据，仅用于验证。',
          '综合以上结果，模型整体可接受。'
        ])
        // 两个占位段（第 7 / 第 12 段）各带 2 个 run：文本空格 + picture（picture 由 /body/p[N] 的父级挂载）
        for (const [i, anchor] of [7, 12].entries()) {
          const nodeRes = await run(['get', docxPath, `/body/p[${anchor}]`, '--json'])
          const node = JSON.parse(String(nodeRes.stdout)) as {
            data: {
              results: Array<{
                text?: string
                childCount: number
                children: Array<{ type: string; format?: Record<string, unknown> }>
              }>
            }
          }
          const p = node.data.results[0]
          expect(p.text).toBe(' ')
          expect(p.childCount).toBe(2)
          const picture = p.children.find((c) => c.type === 'picture')
          expect(picture).toBeDefined()
          // 6in → 15.2cm（1800×1200 @ 300 DPI）；name 是落盘的 image-N.png
          expect(picture?.format?.width).toBe('15.2cm')
          expect(picture?.format?.name).toBe(`image-${i + 1}.png`)
        }

        // ④ 跨节表序号在真实文档里生效：第二节的那张表就是 tbl[3]，数据可读
        const cellRes = await run(['get', docxPath, '/body/tbl[3]/tr[2]/tc[1]', '--json'])
        const cell = JSON.parse(String(cellRes.stdout)) as { data: { results: Array<{ text?: string }> } }
        expect(cell.data.results[0].text).toBe('x')

        // ⑤ 标题/节标题/图注的格式（粗体/字号/斜体）在真实文档里生效
        const titleRes = await run(['get', docxPath, '/body/p[1]', '--json'])
        const titleNode = JSON.parse(String(titleRes.stdout)) as {
          data: { results: Array<{ format?: Record<string, unknown> }> }
        }
        expect(titleNode.data.results[0].format).toMatchObject({ bold: true, size: '18pt' })
        const headingRes = await run(['get', docxPath, '/body/p[2]', '--json'])
        const headingNode = JSON.parse(String(headingRes.stdout)) as {
          data: { results: Array<{ format?: Record<string, unknown> }> }
        }
        expect(headingNode.data.results[0].format).toMatchObject({ bold: true, size: '16pt' })
        const captionRes = await run(['get', docxPath, '/body/p[8]', '--json'])
        const captionNode = JSON.parse(String(captionRes.stdout)) as {
          data: { results: Array<{ format?: Record<string, unknown> }> }
        }
        expect(captionNode.data.results[0].format).toMatchObject({ italic: true, size: '10pt' })
      } finally {
        await run(['close', docxPath]).catch(() => {})
        await rm(work, { recursive: true, force: true }).catch(() => {})
      }
    },
    120_000
  )
})
