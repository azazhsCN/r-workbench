/**
 * v0.3.8 / T102：24 方法期望输出契约 + 完成 / 诊断质量评估。
 *
 * 样例来源：`scripts/validate/generated/*.R` 的真实 R 输出（2026-12-31 采集，R 4.6.0）。
 * 与 `resultParser-i18n.test.ts` 的手工样例不同，这里刻意使用**真实生成器输出**，
 * 以证明当前 24 个方法的正常路径都能在契约下 `complete`（中英两种界面）。
 *
 * 重点覆盖：
 *   1. 24/24 正常路径（含相关 Pearson/Spearman、信度偶/奇、Logistic 二元/有序分支）→ complete；
 *   2. 缺表 → incomplete + 可读 label / 语义 role / i18n key；
 *   3. 条件必需表（CFA 2 因子才要因子间相关；有序 Logistic 才要阈值与比例优势）与可选表（ANOVA 事后、JN）；
 *   4. 诊断质量：正常 / 方差不齐 / 前提不满足 / 缺失关键诊断 / R warning / 执行失败 / 未知方法；
 *   5. 关键回归：t 检验生成器始终报 Welch，Fligner p = 0.449 不得判 warning。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { METHODS } from '../../data/methodRegistry'
import {
  parseROutput,
  detectAnalysisType,
  type Diagnostic,
  type ParserTranslator
} from '../resultParser'
import {
  METHOD_OUTPUT_CONTRACTS,
  METHOD_OUTPUT_CONTRACT_COUNT,
  KNOWN_METHOD_IDS,
  getMethodContract,
  getMethodOutputContract,
  isKnownMethod,
  evaluateStepOutput,
  getStepStatusKey,
  describeMissingOutputs,
  type DiagnosticQuality,
  type KnownMethodId,
  type StepOutputAssessment,
  type StepOutputInput
} from '../methodOutputContracts'

/* ══════════════════════════════════════════════════════════════════
 * 真实 R 输出样例
 * ══════════════════════════════════════════════════════════════════ */
