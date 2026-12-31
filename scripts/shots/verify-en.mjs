/**
 * v0.3.8 / T113（可选）：英文界面快速检查 v0.3.8 新标签 / 新流程。
 *
 * 覆盖：
 *   A. 英文向导「Descriptive Statistics」→ 步骤卡片新徽标：Completed / Preconditions passed / Succeeded；
 *   B. 英文 T111 软阻断：「Pre-check: warnings you can override after confirmation」+
 *      「I understand the risks — run anyway」→ 结果卡片：
 *      「1 pre-check warning(s) ignored (confirmed by user)」/「Preconditions not met (continued after confirming risk)」
 *      /「Completed (diagnostic warnings)」；
 *   C. 英文 Chat r-plan 硬阻断：mock 返回 3 组 t 检验 → 「Auto-execution blocked」+
 *      「compares exactly 2 groups」+「one-way ANOVA」，无「Run anyway…」出口。
 *
 * 该脚本不在 CI 最小冒烟子集内（可选 / 语言回归检查），本地按需运行。
 * 用法：node scripts/shots/verify-en.mjs [--out dir]
 */
import {
  Runner,
  chatSend,
  clipText,
  ensureWizardSelect,
  gotoPage,
  installAiFetchMock,
  loadSample,
  mockQueueReply,
  mockRequests,
  sleep,
  waitAiConfigured,
  waitChatContains,
  waitRDetected,
  waitWizardPreconditionAlert,
  waitWizardResult,
  wizardSelectMethod,
  wizardSelectVars,
  wizardStart
} from './lib/harness.mjs'

const runner = new Runner('verify-en', process.argv.slice(2))
let page = null

