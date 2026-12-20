/**
 * resultParser 表题 / 表头 / 表注 / 诊断文案 i18n 契约（v0.3.7 / D07）
 *
 * ── 这条契约要守住什么 ──
 *
 * 英文界面下导出的 Word 曾是「英文正文 + 中文表格」：`resultParser.ts` 把 56 张表的
 * 表题、表头、表注与诊断 label 全部硬编码为中文。v0.3.7 给 `parseROutput` 加了
 * 可选的 `ParserTranslator` 注入：
 *
 *   - 不传 translator：输出与历史版本逐字一致（既有 5 个测试文件不传，必须原样通过）；
 *   - 传 zh translator：输出仍与不传时**完全相等**（zh 语言包 = 原中文文案）；
 *   - 传 en translator：title / headers / note / 诊断 label 全部为英文（无 CJK）。
 *
 * 断言刻意分三层：
 *   1. locale 完整性（zh/en 键集一致、en 无 CJK、占位符一致、56 题/表头/表注计数）；
 *   2. 11 个代表方法的逐字断言（descriptive / ttest_independent / anova / correlation /
 *      regression / reliability / efa / mediation / sem / hierarchical_regression /
 *      logistic_regression），锁住英文措辞与动态编号、条件表注、动态表头；
 *   3. 全部 26 份样例输出（覆盖 56 张表的全部产出位点）的端到端无 CJK 检查 +
 *      zh translator 与无 translator 的深度相等。
 *
 * 样例输出取自既有测试（r-contract / parser-fields / parser-fields-v032 /
 * diagnosticsCoverage），hierarchical_regression 与 logistic_regression 按
 * `rGenerators/*.ts` 的 cat(sprintf(...)) 契约拼接（既有测试未覆盖这两个解析器）。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import i18n from '../../i18n'
import { parseROutput, type ParserTranslator } from '../resultParser'

const here = dirname(fileURLToPath(import.meta.url))
const LOCALES = resolve(here, '../../i18n/locales')
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/

/** 把嵌套 locale 对象压平成 `parser.table.x.headers.0` 形式的字符串字典。 */
function flatten(obj: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (typeof v === 'string') out[key] = v
      else flatten(v, key, out)
    }
  }
  return out
}

const zhAll = flatten(JSON.parse(readFileSync(resolve(LOCALES, 'zh-CN.json'), 'utf8')))
const enAll = flatten(JSON.parse(readFileSync(resolve(LOCALES, 'en-US.json'), 'utf8')))
const zhParser: Record<string, string> = {}
const enParser: Record<string, string> = {}
for (const [k, v] of Object.entries(zhAll)) if (k.startsWith('parser.')) zhParser[k] = v
for (const [k, v] of Object.entries(enAll)) if (k.startsWith('parser.')) enParser[k] = v

/**
 * 用 locale 字典造 translator。
 *
 * 与 i18next 的 `{name}` 插值语义一致；**键不存在时直接抛错**——这样任何漏配的
 * `parser.*` 键都会让测试立刻失败，而不是悄悄回退成中文/键名。
 */
function makeTranslator(locale: 'zh-CN' | 'en-US'): ParserTranslator {
  const dict = locale === 'zh-CN' ? zhParser : enParser
  return (key, params) => {
    const template = dict[key]
    if (template === undefined) throw new Error(`missing locale key: ${key}`)
    if (!params) return template
    return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
      const v = params[name]
      return v === undefined || v === null ? whole : String(v)
    })
  }
}

const tZh = makeTranslator('zh-CN')
const tEn = makeTranslator('en-US')

/** 真实 i18next 实例（与 UI 调用方式一致），验证 `{name}` 插值配置可用。 */
function i18nTranslator(locale: 'zh-CN' | 'en-US'): ParserTranslator {
  const t = i18n.getFixedT(locale)
  return (key, params) => String(t(key, params as never))
}

/* ══════════════════════════════════════════════════════════════════
 * 样例输出（真实 R stdout；见各来源测试文件）
 * ══════════════════════════════════════════════════════════════════ */