const REAL_SAMPLES: Record<string, string> = {
  descriptive: [
    '=== 描述性统计 ===',
    'mpg|8|22.3625|4.8062|15.8000|30.1000|21.7500',
    '__INFO__:mpg|缺失=0|总计=8',
    'diff|8|-0.5000|3.6324|-7.1000|4.4000|-0.4500',
    '__INFO__:diff|缺失=0|总计=8',
    '中文列|8|8.5000|2.4495|5.0000|12.0000|8.5000',
    '__INFO__:中文列|缺失=0|总计=8',
    'allna|0|NA|NA|NA|NA|NA'
  ].join('\n'),
  ttest_independent: [
    '=== 独立样本 t 检验 ===',
    'GRP|A|7|13.2714|1.2338',
    'GRP|B|7|10.1000|0.8042',
    'ASSUMPTION|Fligner|p = 0.269|0.26851563',
    'METHOD|Welch Two Sample t-test',
    'RESULT_IND|5.6973|10.32|p < 0.001|0.00017685004|3.1714|1.9363|4.4066|3.0453|9.9553386e-05',
    'RESULT_POOLED|5.6973|12.00|p < 0.001|9.9553386e-05',
    'CONCL|两组差异具有统计学意义'
  ].join('\n'),
  ttest_paired: [
    '=== 配对样本 t 检验 ===',
    'PAIRS|pre|post|10|1.7000|0.6749',
    'PAIR_COR|0.9586',
    'METHOD|Paired t-test',
    'RESULT_PAIRED|7.9649|9.00|p < 0.001|2.2926727e-05|1.7000|1.2172|2.1828|2.5187',
    'CONCL|两次测量差异具有统计学意义'
  ].join('\n'),
  ttest_one: [
    '=== 单样本 t 检验 ===',
    'DESC_ONE|value|12|50.0000|3.1623|50.0000',
    'RESULT_ONE|0.0000|11.00|p = 1.000|1|47.9908|52.0092|0.0000',
    'MU_IN_CI|是',
    'CONCL|样本均值与检验值差异无统计学意义'
  ].join('\n'),
  anova: [
    '=== 单因素方差分析 ===',
    'LEVELS|3|A,B,C',
    'GRP|A|6|6.0000|0.8944',
    'GRP|B|5|9.0000|1.0000',
    'GRP|C|7|12.2857|1.1127',
    'ANOVA_ROW|组间|2|128.1825|64.0913|62.3110|p < 0.001|5.4141782e-08',
    'ANOVA_ROW|组内|15|15.4286|1.0286|NA|NA|NA',
    'ANOVA_ROW|总计|17|143.6111|NA|NA|NA|NA',
    'EFFECT|eta2|0.8926',
    'EFFECT|omega2|0.8720',
    'ASSUMPTION|Fligner|p = 0.730|0.72979731',
    'POSTHOC|B-A|3.0000|1.4048|4.5952|p < 0.001|0.00054669835',
    'POSTHOC|C-A|6.2857|4.8201|7.7513|p < 0.001|3.4057928e-08',
    'POSTHOC|C-B|3.2857|1.7432|4.8282|p < 0.001|0.00016017085',
    'CONCL|各组均值差异具有统计学意义'
  ].join('\n'),
  chisquare: [
    '=== 卡方检验 ===',
    'TABLE_DIM|2|3',
    'EXPECTED|18.462|0',
    "METHOD|Pearson's Chi-squared test",
    'RESULT_CHISQ|14.8743|2|p < 0.001|0.00058894997|0.3383',
    'CONCL|两变量存在统计学关联'
  ].join('\n'),
  correlation_pearson: [
    '=== 相关分析 (pearson) ===',
    'VARS|x|y|pearson',
    'DESC_COR|11|12.6364|3.5291|26.3636|6.9896',
    'RESULT_COR|0.9991|p < 0.001|1.0067936e-13|11',
    'CI_COR|0.9965|0.9998',
    'CONCL|存在极显著相关'
  ].join('\n'),
  correlation_spearman: [
    '=== 相关分析 (spearman) ===',
    'VARS|x|y|spearman',
    'DESC_COR|11|12.6364|3.5291|26.3636|6.9896',
    'RESULT_COR|0.9977|p < 0.001|7.4591035e-12|11',
    'CONCL|存在极显著相关'
  ].join('\n'),
  regression: [
    '=== 线性回归分析 ===',
    'MODEL|0.9999|0.9999|64369.3350|p < 0.001|6.5552686e-25|0.1329',
    'MODEL_DF|15|2|12',
    'RESPONSE|y',
    'COEF|(Intercept)|2.7119|0.0868|31.2554|0.000000',
    'COEF|x1|1.9805|0.0057|350.2901|0.000000',
    'COEF|x2|-0.4297|0.0085|-50.6314|0.000000',
    'BETA|x1|1.0430',
    'BETA|x2|-0.1508',
    'VIF|x1|1.142',
    'VIF|x2|1.142',
    'RESID_NORMAL|p = 0.950|0.95029984',
    'CONCL|回归模型整体显著'
  ].join('\n'),
  reliability: [
    "=== 信度分析 (Cronbach's α) ===",
    'NOTE_DROPPED|因缺失值采用逐行删除（listwise / 个案剔除），有效样本从 12 减少到 11（剔除 1 行）',
    'RELIABILITY_NOTE|未检出需要自动反向计分的题项（所有题项与总分相关均为正或无法计算）',
    'ITEMS|5|11',
    'ALPHA|0.9263|0.9268',
    'ALPHA_CI|0.8239|0.9774',
    'SPLIT_HALF|0.8166|0.8990|0.8582',
    'RELIABILITY_NOTE|题目数为奇数（k = 5），无法均分为两半，因此只报告前后分半（第 1 到第 2 题 vs 其余）作为参考；该情形下折半信度的统计性质不严格成立，建议以 Cronbach alpha 为准',
    'ITEM|q1|4.0909|0.7006|0.9245|0.8862',
    'ITEM|q2|4.4545|0.6876|0.6660|0.9355',
    'ITEM|q3|4.1818|0.7508|0.7338|0.9249',
    'ITEM|q4|3.4545|0.6876|0.8019|0.9105',
    'ITEM|q5|4.0909|0.7006|0.9245|0.8862',
    'RELIABILITY_WARN|删除以下题项后 alpha 会上升：q2(删除后 0.9355)（当前 alpha = 0.9263）。这提示该题与量表其余部分可能测量了不同内容，建议检查题项措辞或考虑剔除',
    'CONCL|信度非常好'
  ].join('\n'),
  reliability_even6: [
    "=== 信度分析 (Cronbach's α) ===",
    'RELIABILITY_NOTE|未检出需要自动反向计分的题项（所有题项与总分相关均为正或无法计算）',
    'ITEMS|6|200',
    'ALPHA|0.8111|0.8114',
    'ALPHA_CI|0.7675|0.8490',
    'SPLIT_HALF|0.6971|0.8215|0.8215',
    'SPLIT_HALF_ALL|10|0.8010|0.8105|0.8215|0.8112',
    'RELIABILITY_NOTE|折半信度说明：本表报告了标准的前后分半（最常用且可复现），并额外给出全部 10 种分半方式的分布范围。折半信度对分半方式敏感，这与 Cronbach alpha 不同（后者等价于所有可能分半的平均，因此 alpha 通常低于最优分半、高于最差分半）',
    'ITEM|e1|3.0600|1.1676|0.6071|0.7738',
    'ITEM|e2|3.0050|1.1925|0.5622|0.7836',
    'ITEM|e3|3.0300|1.1816|0.5587|0.7843',
    'ITEM|e4|2.9700|1.1942|0.5951|0.7762',
    'ITEM|e5|3.0100|1.1861|0.5638|0.7832',
    'ITEM|e6|3.0400|1.2272|0.5416|0.7884',
    'CONCL|信度好'
  ].join('\n'),
  efa: [
    '=== 探索性因子分析 (EFA) ===',
    'BARTLETT|442.9785|15|p < 0.001|6.2227206e-85',
    'KMO|0.7544',
    'KMO_ITEM|q1|0.7449',
    'KMO_ITEM|q2|0.7271',
    'KMO_ITEM|q3|0.7708',
    'KMO_ITEM|q4|0.7576',
    'KMO_ITEM|q5|0.7560',
    'KMO_ITEM|q6|0.7758',
    'NFACTOR|2',
    'EIGEN|1|2.7102|45.17|45.17',
    'EIGEN|2|2.3087|38.48|83.65',
    'LOAD_HEAD|item|F1|F2|communality ',
    'LOAD|q1|0.0500|0.9176|0.8444',
    'LOAD|q2|-0.2101|0.9055|0.8640',
    'LOAD|q3|0.0495|0.9099|0.8304',
    'LOAD|q4|0.9101|-0.0432|0.8301',
    'LOAD|q5|0.9113|-0.0323|0.8315',
    'LOAD|q6|0.9040|-0.0355|0.8185',
    'PRIMARY|q1|2',
    'PRIMARY|q2|2',
    'PRIMARY|q3|2',
    'PRIMARY|q4|1',
    'PRIMARY|q5|1',
    'PRIMARY|q6|1',
    'CONCL|KMO = 0.754（尚可），Bartlett 检验显著（p < 0.001），数据适合做因子分析'
  ].join('\n'),
  cfa: [
    '=== 验证性因子分析 (CFA) ===',
    'CFA_SPEC|2|6|800',
    'CFA_ITEM|q1|1',
    'CFA_ITEM|q2|1',
    'CFA_ITEM|q3|1',
    'CFA_ITEM|q4|2',
    'CFA_ITEM|q5|2',
    'CFA_ITEM|q6|2',
    'CFA_MODEL|F1 =~ q1 + q2 + q3; F2 =~ q4 + q5 + q6',
    'CFA_FIT|0.0000|8|p = 1.000|1',
    'CFA_FITIDX|1.0000|1.0080|0.0000|0.0000',
    'CFA_NULLMODEL|1893.2339|15',
    'CFA_ESTIMATE|q1|0.8500|0.5954|0.0172|49.4522|p < 0.001|0|0.7225',
    'CFA_ESTIMATE|q2|0.8000|0.6804|0.0185|43.3296|p < 0.001|0|0.6400',
    'CFA_ESTIMATE|q3|0.7500|0.7505|0.0200|37.4933|p < 0.001|1.183681e-307|0.5625',
    'CFA_ESTIMATE|q4|0.8200|0.9436|0.0199|41.2068|p < 0.001|0|0.6724',
    'CFA_ESTIMATE|q5|0.7800|1.0146|0.0208|37.5473|p < 0.001|1.5583878e-308|0.6084',
    'CFA_ESTIMATE|q6|0.7200|1.0447|0.0224|32.1791|p < 0.001|3.4603509e-227|0.5184',
    'CFA_FACTOR|F1|F2|0.3500|0.0381|9.1941|p < 0.001|3.7807413e-20',
    'CFA_RELIAB|F1|0.8427|0.6417|0.8010',
    'CFA_RELIAB|F2|0.8176|0.5997|0.7744',
    'CFA_RELIAB_HEAD|factor|CR|AVE|sqrt_AVE',
    'CFA_NOTE|CFA_RELIAB 各列含义：第 2 列因子名；第 3 列 CR（组合信度，composite reliability）；第 4 列 AVE（平均方差抽取量，average variance extracted）；第 5 列 sqrt(AVE)（与因子间相关比较用，sqrt(AVE) 大于该因子与其他因子的相关即支持区分效度）。常用标准 CR >= 0.70、AVE >= 0.50。注意：CR 是组合信度，不等于 Cronbach alpha',
    'CFA_NOTE|估计方法：极大似然 ML（相关矩阵，纯 base R 实现，未使用 lavaan）',
    'CFA_NOTE|因子结构由同一数据集的 EFA（主成分 + varimax）导出，属探索—验证同源，理想做法是在独立样本上复核',
    'CONCL|CFI = 1.0000，TLI = 1.0080，RMSEA = 0.0000，SRMR = 0.0000，模型拟合良好'
  ].join('\n'),
  cvi: [
    '=== 内容效度指数 (CVI) ===',
    'CVI_SPEC|6|8',
    'CVI_ITEM|c1|8|8|1.0000|1.0000|0.031250|优秀',
    'CVI_ITEM|c2|8|8|1.0000|1.0000|0.031250|优秀',
    'CVI_ITEM|c3|7|8|0.8750|0.8710|0.031250|优秀',
    'CVI_ITEM|c4|6|8|0.7500|0.7419|0.031250|优秀',
    'CVI_ITEM|c5|5|8|0.6250|0.6129|0.031250|良好',
    'CVI_ITEM|c6|4|8|0.5000|0.4839|0.031250|尚可',
    'CVI_SUMMARY|0.7917|0.3333|2|否',
    'CVI_NOTE|I-CVI 阈值按专家数查表（n <= 5 取 1.00；6-8 取 0.83；>= 9 取 0.78）：本次 n = 8，阈值 0.83，即至少 7/8 位专家评 >= 3 才算达标',
    'CVI_NOTE|Pc 由单点二项系数 C(n, A)/2^n 计算（A = 7），修正 Kappa 判定采用 Cicchetti & Sparrow 四级口径',
    'CONCL|内容效度不佳，建议修订或删除未达标题项（I-CVI 达标 3/6 题；S-CVI/Ave = 0.7917，建议 >= 0.90；S-CVI/UA = 0.3333，建议 >= 0.80）'
  ].join('\n'),
  harman_medium: [
    'DQ_WARN|h6|outlier|1|detected 1 extreme value(s) beyond |z|>4 or 3x IQR fence, likely to change conclusions',
    '=== Harman 单因子检验 ===',
    'HARMAN_SPEC|6|400',
    'HARMAN_EIGEN|1|2.2503|37.50|37.50',
    'HARMAN_EIGEN|2|1.5006|25.01|62.52',
    'HARMAN_SUMMARY|2|37.50|40.00|是',
    'HARMAN_NOTE|方法：未旋转主成分分析（相关矩阵，按特征值 > 1 提取成分），未做任何旋转',
    'HARMAN_NOTE|判据：首成分解释率 < 40% 且特征值 > 1 的成分多于 1 个，视为未发现严重共同方法偏差',
    'HARMAN_NOTE|Harman 单因子检验灵敏度低，只能作为初步筛查，不能证明不存在共同方法偏差',
    'CONCL|首成分解释率 37.50%（< 40%）且抽出 2 个特征值 > 1 的成分，未发现严重共同方法偏差'
  ].join('\n'),
  normality: [
    '=== 正态性检验 (Shapiro-Wilk) ===',
    'NORM|norm|20|0.9876|p = 0.993|0.99336396|0.066|-1.046|未拒绝正态性假设',
    'NORM|skewed|20|0.8063|p = 0.001|0.0010750721|1.256|0.441|拒绝正态性假设'
  ].join('\n'),
  nonparametric: [
    '=== 非参数检验 (Mann-Whitney U) ===',
    'GRP|A|7|13.1000|12.3500|14.0000',
    'GRP|B|7|10.1000|9.6000|10.6500',
    'METHOD|Wilcoxon rank sum exact test',
    'RESULT_MW|49.0|p < 0.001|0.00058275058|1.0000',
    'CONCL|两组差异具有统计学意义'
  ].join('\n'),
  frequency: [
    '=== 频数统计 ===',
    'FREQ_HEAD|edu|11|1',
    'FREQ|edu|本科|5|45.5|41.7',
    'FREQ|edu|博士|2|18.2|16.7',
    'FREQ|edu|硕士|4|36.4|33.3'
  ].join('\n'),
  summary_by: [
    '=== 分类汇总 ===',
    'VARS|dept|salary',
    'SUM|A|3|12.0000|2.0000|12.0000|10.0000|14.0000',
    'SUM|B|4|23.0000|2.5820|23.0000|20.0000|26.0000',
    'SUM|C|2|31.0000|1.4142|31.0000|30.0000|32.0000',
    'SUM|D|1|40.0000|NA|NA|40.0000|40.0000',
    'TOTAL|10|23.0000|9.4868'
  ].join('\n'),
  mediation: [
    '=== 中介效应分析 ===',
    'MED_SPEC|300|x|m|y',
    'MED_PATH|a|0.5000|0.0386|12.9470|p < 0.001|1.010892e-30',
    'MED_PATH|b|0.6000|0.0558|10.7430|p < 0.001|5.8282158e-23',
    'MED_PATH|c_prime|0.2000|0.0465|4.2973|p < 0.001|2.346133e-05',
    'MED_PATH|c_total|0.5000|0.0438|11.4152|p < 0.001|2.7957538e-25',
    'MED_EFFECT|indirect|0.3000|0.0414|0.2238|0.3861|percentile',
    'MED_EFFECT|direct|0.2000|0.0424|0.1149|0.2819|percentile',
    'MED_EFFECT|total|0.5000|0.0440|0.4133|0.5890|percentile',
    'MED_EFFECT|prop_mediated|0.6000|0.0727|0.4698|0.7562|percentile',
    'MED_SOBEL|8.2675|p < 0.001|1.3679953e-16',
    'MED_BOOT|5000|20260101|0.95|percentile',
    'MED_STD|a_std|0.6000',
    'MED_STD|b_std|0.5516',
    'MED_STD|c_prime_std|0.2206',
    'MED_STD|indirect_std|0.3309',
    'MED_NOTE|恒等式自检通过：|c - c_prime - a*b| = 0e+00（容差 1e-10，带截距 OLS 下应恒为 0）',
    'MED_NOTE|间接/直接/总效应的区间均为 Bootstrap 百分位法（percentile，非 BCa），B = 5000，固定种子 20260101，置信水平 0.95',
    'MED_NOTE|中介分析假设不存在未测量的混淆变量，且因果方向已由理论确定；本结果不能单独证明因果链',
    'MED_NOTE|Sobel 检验基于正态近似，仅作对照；当间接效应分布明显偏态时以 Bootstrap 结果为准',
    'CONCL|存在部分中介：间接效应显著，且控制中介变量后直接效应仍然显著：间接效应 = 0.3000，95 百分位 CI [0.2238, 0.3861]；直接效应 = 0.2000（p < 0.001）；总效应 = 0.5000'
  ].join('\n'),
  moderation: [
    'DQ_WARN|y|outlier|1|detected 1 extreme value(s) beyond |z|>4 or 3x IQR fence, likely to change conclusions',
    '=== 调节效应分析 ===',
    'MOD_SPEC|400|x|w|y|是',
    'MOD_COEF|x|0.3001|0.0419|7.1666|p < 0.001|3.787999e-12',
    'MOD_COEF|w|0.3988|0.0359|11.1045|p < 0.001|3.9885699e-25',
    'MOD_COEF|x_w|0.5000|0.0271|18.4239|p < 0.001|3.4427701e-55',
    'MOD_COEF|intercept|2.0000|0.0503|39.7994|p < 0.001|1.7999822e-140',
    'MOD_MODEL|0.5585|0.5551|166.9666|p < 0.001|5.9747136e-70|3|396',
    'MOD_DELTA|0.3785|339.4386|1|396|p < 0.001|3.4427701e-55',
    'MOD_SLOPE|-1SD|2.0982|-0.4007|0.0567|-7.0726|p < 0.001|6.9320894e-12',
    'MOD_SLOPE|mean|3.5000|0.3001|0.0419|7.1666|p < 0.001|3.787999e-12',
    'MOD_SLOPE|+1SD|4.9018|1.0009|0.0565|17.7188|p < 0.001|3.7873139e-52',
    'MOD_JOHNSON|显著（低于下界）|NA|2.7148',
    'MOD_JOHNSON|显著（高于上界）|3.0708|NA',
    'MOD_NOTE|已对 X 与 W 做均值中心化（centered = 是）：交互项系数 b3 与显著性不受影响，b1/b2 改为中心化后的条件效应',
    'MOD_NOTE|交互项显著（p < 0.001，ΔR² = 0.3785，ΔF = 339.4386）：简单斜率按 W 的 mean-1SD / mean / mean+1SD 三个取值点报告，标准误用线性组合 L V L 求得',
    'MOD_NOTE|回归系数的检验基于 n = 400、df = 396 的 t 分布；交互项显著只说明条件效应的差异，应同时报告具体取值点的简单斜率',
    'CONCL|存在正向调节：随 W 增大，X 对 Y 的正向作用增强（b3 = 0.5000，p < 0.001，ΔR² = 0.3785，ΔF = 339.4386）'
  ].join('\n'),
  moderated_mediation: [
    '=== 有调节的中介分析 ===',
    'MM_SPEC|350|x|m|y|w',
    'MM_COEF|m|(Intercept)|3.0000|0.0538|55.8038|p < 0.001|4.5023198e-175',
    'MM_COEF|m|x_c|0.3997|0.0489|8.1773|p < 0.001|5.5716572e-15',
    'MM_COEF|m|w_c|0.1964|0.0386|5.0869|p < 0.001|5.9806368e-07',
    'MM_COEF|m|xw|0.2996|0.0369|8.1133|p < 0.001|8.6832374e-15',
    'MM_COEF|y|(Intercept)|1.0037|0.1541|6.5131|p < 0.001|2.5874185e-10',
    'MM_COEF|y|m_v|0.4988|0.0482|10.3585|p < 0.001|4.3577663e-22',
    'MM_COEF|y|x_c|0.2537|0.0524|4.8407|p < 0.001|1.9513709e-06',
    'MM_INDEX|0.1495|0.0219|0.1075|0.1931',
    'MM_BOOT|5000|20260101|0.95|percentile',
    'MM_COND|-1SD|2.5980|-0.0204|-0.0102|-0.0827|0.0541',
    'MM_COND|mean|4.0000|0.3997|0.1993|0.1374|0.2634',
    'MM_COND|+1SD|5.4020|0.8198|0.4089|0.3051|0.5078',
    'MM_NOTE|X 与 W 均已做均数中心化（X 均值 4.0000，W 均值 4.0000），因此 a2 表示 W 处于均值时的条件前段效应',
    'MM_NOTE|模型设定：中介方程 M ~ X_c + W_c + X_c:W_c；结局方程 Y ~ M + X_c。结局方程未纳入 W 的主效应（也未纳入 X_c:W_c），这是本工具的固定设定。若理论上 W 直接影响 Y，请改用含 W 主效应的设定或自行复核',
    'MM_NOTE|能力边界：本工具仅支持调节前半段路径（X -> M）。第二阶段的调节（M x W -> Y，Process Model 14）、双阶段调节（Model 15）与多重中介链均不支持',
    'MM_NOTE|index of moderated mediation = a4 x b = 0.1495；CI 来自 5000 次 percentile Bootstrap（种子 20260101，95% 水平）',
    'MM_NOTE|重要：index 显著只说明条件间接效应随 W 变化，不等于每个 W 水平上的间接效应都显著；两者必须分开报告',
    'MM_NOTE|index 的 95% CI 不含 0（0.1075, 0.1931），支持「有调节的中介」的存在',
    'MM_NOTE|注意：index 显著但只有 2/3 个 W 水平上的条件间接效应 CI 不含 0 —— 这是完全正常的组合，report 时应如实说明「调节存在于整体趋势，而非每个水平都显著」',
    'CONCL|支持有调节的中介：index 的 Bootstrap CI 不含 0，但仅在部分 W 水平上条件间接效应显著（index = 0.1495，95% CI [0.1075, 0.1931]；条件间接效应显著的 W 水平 2/3）'
  ].join('\n'),
  path_analysis: [
    '=== 路径分析 ===',
    'PATH_SPEC|400|3|3',
    'PATH_EQ|m|0.3600|0.3584|223.8760|p < 0.001|1.7837974e-40',
    'PATH_EDGE|x|m|0.5000|0.0334|14.9625|p < 0.001|1.7837974e-40|0.6000',
    'PATH_EQ|y|0.4989|0.4964|197.6637|p < 0.001|2.6750767e-60',
    'PATH_EDGE|m|y|0.6000|0.0483|12.4208|p < 0.001|3.7527723e-30|0.5516',
    'PATH_EDGE|x|y|0.2000|0.0403|4.9682|p < 0.001|1.0061762e-06|0.2206',
    'PATH_EFFECT|x|m|0.5000|0.0000|0.5000',
    'PATH_EFFECT|x|y|0.2000|0.3000|0.5000',
    'PATH_EFFECT|m|y|0.6000|0.0000|0.6000',
    'PATH_NOTE|估计方法：OLS 逐方程（每个内生变量一个回归），不是联合 ML；恰好识别时二者等价，过度识别时不等价',
    'PATH_NOTE|内生变量 2 个（有入边），外生变量 1 个；共 2 个方程、3 条路径、3 组效应分解',
    'PATH_NOTE|共检出 1 条中介通路（长度 >= 2 的有向路径），间接效应为各通路系数之积的和',
    'PATH_NOTE|中介通路: x -> m -> y，乘积 = 0.3000',
    'PATH_NOTE|本版不提供间接效应的标准误与置信区间（未做 Bootstrap / delta 法），请勿据此宣称中介效应显著',
    'PATH_NOTE|3/3 条路径达到 p < 0.05',
    'CONCL|全部直接路径均显著，且存在可分解的中介通路（3 条路径中 3 条显著；1 条中介通路；估计口径为 OLS 逐方程）'
  ].join('\n'),
  sem: [
    'DQ_WARN|x2|outlier|1|detected 1 extreme value(s) beyond |z|>4 or 3x IQR fence, likely to change conclusions',
    '=== 结构方程模型 (SEM) ===',
    'SEM_SPEC|600|2|6',
    'SEM_MEASURE|F1|x1|0.8000|0.6405|0.0247|32.3659|p < 0.001|8.2830491e-230|0.6400',
    'SEM_MEASURE|F1|x2|0.7500|0.6756|0.0260|28.7998|p < 0.001|2.1597176e-182|0.5625',
    'SEM_MEASURE|F1|x3|0.7000|0.7006|0.0276|25.3295|p < 0.001|1.5111596e-141|0.4900',
    'SEM_MEASURE|F2|y1|0.8200|0.6565|0.0231|35.4701|p < 0.001|1.42337e-275|0.6724',
    'SEM_MEASURE|F2|y2|0.7600|0.6846|0.0248|30.6585|p < 0.001|2.034114e-206|0.5776',
    'SEM_MEASURE|F2|y3|0.7100|0.7106|0.0265|26.8079|p < 0.001|2.6147437e-158|0.5041',
    'SEM_STRUCT|F1|F2|0.5000|0.0408|12.2518|p < 0.001|1.6429354e-34',
    'SEM_LATENT|F2|0.2500',
    'SEM_FIT|0.0000|8|p = 1.000|1|1.0000|1.0122|0.0000|0.0000',
    'SEM_NOTE|估计方法：极大似然 ML（相关矩阵，纯 base R 实现，未使用 lavaan）；潜变量方差固定为 1 识别，因此结构系数已是标准化系数',
    'SEM_NOTE|多起点一致性：5/5 个起点收敛，F_ML 绝对极差 1.04805e-13（容差 1e-06，一致）；全部取 F 最小者，固定种子可复现',
    'SEM_NOTE|样本量与参数量之比：n = 600，自由参数 13 个，每个参数约 46.2 个样本（建议 >= 10）',
    'SEM_NOTE|结构路径联合检验：强制全部结构路径为 0 时 chisq = 106.8721（df = 9），delta chisq = 106.8721（df = 1，p < 0.001），说明模型中的结构路径具有联合判别力',
    'CONCL|模型拟合良好：chisq = 0.0000（df = 8，p = 1.000），CFI = 1.0000，TLI = 1.0122，RMSEA = 0.0000，SRMR = 0.0000；结构路径 1/1 条显著；结构路径联合检验显著（delta chisq = 106.8721，df = 1，p < 0.001）'
  ].join('\n'),
  hier: [
    '=== 层次回归分析 ===',
    'HIER_SPEC|3|4|2,1,1',
    'HIER_MODEL|1|x1,x2|0.4050|0.4020|0.4050|135.1029|2|397|p < 0.001|1.7552864e-45',
    'HIER_COEF|1|x1|0.6740|0.0491|13.7301|p < 0.001|2.237462e-35',
    'HIER_COEF|1|x2|0.4803|0.0494|9.7292|p < 0.001|3.3159504e-20',
    'HIER_MODEL|2|x1,x2,x3|0.4555|0.4514|0.0505|36.7631|1|396|p < 0.001|3.1137296e-09',
    'HIER_COEF|2|x3|0.3053|0.0504|6.0633|p < 0.001|3.1137296e-09',
    'HIER_MODEL|3|x1,x2,x3,x4|0.4563|0.4508|0.0008|0.5802|1|395|p = 0.447|0.44667683',
    'HIER_COEF|3|x4|0.0349|0.0458|0.7617|p = 0.447|0.44667683',
    'HIER_NOTE|共 3 个区块，4 个自变量，全部区块在同一批 400 个样本上拟合；ΣΔR² = 0.4563 与最终 R² 一致（差 0）',
    'CONCL|层次回归完成：最终模型 R² = 0.4563（4 个自变量）。最后加入的区块带来 ΔR² = 0.0008，请在表中核对该区块的 ΔF 与 p 值后再判断其增量解释力是否有统计学意义。'
  ].join('\n'),
  logit_binary: [
    '=== Logistic 回归分析 ===',
    'LOGIT_SPEC|binary|y|2|600',
    'LOGIT_LEVEL|1|0|374',
    'LOGIT_LEVEL|2|1|226',
    'LOGIT_FIT|600|794.8904|621.1443|627.1443|0.2186|0.2514|0.3425',
    'LOGIT_LR|173.7461|2|p < 0.001|1.8685685e-38',
    'LOGIT_COEF|(Intercept)|-0.6432|0.1011|-6.3646|p < 0.001|1.9582889e-10|0.5256|0.4311|0.6407',
    'LOGIT_COEF|x1|1.1628|0.1240|9.3745|p < 0.001|6.9516125e-21|3.1989|2.5085|4.0793',
    'LOGIT_COEF|x2|-0.8032|0.1067|-7.5246|p < 0.001|5.2872412e-14|0.4479|0.3633|0.5521',
    'LOGIT_ACC|0.7400|0.6233|600',
    'CONCL|Logistic 回归完成（二元，2 个类别，N = 600）。模型整体似然比检验 p < 0.001（chi2 = 173.7461，df = 2，Nagelkerke R2 = 0.3425）。请注意：Logistic 的伪 R2 不能像线性回归的 R2 那样解释为「解释了多少方差」。'
  ].join('\n'),
  logit_ordinal: [
    '=== Logistic 回归分析 ===',
    'LOGIT_SPEC|ordinal|y|3|600',
    'LOGIT_LEVEL|1|1|167',
    'LOGIT_LEVEL|2|2|294',
    'LOGIT_LEVEL|3|3|139',
    'LOGIT_THRESH|1|-1.5714|0.1232',
    'LOGIT_THRESH|2|1.7222|0.1276',
    'LOGIT_PO_CHECK|x1|-1.2318|-1.4424',
    'LOGIT_PO_CHECK|x2|0.5944|0.6697',
    'LOGIT_NOTE|有序 Logistic 采用比例优势模型（proportional odds），用纯 base R 极大似然估计（未使用 MASS::polr，以维持零外部依赖）。系数解释：b 为正表示该变量越大越倾向更高的类别（OR = exp(b)）',
    'LOGIT_FIT|600|1253.1770|919.5430|927.5430|0.2662|0.4265|0.4868',
    'LOGIT_LR|333.6340|2|p < 0.001|3.566979e-73',
    'LOGIT_COEF|x1|1.5459|0.1120|13.7975|p < 0.001|2.638846e-43|4.6920|3.7669|5.8443',
    'LOGIT_COEF|x2|-0.9356|0.0976|-9.5856|p < 0.001|9.1895689e-22|0.3923|0.3240|0.4751',
    'LOGIT_ACC|0.6750|0.4900|600',
    'CONCL|Logistic 回归完成（有序，3 个类别，N = 600）。模型整体似然比检验 p < 0.001（chi2 = 333.6340，df = 2，Nagelkerke R2 = 0.4868）。请注意：Logistic 的伪 R2 不能像线性回归的 R2 那样解释为「解释了多少方差」。'
  ].join('\n')
}

