/**
 * v0.3.8 / T113：主流程 + T111 软阻断 UI 走查（真实 Electron + CDP，无 AI）。
 *
 * 覆盖：
 *   A. 主流程（T102 / T101 状态徽标）：
 *      加载考试成绩示例数据 → 向导「描述性统计」（数学成绩、英语成绩）
 *      → 结果步骤卡片：「执行成功」「完成」「前提校验已通过」+ 三线表 + R 代码
 *      → 生成直方图（figure img）→ 报告对话框（列出步骤、默认勾选）
 *      → 再跑「相关分析」→ 报告对话框列出 2 个步骤且默认全选。
 *   B. T111 软阻断（问卷示例数据 性别×学历 卡方；2×3 低期望频数）：
 *      点「开始分析」→ 面板出现「执行前检查：以下提示可在确认风险后继续」+ 风险说明
 *      +「了解风险，仍要运行」；默认不执行、不生成 step；
 *      「返回修改」可收起；再次开始并点「了解风险，仍要运行」→
 *      结果页卡片含卡方表 +「已忽略 1 条前提提示（用户确认）」+「前提校验未通过（已确认风险并继续）」
 *      → 会话文件 step 记录 preconditionOverrides / precheck.passed=false（不伪装成通过）
 *      → 报告对话框保留覆盖提示、旧数据步骤默认排除。
 *   C. T111 2×2 低期望频数（手动 CSV）→ 确认后原始输出含 FISHER 行。
 *   D. T111 硬阻断：3 组独立样本 t 检验（教学方法 3 组）→「执行前检查未通过」+
 *      「只能比较 2 个组」+ ANOVA 建议；**没有**「了解风险，仍要运行」；不执行、不新增 step。
 *
 * 用法：node scripts/shots/verify-workbench.mjs [--out dir] [--keep-user-data]
 * 失败能力自检（T113 验收）：RWB_SABOTAGE=step-card|status-badge|report-button node scripts/shots/verify-workbench.mjs
 *   → 故意在运行时破坏 DOM，脚本必须以非 0 退出（见 scripts/shots/README.md）。
 */
import {
  Runner,
  clipText,
  ensureWizardSelect,
  expandWizardRCode,
  expandWizardRawOutput,
  gotoPage,
  loadManualCsv,
  loadSample,
  sleep,
  waitRDetected,
  waitWizardPreconditionAlert,
  waitWizardResult,
  wizardSelectMethod,
  wizardSelectVars,
  wizardStart
} from './lib/harness.mjs'

const SABOTAGE = process.env.RWB_SABOTAGE || ''
const runner = new Runner('verify-workbench', process.argv.slice(2))
let page = null

const dialogInfo = (p) =>
  p.ev(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)
    if (!dlg) return null
    return {
      text: dlg.innerText || '',
      title: [...dlg.querySelectorAll('input[type=text]')].map((i) => i.value),
      checkboxes: [...dlg.querySelectorAll('input[type=checkbox]')].map((c) => ({
        checked: c.checked,
        disabled: c.disabled,
        label: (c.closest('label')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      }))
    }
  })

async function openReportDialog(p) {
  if (SABOTAGE === 'report-button') {
    // T113 失败能力自检：隐藏「导出 Word 报告」按钮（模拟报告按钮消失），脚本必须失败
    await p.ev(() => {
      for (const btn of document.querySelectorAll('.wizard-page button')) {
        if ((btn.innerText || '').includes('导出 Word 报告')) btn.style.display = 'none'
      }
    })
  }
  const clicked = await p.clickByText('.wizard-page', '导出 Word 报告', { exact: false })
  if (!clicked) throw new Error('向导结果页未找到「导出 Word 报告」按钮（或按钮被隐藏）')
  await p.waitFor(
    () => Boolean([...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)),
    { label: '报告对话框出现' }
  )
  await sleep(250)
  return dialogInfo(p)
}

async function closeReportDialog(p) {
  const clicked = await p.clickByText('[role=dialog]', '取消', { exact: true })
  if (!clicked) throw new Error('报告对话框未找到「取消」按钮')
  await p.waitForAbsent(() => Boolean([...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)), {
    label: '报告对话框关闭'
  })
  await sleep(200)
}