const SAMPLES: Record<string, string> = {
  descriptive: [
    '=== 描述性统计 ===',
    'score|32|20.0906|6.0269|10.4000|33.9000|19.2000',
    '__INFO__:score|缺失=0|总计=32'
  ].join('\n'),
  ttest_independent: [
    '=== 独立样本 t 检验 ===',
    'GRP|0|19|17.1474|3.8340',
    'GRP|1|19|20.6633|2.9097',
    'ASSUMPTION|Fligner|p = 0.045|0.045',
    'METHOD|Welch Two Sample t-test',
    'RESULT_IND|-3.7671|18.33|p = 0.001|0.0014|-7.2449|-11.2805|-3.2093|1.2|0.0606',
    'RESULT_POOLED|-3.7671|58.00|p = 0.001|0.0004',
    'CONCL|两组差异具有统计学意义'
  ].join('\n'),
  ttest_paired: [
    '=== 配对样本 t 检验 ===',
    'PAIRS|pre|post|10|2.0|1.5',
    'PAIR_COR|0.9105',
    'METHOD|Paired t-test',
    'RESULT_PAIRED|-4.0621|9.00|p = 0.003|0.0028|2.0000|0.8861|3.1139|1.2847',
    'CONCL|两次测量差异具有统计学意义'
  ].join('\n'),
  ttest_one: [
    '=== 单样本 t 检验 ===',
    'DESC_ONE|score|32|20.0906|6.0269|20.0',
    'RESULT_ONE|0.0851|31.00|p = 0.933|0.9328|-2.0827|2.2636|0.0150',
    'MU_IN_CI|是',
    'CONCL|样本均值与检验值差异无统计学意义'
  ].join('\n'),
  anova: [
    '=== 单因素方差分析 ===',
    'LEVELS|3|L1,L2,L3',
    'GRP|L1|50|5.0060|0.3525',
    'GRP|L2|50|5.9360|0.5162',
    'GRP|L3|50|6.5880|0.6359',
    'ANOVA_ROW|组间|2|63.2121|31.6061|119.2645|p < 0.001|1.6696692e-31',
    'ANOVA_ROW|组内|147|38.9562|0.2650|NA|NA|NA',
    'ANOVA_ROW|总计|149|102.1683|NA|NA|NA|NA',
    'EFFECT|eta2|0.6187',
    'EFFECT|omega2|0.6139',
    'ASSUMPTION|Levene|p = 0.123|0.123',
    'POSTHOC|L2-L1|0.9300|0.6539|1.2061|p < 0.001|1e-10',
    'CONCL|各组均值差异具有统计学意义'
  ].join('\n'),
  chisquare: [
    '=== 卡方检验 ===',
    'TABLE_DIM|2|2',
    'EXPECTED|7.676|0',
    "METHOD|Pearson's Chi-squared test with Yates' continuity correction",
    'RESULT_CHISQ|138.29|9|p < 0.001|1.5e-27|0.2071',
    'CONCL|两变量存在统计学关联'
  ].join('\n'),
  correlation: [
    '=== 相关分析 (pearson) ===',
    'VARS|mpg|wt|pearson',
    'DESC_COR|32|20.0906|6.0269|3.2173|0.9785',
    'RESULT_COR|-0.8677|p < 0.001|1.293959e-10|32',
    'CI_COR|-0.9338|-0.7441',
    'CONCL|存在极显著相关'
  ].join('\n'),
  correlation_spearman: [
    '=== 相关分析 (spearman) ===',
    'VARS|mpg|wt|spearman',
    'RESULT_COR|-0.8677|p < 0.001|1.293959e-10|32',
    'CI_COR|-0.9338|-0.7441',
    'CONCL|存在极显著相关'
  ].join('\n'),
  regression: [
    '=== 线性回归分析 ===',
    'MODEL|0.8268|0.8148|69.2112|p < 0.001|2.2e-16|2.5112',
    'MODEL_DF|32|2|29',
    'RESPONSE|mpg',
    'COEF|(Intercept)|37.2272|1.5988|23.2849|0.0000000000001',
    'COEF|wt|-3.8778|0.6327|-6.1286|0.0000012',
    'COEF|hp|-0.0318|0.0090|-3.5191|0.0014',
    'BETA|wt|-0.6501',
    'BETA|hp|-0.3743',
    'VIF|wt|1.77',
    'VIF|hp|1.77',
    'RESID_NORMAL|p = 0.65|0.65',
    'CONCL|回归模型整体显著'
  ].join('\n'),
  reliability: [
    "=== 信度分析 (Cronbach's α) ===",
    'REVERSED|item4r',
    'ITEMS|4|90',
    'ALPHA|0.7500|0.7500',
    'ALPHA_CI|0.4356|0.9102',
    'ITEM|item1|4.5000|0.5189|0.8825|0.6100',
    'ITEM|item2|4.5000|0.5189|-0.1429|0.8100',
    'CONCL|信度可接受'
  ].join('\n'),
  normality: [
    '=== 正态性检验 (Shapiro-Wilk) ===',
    'NORM|mpg|32|0.9476|p = 0.123|0.1229|0.6110|-0.3730|未拒绝正态性假设',
    'NORM|wt|32|0.9200|p = 0.021|0.0208|0.7120|0.1230|拒绝正态性假设'
  ].join('\n'),
  nonparametric: [
    '=== 非参数检验 (Mann-Whitney U) ===',
    'GRP|0|30|15.0000|11.2000|19.7500',
    'GRP|1|30|22.5000|18.0000|25.2750',
    'METHOD|Wilcoxon rank sum exact test',
    'RESULT_MW|575.5|p = 0.064|0.0637|-0.1394',
    'CONCL|两组差异无统计学意义'
  ].join('\n'),
  frequency: [
    '=== 频数统计 ===',
    'FREQ_HEAD|Species|150|0',
    'FREQ|Species|setosa|50|33.3|33.3',
    'FREQ|Species|versicolor|50|33.3|33.3',
    'FREQ|Species|virginica|50|33.3|33.3'
  ].join('\n'),
  summary_by: [
    '=== 分类汇总 ===',
    'VARS|Species|Sepal.Length',
    'SUM|setosa|50|5.0060|0.3525|5.0000|4.3000|5.8000',
    'SUM|versicolor|50|5.9360|0.5162|5.9000|4.9000|7.0000',
    'TOTAL|150|5.8433|0.8281'
  ].join('\n'),
  efa: [
    '=== 探索性因子分析 (EFA) ===',
    'BARTLETT|549.4197|28|p < 0.001|2.0876321e-309',
    'KMO|0.8475',
    'KMO_ITEM|q1|0.8202',
    'NFACTOR|2',
    'EIGEN|1|3.2651|40.81|40.81',
    'EIGEN|2|2.9818|37.27|78.09',
    'LOAD_HEAD|item|F1|F2|communality',
    'LOAD|q1|0.0454|0.8822|0.7803',
    'LOAD|q2|0.0322|0.8739|0.7647',
    'LOAD|q5|0.9137|-0.0156|0.8350',
    'PRIMARY|q1|2',
    'PRIMARY|q2|2',
    'PRIMARY|q5|1',
    'CONCL|KMO = 0.848（适合），Bartlett 检验显著（p < 0.001），数据适合做因子分析'
  ].join('\n'),
  mediation: [
    '=== 中介效应分析 ===',
    'MED_SPEC|200|x|m|y',
    'MED_PATH|a|0.5000|0.0600|8.33|p < 0.001|1e-14',
    'MED_PATH|b|0.6000|0.0600|10.00|p < 0.001|1e-18',
    'MED_PATH|c_prime|0.2000|0.0700|2.86|p = 0.005|0.0048',
    'MED_PATH|c_total|0.5000|0.0650|7.69|p < 0.001|1e-12',
    'MED_EFFECT|indirect|0.3000|0.0500|0.2062|0.4001|percentile',
    'MED_EFFECT|direct|0.2000|0.0700|0.0628|0.3372|percentile',
    'MED_EFFECT|total|0.5000|0.0650|0.3723|0.6277|percentile',
    'MED_EFFECT|prop_mediated|0.6000|NA|NA|NA|NA',
    'MED_SOBEL|4.30|p < 0.001|1.7e-05',
    'MED_BOOT|5000|20260101|0.95|percentile',
    'MED_STD|a_std|0.4000',
    'MED_STD|b_std|0.5000',
    'MED_STD|c_prime_std|0.1500',
    'MED_STD|indirect_std|0.2000',
    'CONCL|中介效应显著'
  ].join('\n'),
  moderation: [
    '=== 调节效应分析 ===',
    'MOD_SPEC|400|x|w|y|是',
    'MOD_COEF|intercept|0.0500|0.0500|1.00|p = 0.318|0.3178',
    'MOD_COEF|x|0.3000|0.0500|6.00|p < 0.001|2e-09',
    'MOD_COEF|w|0.4000|0.0500|8.00|p < 0.001|1e-14',
    'MOD_COEF|x_w|0.5000|0.0480|10.42|p < 0.001|1e-22',
    'MOD_MODEL|0.3913|0.3867|85.0200|p < 0.001|1e-40|3|396',
    'MOD_DELTA|0.2326|151.3000|1|396|p < 0.001|1.1e-28',
    'MOD_SLOPE|-1SD|-1.0000|-0.2449|0.0530|-4.62|p < 0.001|1.1e-05',
    'MOD_SLOPE|mean|0.0000|0.2613|0.0400|6.53|p < 0.001|1e-10',
    'MOD_SLOPE|+1SD|1.0000|0.7676|0.0530|14.48|p < 0.001|5.5e-33',
    'MOD_JOHNSON|显著|-1.2000|1.2000',
    'CONCL|调节效应显著'
  ].join('\n'),
  moderated_mediation: [
    '=== 有调节的中介分析 ===',
    'MM_SPEC|300|x|m|y|w',
    'MM_COEF|m|x|0.4000|0.0550|7.27|p < 0.001|1e-11',
    'MM_COEF|m|w|0.2000|0.0550|3.64|p < 0.001|0.0003',
    'MM_COEF|m|x_w|0.1500|0.0520|2.88|p = 0.004|0.0042',
    'MM_COEF|y|m|0.5000|0.0580|8.62|p < 0.001|1e-15',
    'MM_COEF|y|x|0.1800|0.0580|3.10|p = 0.002|0.0021',
    'MM_INDEX|0.0750|0.0280|0.0244|0.1349',
    'MM_COND|-1SD|-1.0000|0.2500|0.1250|0.0421|0.2190',
    'MM_COND|mean|0.0000|0.4000|0.2000|0.1120|0.3020',
    'MM_COND|+1SD|1.0000|0.5500|0.2750|0.1710|0.3980',
    'MM_BOOT|5000|20260101|0.95|percentile',
    'CONCL|有调节的中介效应显著'
  ].join('\n'),
  path_analysis: [
    '=== 路径分析 ===',
    'PATH_SPEC|300|3|3',
    'PATH_EDGE|x|m|0.5000|0.0500|10.00|p < 0.001|1e-18|0.4800',
    'PATH_EDGE|m|y|0.6000|0.0500|12.00|p < 0.001|1e-24|0.5500',
    'PATH_EDGE|x|y|0.2000|0.0600|3.33|p < 0.001|0.0007|0.1800',
    'PATH_EQ|m|0.2500|0.2475|99.3300|p < 0.001|1e-15',
    'PATH_EQ|y|0.4300|0.4262|112.2000|p < 0.001|1e-20',
    'PATH_EFFECT|x|y|0.2000|0.3000|0.5000',
    'CONCL|路径模型估计完成'
  ].join('\n'),
  sem: [
    '=== 结构方程模型 (SEM) ===',
    'SEM_SPEC|600|2|6',
    'SEM_MEASURE|F1|x1|0.8350|0.8500|0.0410|20.73|p < 0.001|1e-30|0.6972',
    'SEM_MEASURE|F1|x2|0.7280|0.7400|0.0390|18.97|p < 0.001|1e-28|0.5300',
    'SEM_MEASURE|F2|y1|0.8120|0.8300|0.0400|20.75|p < 0.001|1e-30|0.6593',
    'SEM_MEASURE|F2|y2|0.7450|0.7600|0.0390|19.49|p < 0.001|1e-28|0.5550',
    'SEM_STRUCT|F1|F2|0.4827|0.0417|11.59|p < 0.001|4.8e-31',
    'SEM_LATENT|F2|0.2330',
    'SEM_FIT|15.7300|8|p = 0.046|0.0460|0.9936|0.9880|0.0402|0.0285',
    'CONCL|结构模型拟合良好'
  ].join('\n'),

  // ── 以下 3 个来自 parser-fields.test.ts（v0.3.1 效度线）──
  cfa: [
    '=== 验证性因子分析 (CFA) ===',
    'CFA_SPEC|2|6|300',
    'CFA_ITEM|q1|1',
    'CFA_ITEM|q2|1',
    'CFA_ITEM|q3|1',
    'CFA_ITEM|q4|2',
    'CFA_ITEM|q5|2',
    'CFA_ITEM|q6|2',
    'CFA_MODEL|F1 =~ q1 + q2 + q3',
    'CFA_MODEL|F2 =~ q4 + q5 + q6',
    'CFA_FIT|12.4831|8|p = 0.131|0.1306',
    'CFA_FITIDX|0.9912|0.9835|0.0432|0.0271',
    'CFA_NULLMODEL|742.1908|15',
    'CFA_ESTIMATE|q1|0.8123|0.9987|0.0412|19.7151|p < 0.001|1.2e-60|0.6598',
    'CFA_ESTIMATE|q2|0.8451|1.1204|0.0387|21.8360|p < 0.001|4.5e-70|0.7142',
    'CFA_ESTIMATE|q3|0.7889|0.9502|0.0428|18.4322|p < 0.001|2.8e-58|0.6224',
    'CFA_ESTIMATE|q4|0.8027|1.0031|0.0419|19.1575|p < 0.001|6.1e-62|0.6443',
    'CFA_ESTIMATE|q5|0.7694|0.9188|0.0441|17.4490|p < 0.001|1.7e-53|0.5920',
    'CFA_ESTIMATE|q6|0.8316|1.0745|0.0395|21.0570|p < 0.001|9.3e-68|0.6916',
    'CFA_FACTOR|F1|F2|0.4137|0.0612|6.7598|p < 0.001|3.1e-11',
    'CFA_RELIAB|F1|0.8421|0.6412|0.8007',
    'CFA_RELIAB|F2|0.8310|0.6218|0.7886',
    'CFA_NOTE|样本量充足（n = 300），未检出 Heywood 案例',
    'CONCL|2 因子模型拟合良好（CFI = 0.9912，RMSEA = 0.0432）'
  ].join('\n'),
  cvi: [
    '=== 内容效度指数 (CVI) ===',
    'CVI_SPEC|5|6',
    'CVI_ITEM|q1|6|6|1.0000|1.0000|0.0156|优秀',
    'CVI_ITEM|q2|5|6|0.8333|0.8161|0.0938|优秀',
    'CVI_ITEM|q3|4|6|0.6667|0.6322|0.0938|良好',
    'CVI_ITEM|q4|3|6|0.5000|0.4483|0.0938|尚可',
    'CVI_ITEM|q5|2|6|0.3333|0.2644|0.0938|需修改',
    'CVI_SUMMARY|0.6667|0.2000|1|否',
    'CVI_NOTE|专家数 6，I-CVI 判定阈值为 0.83',
    'CONCL|部分题项内容效度不足，建议修改 q5'
  ].join('\n'),
  harman: [
    '=== Harman 单因子检验 ===',
    'HARMAN_SPEC|6|300',
    'HARMAN_EIGEN|1|2.7412|45.69|45.69',
    'HARMAN_EIGEN|2|1.0233|17.06|62.75',
    'HARMAN_SUMMARY|2|45.69|40|否',
    'HARMAN_NOTE|Harman 检验灵敏度低，仅作初步筛查',
    'CONCL|首成分解释率超过 40%，提示存在共同方法偏差风险'
  ].join('\n'),

  // ── 以下 3 个按 rGenerators/hierarchicalRegression.ts 与 logisticRegression.ts
  //    的 cat(sprintf(...)) 契约拼接（既有测试未覆盖这两个解析器的表）──
  hierarchical_regression: [
    '=== 层次回归分析 ===',
    'HIER_SPEC|2|4|2,2',
    'HIER_MODEL|1|age,edu|0.2412|0.2371|0.2412|42.12|2|297|p < 0.001|1e-16',
    'HIER_MODEL|2|age,edu,income,stress|0.3876|0.3802|0.1464|35.50|2|295|p < 0.001|2e-14',
    'HIER_COEF|1|age|0.1200|0.0400|3.00|p = 0.003|0.0029',
    'HIER_COEF|2|income|0.3100|0.0500|6.20|p < 0.001|1e-09',
    'HIER_NOTE|共 2 个区块，4 个自变量，全部区块在同一批 300 个样本上拟合',
    'CONCL|层次回归完成'
  ].join('\n'),
  logistic_regression_binary: [
    '=== Logistic 回归分析（二元） ===',
    'LOGIT_SPEC|binary|outcome|2|500',
    'LOGIT_LEVEL|1|0|310',
    'LOGIT_LEVEL|2|1|190',
    'LOGIT_FIT|500|681.20|640.10|650.10|0.0600|0.0800|0.1100',
    'LOGIT_LR|41.10|2|p < 0.001|1.2e-09',
    'LOGIT_COEF|age|0.5100|0.1100|4.64|p < 0.001|1e-06|1.6653|1.3420|2.0660',
    'LOGIT_COEF|sex|-0.3200|0.1000|-3.20|p = 0.001|0.0014|0.7261|0.5970|0.8830',
    'LOGIT_ACC|0.7400|0.6233|500',
    'LOGIT_NOTE|估计方法：极大似然 ML（纯 base R 实现，未使用外部包）',
    'CONCL|Logistic 回归完成'
  ].join('\n'),
  logistic_regression_ordinal: [
    '=== Logistic 回归分析（有序） ===',
    'LOGIT_SPEC|ordinal|satisfaction|3|400',
    'LOGIT_LEVEL|1|low|120',
    'LOGIT_LEVEL|2|medium|150',
    'LOGIT_LEVEL|3|high|130',
    'LOGIT_FIT|400|820.00|780.00|788.00|0.0500|0.0700|0.1000',
    'LOGIT_LR|22.50|4|p < 0.001|0.0002',
    'LOGIT_COEF|age|0.4500|0.0900|5.00|p < 0.001|1e-06|1.5683|1.3140|1.8720',
    'LOGIT_COEF|sex|-0.2100|0.0800|-2.63|p = 0.009|0.0086|0.8106|0.6930|0.9480',
    'LOGIT_THRESH|1|-0.8500|0.0900',
    'LOGIT_THRESH|2|0.6200|0.0850',
    'LOGIT_PO_CHECK|age|0.4300|0.4700',
    'LOGIT_PO_CHECK|sex|-0.1900|-0.2300',
    'LOGIT_ACC|0.6600|0.3750|400',
    'CONCL|有序 Logistic 回归完成'
  ].join('\n')
}