/** 真实输出里，同一方法可能对应多个样例（相关两种、信度两种、Logistic 两种）。 */
const NORMAL_METHOD_SAMPLES: ReadonlyArray<{ method: KnownMethodId; sample: string }> = [
  { method: 'descriptive', sample: 'descriptive' },
  { method: 'ttest_independent', sample: 'ttest_independent' },
  { method: 'ttest_paired', sample: 'ttest_paired' },
  { method: 'anova', sample: 'anova' },
  { method: 'chisquare', sample: 'chisquare' },
  { method: 'correlation', sample: 'correlation_pearson' },
  { method: 'correlation', sample: 'correlation_spearman' },
  { method: 'regression', sample: 'regression' },
  { method: 'reliability', sample: 'reliability' },
  { method: 'reliability', sample: 'reliability_even6' },
  { method: 'efa', sample: 'efa' },
  { method: 'cfa', sample: 'cfa' },
  { method: 'cvi', sample: 'cvi' },
  { method: 'harman', sample: 'harman_medium' },
  { method: 'ttest_one', sample: 'ttest_one' },
  { method: 'normality', sample: 'normality' },
  { method: 'nonparametric', sample: 'nonparametric' },
  { method: 'frequency', sample: 'frequency' },
  { method: 'summary_by', sample: 'summary_by' },
  { method: 'mediation', sample: 'mediation' },
  { method: 'moderation', sample: 'moderation' },
  { method: 'moderated_mediation', sample: 'moderated_mediation' },
  { method: 'path_analysis', sample: 'path_analysis' },
  { method: 'sem', sample: 'sem' },
  { method: 'hierarchical_regression', sample: 'hier' },
  { method: 'logistic_regression', sample: 'logit_binary' },
  { method: 'logistic_regression', sample: 'logit_ordinal' }
]

/* ══════════════════════════════════════════════════════════════════
 * 英文 translator（与 resultParser-i18n.test.ts 同一策略：缺键即抛错）
 * ══════════════════════════════════════════════════════════════════ */
const here = dirname(fileURLToPath(import.meta.url))
const LOCALES = resolve(here, '../../i18n/locales')