async function main() {
  runner.header([
    '覆盖：主流程（示例数据→向导→步骤卡片/三线表/R 代码→直方图→报告对话框）；',
    '      T111 软阻断（问卷 性别×学历 卡方 → 仍要运行 → 覆盖记录）；2×2 FISHER；3 组 t 硬阻断。',
    `故意破坏自检：${SABOTAGE || '（未启用；RWB_SABOTAGE=step-card|status-badge|report-button 可验证脚本会失败）'}`
  ])

  page = await runner.launch({ label: 'main' })
  await runner.prepare(page, { lang: 'zh-CN' })
  await waitRDetected(page)
  const rStatus = await page.ev(() => document.querySelector('.chat-page')?.textContent || '')
  runner.check('应用自动检测到 R（状态栏显示 ✅ R 4.x）', /✅ R\s+4\./.test(rStatus), clipText(rStatus, 300))

  /* ══════════════════════════════════════════════════════════════════
   * A. 主流程：示例数据 → 描述性统计 → 状态徽标 / 表 / R 代码 → 图 → 报告
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('A1. 加载考试成绩示例数据 → 向导描述性统计')
  await loadSample(page, '考试成绩数据')
  await ensureWizardSelect(page)
  const methodCount = await page.count('.wizard-page .wizard-card')
  runner.check('向导方法卡片已渲染（24 个方法）', methodCount === 24, `实际 ${methodCount}`)
  const wizardSelectText = await page.text('.wizard-page')
  runner.checkIncludes('向导页处于「选择方法」步骤', wizardSelectText, '选择适合你研究问题的统计分析方法')

  await wizardSelectMethod(page, '描述性统计')
  await wizardSelectVars(page, { vars: ['数学成绩', '英语成绩'] })
  await page.screenshot('01-wizard-descriptive-config')
  const selectedConfig = await page.text('.wizard-page .var-section')
  runner.checkIncludes('已选中「数学成绩」', selectedConfig, '数学成绩')
  runner.checkIncludes('已选中「英语成绩」', selectedConfig, '英语成绩')
  await wizardStart(page)
  await page.screenshot('02-wizard-executing')
  const descCard = await waitWizardResult(page)
  await page.screenshot('03-wizard-descriptive-result')
  if (SABOTAGE === 'step-card') {
    // T113 失败能力自检：删除结果卡片后再执行断言，脚本必须失败
    await page.ev(() => document.querySelectorAll('.wizard-page .step-card').forEach((e) => e.remove()))
  }
  if (SABOTAGE === 'status-badge') {
    await page.ev(() => {
      for (const span of document.querySelectorAll('.wizard-page .step-card summary span')) {
        if ((span.textContent || '').includes('前提校验已通过')) span.textContent = '前提校验未知'
      }
    })
  }
  const descSummary = await page.text('.wizard-page .step-card summary')
  const descTable = await page.text('.wizard-page .step-card table.three-line-table')
  const descCardNow = await page.text('.wizard-page .step-card')

  runner.checkIncludes('卡片标题为「描述性统计」', descSummary, '描述性统计')
  runner.checkIncludes('卡片来源标注「向导式分析」', descSummary, '向导式分析')
  runner.checkIncludes('执行结果徽标「执行成功」', descSummary, '执行成功')
  runner.checkIncludes('T102 新状态徽标「完成」', descSummary, '完成')
  runner.check('T102 状态徽标不是诊断告警态（无「完成（有诊断提示）」「完成（诊断未通过）」）', !/完成（/.test(descSummary), clipText(descSummary, 300))
  runner.checkIncludes('T101 前提徽标「前提校验已通过」', descSummary, '前提校验已通过')
  runner.checkIncludes('卡片统计「表 1」', descSummary, '表 1')
  runner.checkIncludes('卡片统计「图 0」', descSummary, '图 0')

  runner.check('三线表已渲染（table.three-line-table）', descTable.length > 0, clipText(descCardNow, 300))
  runner.checkIncludes('三线表标题「描述性统计结果」已渲染（位于表格上方）', descCardNow, '描述性统计结果')
  for (const needle of [
    '变量',
    'N',
    'M',
    'SD',
    'Min',
    'Max',
    'Median',
    '缺失',
    '数学成绩',
    '84.6',
    '7.6366',
    '英语成绩',
    '83.5667',
    '6.0554'
  ]) {
    runner.checkIncludes(`三线表含「${needle}」`, descTable, needle)
  }
  // Lead 在 T113 走查中修复的既有缺陷回归：__INFO__ 行的「缺失」列必须显示真实数值（exam 示例为 0）
  runner.check(
    '三线表「缺失」列显示 R 输出的真实数值（数学成绩 0、英语成绩 0，不再是 —）',
    /数学成绩\t30\t84\.6\t7\.6366\t65\t96\t86\t0\b/.test(descTable) && /英语成绩\t30\t83\.5667\t6\.0554\t68\t93\t84\.5\t0\b/.test(descTable),
    clipText(descTable, 400)
  )

  const rCodeSummary = await page.ev(() => {
    const card = document.querySelector('.wizard-page .step-card')
    return [...(card?.querySelectorAll('details > summary') || [])].map((s) => s.innerText || '').join(' | ')
  })
  runner.check('R 代码默认折叠（卡片有「R 代码（N 行）」折叠项）', /R 代码（\d+ 行）/.test(rCodeSummary), clipText(rCodeSummary, 300))
  const rCodeText = await expandWizardRCode(page)
  runner.checkIncludes('展开后 R 代码含描述性统计横幅', rCodeText, '=== 描述性统计 ===')
  runner.checkIncludes('展开后 R 代码含所选变量「数学成绩」', rCodeText, '数学成绩')
  await page.screenshot('04-wizard-descriptive-rcode-expanded')

  runner.section('A2. 生成直方图 → 步骤卡片内 figure img')
  const plotClicked = await page.clickByText('.wizard-page .step-card', '直方图', { exact: false })
  runner.check('找到「直方图」图表按钮', plotClicked)
  let figureShown = false
  try {
    await page.waitFor(
      () => {
        const img = document.querySelector('.wizard-page .step-card figure img')
        return Boolean(img && img.getClientRects().length > 0 && img.complete && img.naturalWidth > 0)
      },
      { label: '直方图 figure img 渲染', timeout: 30000 }
    )
    figureShown = true
  } catch (error) {
    runner.check('直方图 figure img 渲染', false, error.message)
  }
  runner.check('直方图已在步骤卡片内渲染（figure img 有像素）', figureShown)
  if (figureShown) {
    const fig = await page.ev(() => {
      const img = document.querySelector('.wizard-page .step-card figure img')
      const cap = document.querySelector('.wizard-page .step-card figure figcaption')
      return {
        srcPrefix: (img?.getAttribute('src') || '').slice(0, 30),
        naturalWidth: img?.naturalWidth || 0,
        caption: (cap?.innerText || '').replace(/\s+/g, ' ').trim(),
        summary: document.querySelector('.wizard-page .step-card summary')?.innerText || ''
      }
    })
    runner.check('图片为 PNG data URL 且成功解码', fig.srcPrefix.startsWith('data:image/png;base64,') && fig.naturalWidth > 0, JSON.stringify(fig))
    runner.checkIncludes('图注含「直方图」', fig.caption, '直方图')
    runner.checkIncludes('卡片统计更新为「图 1」', fig.summary, '图 1')
  }
  await page.screenshot('05-wizard-histogram')

  runner.section('A3. 报告对话框（列出步骤、默认勾选）')
  const dialog1 = await openReportDialog(page)
  runner.check('报告对话框出现', Boolean(dialog1))
  if (dialog1) {
    runner.checkIncludes('对话框标题「导出 Word 报告」', dialog1.text, '导出 Word 报告')
    runner.checkIncludes('对话框说明列出每节内容', dialog1.text, '勾选要纳入报告的分析步骤')
    runner.checkIncludes('步骤数「分析步骤（1）」', dialog1.text, '分析步骤（1）')
    runner.checkIncludes('列出步骤「描述性统计」', dialog1.text, '描述性统计')
    runner.checkIncludes('步骤行显示「表 1」「图 1」', dialog1.text, '表 1')
    runner.checkIncludes('报告标题输入框默认「分析报告」', dialog1.title, '分析报告')
    runner.check('默认勾选唯一步骤', dialog1.checkboxes.length === 1 && dialog1.checkboxes.every((c) => c.checked && !c.disabled), JSON.stringify(dialog1.checkboxes))
    await page.screenshot('06-report-dialog')
    await closeReportDialog(page)
    runner.check('报告对话框可取消关闭', !(await page.ev(() => Boolean([...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)))))
  }

  /* ══════════════════════════════════════════════════════════════════
   * A4. 相关分析（第二个步骤）→ 报告对话框默认勾选两步
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('A4. 再跑相关分析（第二步）→ 报告对话框列出两步且默认全选')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, '相关分析')
  await wizardSelectVars(page, { vars: ['数学成绩', '英语成绩'] })
  await wizardStart(page)
  const corrCard = await waitWizardResult(page)
  await page.screenshot('07-wizard-correlation-result')
  const corrSummary = await page.text('.wizard-page .step-card summary')
  const corrTable = await page.text('.wizard-page .step-card table.three-line-table')
  runner.checkIncludes('相关分析卡片标题', corrSummary, '相关分析')
  runner.checkIncludes('相关分析执行成功', corrSummary, '执行成功')
  runner.checkIncludes('相关分析状态徽标「完成」', corrSummary, '完成')
  runner.checkIncludes('相关分析前提校验已通过', corrSummary, '前提校验已通过')
  runner.checkIncludes('相关分析三线表标题「相关分析结果」已渲染', corrCard, '相关分析结果')
  runner.checkIncludes('相关分析三线表含「Pearson」', corrCard, 'Pearson')

  const dialog2 = await openReportDialog(page)
  runner.check('报告对话框出现（2 步）', Boolean(dialog2))
  if (dialog2) {
    runner.checkIncludes('步骤数「分析步骤（2）」', dialog2.text, '分析步骤（2）')
    runner.checkIncludes('列出「描述性统计」', dialog2.text, '描述性统计')
    runner.checkIncludes('列出「相关分析」', dialog2.text, '相关分析')
    runner.check(
      '两步默认全部勾选且可勾选',
      dialog2.checkboxes.length === 2 && dialog2.checkboxes.every((c) => c.checked && !c.disabled),
      JSON.stringify(dialog2.checkboxes)
    )
    await page.screenshot('08-report-dialog-two-steps')
    await closeReportDialog(page)
  }
  // 等会话自动保存（防抖 500ms）后再核对 steps 数量
  const sessionAfterCorr = await runner.waitSession((s) => Array.isArray(s.steps) && s.steps.length === 2, {
    label: '会话文件 steps=2（描述性 + 相关）'
  })
  runner.check('会话文件已保存 2 个向导步骤', sessionAfterCorr.steps.length === 2, `steps=${sessionAfterCorr.steps.length}`)
  runner.check(
    '两步均记录数据指纹与前提校验通过',
    sessionAfterCorr.steps.every(
      (s) => Boolean(s.datasetFingerprint) && s.precheck?.methodKnown === true && s.precheck?.checked === true && s.precheck?.passed === true
    ),
    JSON.stringify(sessionAfterCorr.steps.map((s) => ({ m: s.method, fp: Boolean(s.datasetFingerprint), p: s.precheck })))
  )
  await page.screenshot('09-wizard-two-steps-done')

  /* ══════════════════════════════════════════════════════════════════
   * B. T111 软阻断：问卷示例 性别×学历 卡方（2×3 低期望频数）
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('B. T111 软阻断：问卷示例数据 性别×学历 卡方（低期望频数）')
  await loadSample(page, '问卷调查数据')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, '卡方检验')
  await wizardSelectVars(page, { vars: ['性别', '学历'] })
  await page.screenshot('10-t111-chisquare-config')
  await wizardStart(page)
  let alertText = await waitWizardPreconditionAlert(page)
  await page.screenshot('11-t111-soft-blocked')
  runner.checkIncludes('软阻断标题「执行前检查：以下提示可在确认风险后继续」', alertText, '执行前检查：以下提示可在确认风险后继续')
  runner.checkIncludes('列出卡方低期望频数问题', alertText, '期望频数')
  runner.checkIncludes('显示风险说明（卡方近似可能不可靠）', alertText, '卡方近似可能不可靠')
  runner.checkIncludes('显示出口按钮「了解风险，仍要运行」', alertText, '了解风险，仍要运行')
  runner.checkIncludes('显示「返回修改」按钮', alertText, '返回修改')
  runner.check('软阻断时尚未生成结果卡片、仍在配置页', (await page.count('.wizard-page .step-card')) === 0 && (await page.count('.wizard-page .wizard-card')) === 0)
  const stepsWhileBlocked = runner.readSession()
  runner.check('未确认时未执行、未新增 step（会话 steps 仍为 2）', Array.isArray(stepsWhileBlocked?.steps) && stepsWhileBlocked.steps.length === 2, clipText(JSON.stringify(stepsWhileBlocked?.steps?.map((s) => s.method))))
  await page.screenshot('12-t111-soft-blocked-full')

  // 「返回修改」→ 面板收起 → 再次开始 → 面板重新出现（未确认时行为与旧版一致：阻断）
  const backClicked = await page.clickByText('.wizard-page', '返回修改', { exact: true })
  runner.check('「返回修改」按钮可点击', backClicked)
  await sleep(300)
  const alertAfterBack = await page.ev(() => {
    const w = document.querySelector('.wizard-page')
    return Boolean(w && [...w.querySelectorAll('[role=alert]')].some((a) => a.getClientRects().length > 0 && (a.innerText || '').includes('执行前检查')))
  })
  runner.check('点「返回修改」后面板收起、仍未执行', !alertAfterBack && (await page.count('.wizard-page .step-card')) === 0)
  await wizardStart(page)
  alertText = await waitWizardPreconditionAlert(page)
  runner.checkIncludes('再次点开始仍是阻断（未确认不执行）', alertText, '了解风险，仍要运行')

  // 点「了解风险，仍要运行」→ 执行 → 结果页
  const overrideClicked = await page.clickByText('.wizard-page', '了解风险，仍要运行', { exact: false })
  runner.check('点击「了解风险，仍要运行」', overrideClicked)
  const chiCard = await waitWizardResult(page)
  await page.screenshot('13-t111-override-result')
  const chiSummary = await page.text('.wizard-page .step-card summary')
  const chiTable = await page.text('.wizard-page .step-card table.three-line-table')
  const chiCardNow = await page.text('.wizard-page .step-card')
  runner.checkIncludes('覆盖后卡片标题「卡方检验」', chiSummary, '卡方检验')
  runner.checkIncludes('覆盖后执行成功', chiSummary, '执行成功')
  runner.checkIncludes('覆盖后前提徽标「前提校验未通过（已确认风险并继续）」', chiSummary, '前提校验未通过（已确认风险并继续）')
  runner.checkIncludes('T102 状态徽标「完成（有诊断提示）」', chiSummary, '完成（有诊断提示）')
  runner.checkIncludes('卡片正文显示「已忽略 1 条前提提示（用户确认）」', chiCardNow, '已忽略 1 条前提提示（用户确认）')
  runner.checkIncludes('卡片保留风险说明（不伪装成前提通过）', chiCardNow, '卡方近似可能不可靠')
  runner.check(
    '三线表已产出（标题「卡方检验结果」+ 表头 χ²/df/p）',
    chiTable.length > 0 && chiCardNow.includes('卡方检验结果') && chiTable.includes('χ²'),
    clipText(chiCardNow, 300)
  )
  runner.checkIncludes('三线表表头含 Cramér\'s V', chiTable, "Cramér's V")
  const chiRaw = await expandWizardRawOutput(page)
  runner.checkIncludes('原始 R 输出含卡方结果行 RESULT_CHISQ', chiRaw, 'RESULT_CHISQ|')
  runner.checkIncludes('原始 R 输出含 WARN_EXPECTED（2×3 低期望频数提示）', chiRaw, 'WARN_EXPECTED|')
  runner.check('2×3 列联表不输出 FISHER 行（只有 2×2 才有）', !chiRaw.includes('FISHER|'), clipText(chiRaw, 300))

  // 会话文件：step 记录覆盖 keys / precheck.passed=false
  const sessionAfterOverride = await runner.waitSession((s) => Array.isArray(s.steps) && s.steps.length === 3, {
    label: '会话文件 steps=3（含 override 的卡方步骤）'
  })
  const chiStep = sessionAfterOverride.steps[sessionAfterOverride.steps.length - 1]
  runner.check('step.method 记录为 chisquare', chiStep.method === 'chisquare', String(chiStep.method))
  runner.check(
    'step.preconditionOverrides 记录 expectedFrequencyLow',
    Array.isArray(chiStep.preconditionOverrides) && chiStep.preconditionOverrides.includes('precondition.expectedFrequencyLow'),
    JSON.stringify(chiStep.preconditionOverrides)
  )
  runner.check(
    'step.precheck.passed 保持 false（不伪装成前提通过），issueKeys 保留',
    chiStep.precheck?.checked === true &&
      chiStep.precheck?.passed === false &&
      Array.isArray(chiStep.precheck?.issueKeys) &&
      chiStep.precheck.issueKeys.includes('precondition.expectedFrequencyLow'),
    JSON.stringify(chiStep.precheck)
  )
  runner.check('step.datasetFingerprint 已记录', Boolean(chiStep.datasetFingerprint))

  // 报告对话框：旧数据步骤默认排除；override 步骤保留提示且默认勾选
  runner.section('B2. T111 报告对话框：旧步骤默认排除 + 覆盖提示保留')
  const dialog3 = await openReportDialog(page)
  runner.check('报告对话框出现（含过期步骤）', Boolean(dialog3))
  if (dialog3) {
    runner.checkIncludes('提示「已排除 2 个基于旧数据的步骤」', dialog3.text, '已排除 2 个基于旧数据的步骤')
    runner.checkIncludes('提示「有 1 个步骤的前提校验未通过，已由用户确认风险后继续」', dialog3.text, '已由用户确认风险后继续')
    runner.checkIncludes('步骤行标注「前提校验未通过（已确认风险并继续）」', dialog3.text, '前提校验未通过（已确认风险并继续）')
    const staleExcluded = dialog3.checkboxes.filter((c) => c.disabled && !c.checked)
    const activeChecked = dialog3.checkboxes.filter((c) => !c.disabled && c.checked)
    runner.check('2 个旧数据步骤默认不勾选（禁用），仅卡方步骤默认勾选', staleExcluded.length === 2 && activeChecked.length === 1, JSON.stringify(dialog3.checkboxes))
    await page.screenshot('14-t111-report-dialog')
    await closeReportDialog(page)
  }

  /* ══════════════════════════════════════════════════════════════════
   * C. T111 2×2 低期望频数 → 用户确认 → 原始输出含 FISHER 行
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('C. T111 2×2 低期望频数（手动 CSV）→ 确认后含 FISHER 行')
  const tinyCsv = ['性别,组别', '男,A', '男,A', '男,A', '男,B', '女,A', '女,B', '女,B', '女,B'].join('\n')
  await loadManualCsv(page, tinyCsv)
  await gotoPage(page, 'wizard')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, '卡方检验')
  await wizardSelectVars(page, { vars: ['性别', '组别'] })
  await wizardStart(page)
  const tinyAlert = await waitWizardPreconditionAlert(page)
  runner.checkIncludes('2×2 软阻断提示标题', tinyAlert, '执行前检查：以下提示可在确认风险后继续')
  runner.checkIncludes('2×2 风险说明提到 Fisher 精确检验（FISHER 行）', tinyAlert, 'FISHER 行')
  runner.checkIncludes('2×2 提供「了解风险，仍要运行」', tinyAlert, '了解风险，仍要运行')
  if (await page.clickByText('.wizard-page', '了解风险，仍要运行', { exact: false })) {
    const tinyCard = await waitWizardResult(page)
    await page.screenshot('15-t111-2x2-result')
    const tinySummary = await page.text('.wizard-page .step-card summary')
    runner.checkIncludes('2×2 覆盖后显示「已忽略 1 条前提提示（用户确认）」', tinyCard, '已忽略 1 条前提提示（用户确认）')
    runner.checkIncludes('2×2 前提徽标为「前提校验未通过（已确认风险并继续）」', tinySummary, '前提校验未通过（已确认风险并继续）')
    runner.checkIncludes('2×2 状态徽标「完成（有诊断提示）」', tinySummary, '完成（有诊断提示）')
    const tinyRaw = await expandWizardRawOutput(page)
    runner.checkIncludes('原始 R 输出含 FISHER 行', tinyRaw, 'FISHER|')
    runner.checkIncludes('原始 R 输出含 2×2 维度 TABLE_DIM|2|2', tinyRaw, 'TABLE_DIM|2|2')
    const tinyTable = await page.text('.wizard-page .step-card table.three-line-table')
    runner.check('2×2 结果三线表已产出（标题「卡方检验结果」+ 表头 χ²/df/p）', tinyCard.includes('卡方检验结果') && tinyTable.includes('χ²'), clipText(tinyCard, 300))
    const sessionTiny = await runner.waitSession((s) => Array.isArray(s.steps) && s.steps.length === 4, {
      label: '会话文件 steps=4（含 2×2 FISHER 步骤）'
    })
    const tinyStep = sessionTiny.steps[sessionTiny.steps.length - 1]
    runner.check(
      '2×2 step 记录 preconditionOverrides 与 precheck.passed=false',
      tinyStep.preconditionOverrides?.includes('precondition.expectedFrequencyLow') && tinyStep.precheck?.passed === false,
      JSON.stringify({ overrides: tinyStep.preconditionOverrides, precheck: tinyStep.precheck })
    )
  } else {
    runner.check('2×2 可点击「了解风险，仍要运行」', false)
  }

  /* ══════════════════════════════════════════════════════════════════
   * D. T111 硬阻断：3 组独立样本 t 检验（教学方法 3 组）→ 无「仍要运行」出口
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('D. T111 硬阻断：3 组独立样本 t 检验（教学方法 3 组，无出口）')
  await loadSample(page, '考试成绩数据')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, '独立样本 t 检验')
  await wizardSelectVars(page, { vars: ['数学成绩'], group: '教学方法' })
  await page.screenshot('16-t111-ttest-config')
  await wizardStart(page)
  const hardAlert = await waitWizardPreconditionAlert(page)
  await page.screenshot('17-t111-hard-blocked')
  runner.checkIncludes('硬阻断标题「执行前检查未通过」', hardAlert, '执行前检查未通过')
  runner.checkIncludes('原因「只能比较 2 个组」', hardAlert, '只能比较 2 个组')
  runner.checkIncludes('原因含分组变量「教学方法」与 3 个水平', hardAlert, '教学方法')
  runner.checkIncludes('给出 ANOVA 建议（若需比较 3 组均值，请改用单因素方差分析）', hardAlert, '单因素方差分析（ANOVA）')
  runner.check('硬阻断面板不出现「了解风险，仍要运行」', !hardAlert.includes('了解风险，仍要运行'), clipText(hardAlert, 400))
  runner.check('硬阻断面板不出现「可在确认风险后继续」', !hardAlert.includes('可在确认风险后继续'), clipText(hardAlert, 400))
  runner.check('仍在配置页、未生成结果卡片', (await page.count('.wizard-page .step-card')) === 0 && (await page.count('.wizard-page .wizard-card')) === 0)
  const hardSession = await runner.waitSession((s) => Array.isArray(s.steps) && s.steps.length === 4, {
    label: '硬阻断后会话 steps 仍为 4'
  })
  runner.check('硬阻断后未执行 R、未新增 step（steps 仍为 4）', hardSession.steps.length === 4, `steps=${hardSession.steps.length}`)
  runner.check(
    '硬阻断步骤未写入 preconditionOverrides（最后一步仍是 2×2 卡方）',
    hardSession.steps[hardSession.steps.length - 1].method === 'chisquare',
    String(hardSession.steps[hardSession.steps.length - 1].method)
  )

  // 额外确认：加载示例后旧步骤变 stale（T101），报告对话框只允许显式勾选旧步骤
  await gotoPage(page, 'chat')
  await sleep(300)
  await page.screenshot('18-chat-after-workbench')
}

try {
  await main()
} catch (error) {
  await runner.handleFailure(page, error)
} finally {
  await runner.finish()
}

// 防止某些环境下 Electron 子进程/句柄让 node 挂住；finish 已清理，这里显式退出。
setTimeout(() => process.exit(process.exitCode || 0), 1500).unref()