/** 断言一张表在英文下无 CJK（标题、表头、表注、行单元格）。 */
function expectEnglishTable(table: {
  title: string
  headers: string[]
  rows: (string | number)[][]
  note?: string
}, context: string): void {
  expect(table.title, `${context} title`).toContain('Table ')
  expect(table.title, `${context} title`).not.toMatch(CJK)
  expect(table.headers.length, `${context} headers 非空`).toBeGreaterThan(0)
  for (const h of table.headers) expect(h, `${context} header`).not.toMatch(CJK)
  expect(table.note, `${context} note 存在`).toBeTruthy()
  expect(table.note, `${context} note`).toContain('Note:')
  expect(table.note, `${context} note`).not.toMatch(CJK)
  for (const row of table.rows) {
    for (const cell of row) expect(String(cell), `${context} cell`).not.toMatch(CJK)
  }
}

/* ══════════════════════════════════════════════════════════════════
 * 一、locale 完整性
 * ══════════════════════════════════════════════════════════════════ */
describe('parser.* locale 完整性：zh-CN / en-US', () => {
  it('两语言的 parser.* 键集完全一致', () => {
    expect(Object.keys(zhParser).sort()).toEqual(Object.keys(enParser).sort())
    expect(Object.keys(zhParser).length).toBeGreaterThan(500)
  })

  it('en-US 的 parser.* 值不含任何 CJK 字符', () => {
    const bad = Object.entries(enParser).filter(([, v]) => CJK.test(v))
    expect(bad, `英文 locale 中混入中文：\n${bad.map(([k, v]) => `${k} = ${v}`).join('\n')}`).toEqual([])
  })

  it('所有含占位符的 parser 键：zh/en 占位符集合一致（不会漏插值动态值）', () => {
    const withParams = Object.keys(zhParser).filter(
      (k) => /\{\w+\}/.test(zhParser[k]) || /\{\w+\}/.test(enParser[k])
    )
    expect(withParams.length).toBeGreaterThan(60)
    for (const k of withParams) {
      const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      expect(vars(enParser[k]), `占位符不一致：${k}`).toEqual(vars(zhParser[k]))
    }
  })

  it('覆盖全部 56 张表：56 个标题键、274 个表头键、57 个表注键', () => {
    // 表注 57 = 56 个表注位点；Logistic 系数表拆成 ordinal / binary 两个变体。
    // EFA 载荷矩阵的列名由 R 端 LOAD_HEAD 动态声明（item/F1/F2/communality），
    // 不在静态表头键里；logistic 比例优势表的多列斜率表头由 1 个模板键生成。
    const titles = Object.keys(enParser).filter((k) => k.endsWith('.title'))
    const headers = Object.keys(enParser).filter((k) => k.includes('.headers.'))
    const notes = Object.keys(enParser).filter((k) => /\.note(\.|$)/.test(k))
    expect(titles).toHaveLength(56)
    expect(headers).toHaveLength(274)
    expect(notes).toHaveLength(57)
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 二、11 个代表方法的逐字断言（英文）
 * ══════════════════════════════════════════════════════════════════ */
describe('英文 translator：11 个方法端到端', () => {
  it('descriptive：静态表题 + 首列表头 + 表注', () => {
    const p = parseROutput(SAMPLES.descriptive, tEn)
    expect(p.type).toBe('descriptive')
    expect(p.tables[0].title).toBe('Table 1. Descriptive statistics')
    expect(p.tables[0].headers).toEqual(['Variable', 'N', 'M', 'SD', 'Min', 'Max', 'Median', 'Missing'])
    expect(p.tables[0].note).toBe(
      'Note: M = mean, SD = standard deviation, N = valid sample size, Missing = number of missing values.'
    )
  })

  it('ttest_independent：动态编号表题 + 条件表注 + 表头 + 诊断 label', () => {
    const p = parseROutput(SAMPLES.ttest_independent, tEn)
    expect(p.type).toBe('ttest_independent')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Group descriptive statistics',
      'Table 2. Independent-samples t test results'
    ])
    expect(p.tables[1].headers).toEqual([
      't',
      'df',
      'p',
      'Mean difference',
      '95% CI lower',
      '95% CI upper',
      "Cohen's d"
    ])
    expect(p.tables[1].note).toBe('Note: p < .05, the difference is significant.')
    const labels = p.diagnostics.map((d) => d.label)
    expect(labels).toContain('Fligner test of homogeneity of variance')
    expect(labels).toContain('Test method')
    // keyValues 的功能键名保持中文（不得改动）；R 的 CONCL 原文保留中文。
    expect(p.keyValues['均值差']).toBeCloseTo(-7.2449, 4)
    expect(p.keyValues['结论']).toBe('两组差异具有统计学意义')
  })

  it('anova：条件表注 + R 行标签（组间/组内/总计）+ 诊断 label', () => {
    const p = parseROutput(SAMPLES.anova, tEn)
    expect(p.type).toBe('anova')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Group descriptive statistics',
      'Table 2. One-way ANOVA results',
      'Table 3. Post hoc multiple comparisons (Tukey HSD)'
    ])
    expect(p.tables[1].note).toBe(
      'Note: η² is the effect size; p < .05, the group difference is significant.'
    )
    expect(p.tables[1].rows.map((r) => r[0])).toEqual(['Between groups', 'Within groups', 'Total'])
    expect(p.tables[1].headers).toEqual(['Source', 'Df', 'SS', 'MS', 'F', 'p'])
    expect(p.diagnostics.map((d) => d.label)).toContain('Levene test of homogeneity of variance')
  })

  it('correlation：estimateName 表头 + Pearson/Spearman 方法名 + 条件表注', () => {
    const p = parseROutput(SAMPLES.correlation, tEn)
    expect(p.type).toBe('correlation')
    expect(p.tables[0].title).toBe('Table 1. Correlation analysis results')
    expect(p.tables[0].headers).toEqual(['r', 'p', 'N', '95% CI lower', '95% CI upper'])
    expect(p.tables[0].note).toBe(
      'Note: r is the Pearson product-moment correlation coefficient. p < .05, the correlation is significant.'
    )

    const sp = parseROutput(SAMPLES.correlation_spearman, tEn)
    expect(sp.tables[0].headers[0]).toBe('ρ')
    expect(sp.tables[0].note).toContain('ρ is the Spearman rank correlation coefficient.')
  })

  it('regression：两张表（固定编号 表1/表2）+ 表注 + 残差诊断 label', () => {
    const p = parseROutput(SAMPLES.regression, tEn)
    expect(p.type).toBe('regression')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Regression model summary',
      'Table 2. Regression coefficients'
    ])
    expect(p.tables[0].headers).toEqual(['R²', 'Adjusted R²', 'F', 'p', 'Residual standard error'])
    expect(p.tables[1].headers).toEqual(['Variable', 'B', 'SE', 't', 'p', 'β', 'VIF'])
    expect(p.tables[1].note).toContain('VIF > 10 indicates severe collinearity.')
    expect(p.diagnostics.map((d) => d.label)).toContain('Residual normality (Shapiro-Wilk)')
  })

  it('reliability：含反向计分条件片段的表注 + 反向计分诊断 label', () => {
    const p = parseROutput(SAMPLES.reliability, tEn)
    expect(p.type).toBe('reliability')
    expect(p.tables.map((t) => t.title)).toEqual([
      "Table 1. Reliability analysis results (Cronbach's α)",
      'Table 2. Item analysis (item deleted)'
    ])
    expect(p.tables[0].headers).toEqual([
      'α',
      'Standardized α',
      'Items',
      'Valid N',
      '95% CI lower',
      '95% CI upper'
    ])
    expect(p.tables[0].note).toBe(
      'Note: α ≥ .70 is considered acceptable. Reverse-scored items were detected (item4r) and automatically reverse-scored.'
    )
    expect(p.diagnostics.map((d) => d.label)).toContain('Reverse-scored items')
  })

  it('efa：KMO 判定词/行标签/因子行 + R 动态表头保持原样', () => {
    const p = parseROutput(SAMPLES.efa, tEn)
    expect(p.type).toBe('efa')
    expect(p.tables.map((t) => t.title)).toEqual([
      "Table 1. KMO and Bartlett's test of sphericity",
      'Table 2. Variance explained',
      'Table 3. Rotated factor loading matrix'
    ])
    expect(p.tables[0].rows.map((r) => r[0])).toContain('Kaiser-Meyer-Olkin measure of sampling adequacy')
    expect(p.tables[0].rows.map((r) => r[0])).toContain('Bartlett test of sphericity χ²')
    expect(p.tables[0].rows[0][2]).toBe('Good') // KMO 0.8475
    expect(p.tables[1].rows[0][0]).toBe('Factor 1')
    // EFA 载荷列名由 R 端 LOAD_HEAD 动态声明 —— 不是 TS 文案，保持 R 原样。
    expect(p.tables[2].headers).toEqual(['item', 'F1', 'F2', 'communality'])
    expect(p.tables[2].note).toContain('varimax rotation')
  })

  it('mediation：路径/效应标签 + bootstrap 动态表注 + CI 含 0 列', () => {
    const p = parseROutput(SAMPLES.mediation, tEn)
    expect(p.type).toBe('mediation')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Mediation model path coefficients',
      'Table 2. Effect decomposition and bootstrap confidence intervals',
      'Table 3. Standardized path coefficients'
    ])
    expect(p.tables[0].rows.map((r) => r[0])).toEqual([
      'a: X → M',
      'b: M → Y (controlling for X)',
      'c′: X → Y (controlling for M)',
      'c: X → Y (total effect)'
    ])
    expect(p.tables[1].rows.map((r) => r[0])).toEqual([
      'Indirect effect a×b',
      'Direct effect c′',
      'Total effect c',
      'Proportion mediated'
    ])
    expect(p.tables[1].headers[6]).toBe('CI includes 0?')
    expect(p.tables[1].rows[0][6]).toBe('No')
    expect(p.tables[1].note).toContain('Bootstrap configuration: B = 5000, seed = 20260101, 95.0% CI, percentile.')
    expect(p.tables[2].rows.map((r) => r[0])).toEqual([
      'a (standardized)',
      'b (standardized)',
      'c′ (standardized)',
      'Indirect effect (standardized)'
    ])
    // TS 生成的自检判决也翻译；功能键名不变。
    expect(p.keyValues['恒等式自检']).toBe('Consistent')
  })

  it('sem：测量/结构/解释率/拟合 4 张表 + 拟合标准与 CFA 同一套英文', () => {
    const p = parseROutput(SAMPLES.sem, tEn)
    expect(p.type).toBe('sem')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Measurement model (standardized loadings)',
      'Table 2. Structural model (paths among latent variables)',
      'Table 3. Explained variance R² of endogenous latent variables',
      'Table 4. Model fit indices'
    ])
    expect(p.tables[3].headers).toEqual(['Index', 'Value', 'Reference criterion'])
    expect(p.tables[3].rows.map((r) => r[0])).toEqual(['χ²', 'df', 'p', 'χ²/df', 'CFI', 'TLI', 'RMSEA', 'SRMR'])
    expect(p.tables[3].rows.find((r) => r[0] === 'CFI')?.[2]).toBe('≥ .90 acceptable, ≥ .95 good')
    expect(p.tables[3].note).toContain('identical to those in confirmatory factor analysis (CFA)')
  })

  it('hierarchical_regression：区块行标签 + 区块比较/新增变量系数表', () => {
    const p = parseROutput(SAMPLES.hierarchical_regression, tEn)
    expect(p.type).toBe('hierarchical_regression')
    expect(p.tables.map((t) => t.title)).toEqual([
      'Table 1. Hierarchical regression: block-by-block model comparison',
      'Table 2. Regression coefficients of newly entered variables by block'
    ])
    expect(p.tables[0].headers).toEqual([
      'Block',
      'Variables entered',
      'R²',
      'Adjusted R²',
      'ΔR²',
      'ΔF',
      'Δdf',
      'p'
    ])
    expect(p.tables[0].rows.map((r) => r[0])).toEqual(['Block 1', 'Block 2'])
    expect(p.tables[1].rows.map((r) => r[0])).toEqual(['Block 1', 'Block 2'])
    expect(p.tables[0].note).toContain('ΣΔR² equals the final model')
  })

  it('logistic_regression：二元与有序两种变体（含阈值/比例优势表头）', () => {
    const binary = parseROutput(SAMPLES.logistic_regression_binary, tEn)
    expect(binary.type).toBe('logistic_regression')
    expect(binary.tables.map((t) => t.title)).toEqual([
      'Table 1. Distribution of dependent-variable levels',
      'Table 2. Model fit and overall test',
      'Table 3. Regression coefficients and odds ratios'
    ])
    expect(binary.keyValues['模型类型']).toBe('Binary logistic')
    expect(binary.tables[1].rows.map((r) => r[0])).toContain('McFadden pseudo-R²')
    expect(binary.tables[1].rows.map((r) => r[0])).toContain('Likelihood-ratio test χ²')
    expect(binary.tables[2].note).toContain('OR > 1 indicates that the odds of the event increase')

    const ordinal = parseROutput(SAMPLES.logistic_regression_ordinal, tEn)
    expect(ordinal.keyValues['模型类型']).toBe('Ordinal logistic (proportional odds model)')
    expect(ordinal.tables.map((t) => t.title)).toEqual([
      'Table 1. Distribution of dependent-variable levels',
      'Table 2. Model fit and overall test',
      'Table 3. Regression coefficients and odds ratios',
      'Table 4. Category threshold estimates',
      'Table 5. Proportional odds assumption check'
    ])
    // 有序模型必须走 ordinal 表注（旧实现用 kv['模型类型'].includes('有序') 判断，
    // 英文值会让它恒为 false，静默退回 binary 表注）。
    expect(ordinal.tables[2].note).toContain('proportional odds model')
    expect(ordinal.tables[3].rows.map((r) => r[0])).toEqual(['Threshold 1', 'Threshold 2'])
    expect(ordinal.tables[4].headers).toEqual(['Variable', 'Slope at threshold 1'])
    expect(ordinal.tables[4].title).toBe('Table 5. Proportional odds assumption check')
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 三、全量样例：英文下无中文表格 + zh 结果与无 translator 逐字一致
 * ══════════════════════════════════════════════════════════════════ */
describe('全量样例：英文 translator 下无中文表格/诊断 label', () => {
  for (const [name, output] of Object.entries(SAMPLES)) {
    it(`${name}: 所有表 title/headers/note/rows 与诊断 label 无 CJK`, () => {
      const parsed = parseROutput(output, tEn)
      expect(parsed.tables.length, `${name}: 应产出至少一张表`).toBeGreaterThan(0)
      for (const [i, table] of parsed.tables.entries()) {
        expectEnglishTable(table, `${name} 表${i + 1}`)
      }
      for (const d of parsed.diagnostics) {
        expect(d.label, `${name}: 诊断 label 应已英文（或为技术标签）`).not.toMatch(CJK)
      }
    })
  }

  it('英文下 R 自由文本（CONCL / *_NOTE value）原样保留，不猜译', () => {
    const parsed = parseROutput(SAMPLES.cfa, tEn)
    expect(parsed.keyValues['结论']).toBe('2 因子模型拟合良好（CFI = 0.9912，RMSEA = 0.0432）')
    const cfaNote = parsed.diagnostics.find((d) => d.label === 'CFA note')
    expect(cfaNote).toBeDefined()
    expect(cfaNote!.value).toContain('未检出 Heywood')
  })
})

describe('zh translator 与无 translator 输出逐字一致（向后兼容）', () => {
  for (const [name, output] of Object.entries(SAMPLES)) {
    it(`${name}: parseROutput(out, tZh) 深度等于 parseROutput(out)`, () => {
      expect(parseROutput(output, tZh)).toEqual(parseROutput(output))
      expect(parseROutput(output, undefined)).toEqual(parseROutput(output))
    })
  }

  it('中文关键文案保持原样（表题/表头/条件表注/诊断 label）', () => {
    const p = parseROutput(SAMPLES.ttest_independent, tZh)
    expect(p.tables[1].title).toBe('表2  独立样本 t 检验结果')
    expect(p.tables[1].headers).toEqual(['t', 'df', 'p', '均值差', '95% CI 下限', '95% CI 上限', "Cohen's d"])
    expect(p.tables[1].note).toBe('注：p < 0.05，差异显著。')
    expect(p.diagnostics.map((d) => d.label)).toContain('Fligner 方差齐性检验')
    expect(parseROutput(SAMPLES.descriptive, tZh).tables[0].title).toBe('表1  描述性统计结果')
    expect(parseROutput(SAMPLES.anova, tZh).tables[1].rows.map((r) => r[0])).toEqual(['组间', '组内', '总计'])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 四、诊断 / 枚举 / 边界行为
 * ══════════════════════════════════════════════════════════════════ */
describe('诊断与 R 枚举标签的英文展示', () => {
  it('其余显式诊断：NOTE_DROPPED / WARN_EXPECTED / 无法计算', () => {
    const out = [
      '=== 独立样本 t 检验 ===',
      'GRP|0|19|17.1474|3.8340',
      'ASSUMPTION|Levene|NA|NA',
      'NOTE_DROPPED|剔除 3 行',
      'WARN_EXPECTED|存在期望频数 < 5 的单元格',
      'RESULT_IND|-3.7671|18.33|p = 0.001|0.0014|-7.2449|-11.2805|-3.2093|1.2|0.0606'
    ].join('\n')
    const en = parseROutput(out, tEn)
    const labels = en.diagnostics.map((d) => d.label)
    expect(labels).toContain('Missing value handling')
    expect(labels).toContain('Chi-square applicability')
    expect(labels).toContain('Levene test of homogeneity of variance')
    expect(en.diagnostics.find((d) => d.label.includes('Levene'))!.value).toBe('Not computable')
    // 这三条诊断的 value 是 R 自由文本，保留中文原文（不猜译）。
    expect(en.diagnostics.find((d) => d.label === 'Missing value handling')!.value).toBe('剔除 3 行')
    expect(en.diagnostics.find((d) => d.label === 'Chi-square applicability')!.value).toBe(
      '存在期望频数 < 5 的单元格'
    )

    const zh = parseROutput(out)
    expect(zh.diagnostics.map((d) => d.label)).toEqual(
      expect.arrayContaining(['缺失值处理', '卡方适用性', 'Levene 方差齐性检验'])
    )
    expect(zh.diagnostics.find((d) => d.label.includes('Levene'))!.value).toBe('无法计算')
  })

  it('DQ_WARN：label/value 均翻译，变量名与 R 详情保留', () => {
    const out = [
      '=== 描述性统计 ===',
      'DQ_WARN|score|outlier|1|detected 1 extreme value(s)',
      'score|20|10.0000|1.0000|9.0000|11.0000|10.0000'
    ].join('\n')
    const en = parseROutput(out, tEn)
    const dq = en.diagnostics.find((d) => d.label.startsWith('Data quality'))!
    expect(dq.label).toBe('Data quality (Extreme value): score')
    expect(dq.value).toBe('1 issue(s) — detected 1 extreme value(s)')
    const zh = parseROutput(out)
    expect(zh.diagnostics.find((d) => d.label.includes('数据质量'))!.label).toBe('数据质量（极端值）：score')
    expect(zh.diagnostics.find((d) => d.label.includes('数据质量'))!.value).toBe(
      '1 处 — detected 1 extreme value(s)'
    )
  })

  it('MU_IN_CI 的 R 是/否值在诊断 value 中也翻译', () => {
    const p = parseROutput(SAMPLES.ttest_one, tEn)
    const mu = p.diagnostics.find((d) => d.label === 'Test value falls within the 95% CI')
    expect(mu).toBeDefined()
    expect(mu!.value).toBe('Yes')
  })

  it('CVI 判定 / 正态性结论 / JN 区间 / Harman 是/否 等固定 R 枚举映射为英文', () => {
    const cvi = parseROutput(SAMPLES.cvi, tEn)
    expect(cvi.tables[0].rows.map((r) => r[6])).toEqual([
      'Excellent',
      'Excellent',
      'Good',
      'Fair',
      'Needs revision'
    ])
    expect(cvi.tables[1].rows.find((r) => r[0] === 'All items meet the I-CVI threshold?')?.[1]).toBe('No')
    expect(cvi.diagnostics.map((d) => d.label)).toContain('CVI note')

    const norm = parseROutput(SAMPLES.normality, tEn)
    expect(norm.tables[0].headers[6]).toBe('Conclusion')
    expect(norm.tables[0].rows.map((r) => r[6])).toEqual([
      'Normality assumption not rejected',
      'Normality assumption rejected'
    ])

    const mod = parseROutput(SAMPLES.moderation, tEn)
    expect(mod.tables[3].rows[0][0]).toBe('Significant')
    expect(mod.tables[1].rows.map((r) => r[0])).toEqual([
      'R²',
      'Adjusted R²',
      'F',
      'ΔR² (adding the interaction term)',
      'ΔF'
    ])

    const harman = parseROutput(SAMPLES.harman, tEn)
    expect(harman.tables[1].rows.find((r) => r[0] === 'No serious common method bias detected?')?.[1]).toBe(
      'No'
    )
    expect(harman.tables[1].rows.map((r) => r[0])).toContain('Decision threshold')
    expect(harman.diagnostics.map((d) => d.label)).toContain('Harman test note')
  })
})

describe('translator 注入的边界行为', () => {
  it('翻译器抛错 / 未传 translator 时不泄漏 activeTranslator（try/finally 必须恢复）', () => {
    const boom: ParserTranslator = () => {
      throw new Error('boom')
    }
    expect(() => parseROutput(SAMPLES.ttest_independent, boom)).toThrow('boom')
    const zh = parseROutput(SAMPLES.ttest_independent)
    expect(zh.tables[1].title).toBe('表2  独立样本 t 检验结果')
    expect(zh.tables[1].note).toBe('注：p < 0.05，差异显著。')
  })

  it('translator 返回的文案直接进入 title/headers/note（确实走了注入，而非内置分支）', () => {
    const trace: string[] = []
    const spy: ParserTranslator = (key, params) => {
      trace.push(key)
      return `T(${key}${params ? ':' + Object.keys(params).sort().join(',') : ''})`
    }
    const p = parseROutput(SAMPLES.ttest_independent, spy)
    expect(p.tables[1].title).toBe('T(parser.table.ttestIndependent.result.title:index)')
    expect(p.tables[1].note).toBe('T(parser.table.ttestIndependent.result.note:significance)')
    expect(p.tables[1].headers[3]).toBe('T(parser.table.ttestIndependent.result.headers.3)')
    expect(p.diagnostics.some((d) => d.label.startsWith('T(parser.diag.'))).toBe(true)
    expect(trace).toContain('parser.table.ttestIndependent.result.title')
    expect(trace).toContain('parser.significance.difference')
  })

  it('真实 i18next（getFixedT）可直接作为 translator：{index} 等占位符可插值', () => {
    const en = parseROutput(SAMPLES.ttest_independent, i18nTranslator('en-US'))
    expect(en.tables[1].title).toBe('Table 2. Independent-samples t test results')
    expect(en.tables[1].note).toBe('Note: p < .05, the difference is significant.')
    expect(en.tables[1].headers[3]).toBe('Mean difference')
    expect(en.diagnostics.map((d) => d.label)).toContain('Fligner test of homogeneity of variance')

    const zh = parseROutput(SAMPLES.ttest_independent, i18nTranslator('zh-CN'))
    expect(zh).toEqual(parseROutput(SAMPLES.ttest_independent))
  })
})