function flattenLocale(
  obj: unknown,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (typeof v === 'string') out[key] = v
      else flattenLocale(v, key, out)
    }
  }
  return out
}

const zhAll = flattenLocale(
  JSON.parse(readFileSync(resolve(LOCALES, 'zh-CN.json'), 'utf8'))
)
const enAll = flattenLocale(
  JSON.parse(readFileSync(resolve(LOCALES, 'en-US.json'), 'utf8'))
)

const tEn: ParserTranslator = (key, params) => {
  const template = enAll[key]
  if (template === undefined) throw new Error(`missing locale key: ${key}`)
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params[name]
    return v === undefined || v === null ? whole : String(v)
  })
}

/* ══════════════════════════════════════════════════════════════════
 * 小工具
 * ══════════════════════════════════════════════════════════════════ */
function makeStep(method: string, parts: Partial<StepOutputInput> = {}): StepOutputInput {
  return {
    method,
    success: true,
    errors: [],
    warnings: [],
    tables: [],
    diagnostics: [],
    ...parts
  }
}

function parsedSample(sample: string, locale: 'zh-CN' | 'en-US' = 'zh-CN') {
  return parseROutput(REAL_SAMPLES[sample], locale === 'en-US' ? tEn : undefined)
}

function assess(
  method: string,
  output: string,
  overrides: Partial<StepOutputInput> = {},
  locale: 'zh-CN' | 'en-US' = 'zh-CN'
): StepOutputAssessment {
  const parsed = parseROutput(output, locale === 'en-US' ? tEn : undefined)
  return evaluateStepOutput(
    makeStep(method, {
      tables: parsed.tables,
      diagnostics: parsed.diagnostics,
      ...overrides
    })
  )
}

/** 用真实样例（原样）评估；`overrides` 可替换 tables/diagnostics 等字段。 */
function assessSample(
  method: string,
  sample: string,
  overrides: Partial<StepOutputInput> = {},
  locale: 'zh-CN' | 'en-US' = 'zh-CN'
): StepOutputAssessment {
  const parsed = parsedSample(sample, locale)
  return evaluateStepOutput(
    makeStep(method, {
      tables: parsed.tables,
      diagnostics: parsed.diagnostics,
      ...overrides
    })
  )
}

function withoutLines(sample: string, drop: (line: string) => boolean): string {
  return REAL_SAMPLES[sample]
    .split('\n')
    .filter((line) => !drop(line))
    .join('\n')
}

function replaceLines(
  sample: string,
  match: (line: string) => boolean,
  replacement: string
): string {
  return REAL_SAMPLES[sample]
    .split('\n')
    .map((line) => (match(line) ? replacement : line))
    .join('\n')
}

function withDiagnostics(
  base: StepOutputInput,
  extra: ReadonlyArray<Diagnostic>
): StepOutputInput {
  return { ...base, diagnostics: [...base.diagnostics, ...extra] }
}

function note(kind: Diagnostic['kind'], label: string, value: string): Diagnostic {
  return { kind, label, value }
}

/* ══════════════════════════════════════════════════════════════════
 * 一、契约元数据 / 注册表对齐
 * ══════════════════════════════════════════════════════════════════ */
describe('METHOD_OUTPUT_CONTRACTS：24 方法契约元数据', () => {
  it('契约 id 与 methodRegistry 的 24 个 id 完全一致（顺序无关）', () => {
    const registryIds = METHODS.map((m) => m.id).sort()
    expect(registryIds).toHaveLength(24)
    expect([...KNOWN_METHOD_IDS].sort()).toEqual(registryIds)
    expect(METHOD_OUTPUT_CONTRACT_COUNT).toBe(24)
    expect(Object.keys(METHOD_OUTPUT_CONTRACTS).sort()).toEqual(registryIds)
  })

  it('getMethodContract 只认自有属性；未知方法与原型键返回 undefined', () => {
    for (const id of KNOWN_METHOD_IDS) {
      expect(getMethodContract(id)).toBe(METHOD_OUTPUT_CONTRACTS[id])
      expect(getMethodOutputContract(id)).toBe(METHOD_OUTPUT_CONTRACTS[id])
      expect(isKnownMethod(id)).toBe(true)
    }
    for (const bogus of [
      'unknown',
      '',
      'ttest',
      'constructor',
      'toString',
      '__proto__'
    ]) {
      expect(getMethodContract(bogus), bogus).toBeUndefined()
      expect(getMethodOutputContract(bogus), bogus).toBeUndefined()
      expect(isKnownMethod(bogus), bogus).toBe(false)
    }
  })

  it('每个契约结构完整：唯一 role、非空 label（中英）、i18n key 命名稳定、正则可重复匹配', () => {
    for (const contract of Object.values(METHOD_OUTPUT_CONTRACTS)) {
      expect(contract.id).toBeTruthy()
      expect(contract.nameZh).toBeTruthy()
      expect(contract.nameEn).toBeTruthy()
      expect(zhAll[contract.nameKey], `${contract.id} 复用既有方法名键`).toBeTruthy()
      expect(enAll[contract.nameKey], `${contract.id} 英文方法名键`).toBeTruthy()
      expect(contract.outputs.length).toBeGreaterThan(0)

      const outputIds = new Set<string>()
      let alwaysRequired = 0
      for (const output of contract.outputs) {
        expect(output.id).toBeTruthy()
        expect(outputIds.has(output.id), `${contract.id}.${output.id} 重复`).toBe(false)
        outputIds.add(output.id)
        expect(output.labelZh).toBeTruthy()
        expect(output.labelEn).toBeTruthy()
        expect(output.labelKey).toBe(`analysis.output.${contract.id}.${output.id}`)
        expect(output.title).toBeInstanceOf(RegExp)
        expect(output.title.flags).not.toContain('g') // 避免 .test 的 lastIndex 状态
        if (output.required === true) alwaysRequired += 1
      }
      expect(alwaysRequired, `${contract.id} 至少一张始终必需表`).toBeGreaterThan(0)

      const diagIds = new Set<string>()
      for (const kd of contract.keyDiagnostics) {
        expect(diagIds.has(kd.id), `${contract.id}.${kd.id} 重复`).toBe(false)
        diagIds.add(kd.id)
        expect(kd.labelZh).toBeTruthy()
        expect(kd.labelEn).toBeTruthy()
        expect(kd.labelKey).toBe(`analysis.diagnostic.${contract.id}.${kd.id}`)
        expect(kd.missingNoteZh).toContain('缺少关键诊断')
        expect(kd.missingNoteEn).toContain('Missing key diagnostic')
        expect(kd.missingNoteKey).toBe(
          `analysis.diagnostic.missing.${contract.id}.${kd.id}`
        )
      }
    }
  })

  it('关键诊断只挂在会稳定产出它的 4 个方法上（t 检验 / ANOVA / 回归 / EFA）', () => {
    const withKeyDiags = Object.values(METHOD_OUTPUT_CONTRACTS)
      .filter((c) => c.keyDiagnostics.length > 0)
      .map((c) => c.id)
      .sort()
    expect(withKeyDiags).toEqual(['anova', 'efa', 'regression', 'ttest_independent'])
    expect(METHOD_OUTPUT_CONTRACTS.efa.keyDiagnostics.map((d) => d.id)).toEqual([
      'kmo',
      'bartlett'
    ])
    expect(
      METHOD_OUTPUT_CONTRACTS.ttest_independent.keyDiagnostics.map((d) => d.id)
    ).toEqual(['variance'])
    expect(METHOD_OUTPUT_CONTRACTS.anova.keyDiagnostics.map((d) => d.id)).toEqual([
      'variance'
    ])
    expect(METHOD_OUTPUT_CONTRACTS.regression.keyDiagnostics.map((d) => d.id)).toEqual([
      'residual_normality'
    ])
  })
})