async function main() {
  runner.header([
    '覆盖（英文界面 en-US）：向导新状态徽标 Completed / Preconditions passed；T111 软阻断英文文案；',
    '      Chat r-plan 硬阻断英文文案 Auto-execution blocked / one-way ANOVA。'
  ])

  page = await runner.launch({ label: 'main' })
  await runner.prepare(page, { lang: 'en-US', ai: true, ackNotice: true })
  await waitAiConfigured(page)
  await waitRDetected(page)
  await installAiFetchMock(page, { interpretReply: 'MOCK_EN_INTERPRETATION: mock interpretation.' })

  const chatStatus = await page.ev(() => document.querySelector('.chat-page')?.textContent || '')
  runner.checkIncludes('英文界面已生效（侧栏导航为英文）', await page.ev(() => document.querySelector('.sidebar')?.innerText || ''), 'AI Chat')
  runner.checkIncludes('英文界面：Chat 状态栏 AI 已配置', chatStatus, '✅ Configured')
  runner.checkIncludes('英文界面：R 已检测', chatStatus, '✅ R 4.')

  /* ── A. 英文向导：Descriptive Statistics → Completed / Preconditions passed ── */
  runner.section('A. 英文向导：Descriptive Statistics → Completed / Preconditions passed')
  await loadSample(page, 'Exam Scores')
  await ensureWizardSelect(page)
  const enWizardText = await page.text('.wizard-page')
  runner.checkIncludes('英文向导页处于选择方法步骤', enWizardText, 'Choose a statistical method')
  await wizardSelectMethod(page, 'Descriptive Statistics')
  await wizardSelectVars(page, { vars: ['数学成绩', '英语成绩'] })
  await wizardStart(page)
  const descCard = await waitWizardResult(page)
  await page.screenshot('01-en-descriptive-result')
  const descSummary = await page.text('.wizard-page .step-card summary')
  runner.checkIncludes('英文卡片标题 Descriptive Statistics', descSummary, 'Descriptive Statistics')
  runner.checkIncludes('英文来源 Wizard analysis', descSummary, 'Wizard analysis')
  runner.checkIncludes('英文执行状态 Succeeded', descSummary, 'Succeeded')
  runner.checkIncludes('英文 T102 状态徽标 Completed', descSummary, 'Completed')
  runner.check('英文状态不是诊断告警态（无 "Completed ("）', !/Completed \(/.test(descSummary), clipText(descSummary, 300))
  runner.checkIncludes('英文 T101 前提徽标 Preconditions passed', descSummary, 'Preconditions passed')
  runner.checkIncludes('英文卡片统计 Tables: 1 / Charts: 0', descSummary, 'Tables: 1')
  runner.checkIncludes('英文三线表已渲染（描述性统计结果）', descCard, 'Descriptive statistics')
  runner.checkIncludes('英文三线表含数学成绩均值 84.6', descCard, '84.6')

  /* ── B. 英文 T111 软阻断 ────────────────────────────────────────── */
  runner.section('B. 英文 T111 软阻断：Survey Responses 性别×学历 卡方 → 仍要运行 → 覆盖记录')
  await loadSample(page, 'Survey Responses')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, 'Chi-square Test')
  await wizardSelectVars(page, { vars: ['性别', '学历'] })
  await wizardStart(page)
  const softAlert = await waitWizardPreconditionAlert(page)
  await page.screenshot('02-en-soft-blocked')
  runner.checkIncludes('英文软阻断标题「Pre-check: warnings you can override after confirmation」', softAlert, 'Pre-check: warnings you can override after confirmation')
  runner.checkIncludes('英文软阻断说明低期望频数', softAlert, 'expected count below 5')
  runner.checkIncludes('英文软阻断出口按钮「I understand the risks — run anyway」', softAlert, 'I understand the risks — run anyway')
  runner.check('英文软阻断时未生成结果卡片', (await page.count('.wizard-page .step-card')) === 0)
  await page.clickByText('.wizard-page', 'I understand the risks — run anyway', { exact: false })
  const chiCard = await waitWizardResult(page)
  await page.screenshot('03-en-override-result')
  const chiSummary = await page.text('.wizard-page .step-card summary')
  runner.checkIncludes('英文覆盖记录「1 pre-check warning(s) ignored (confirmed by user)」', chiCard, '1 pre-check warning(s) ignored (confirmed by user)')
  runner.checkIncludes('英文前提徽标「Preconditions not met (continued after confirming risk)」', chiSummary, 'Preconditions not met (continued after confirming risk)')
  runner.checkIncludes('英文诊断状态「Completed (diagnostic warnings)」', chiSummary, 'Completed (diagnostic warnings)')
  runner.checkIncludes('英文三线表含 Chi-square 结果', chiCard, 'Chi-square')

  /* ── C. 英文 Chat r-plan 硬阻断 ────────────────────────────────── */
  runner.section('C. 英文 Chat r-plan 硬阻断：3 组 t 检验 → Auto-execution blocked')
  const blockedReply = [
    'This plan compares three teaching-method groups on math scores.',
    '',
    '```r-plan',
    '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"教学方法"}',
    '```',
    '',
    '```r-execute',
    'cat("SHOULD_NOT_RUN_EN|1\\n")',
    '```'
  ].join('\n')
  // Chat 阻断用例需要「教学方法 / 数学成绩」列：切回 Exam Scores 数据（向导旧步骤变 stale，不影响本轮 Chat）
  await loadSample(page, 'Exam Scores')
  await gotoPage(page, 'chat')
  await mockQueueReply(page, blockedReply)
  await chatSend(page, 'Compare math scores across the three teaching methods')
  await waitChatContains(page, 'Auto-execution blocked', { label: '英文 Chat 出现 Auto-execution blocked', timeout: 20000 })
  await sleep(900)
  await page.screenshot('04-en-chat-blocked')
  const chatText = await page.text('.chat-page')
  runner.checkIncludes('英文硬阻断标题「Auto-execution blocked」', chatText, 'Auto-execution blocked')
  runner.checkIncludes('英文硬阻断说明 R 未执行', chatText, 'R code was not run')
  runner.checkIncludes('英文硬阻断原因「compares exactly 2 groups」', chatText, 'compares exactly 2 groups')
  runner.checkIncludes('英文硬阻断含分组变量与 3 levels', chatText, '3 levels')
  runner.checkIncludes('英文硬阻断给出 one-way ANOVA 建议', chatText, 'one-way ANOVA')
  runner.check('英文硬阻断不出现「Run anyway」出口', !chatText.includes('Run anyway') && !chatText.includes('I understand the risks'), clipText(chatText, 400))
  runner.check('英文 Chat 阻断未新增步骤卡片（向导 2 步仍在，Chat 0 个）', (await page.count('.chat-page .step-card')) === 0 && (await runner.readSession())?.steps?.length === 2, `chat cards=${await page.count('.chat-page .step-card')}, steps=${(await runner.readSession())?.steps?.length}`)
  const reqs = await mockRequests(page)
  // 向导两张表各触发过一次非流式解读请求；Chat 阻断只产生 1 个流式请求，且不再有额外解读/执行
  runner.check('英文 Chat 阻断仅新增 1 个流式请求（无执行/解读请求）', reqs.filter((r) => r.stream).length === 1 && reqs[reqs.length - 1].stream === true, JSON.stringify(reqs.map((r) => r.stream)))
  runner.check('英文界面 Chat 遮挡提示仍在（🔒）', chatText.includes('🔒'), clipText(chatText, 200))
}

try {
  await main()
} catch (error) {
  await runner.handleFailure(page, error)
} finally {
  await runner.finish()
}

setTimeout(() => process.exit(process.exitCode || 0), 1500).unref()