describe('表题匹配：中英双语 + 真实样例', () => {
  it('真实样例覆盖 24/24 方法、27 份输出（相关/信度/Logistic 多分支）', () => {
    const covered = new Set(NORMAL_METHOD_SAMPLES.map((m) => m.method))
    expect(covered.size).toBe(24)
    expect(NORMAL_METHOD_SAMPLES).toHaveLength(27)
    for (const { method, sample } of NORMAL_METHOD_SAMPLES) {
      expect(detectAnalysisType(REAL_SAMPLES[sample]), sample).toBe(method)
    }
  })

  it('每个契约输出（含可选/条件表）都能在真实中文与英文表题中命中', () => {
    for (const contract of Object.values(METHOD_OUTPUT_CONTRACTS)) {
      const samples = NORMAL_METHOD_SAMPLES.filter((m) => m.method === contract.id)
      expect(samples.length, `${contract.id} 无真实样例`).toBeGreaterThan(0)
      for (const locale of ['zh-CN', 'en-US'] as const) {
        const titles = samples.flatMap((m) =>
          parsedSample(m.sample, locale).tables.map((t) => t.title)
        )
        for (const output of contract.outputs) {
          const hit = titles.some((title) => output.title.test(title))
          expect(
            hit,
            `${contract.id}.${output.id} 未命中 ${locale} 真实表题：${titles.join(' | ')}`
          ).toBe(true)
        }
      }
    }
  })

  it('真实样例确实覆盖了可选 / 条件表分支（否则上述覆盖是空转）', () => {
    const tableCount = (sample: string) => parsedSample(sample).tables.length
    expect(tableCount('anova')).toBe(3) // 含可选 posthoc
    expect(tableCount('cfa')).toBe(4) // 含条件必需 factor_correlation
    expect(tableCount('moderation')).toBe(4) // 含可选 Johnson-Neyman
    expect(tableCount('logit_binary')).toBe(3) // 二元：无阈值 / 比例优势
    expect(tableCount('logit_ordinal')).toBe(5) // 有序：含阈值 / 比例优势
    expect(tableCount('efa')).toBe(3)
    expect(tableCount('sem')).toBe(4)
    expect(tableCount('mediation')).toBe(3)
    expect(tableCount('moderated_mediation')).toBe(3)
    expect(tableCount('path_analysis')).toBe(3)
    expect(tableCount('reliability')).toBe(2)
    expect(tableCount('hier')).toBe(2)
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 二、24 方法正常路径
 * ══════════════════════════════════════════════════════════════════ */
describe('24 方法正常路径（真实 R 输出）→ complete', () => {
  for (const { method, sample } of NORMAL_METHOD_SAMPLES) {
    it(`${method} [${sample}]：中文与英文界面均 complete，无缺失项`, () => {
      const zh = assessSample(method, sample, {}, 'zh-CN')
      const en = assessSample(method, sample, {}, 'en-US')

      for (const [locale, a] of [
        ['zh-CN', zh],
        ['en-US', en]
      ] as const) {
        expect(a.contractKnown, `${locale} contractKnown`).toBe(true)
        expect(
          a.completeness,
          `${locale} completeness; missing=${a.missingOutputs.join('、')}`
        ).toBe('complete')
        expect(a.missingOutputs, `${locale} missingOutputs`).toEqual([])
        expect(a.missingRoles, `${locale} missingRoles`).toEqual([])
        expect(a.missingKeys, `${locale} missingKeys`).toEqual([])
      }

      // 诊断质量不应因界面语言而改变（规则识别中英 label；R 自由文本本身不翻译）。
      expect(en.diagnosticQuality, `${sample} zh/en quality`).toBe(zh.diagnosticQuality)
      expect(en.diagnosticFindings.length, `${sample} zh/en findings`).toBe(
        zh.diagnosticFindings.length
      )
    })
  }
})

/* ══════════════════════════════════════════════════════════════════
 * 三、缺表夹具
 * ══════════════════════════════════════════════════════════════════ */
describe('缺必需表 → incomplete + missingOutputs / missingRoles / missingKeys', () => {
  const CASES: ReadonlyArray<{
    name: string
    method: KnownMethodId
    sample: string
    drop: (line: string) => boolean
    expectedRoles: string[]
    expectedLabels: string[]
  }> = [
    {
      name: 't 检验缺「各组描述统计」',
      method: 'ttest_independent',
      sample: 'ttest_independent',
      drop: (l) => l.startsWith('GRP|'),
      expectedRoles: ['ttest_independent.groups'],
      expectedLabels: ['各组描述统计表']
    },
    {
      name: 't 检验缺「独立样本 t 检验结果」',
      method: 'ttest_independent',
      sample: 'ttest_independent',
      drop: (l) => l.startsWith('RESULT_IND|'),
      expectedRoles: ['ttest_independent.result'],
      expectedLabels: ['独立样本 t 检验结果表']
    },
    {
      name: 'ANOVA 缺「单因素方差分析结果」',
      method: 'anova',
      sample: 'anova',
      drop: (l) => l.startsWith('ANOVA_ROW|'),
      expectedRoles: ['anova.result'],
      expectedLabels: ['单因素方差分析结果表']
    },
    {
      name: '相关分析缺结果表',
      method: 'correlation',
      sample: 'correlation_pearson',
      drop: (l) => l.startsWith('RESULT_COR|'),
      expectedRoles: ['correlation.result'],
      expectedLabels: ['相关分析结果表']
    },
    {
      name: '回归缺「回归系数」',
      method: 'regression',
      sample: 'regression',
      drop: (l) => l.startsWith('COEF|'),
      expectedRoles: ['regression.coefficients'],
      expectedLabels: ['回归系数表']
    },
    {
      name: '信度缺「项目分析（逐项删除）」',
      method: 'reliability',
      sample: 'reliability',
      drop: (l) => l.startsWith('ITEM|'),
      expectedRoles: ['reliability.item_analysis'],
      expectedLabels: ['项目分析（逐项删除）表']
    },
    {
      name: 'EFA 缺「旋转后因子载荷矩阵」',
      method: 'efa',
      sample: 'efa',
      drop: (l) => l.startsWith('LOAD_HEAD|') || l.startsWith('LOAD|'),
      expectedRoles: ['efa.loadings'],
      expectedLabels: ['旋转后因子载荷矩阵表']
    },
    {
      name: '2 因子 CFA 缺「因子间相关」（条件必需）',
      method: 'cfa',
      sample: 'cfa',
      drop: (l) => l.startsWith('CFA_FACTOR|'),
      expectedRoles: ['cfa.factor_correlation'],
      expectedLabels: ['因子间相关表']
    },
    {
      name: 'CVI 缺「量表级内容效度汇总」',
      method: 'cvi',
      sample: 'cvi',
      drop: (l) => l.startsWith('CVI_SUMMARY|'),
      expectedRoles: ['cvi.summary'],
      expectedLabels: ['量表级内容效度汇总表']
    },
    {
      name: 'Harman 缺「特征值与方差解释」',
      method: 'harman',
      sample: 'harman_medium',
      drop: (l) => l.startsWith('HARMAN_EIGEN|'),
      expectedRoles: ['harman.eigen'],
      expectedLabels: ['特征值与方差解释表']
    },
    {
      name: '中介缺「标准化路径系数」',
      method: 'mediation',
      sample: 'mediation',
      drop: (l) => l.startsWith('MED_STD|'),
      expectedRoles: ['mediation.standardized'],
      expectedLabels: ['标准化路径系数表']
    },
    {
      name: '调节缺「简单斜率分析」',
      method: 'moderation',
      sample: 'moderation',
      drop: (l) => l.startsWith('MOD_SLOPE|'),
      expectedRoles: ['moderation.simple_slopes'],
      expectedLabels: ['简单斜率分析表']
    },
    {
      name: '有调节的中介缺「条件间接效应」',
      method: 'moderated_mediation',
      sample: 'moderated_mediation',
      drop: (l) => l.startsWith('MM_COND|'),
      expectedRoles: ['moderated_mediation.conditional'],
      expectedLabels: ['各 W 水平下的条件间接效应表']
    },
    {
      name: '路径分析缺「效应分解」',
      method: 'path_analysis',
      sample: 'path_analysis',
      drop: (l) => l.startsWith('PATH_EFFECT|'),
      expectedRoles: ['path_analysis.effects'],
      expectedLabels: ['效应分解表']
    },
    {
      name: 'SEM 缺「测量模型」',
      method: 'sem',
      sample: 'sem',
      drop: (l) => l.startsWith('SEM_MEASURE|'),
      expectedRoles: ['sem.measurement'],
      expectedLabels: ['测量模型（标准化载荷）表']
    },
    {
      name: '层次回归缺「逐区块模型比较」',
      method: 'hierarchical_regression',
      sample: 'hier',
      drop: (l) => l.startsWith('HIER_MODEL|'),
      expectedRoles: ['hierarchical_regression.models'],
      expectedLabels: ['层次回归模型比较表']
    },
    {
      name: '大宗汇总缺「分组描述统计」',
      method: 'summary_by',
      sample: 'summary_by',
      drop: (l) => l.startsWith('SUM|'),
      expectedRoles: ['summary_by.table'],
      expectedLabels: ['分组描述统计表']
    }
  ]

  for (const c of CASES) {
    it(`${c.name} → incomplete，且只缺该必需输出`, () => {
      const raw = withoutLines(c.sample, c.drop)
      const a = assess(c.method, raw)
      expect(a.contractKnown).toBe(true)
      expect(a.completeness).toBe('incomplete')
      expect(a.missingRoles).toEqual(c.expectedRoles)
      expect(a.missingOutputs).toEqual(c.expectedLabels)
      expect(a.missingKeys).toEqual(
        c.expectedRoles.map((role) => {
          const [method, ...rest] = role.split('.')
          return `analysis.output.${method}.${rest.join('.')}`
        })
      )
    })
  }

  it('描述性统计无数据行 → 0 张表 → incomplete', () => {
    const raw = withoutLines(
      'descriptive',
      (l) => !l.startsWith('===') && !l.startsWith('__INFO__') && l.trim() !== ''
    )
    const a = assess('descriptive', raw)
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual(['descriptive.table'])
    expect(a.missingOutputs).toEqual(['描述性统计表'])
  })

  it('频数统计缺 FREQ 数据行 → incomplete', () => {
    const a = assess(
      'frequency',
      withoutLines('frequency', (l) => l.startsWith('FREQ|'))
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual(['frequency.table'])
  })

  it('单因素方差分析缺「各组描述统计」→ incomplete（结果表仍在）', () => {
    const a = assess(
      'anova',
      withoutLines('anova', (l) => l.startsWith('GRP|'))
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual(['anova.groups'])
  })

  it('成功但 tables 为空 → 全部 24 方法均 incomplete 且给出缺失项', () => {
    for (const contract of Object.values(METHOD_OUTPUT_CONTRACTS)) {
      const a = evaluateStepOutput(makeStep(contract.id))
      expect(a.contractKnown, contract.id).toBe(true)
      expect(a.completeness, contract.id).toBe('incomplete')
      expect(a.missingRoles.length, contract.id).toBeGreaterThan(0)
      expect(a.missingOutputs.length, contract.id).toBe(a.missingRoles.length)
      expect(a.missingKeys.length, contract.id).toBe(a.missingRoles.length)
      expect(
        a.missingRoles.every((r) => r.startsWith(`${contract.id}.`)),
        contract.id
      ).toBe(true)
    }
  })

  it('完整度与诊断质量相互独立：缺表但仍可判定前提 → incomplete + passed', () => {
    // 缺 GRP 表，但 ASSUMPTION 仍在（p = 0.269 → 方差齐性未拒绝）→ 诊断质量仍 passed。
    const a = assess(
      'ttest_independent',
      withoutLines('ttest_independent', (l) => l.startsWith('GRP|'))
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.diagnosticQuality).toBe('passed')
    expect(a.diagnosticFindings).toEqual([])
  })
})

describe('可选表缺省 / 条件必需分支', () => {
  it('ANOVA 缺可选「事后多重比较」仍 complete（Levene p = 0.730）', () => {
    const a = assess(
      'anova',
      withoutLines('anova', (l) => l.startsWith('POSTHOC|'))
    )
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('passed')
  })

  it('调节效应缺可选「Johnson-Neyman」仍 complete', () => {
    const a = assess(
      'moderation',
      withoutLines('moderation', (l) => l.startsWith('MOD_JOHNSON|'))
    )
    expect(a.completeness).toBe('complete')
    expect(a.missingRoles).toEqual([])
  })

  it('1 因子 CFA 无「因子间相关」表 → 合法 complete（不误报缺表）', () => {
    const oneFactor = REAL_SAMPLES.cfa
      .split('\n')
      .filter((l) => !l.startsWith('CFA_FACTOR|') && !l.startsWith('CFA_RELIAB|F2|'))
      .map((l) => {
        if (l.startsWith('CFA_SPEC|')) return 'CFA_SPEC|1|6|800'
        if (l.startsWith('CFA_ITEM|')) {
          const parts = l.split('|')
          parts[2] = '1'
          return parts.join('|')
        }
        return l
      })
      .join('\n')
    const parsed = parseROutput(oneFactor)
    expect(
      parsed.tables.map((t) => t.title).filter((t) => /因子间相关|Inter-factor/.test(t))
    ).toEqual([])
    const a = evaluateStepOutput(
      makeStep('cfa', { tables: parsed.tables, diagnostics: parsed.diagnostics })
    )
    expect(a.completeness).toBe('complete')
    expect(a.missingRoles).toEqual([])
    // 诊断质量仍由 CFA_NOTE 的内容决定（本例均为例行说明）→ passed
    expect(a.diagnosticQuality).toBe('passed')
  })

  it('二元 Logistic 不要求阈值 / 比例优势表 → complete', () => {
    const a = assessSample('logistic_regression', 'logit_binary')
    expect(a.completeness).toBe('complete')
    expect(a.missingRoles).toEqual([])
  })

  it('有序 Logistic 缺「类别阈值 / 比例优势」→ incomplete 且两项都列出（条件必需）', () => {
    const raw = withoutLines(
      'logit_ordinal',
      (l) => l.startsWith('LOGIT_THRESH|') || l.startsWith('LOGIT_PO_CHECK|')
    )
    const a = assess('logistic_regression', raw)
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual([
      'logistic_regression.thresholds',
      'logistic_regression.proportional_odds'
    ])
    expect(a.missingOutputs).toEqual(['类别阈值估计表', '比例优势假设检查表'])
  })

  it('有序 Logistic 只缺比例优势表 → 仅缺 proportional_odds', () => {
    const raw = withoutLines('logit_ordinal', (l) => l.startsWith('LOGIT_PO_CHECK|'))
    const a = assess('logistic_regression', raw)
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual(['logistic_regression.proportional_odds'])
  })

  it('2 因子 CFA 若同时缺因子间相关与信度表 → 只列始终必需的信度表（不再要求条件表）', () => {
    const raw = withoutLines(
      'cfa',
      (l) => l.startsWith('CFA_FACTOR|') || l.startsWith('CFA_RELIAB|')
    )
    const a = assess('cfa', raw)
    expect(a.completeness).toBe('incomplete')
    expect(a.missingRoles).toEqual(['cfa.reliability'])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 四、诊断质量：正常样例
 * ══════════════════════════════════════════════════════════════════ */
const EXPECTED_REAL_QUALITY: Record<string, DiagnosticQuality> = {
  descriptive: 'passed',
  ttest_independent: 'passed',
  ttest_paired: 'passed',
  ttest_one: 'passed',
  anova: 'passed',
  chisquare: 'passed',
  correlation_pearson: 'passed',
  correlation_spearman: 'passed',
  regression: 'passed',
  reliability: 'warning', // NOTE_DROPPED（剔除 1 行）+ 折半信度提示 + 删除题项后 α 上升
  reliability_even6: 'passed', // 仅例行说明（含「…或无法计算」字样，不得误判）
  efa: 'passed', // KMO 0.7544 ≥ 0.7、Bartlett p < .001
  cfa: 'passed', // CFA_NOTE 均为例行说明
  cvi: 'passed', // 阈值 / Pc 公式说明属例行说明
  harman_medium: 'warning', // DQ_WARN（极端值）
  normality: 'passed',
  nonparametric: 'passed',
  frequency: 'passed',
  summary_by: 'passed',
  mediation: 'passed', // 恒等式、Bootstrap、因果假设等属例行说明
  moderation: 'warning', // DQ_WARN（极端值）
  moderated_mediation: 'passed', // 固定设定 / 能力边界声明属例行说明
  path_analysis: 'passed', // 「不提供间接效应 CI」属固定局限声明
  sem: 'warning', // DQ_WARN（极端值）
  hier: 'passed',
  logit_binary: 'passed',
  logit_ordinal: 'passed'
}

describe('诊断质量：真实样例的正常 / 提示判定', () => {
  for (const [sample, expected] of Object.entries(EXPECTED_REAL_QUALITY)) {
    it(`${sample} → ${expected}`, () => {
      const method = NORMAL_METHOD_SAMPLES.find((m) => m.sample === sample)?.method
      expect(method, `样例 ${sample} 必须有方法映射`).toBeTruthy()
      const a = assessSample(method!, sample)
      expect(a.completeness).toBe('complete')
      expect(a.diagnosticQuality).toBe(expected)
      if (expected === 'warning') {
        expect(a.diagnosticFindings.length).toBeGreaterThan(0)
        expect(a.diagnosticNotes.length).toBeGreaterThan(0)
      }
      if (expected === 'passed') {
        expect(a.diagnosticFindings).toEqual([])
        expect(a.diagnosticNotes).toEqual([])
      }
    })
  }

  it('D 级数据质量警告只算 warning，不升级为 failed', () => {
    const a = assessSample('harman', 'harman_medium')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.some((f) => f.severity === 'warning')).toBe(true)
    expect(a.diagnosticFindings.some((f) => f.severity === 'failed')).toBe(false)
  })

  it('去掉 DQ_WARN 后：Harman / 调节 / SEM 仅为例行说明 → passed', () => {
    for (const [method, sample] of [
      ['harman', 'harman_medium'],
      ['moderation', 'moderation'],
      ['sem', 'sem']
    ] as const) {
      const raw = withoutLines(sample, (l) => l.startsWith('DQ_WARN|'))
      const a = assess(method, raw)
      expect(a.completeness, sample).toBe('complete')
      expect(a.diagnosticQuality, sample).toBe('passed')
      expect(a.diagnosticNotes, sample).toEqual([])
    }
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 五、诊断质量：方差齐性 / 残差正态 / EFA 前提
 * ══════════════════════════════════════════════════════════════════ */
describe('t 检验 / ANOVA：方差齐性', () => {
  it('【关键回归】Fligner p = 0.449（未拒绝方差齐性）+ METHOD=Welch → passed', () => {
    // 当前生成器始终以 Welch 为主检验（t.test 默认 var.equal=FALSE），
    // 所以 METHOD=Welch 本身不是 warning 信号；只有 ASSUMPTION 的 p < .05 才提示方差不齐。
    const raw = replaceLines(
      'ttest_independent',
      (l) => l.startsWith('ASSUMPTION|'),
      'ASSUMPTION|Fligner|p = 0.449|0.449'
    )
    const a = assess('ttest_independent', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('passed')
    expect(a.diagnosticFindings).toEqual([])
    expect(a.diagnosticNotes).toEqual([])
  })

  it('Fligner p = 0.045（拒绝方差齐性）→ warning + variance_nonhomogeneous', () => {
    const raw = replaceLines(
      'ttest_independent',
      (l) => l.startsWith('ASSUMPTION|'),
      'ASSUMPTION|Fligner|p = 0.045|0.045'
    )
    const a = assess('ttest_independent', raw)
    expect(a.diagnosticQuality).toBe('warning')
    const f = a.diagnosticFindings.find((x) => x.code === 'variance_nonhomogeneous')
    expect(f).toBeDefined()
    expect(f!.severity).toBe('warning')
    expect(f!.label).toContain('Fligner')
    expect(f!.value).toBe('p = 0.045')
    expect(a.diagnosticNotes).toContain('Fligner 方差齐性检验: p = 0.045')
  })

  it('方差齐性 p 无法计算 → warning（assumption_not_verifiable），不升级 failed', () => {
    const raw = replaceLines(
      'ttest_independent',
      (l) => l.startsWith('ASSUMPTION|'),
      'ASSUMPTION|Fligner|NA|NA'
    )
    const a = assess('ttest_independent', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('assumption_not_verifiable')
    expect(a.diagnosticFindings.some((f) => f.code === 'variance_nonhomogeneous')).toBe(
      false
    )
    expect(a.diagnosticNotes.join('\n')).toContain('无法计算')
  })

  it('t 检验缺关键诊断（ASSUMPTION 行被删）→ complete + warning + 缺失提示', () => {
    const raw = withoutLines('ttest_independent', (l) => l.startsWith('ASSUMPTION|'))
    const a = assess('ttest_independent', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    const missing = a.diagnosticFindings.find((f) => f.code === 'key_diagnostic_missing')
    expect(missing).toBeDefined()
    expect(missing!.role).toBe('ttest_independent.variance')
    expect(missing!.noteKey).toBe(
      'analysis.diagnostic.missing.ttest_independent.variance'
    )
    expect(a.diagnosticNotes).toEqual([
      '缺少关键诊断：方差齐性检验（无法确认方差齐性前提）'
    ])
  })

  it('ANOVA Levene p = 0.123 → passed；改为 p = 0.020 → warning', () => {
    const ok = assessSample('anova', 'anova')
    expect(ok.diagnosticQuality).toBe('passed')
    expect(ok.diagnosticFindings).toEqual([])

    const bad = assess(
      'anova',
      replaceLines(
        'anova',
        (l) => l.startsWith('ASSUMPTION|'),
        'ASSUMPTION|Levene|p = 0.020|0.020'
      )
    )
    expect(bad.completeness).toBe('complete')
    expect(bad.diagnosticQuality).toBe('warning')
    expect(bad.diagnosticFindings.map((f) => f.code)).toContain('variance_nonhomogeneous')
  })

  it('ANOVA 缺关键诊断 → warning（即使其它表齐全）', () => {
    const a = assess(
      'anova',
      withoutLines('anova', (l) => l.startsWith('ASSUMPTION|'))
    )
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.some((f) => f.role === 'anova.variance')).toBe(true)
  })
})

describe('回归：残差正态性', () => {
  it('RESID_NORMAL p = 0.950 → passed', () => {
    const a = assessSample('regression', 'regression')
    expect(a.diagnosticQuality).toBe('passed')
    expect(a.diagnosticFindings).toEqual([])
  })

  it('RESID_NORMAL p = 0.010 → warning + residual_nonnormal', () => {
    const raw = replaceLines(
      'regression',
      (l) => l.startsWith('RESID_NORMAL|'),
      'RESID_NORMAL|p = 0.010|0.010'
    )
    const a = assess('regression', raw)
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('residual_nonnormal')
    expect(a.diagnosticNotes.join('\n')).toContain('残差正态性')
  })

  it('RESID_NORMAL p = NA → warning（assumption_not_verifiable）', () => {
    const raw = replaceLines(
      'regression',
      (l) => l.startsWith('RESID_NORMAL|'),
      'RESID_NORMAL|p = NA|NA'
    )
    const a = assess('regression', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('assumption_not_verifiable')
  })

  it('缺 RESID_NORMAL 诊断 → warning + missing key diagnostic', () => {
    const a = assess(
      'regression',
      withoutLines('regression', (l) => l.startsWith('RESID_NORMAL|'))
    )
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    const f = a.diagnosticFindings.find((x) => x.code === 'key_diagnostic_missing')
    expect(f?.role).toBe('regression.residual_normality')
    expect(a.diagnosticNotes).toContain(
      '缺少关键诊断：残差正态性 (Shapiro-Wilk)（无法确认残差正态性前提）'
    )
  })
})

describe('EFA：KMO / Bartlett 数值规则', () => {
  it('真实样例 KMO = 0.7544、Bartlett p < .001 → passed', () => {
    const a = assessSample('efa', 'efa')
    expect(a.diagnosticQuality).toBe('passed')
    expect(a.diagnosticFindings).toEqual([])
  })

  it('KMO = 0.650（勉强）→ warning（kmo_low）', () => {
    const raw = replaceLines('efa', (l) => l.startsWith('KMO|'), 'KMO|0.6500')
    const a = assess('efa', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('kmo_low')
    expect(a.diagnosticFindings.find((f) => f.code === 'kmo_low')?.severity).toBe(
      'warning'
    )
  })

  it('KMO = 0.500（不适合）→ failed（kmo_low）', () => {
    const raw = replaceLines('efa', (l) => l.startsWith('KMO|'), 'KMO|0.5000')
    const a = assess('efa', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.diagnosticFindings.find((f) => f.code === 'kmo_low')?.severity).toBe(
      'failed'
    )
    expect(a.diagnosticNotes).toContain('KMO 取样适切性: 0.5000')
  })

  it('Bartlett p = 0.320（不显著）→ failed（bartlett_not_significant）', () => {
    const raw = replaceLines(
      'efa',
      (l) => l.startsWith('BARTLETT|'),
      'BARTLETT|12.4000|15|p = 0.320|0.320'
    )
    const a = assess('efa', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(
      a.diagnosticFindings.find((f) => f.code === 'bartlett_not_significant')?.severity
    ).toBe('failed')
  })

  it('KMO = NA → warning（assumption_not_verifiable），不升级 failed', () => {
    const raw = replaceLines('efa', (l) => l.startsWith('KMO|'), 'KMO|NA')
    const a = assess('efa', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('assumption_not_verifiable')
  })

  it('缺 KMO 诊断但 KMO 表仍存在 → complete + warning（missing key diagnostic）', () => {
    const raw = withoutLines('efa', (l) => l.startsWith('KMO|'))
    const a = assess('efa', raw)
    expect(a.completeness).toBe('complete') // KMO 表仍由 Bartlett 行撑起
    expect(a.diagnosticQuality).toBe('warning')
    const f = a.diagnosticFindings.find((x) => x.code === 'key_diagnostic_missing')
    expect(f?.role).toBe('efa.kmo')
    expect(a.diagnosticNotes.join('\n')).toContain('缺少关键诊断：KMO 取样适切性')
  })

  it('缺 Bartlett 诊断 → warning；若 KMO 与 Bartlett 行都删掉则表也缺失 → incomplete', () => {
    const onlyMissingDiag = assess(
      'efa',
      withoutLines('efa', (l) => l.startsWith('BARTLETT|'))
    )
    expect(onlyMissingDiag.completeness).toBe('complete')
    expect(onlyMissingDiag.diagnosticQuality).toBe('warning')
    expect(
      onlyMissingDiag.diagnosticFindings.some((f) => f.role === 'efa.bartlett')
    ).toBe(true)

    const bothGone = assess(
      'efa',
      withoutLines('efa', (l) => l.startsWith('KMO|') || l.startsWith('BARTLETT|'))
    )
    expect(bothGone.completeness).toBe('incomplete')
    expect(bothGone.missingRoles).toEqual(['efa.kmo'])
    expect(bothGone.diagnosticQuality).toBe('warning')
    expect(
      bothGone.diagnosticFindings
        .filter((f) => f.code === 'key_diagnostic_missing')
        .map((f) => f.role)
    ).toEqual(['efa.kmo', 'efa.bartlett'])
  })

  it('kmo_low / bartlett 的英文 label 同样可识别（en-US）', () => {
    const raw = replaceLines('efa', (l) => l.startsWith('KMO|'), 'KMO|0.6500')
    const a = assess('efa', raw, {}, 'en-US')
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.map((f) => f.code)).toContain('kmo_low')
    expect(a.diagnosticNotes.join('\n')).toContain('KMO sampling adequacy')
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 六、诊断质量：warning / failed 文本规则
 * ══════════════════════════════════════════════════════════════════ */
describe('CFA / CVI：parser 映射为 warning 的 NOTE 按内容判定', () => {
  it('CFA 例行说明 → passed；Heywood / 同源提示 → warning；缺关键诊断不适用于 CFA', () => {
    const base = {
      method: 'cfa',
      success: true,
      errors: [],
      warnings: [],
      ...parsedSample('cfa')
    } as StepOutputInput
    expect(evaluateStepOutput(base).diagnosticQuality).toBe('passed')

    const heywood = withDiagnostics(base, [
      note(
        'warning',
        'CFA 提示',
        '检测到 Heywood 案例（误差方差 <= 1e-6 或 |标准化载荷| > 1），解落在边界，载荷与信度指标需谨慎解读'
      )
    ])
    const a = evaluateStepOutput(heywood)
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings[0].code).toBe('diagnostic_warning')

    const positive = withDiagnostics(base, [
      note('warning', 'CFA 提示', '样本量充足（n = 300），未检出 Heywood 案例')
    ])
    expect(evaluateStepOutput(positive).diagnosticQuality).toBe('passed')

    const dfZero = withDiagnostics(base, [
      note(
        'warning',
        'CFA 提示',
        '模型恰好识别（df = 0），CFI/TLI/RMSEA 无判别力，仅 SRMR 可作参考'
      )
    ])
    expect(evaluateStepOutput(dfZero).diagnosticQuality).toBe('warning')
  })

  it('CFA Heywood 英文 label（CFA note）同样按内容判 warning', () => {
    const base = {
      method: 'cfa',
      success: true,
      errors: [],
      warnings: [],
      ...parsedSample('cfa', 'en-US')
    } as StepOutputInput
    const a = evaluateStepOutput(
      withDiagnostics(base, [
        note(
          'warning',
          'CFA note',
          '检测到 Heywood 案例（误差方差 <= 1e-6 或 |标准化载荷| > 1），解落在边界，载荷与信度指标需谨慎解读'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
  })

  it('CVI 例行阈值 / Pc 说明 → passed；专家数偏少 → warning', () => {
    const base = {
      method: 'cvi',
      success: true,
      errors: [],
      warnings: [],
      ...parsedSample('cvi')
    } as StepOutputInput
    expect(evaluateStepOutput(base).diagnosticQuality).toBe('passed')

    const lowExperts = withDiagnostics(base, [
      note(
        'warning',
        'CVI 提示',
        '专家数偏少（5 位），I-CVI 阈值取 1.00，结论稳定性有限，建议扩充专家组'
      )
    ])
    const a = evaluateStepOutput(lowExperts)
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.some((f) => f.code === 'diagnostic_warning')).toBe(true)

    const restricted = evaluateStepOutput(
      withDiagnostics(base, [
        note(
          'warning',
          'CVI 提示',
          '全部评分均 >= 3（评分范围受限，无 1-2 分的分歧），请复核是否真实反映专家意见'
        )
      ])
    )
    expect(restricted.diagnosticQuality).toBe('warning')
  })
})

describe('SEM：NOTE 中的真实问题升级', () => {
  const base = (): StepOutputInput =>
    makeStep('sem', {
      ...parsedSample('sem'),
      // 去掉真实样例里的 DQ_WARN，让测试只受新增 SEM_NOTE 影响
      diagnostics: parsedSample('sem').diagnostics.filter(
        (d) => !d.label.includes('数据质量')
      )
    })

  const cases: ReadonlyArray<{
    name: string
    value: string
    expected: DiagnosticQuality
    code?: string
  }> = [
    {
      name: '多起点不一致（警告 + 不一致）→ warning',
      value:
        '警告：3 个收敛起点给出不一致的解（F_ML 从 0.0100 到 0.0200，绝对极差 0.0100，超过容差 1e-6），已取 F 最小者；多解风险下请复核模型设定',
      expected: 'warning'
    },
    {
      name: 'Heywood → warning',
      value:
        '检测到 Heywood 案例（误差方差 <= 1e-6 或 |标准化载荷| > 1），解落在边界，载荷与 R2 需谨慎解读',
      expected: 'warning'
    },
    {
      name: '恰好识别 df = 0 → warning',
      value: '模型恰好识别（df = 0），CFI/TLI/RMSEA 无判别力，仅 SRMR 可作参考',
      expected: 'warning'
    },
    {
      name: 'Hessian 非正定 / 标准误不可用 → failed',
      value: '数值 Hessian 非正定，标准误不可用（输出 NA）；模型可能过度参数化或样本不足',
      expected: 'failed'
    },
    {
      name: '仅 2 个指标 → warning',
      value:
        '以下潜变量只有 2 个指标（F1），对应模型是恰好识别或弱识别，估计稳定性低于 3 指标以上的潜变量',
      expected: 'warning'
    },
    {
      name: '每个参数 5.0 个样本（< 10）→ warning',
      value:
        '样本量与参数量之比：n = 100，自由参数 20 个，每个参数约 5.0 个样本（建议 >= 10）',
      expected: 'warning',
      code: 'sem_small_sample_ratio'
    },
    {
      name: '每个参数 46.2 个样本（≥ 10）→ passed',
      value:
        '样本量与参数量之比：n = 600，自由参数 13 个，每个参数约 46.2 个样本（建议 >= 10）',
      expected: 'passed'
    },
    {
      name: '4/5 个起点收敛 → warning',
      value:
        '多起点一致性：4/5 个起点收敛，F_ML 绝对极差 0.0000e+00（容差 1.0e-06，一致）；全部取 F 最小者，固定种子可复现',
      expected: 'warning',
      code: 'sem_partial_convergence'
    },
    {
      name: '5/5 个起点收敛且一致 → passed',
      value:
        '多起点一致性：5/5 个起点收敛，F_ML 绝对极差 1.04805e-13（容差 1.0e-06，一致）；全部取 F 最小者，固定种子可复现',
      expected: 'passed'
    },
    {
      name: '嵌套 LR 检验不可用（辅助检验失败）→ warning 而非 failed',
      value: '嵌套模型 LR 检验不可用（约束模型未收敛），无法判断结构路径的联合判别力',
      expected: 'warning'
    },
    {
      name: '结构路径联合作用不显著（结果性 NOTE）→ passed',
      value:
        '结构路径联合检验：强制全部结构路径为 0 时 chisq = 12.0（df = 8），delta chisq = 3.0（df = 1，p = 0.083），未发现结构路径的联合作用，请核实潜变量之间的关系是否真实存在',
      expected: 'passed'
    }
  ]

  for (const c of cases) {
    it(c.name, () => {
      const a = evaluateStepOutput(
        withDiagnostics(base(), [note('note', 'SEM_NOTE', c.value)])
      )
      expect(a.completeness).toBe('complete')
      expect(a.diagnosticQuality).toBe(c.expected)
      if (c.code) expect(a.diagnosticFindings.map((f) => f.code)).toContain(c.code)
    })
  }

  it('「未检出 Heywood 案例」不得触发 Heywood 警告', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base(), [
        note('note', 'SEM_NOTE', '未检出 Heywood 案例，模型收敛正常')
      ])
    )
    expect(a.diagnosticQuality).toBe('passed')
  })
})

describe('Logistic 回归：WARN 文本分级', () => {
  const base = (sample: string): StepOutputInput =>
    makeStep('logistic_regression', parsedSample(sample))

  it('最小类别过少 → warning（不升级 failed）', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base('logit_binary'), [
        note(
          'warning',
          'LOGIT_WARN',
          '最小类别「1」只有 3 个观测。Logistic 回归在这种情况下估计极不稳定（标准误会很大），结果不宜作为结论依据'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings[0].code).toBe('diagnostic_warning')
  })

  it('模型未收敛 / 完全分离 → failed', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base('logit_binary'), [
        note(
          'warning',
          'LOGIT_WARN',
          '模型未收敛或存在完全/准分离：系数或标准误异常大（最大 |b| = 25.0，最大 SE = 100.0，converged = FALSE）。此时系数与 p 值不可解释，OR 也不可信。'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.diagnosticFindings.some((f) => f.severity === 'failed')).toBe(true)
  })

  it('比例优势假设不成立 → failed（有序）', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base('logit_ordinal'), [
        note(
          'warning',
          'LOGIT_WARN',
          '比例优势假设可能不成立：变量 x1 在不同阈值下的斜率差异较大（见 LOGIT_PO_CHECK）。该假设是有序 Logistic 的前提，若明显不成立，结论不可靠；建议改用多项 Logistic 或把因变量合并为二分类'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('failed')
  })

  it('分类准确率未超过基线 → warning（不升级 failed）', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base('logit_binary'), [
        note(
          'warning',
          'LOGIT_WARN',
          '模型分类准确率（0.6200）没有超过「全部预测为多数类」的基线（0.7000）。这说明模型在当前样本上没有体现出预测价值，请勿据准确率宣称模型有效'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
  })

  it('缺失值 listwise 删除（LOGIT_NOTE）→ warning', () => {
    const a = evaluateStepOutput(
      withDiagnostics(base('logit_binary'), [
        note(
          'note',
          'LOGIT_NOTE',
          '因缺失值采用逐行删除（listwise / 个案剔除），剔除 5 行，有效样本 595'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
  })
})

describe('中介 / 调节 / 有调节的中介 / 路径 / 层次：NOTE 升级边界', () => {
  it('中介：例行说明 → passed；a 路径偏低 / listwise / 无定义 / 遮蔽效应 → warning', () => {
    const base = (): StepOutputInput => makeStep('mediation', parsedSample('mediation'))
    expect(evaluateStepOutput(base()).diagnosticQuality).toBe('passed')

    const warningNotes = [
      '自变量与中介变量相关偏低（r = 0.0800），a 路径估计不稳定，Bootstrap CI 会明显偏宽',
      '因缺失值采用逐行删除（listwise / 个案剔除），剔除 5 行，三次回归使用同一批 295 个有效样本',
      '总效应接近 0（绝对值不超过 1e-8），比例中介 prop_mediated 无定义，已输出 NA 而非 Inf',
      '间接效应与总效应符号相反（indirect = -0.1000，total = 0.0500），比例中介为负值，说明存在遮蔽效应，不应按比例解读'
    ]
    for (const value of warningNotes) {
      const a = evaluateStepOutput(
        withDiagnostics(base(), [note('note', 'MED_NOTE', value)])
      )
      expect(a.diagnosticQuality, value).toBe('warning')
    }
  })

  it('中介：CI 包含 0 属结果性 NOTE，不改变诊断质量（仍 passed）', () => {
    const a = evaluateStepOutput(
      withDiagnostics(makeStep('mediation', parsedSample('mediation')), [
        note(
          'note',
          'MED_NOTE',
          '间接效应的百分位 CI [-0.0200, 0.0500] 包含 0，按 CI 判定间接效应不显著；此时不宜继续解读直接效应是否为完全中介'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('passed')
  })

  it('调节：JN 求解失败不影响主分析 → warning（不升级 failed）', () => {
    const a = evaluateStepOutput(
      withDiagnostics(makeStep('moderation', parsedSample('moderation')), [
        note(
          'note',
          'MOD_NOTE',
          'Johnson-Neyman 区间求解失败或无显著区间，已如实标注，不影响主分析结论'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.some((f) => f.severity === 'failed')).toBe(false)
  })

  it('调节：有效样本偏少 → warning', () => {
    const a = evaluateStepOutput(
      withDiagnostics(makeStep('moderation', parsedSample('moderation')), [
        note(
          'note',
          'MOD_NOTE',
          '有效样本偏少（60 行），交互项检验的检验力较低，不显著时不要过早下无调节的结论'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
  })

  it('有调节的中介：Bootstrap 非有限值 → failed；指数 CI 含 0 但部分水平显著（不一致）→ warning', () => {
    const base = (): StepOutputInput =>
      makeStep('moderated_mediation', parsedSample('moderated_mediation'))
    expect(evaluateStepOutput(base()).diagnosticQuality).toBe('passed')

    const nonFinite = evaluateStepOutput(
      withDiagnostics(base(), [
        note('note', 'MM_NOTE', 'index 的 Bootstrap CI 含非有限值，结果不可靠')
      ])
    )
    expect(nonFinite.diagnosticQuality).toBe('failed')

    const inconsistent = evaluateStepOutput(
      withDiagnostics(base(), [
        note(
          'note',
          'MM_NOTE',
          '注意：index 的 CI 包含 0，但有 2/3 个水平上的条件间接效应 CI 不含 0；这种不一致通常说明样本量不足或效应较弱，不宜据此宣称有调节的中介'
        )
      ])
    )
    expect(inconsistent.diagnosticQuality).toBe('warning')
  })

  it('路径分析：未入模型变量 → warning；「不提供间接效应 CI」固定局限 → passed', () => {
    const base = makeStep('path_analysis', parsedSample('path_analysis'))
    expect(evaluateStepOutput(base).diagnosticQuality).toBe('passed')

    const unused = evaluateStepOutput(
      withDiagnostics(base, [
        note('note', 'PATH_NOTE', '以下变量未出现在任何路径中，对模型无贡献: z')
      ])
    )
    expect(unused.diagnosticQuality).toBe('warning')

    const limitation = evaluateStepOutput(
      withDiagnostics(base, [
        note(
          'note',
          'PATH_NOTE',
          '本版不提供间接效应的标准误与置信区间（未做 Bootstrap / delta 法），请勿据此宣称中介效应显著'
        )
      ])
    )
    expect(limitation.diagnosticQuality).toBe('passed')
  })

  it('层次回归：ΣΔR² 与最终 R² 不一致 → warning', () => {
    const a = evaluateStepOutput(
      withDiagnostics(makeStep('hierarchical_regression', parsedSample('hier')), [
        note('note', 'HIER_NOTE', 'ΣΔR² = 0.4000 与最终 R² = 0.4563 不一致（差 0.0563）')
      ])
    )
    expect(a.diagnosticQuality).toBe('warning')
  })
})

describe('卡方 / 信度 / R warnings', () => {
  it('卡方期望频数 < 5（WARN_EXPECTED）→ warning', () => {
    const raw = REAL_SAMPLES.chisquare.replace(
      'CONCL|',
      'WARN_EXPECTED|存在期望频数小于 5 的单元格（2 个，最小 3.20），卡方近似可能不可靠\nCONCL|'
    )
    const a = assess('chisquare', raw)
    expect(a.completeness).toBe('complete')
    expect(a.diagnosticQuality).toBe('warning')
    expect(a.diagnosticFindings.some((f) => f.label === '卡方适用性')).toBe(true)
  })

  it('信度：删除题项后 α 上升 / 负相关项 → warning；偶数量表例行说明 → passed', () => {
    expect(assessSample('reliability', 'reliability_even6').diagnosticQuality).toBe(
      'passed'
    )
    const w = assessSample('reliability', 'reliability')
    expect(w.diagnosticQuality).toBe('warning')
    expect(w.diagnosticFindings.some((f) => f.severity === 'warning')).toBe(true)

    const negativeItem = assess(
      'reliability',
      REAL_SAMPLES.reliability_even6.replace(
        'CONCL|',
        'RELIABILITY_WARN|以下题项与量表其余题项呈负相关：q3。这极可能是未重编码的反向计分题（也有可能是与量表异质的题）。请先核对原始问卷的计分方向再报告 alpha\nCONCL|'
      )
    )
    expect(negativeItem.diagnosticQuality).toBe('warning')
  })

  it('「未检出需要自动反向计分的题项（…或无法计算）」不得被「无法计算」误判为 failed', () => {
    const a = evaluateStepOutput(
      withDiagnostics(makeStep('reliability', parsedSample('reliability_even6')), [
        note(
          'note',
          'RELIABILITY_NOTE',
          '未检出需要自动反向计分的题项（所有题项与总分相关均为正或无法计算）'
        )
      ])
    )
    expect(a.diagnosticQuality).toBe('passed')
  })

  it('R warnings：普通 warning → warning；含 failed to converge → failed', () => {
    const base = (): StepOutputInput =>
      makeStep('ttest_independent', parsedSample('ttest_independent'))
    const w = evaluateStepOutput({ ...base(), warnings: ['NaNs produced'] })
    expect(w.completeness).toBe('complete')
    expect(w.diagnosticQuality).toBe('warning')
    expect(w.diagnosticFindings.find((f) => f.code === 'r_warning')?.warning).toBe(
      'NaNs produced'
    )
    expect(w.diagnosticNotes).toContain('NaNs produced')

    const f = evaluateStepOutput({
      ...base(),
      warnings: ['model failed to converge: singular fit']
    })
    expect(f.diagnosticQuality).toBe('failed')
    expect(f.diagnosticFindings.map((x) => x.code)).toContain('r_warning_failed')
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 七、失败 / 未知方法 / 状态映射
 * ══════════════════════════════════════════════════════════════════ */
describe('执行失败 / 未知方法', () => {
  it('未知方法：无论成功失败都 not_assessed，missing 与 notes 为空', () => {
    const ok = evaluateStepOutput(makeStep('unknown'))
    expect(ok).toEqual({
      completeness: 'not_assessed',
      diagnosticQuality: 'not_assessed',
      missingOutputs: [],
      missingRoles: [],
      missingKeys: [],
      contractKnown: false,
      diagnosticNotes: [],
      diagnosticFindings: []
    })

    const failed = evaluateStepOutput(
      makeStep('some_future_method', {
        success: false,
        errors: ['boom'],
        warnings: ['warning'],
        ...parsedSample('ttest_independent')
      })
    )
    expect(failed.contractKnown).toBe(false)
    expect(failed.completeness).toBe('not_assessed')
    expect(failed.diagnosticQuality).toBe('not_assessed')
    expect(failed.missingOutputs).toEqual([])
    expect(failed.missingRoles).toEqual([])
    expect(failed.missingKeys).toEqual([])
    expect(failed.diagnosticNotes).toEqual([])
    expect(failed.diagnosticFindings).toEqual([])
  })

  it('已知方法 success=false → incomplete + failed，缺失标记为「执行失败（无结果）」', () => {
    const a = evaluateStepOutput(
      makeStep('ttest_independent', {
        success: false,
        errors: ['Error: object "score" not found']
      })
    )
    expect(a.contractKnown).toBe(true)
    expect(a.completeness).toBe('incomplete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.missingOutputs).toEqual(['执行失败（无结果）'])
    expect(a.missingRoles).toEqual(['execution_failed'])
    expect(a.missingKeys).toEqual(['analysis.output.executionFailed'])
    expect(a.diagnosticFindings).toEqual([{ severity: 'failed', code: 'run_failed' }])
  })

  it('success=false 但 R 已打印全部表 → 仍 incomplete + failed（不因表齐而判完成）', () => {
    const parsed = parsedSample('ttest_independent')
    const a = evaluateStepOutput(
      makeStep('ttest_independent', {
        success: false,
        errors: ['Error: model failed after printing'],
        ...parsed
      })
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.missingOutputs).toEqual(['执行失败（无结果）'])
    expect(a.missingRoles).toEqual(['execution_failed'])
    // 失败时不再叠加「缺关键诊断」告警
    expect(a.diagnosticFindings.some((f) => f.code === 'key_diagnostic_missing')).toBe(
      false
    )
  })

  it('success=true 但 errors 非空 → 视为执行失败（保守）', () => {
    const a = evaluateStepOutput(
      makeStep('descriptive', {
        success: true,
        errors: ['unexpected stderr failure'],
        ...parsedSample('descriptive')
      })
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.missingRoles).toEqual(['execution_failed'])
  })

  it('失败步骤保留已解析的诊断 / R warnings 摘要（不重复合成缺失诊断）', () => {
    const a = evaluateStepOutput(
      makeStep('efa', {
        success: false,
        errors: ['boom'],
        warnings: ['NaNs produced'],
        ...parsedSample('efa')
      })
    )
    expect(a.completeness).toBe('incomplete')
    expect(a.diagnosticQuality).toBe('failed')
    expect(a.diagnosticFindings.some((f) => f.code === 'run_failed')).toBe(true)
    expect(a.diagnosticFindings.some((f) => f.code === 'r_warning')).toBe(true)
    expect(a.diagnosticNotes).toContain('NaNs produced')
    expect(a.diagnosticFindings.some((f) => f.code === 'key_diagnostic_missing')).toBe(
      false
    )
  })

  it('失败步骤的缺失项不逐张列出必需表（由执行失败标记统一表达）', () => {
    const a = evaluateStepOutput(makeStep('cfa', { success: false, errors: ['boom'] }))
    expect(a.missingRoles).toEqual(['execution_failed'])
    expect(a.missingOutputs).toEqual(['执行失败（无结果）'])
  })
})

describe('getStepStatusKey：四种状态 + 诊断失败档', () => {
  it('complete + passed → 完成', () => {
    expect(
      getStepStatusKey({ completeness: 'complete', diagnosticQuality: 'passed' })
    ).toBe('analysis.status.complete')
  })
  it('complete + warning → 完成（有诊断提示）', () => {
    expect(
      getStepStatusKey({ completeness: 'complete', diagnosticQuality: 'warning' })
    ).toBe('analysis.status.completeWithDiagnosticHints')
  })
  it('complete + failed → 完成（诊断未通过）', () => {
    expect(
      getStepStatusKey({ completeness: 'complete', diagnosticQuality: 'failed' })
    ).toBe('analysis.status.completeWithDiagnosticFailure')
  })
  it('incomplete 优先于诊断状态 → 结果不完整', () => {
    expect(
      getStepStatusKey({ completeness: 'incomplete', diagnosticQuality: 'passed' })
    ).toBe('analysis.status.incomplete')
    expect(
      getStepStatusKey({ completeness: 'incomplete', diagnosticQuality: 'warning' })
    ).toBe('analysis.status.incomplete')
    expect(
      getStepStatusKey({ completeness: 'incomplete', diagnosticQuality: 'failed' })
    ).toBe('analysis.status.incomplete')
  })
  it('unknown → 未评估', () => {
    expect(
      getStepStatusKey({
        completeness: 'not_assessed',
        diagnosticQuality: 'not_assessed'
      })
    ).toBe('analysis.status.notAssessed')
  })
})

describe('describeMissingOutputs：不依赖 i18n 的中英文缺失项标签', () => {
  it('缺表：英文标签按契约 labelEn 输出', () => {
    const a = assess(
      'ttest_independent',
      withoutLines('ttest_independent', (l) => l.startsWith('GRP|'))
    )
    expect(describeMissingOutputs(a, 'zh-CN')).toEqual(['各组描述统计表'])
    expect(describeMissingOutputs(a, 'en-US')).toEqual([
      'Group descriptive statistics table'
    ])
    // 默认中文
    expect(describeMissingOutputs(a)).toEqual(['各组描述统计表'])
  })

  it('执行失败：中英文固定标记', () => {
    const a = evaluateStepOutput(makeStep('cfa', { success: false, errors: ['boom'] }))
    expect(describeMissingOutputs(a, 'zh-CN')).toEqual(['执行失败（无结果）'])
    expect(describeMissingOutputs(a, 'en-US')).toEqual(['Execution failed (no results)'])
  })

  it('未知方法：空数组', () => {
    const a = evaluateStepOutput(makeStep('unknown'))
    expect(describeMissingOutputs(a, 'en-US')).toEqual([])
  })
})

/* ══════════════════════════════════════════════════════════════════
 * 八、纯函数 / 幂等 / 不修改入参
 * ══════════════════════════════════════════════════════════════════ */
describe('纯函数保证', () => {
  it('不修改入参，重复评估结果一致', () => {
    const step = makeStep('mediation', {
      ...parsedSample('mediation'),
      warnings: ['NaNs produced']
    })
    const snapshot = JSON.parse(JSON.stringify(step)) as StepOutputInput
    const a = evaluateStepOutput(step)
    const b = evaluateStepOutput(step)
    expect(a).toEqual(b)
    expect(JSON.parse(JSON.stringify(step))).toEqual(snapshot)
  })

  it('missingOutputs / missingRoles / missingKeys / diagnosticFindings 始终与结果字段一致', () => {
    const a = assessSample('ttest_independent', 'ttest_independent')
    expect(a.missingOutputs.length).toBe(a.missingRoles.length)
    expect(a.missingKeys.length).toBe(a.missingRoles.length)
    expect(Array.isArray(a.diagnosticFindings)).toBe(true)
    for (const f of a.diagnosticFindings) {
      expect(['failed', 'warning']).toContain(f.severity)
      expect(typeof f.code).toBe('string')
    }
  })

  it('成功且表齐、诊断正常时 findings/notes 均为空（passed 的明确契约）', () => {
    const a = assessSample('descriptive', 'descriptive')
    expect(a).toEqual({
      completeness: 'complete',
      diagnosticQuality: 'passed',
      missingOutputs: [],
      missingRoles: [],
      missingKeys: [],
      contractKnown: true,
      diagnosticNotes: [],
      diagnosticFindings: []
    })
  })
})
