/**
 * v0.3.8 / T113：T100（AI 可见数据 / 首次告知 / 发送前预览 / 抓包断言）
 *              + T101（Chat r-plan 有效方案执行 / 3 组 t 硬阻断不执行）UI 走查。
 *
 * 真实 Electron + CDP；AI 请求全部由页面内 `window.fetch` mock 承接（不联网、不消耗 token、
 * 不写真实 Key —— 只使用假的 `sk-mock-key`，保存在本次运行专用的临时 user-data-dir）。
 *
 * 覆盖要点：
 *   T100-A 设置页「AI 可见数据」区：标题、默认仅汇总、自动识别敏感列（学生ID）、
 *          预览按钮 → 默认预览明确写「数据预览: 未发送原始行」，不含标识列与原始行；
 *   T100-B Chat 页 🔒 提示 + 发送前预览；首次发送弹出告知（取消不发送、不记确认；重新发送需重新勾选）；
 *          勾选确认后发送；抓包断言默认请求 dataContext **不含原始行 / 学生ID**，含「数据预览: 未发送原始行」；
 *   T100-C 设置页开启预览（2 行）+ 自定义敏感列「数学成绩」→ 保存 → 预览与真实请求均含允许的 2 行、
 *          排除 学生ID 与 数学成绩；预览的数据上下文与实际请求同源；
 *   T101-A 有效方案 `{"method":"descriptive","variables":["数学成绩","英语成绩"]}` → 自动执行 →
 *          Chat 步骤卡片「执行成功」「完成」「前提校验已通过」+ 三线表；step 记录 planId / 指纹；
 *          自动解读请求（非流式）默认不发送原始 R 输出；
 *   T101-B 阻塞方案 `ttest_independent` + `教学方法`（3 组）→ 消息出现「已拦截自动执行」+
 *          「只能比较 2 个组」+ ANOVA 建议，无「了解风险，仍要运行」；R 未执行、不新增 step。
 *
 * 用法：node scripts/shots/verify-ai-mock.mjs [--out dir] [--keep-user-data]
 */
import {
  Runner,
  chatMessages,
  chatSend,
  clipText,
  EGRESS_NOTICE_KEY,
  extractDataContext,
  installAiFetchMock,
  lastUserMessage,
  loadSample,
  mockQueueReply,
  mockRequests,
  mockUnexpected,
  SHARING_STORAGE_KEY,
  sleep,
  waitAiConfigured,
  waitChatContains,
  waitRDetected
} from './lib/harness.mjs'

const runner = new Runner('verify-ai-mock', process.argv.slice(2))
let page = null

/* ── 断言辅助 ─────────────────────────────────────────────────────── */

const DIALOG_VISIBLE = () =>
  Boolean([...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0))

async function waitDialog(p) {
  await p.waitFor(() => Boolean([...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)), {
    label: '弹窗出现'
  })
  await sleep(250)
  return p.text('[role=dialog]')
}

async function readPolicyPreview(p, scope) {
  return p.ev((sel) => {
    const root = [...document.querySelectorAll(sel)].find((r) => r.getClientRects().length > 0)
    if (!root) return ''
    const pre = [...root.querySelectorAll('pre')].find(
      (e) => e.getClientRects().length > 0 && (e.innerText || '').includes('【AI 可见数据策略】')
    )
    return pre ? pre.innerText || '' : ''
  }, scope)
}

/** 预览中的「数据上下文」小节（与 buildModelSharingPreviewText 的输出结构对齐） */
function previewDataSection(previewText) {
  const marker = '—— 数据上下文（数据画像与聚合） ——'
  const start = previewText.indexOf(marker)
  if (start < 0) return ''
  let rest = previewText.slice(start + marker.length)
  // 截到下一小节（—— … ——）或结尾说明（设置页预览没有后续小节，只有固定「说明：」段）
  const cutCandidates = [rest.indexOf('\n—— '), rest.indexOf('\n\n说明：'), rest.indexOf('\n\nNote:')].filter((i) => i >= 0)
  if (cutCandidates.length > 0) rest = rest.slice(0, Math.min(...cutCandidates))
  return rest.trim()
}

/** 取请求体里「数据上下文」系统消息（默认发给 AI 的数据画像 + 步骤摘要） */
function dataOf(request) {
  return extractDataContext(request)
}

async function requestCount(p) {
  return (await mockRequests(p)).length
}

async function waitRequests(p, predicate, label, timeout = 20000) {
  const deadline = Date.now() + p.scaled(timeout)
  let reqs = []
  while (Date.now() < deadline) {
    reqs = await mockRequests(p)
    if (reqs.length > 0 && predicate(reqs)) return reqs
    await sleep(150)
  }
  throw new Error(
    `等待 mock 请求超时（${label}）；已捕获 ${reqs.length} 个请求：${JSON.stringify(reqs.map((r) => ({ stream: r.stream, user: lastUserMessage(r).slice(0, 24) })))}`
  )
}

async function main() {
  runner.header([
    '覆盖：T100（设置页 AI 可见数据 / 首次外发告知 / 发送前预览 / 默认不发送原始行抓包 / 开启预览+自定义敏感列）；',
    '      T101（r-plan 有效方案自动执行 → 步骤卡片；3 组 t 硬阻断 → 不执行、无出口）。',
    'AI 全部走页面内 fetch mock（mock.ai），API Key 为假值 sk-mock-key。'
  ])

  page = await runner.launch({ label: 'main' })
  await runner.prepare(page, { lang: 'zh-CN', ai: true })
  await waitAiConfigured(page)
  await waitRDetected(page)
  await installAiFetchMock(page, { interpretReply: 'MOCK_INTERPRETATION: 这是 mock 返回的结果解读。' })

  const chatStatus = await page.ev(() => document.querySelector('.chat-page')?.textContent || '')
  runner.checkIncludes('Chat 状态栏显示 AI 已配置', chatStatus, '✅ 已配置')
  runner.checkIncludes('Chat 状态栏显示 R 已检测', chatStatus, '✅ R 4.')
  runner.check('初始未确认首次外发告知', (await page.ev((k) => localStorage.getItem(k), EGRESS_NOTICE_KEY)) === null)
  runner.check('初始未写入 AI 可见数据策略（使用默认仅汇总）', (await page.ev((k) => localStorage.getItem(k), SHARING_STORAGE_KEY)) === null)

  /* ══════════════════════════════════════════════════════════════════
   * T100-A：设置页「AI 可见数据」区（默认仅汇总）
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('T100-A. 设置页「AI 可见数据」区（默认仅汇总 / 自动识别敏感列 / 预览）')
  await loadSample(page, '考试成绩数据')
  await page.ev(() => {
    const btn = document.querySelectorAll('.sidebar .nav-item')[4]
    btn?.click()
  })
  await page.waitFor(() => {
    const s = document.querySelector('.settings-page')
    return Boolean(s && s.getClientRects().length > 0 && (s.innerText || '').includes('AI 可见数据'))
  }, { label: '设置页 AI 可见数据区' })
  await sleep(300)

  let settingsText = await page.text('.settings-page')
  runner.checkIncludes('设置页出现区域标题「AI 可见数据」', settingsText, 'AI 可见数据')
  runner.checkIncludes('说明「默认仅发送数据画像与聚合统计，不发送原始数据行」', settingsText, '默认仅发送数据画像与聚合统计，不发送原始数据行')
  runner.checkIncludes('外发模式默认选中「仅汇总（不发送原始行）」', settingsText, '仅汇总（不发送原始行）')
  runner.checkIncludes('提供「允许数据预览」选项', settingsText, '允许数据预览')
  runner.checkIncludes('预览行数默认关闭：当前未开启预览：发送 0 行原始数据', settingsText, '当前未开启预览：发送 0 行原始数据')
  runner.checkIncludes('自动识别标识列含「学生ID」', settingsText, '自动识别的标识列：学生ID')
  runner.checkIncludes('当前有效敏感列含「学生ID」', settingsText, '当前有效敏感列（不会发送给 AI）：学生ID')
  runner.checkIncludes('提供「自定义敏感列」输入区', settingsText, '自定义敏感列')
  runner.checkIncludes('提供「查看本次将发送给 AI 的内容」按钮', settingsText, '查看本次将发送给 AI 的内容')
  const rawOutputChecked = await page.ev(() => {
    const s = document.querySelector('.settings-page')
    const label = [...s.querySelectorAll('label')].find((l) => (l.innerText || '').includes('发送原始 R 输出'))
    return label ? label.querySelector('input[type=checkbox]')?.checked : null
  })
  runner.check('「发送原始 R 输出」默认未勾选', rawOutputChecked === false, String(rawOutputChecked))

  const settingsPreviewBtn = await page.clickByText('.settings-page', '查看本次将发送给 AI 的内容', { exact: false })
  runner.check('点击设置页预览按钮', settingsPreviewBtn)
  await page.waitFor(
    () => {
      const s = document.querySelector('.settings-page')
      return Boolean(s && [...s.querySelectorAll('pre')].some((e) => e.getClientRects().length > 0 && (e.innerText || '').includes('【AI 可见数据策略】')))
    },
    { label: '设置页数据上下文预览出现' }
  )
  await sleep(250)
  const settingsPreview = await readPolicyPreview(page, '.settings-page')
  const settingsPreviewData = previewDataSection(settingsPreview)
  runner.checkIncludes('设置页预览显示策略「模式：仅汇总（不发送原始数据行）」', settingsPreview, '模式：仅汇总（不发送原始数据行）')
  runner.checkIncludes('设置页预览显示「原始 R 输出：不发送」', settingsPreview, '原始 R 输出：不发送')
  runner.checkIncludes('设置页预览明确「数据预览: 未发送原始行」', settingsPreviewData, '数据预览: 未发送原始行')
  runner.checkIncludes('设置页预览报告已隐藏敏感列（另有 1 个敏感列已隐藏）', settingsPreviewData, '另有 1 个敏感列已隐藏')
  runner.checkIncludes('设置页预览含列画像（数学成绩 / 均值 84.6）', settingsPreviewData, '数学成绩')
  runner.check('设置页预览的数据上下文不含标识列「学生ID」', !settingsPreviewData.includes('学生ID'), clipText(settingsPreviewData, 500))
  runner.check('设置页预览的数据上下文不含原始行（无「传统 | 男」/「78 | 82」）', !settingsPreviewData.includes('传统 | 男') && !settingsPreviewData.includes('78 | 82'), clipText(settingsPreviewData, 500))
  runner.check('设置页预览未出现「数据预览（前 N 行）」段', !/数据预览（前 \d+ 行/.test(settingsPreviewData), clipText(settingsPreviewData, 500))
  await page.screenshot('01-t100-settings-default-preview')
  // 设置页的收起按钮带 emoji 前缀（「👁️ 收起预览」），用包含匹配
  await page.clickByText('.settings-page', '收起预览', { exact: false })

  /* ══════════════════════════════════════════════════════════════════
   * T100-B：Chat 🔒 提示 + 发送前预览 + 首次告知（取消 / 确认）+ 抓包
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('T100-B. Chat 页 🔒 提示 / 发送前预览 / 首次外发告知（取消→确认）')
  await page.ev(() => document.querySelectorAll('.sidebar .nav-item')[1]?.click())
  await page.waitFor(() => {
    const c = document.querySelector('.chat-page')
    return Boolean(c && c.getClientRects().length > 0)
  }, { label: 'Chat 页可见' })
  await sleep(300)
  let chatText = await page.text('.chat-page')
  runner.checkIncludes('Chat 页有 🔒 外发提示（默认仅发送画像与聚合统计，不发送原始数据行）', chatText, '🔒')
  runner.checkIncludes('Chat 页提示默认不发送原始数据行', chatText, '默认仅向 AI 发送数据画像与聚合统计，不发送原始数据行')
  runner.checkIncludes('Chat 页有「查看本次将发送给 AI 的内容」按钮', chatText, '查看本次将发送给 AI 的内容')

  const chatPreviewBtn = await page.clickByText('.chat-page', '查看本次将发送给 AI 的内容', { exact: false })
  runner.check('点击 Chat 页发送前预览按钮', chatPreviewBtn)
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('pre')].some((e) => e.getClientRects().length > 0 && (e.innerText || '').includes('【AI 可见数据策略】')))
    },
    { label: 'Chat 发送前预览出现' }
  )
  await sleep(250)
  const chatPreviewDefault = await readPolicyPreview(page, '.chat-page')
  const chatPreviewDefaultData = previewDataSection(chatPreviewDefault)
  runner.checkIncludes('Chat 预览显示策略「模式：仅汇总（不发送原始数据行）」', chatPreviewDefault, '模式：仅汇总（不发送原始数据行）')
  runner.checkIncludes('Chat 预览明确「数据预览: 未发送原始行」', chatPreviewDefaultData, '数据预览: 未发送原始行')
  runner.check('Chat 预览的数据上下文不含标识列与原始行', !chatPreviewDefaultData.includes('学生ID') && !chatPreviewDefaultData.includes('传统 | 男') && !chatPreviewDefaultData.includes('78 | 82'), clipText(chatPreviewDefaultData, 500))
  runner.check(
    '设置页预览与 Chat 预览的数据上下文一致（同一构建器 / 同源）',
    settingsPreviewData.length > 0 && settingsPreviewData === chatPreviewDefaultData,
    `settings=${settingsPreviewData.length} chars, chat=${chatPreviewDefaultData.length} chars`
  )
  await page.screenshot('02-t100-chat-preview-default')
  await page.clickByText('.chat-page', '收起', { exact: true })

  // 第一次发送：触发首次告知（此时不应发出任何请求、不应添加用户消息）
  const firstQuestion = '帮我看看这份数据的描述统计'
  await mockQueueReply(page, 'MOCK_CHAT_PLAIN: 已收到你的问题。这是一条不含 R 代码的 mock 回复。')
  await chatSend(page, firstQuestion)
  const noticeText = await waitDialog(page)
  await page.screenshot('03-t100-egress-notice')
  runner.checkIncludes('首次发送弹出告知「发送前请确认：AI 可见数据」', noticeText, '发送前请确认：AI 可见数据')
  runner.checkIncludes('告知说明当前策略仅发送画像与聚合统计、不发送原始数据行', noticeText, '当前策略：仅发送数据画像与聚合统计，不发送原始数据行')
  runner.checkIncludes('告知显示原始 R 输出不发送', noticeText, '原始 R 输出：不发送')
  runner.checkIncludes('告知显示「原始数据行：不发送（当前已关闭预览）」', noticeText, '原始数据行：不发送（当前已关闭预览）')
  runner.checkIncludes('告知显示接收方（mock.ai）与模型（mock-model）', noticeText, 'mock.ai')
  runner.checkIncludes('告知显示模型 mock-model', noticeText, 'mock-model')
  runner.checkIncludes('告知内含本次发送内容预览', noticeText, '本次将发送的内容')
  runner.checkIncludes('告知预览含「数据预览: 未发送原始行」', noticeText, '数据预览: 未发送原始行')
  runner.check('告知弹窗中不出现真实 Key（仅 mock key 也未展示）', !noticeText.includes('sk-mock-key') && !noticeText.includes('sk-'))
  const noticeState = await page.ev(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)
    const cb = dlg?.querySelector('#egress-notice-ack')
    const confirm = [...(dlg?.querySelectorAll('button') || [])].find((b) => (b.innerText || '').includes('我已了解，继续发送'))
    const cancel = [...(dlg?.querySelectorAll('button') || [])].find((b) => (b.innerText || '').trim() === '取消')
    return { hasCheckbox: Boolean(cb), checked: Boolean(cb?.checked), confirmDisabled: Boolean(confirm?.disabled), hasCancel: Boolean(cancel) }
  })
  runner.check('告知有确认勾选框且默认未勾选', noticeState.hasCheckbox && noticeState.checked === false, JSON.stringify(noticeState))
  runner.check('未勾选时「我已了解，继续发送」按钮禁用', noticeState.confirmDisabled === true, JSON.stringify(noticeState))
  runner.check('告知可取消（有取消按钮）', noticeState.hasCancel === true)
  runner.check('告知弹出时尚未发出任何 AI 请求', (await requestCount(page)) === 0)
  runner.check('告知弹出时尚未添加用户消息（仍只有欢迎语）', (await chatMessages(page)).length === 1, `消息数=${(await chatMessages(page)).length}`)
  runner.check('告知弹出时输入内容仍保留', (await page.ev(() => document.querySelector('.chat-page textarea.chat-input')?.value)) === firstQuestion)
  runner.check('告知弹出时确认标记尚未写入', (await page.ev((k) => localStorage.getItem(k), EGRESS_NOTICE_KEY)) === null)

  // 取消：不发送、不记确认、输入保留；再点发送仍会弹告知（且需重新勾选）
  const cancelClicked = await page.clickByText('[role=dialog]', '取消', { exact: true })
  runner.check('点击告知「取消」', cancelClicked)
  await page.waitForAbsent(DIALOG_VISIBLE, { label: '告知弹窗关闭' })
  await sleep(250)
  runner.check('取消后未发出任何 AI 请求', (await requestCount(page)) === 0)
  runner.check('取消后未添加用户消息', (await chatMessages(page)).length === 1)
  runner.check('取消后输入内容保留', (await page.ev(() => document.querySelector('.chat-page textarea.chat-input')?.value)) === firstQuestion)
  runner.check('取消后仍视为未确认（localStorage 无确认标记）', (await page.ev((k) => localStorage.getItem(k), EGRESS_NOTICE_KEY)) === null)

  await page.click('.chat-page .chat-send-btn')
  const noticeText2 = await waitDialog(page)
  runner.checkIncludes('再次发送仍弹出告知', noticeText2, '发送前请确认：AI 可见数据')
  const recheckState = await page.ev(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)
    const cb = dlg?.querySelector('#egress-notice-ack')
    const confirm = [...(dlg?.querySelectorAll('button') || [])].find((b) => (b.innerText || '').includes('我已了解，继续发送'))
    return { checked: Boolean(cb?.checked), disabled: Boolean(confirm?.disabled) }
  })
  runner.check('重新打开告知时勾选框重置为未勾选、确认按钮仍禁用', recheckState.checked === false && recheckState.disabled === true, JSON.stringify(recheckState))

  // 勾选 → 确认 → 发送
  await page.click('#egress-notice-ack')
  await page.waitFor(() => {
    const dlg = [...document.querySelectorAll('[role=dialog]')].find((d) => d.getClientRects().length > 0)
    const confirm = [...(dlg?.querySelectorAll('button') || [])].find((b) => (b.innerText || '').includes('我已了解，继续发送'))
    return Boolean(confirm && !confirm.disabled)
  }, { label: '勾选后确认按钮可用' })
  runner.check('勾选确认框后「我已了解，继续发送」按钮可用', true)
  await page.screenshot('04-t100-egress-notice-checked')
  await page.clickByText('[role=dialog]', '我已了解，继续发送', { exact: false })
  await page.waitForAbsent(DIALOG_VISIBLE, { label: '确认后告知弹窗关闭' })
  await waitChatContains(page, 'MOCK_CHAT_PLAIN', { label: '收到第一条 mock 回复' })
  await waitRequests(page, (reqs) => reqs.length >= 1 && reqs[0].stream === true, '首次 Chat 请求（流式）被 mock 捕获')
  await sleep(400)

  const requests1 = await mockRequests(page)
  const req1 = requests1[0]
  runner.check('仅发出 1 个 AI 请求（未触发解读/重试）', requests1.length === 1, `requests=${requests1.length}`)
  if (req1) {
    const d1 = dataOf(req1)
    runner.checkIncludes('请求 URL 为 mock 的 /chat/completions', req1.url, 'http://mock.ai/v1/chat/completions')
    runner.check('请求为流式（body.stream === true）', req1.stream === true)
    runner.check('请求 model 为 mock-model', req1.model === 'mock-model', String(req1.model))
    runner.check('请求头带假 Key（Bearer sk-mock-key）', req1.headers?.Authorization === 'Bearer sk-mock-key', clipText(JSON.stringify(req1.headers), 200))
    runner.check('请求体不包含 API Key 明文', typeof req1.rawBody === 'string' && !req1.rawBody.includes('sk-mock-key'))
    runner.check('请求体包含用户问题、角色顺序正确', req1.messages[0]?.role === 'system' && req1.messages[1]?.role === 'system' && lastUserMessage(req1) === firstQuestion, clipText(JSON.stringify(req1.messages.map((m) => m.role)), 100))
    runner.checkIncludes('请求 dataContext 含「数据预览: 未发送原始行」', d1.full, '数据预览: 未发送原始行')
    runner.checkIncludes('请求 dataContext 报告敏感列已隐藏', d1.dataSummary, '另有 1 个敏感列已隐藏')
    runner.checkIncludes('请求 dataContext 为考试成绩数据', d1.dataSummary, '数据集: 考试成绩数据.csv')
    runner.check('请求 dataContext 不含标识列「学生ID」', !d1.full.includes('学生ID'), clipText(d1.full, 500))
    runner.check('请求 dataContext 不含原始数据行（无「传统 | 男」/「78 | 82」/「| 160」）', !d1.dataSummary.includes('传统 | 男') && !d1.dataSummary.includes('78 | 82') && !d1.dataSummary.includes('| 160'), clipText(d1.dataSummary, 500))
    runner.check('请求 dataContext 未出现「数据预览（前 N 行）」段', !/数据预览（前 \d+ 行/.test(d1.dataSummary), clipText(d1.dataSummary, 400))
    runner.check('实际请求的数据上下文与发送前预览一致（同源）', d1.dataSummary === chatPreviewDefaultData, `request=${d1.dataSummary.length} chars, preview=${chatPreviewDefaultData.length} chars`)
  }
  runner.check('告知确认标记已写入 localStorage（acknowledged=true）', (await page.ev((k) => {
    try {
      return JSON.parse(localStorage.getItem(k) || 'null')?.acknowledged === true
    } catch {
      return false
    }
  }, EGRESS_NOTICE_KEY)) === true)
  runner.check('首条回复已渲染到 Chat', (await page.text('.chat-page')).includes('MOCK_CHAT_PLAIN'))
  runner.check('首条普通回复未生成步骤卡片（无 R 代码块）', (await page.count('.chat-page .step-card')) === 0)
  await page.screenshot('05-t100-first-send-done')

  /* ══════════════════════════════════════════════════════════════════
   * T101-A：有效 r-plan（descriptive）→ 自动执行 → 步骤卡片
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('T101-A. Chat r-plan 有效方案（descriptive + 合法 R 输出）→ 自动执行')
  const validReply = [
    '好的，下面用描述性统计来汇总数学成绩和英语成绩。',
    '',
    '```r-plan',
    '{"method":"descriptive","variables":["数学成绩","英语成绩"]}',
    '```',
    '',
    '```r-execute',
    'cat("=== 描述性统计 ===\\n")',
    'cat("数学成绩|30|84.6|7.6366|65|96|86\\n")',
    'cat("英语成绩|30|83.5667|6.0554|68|93|84.5\\n")',
    'cat("__INFO__:数学成绩|缺失=0|总计=30\\n")',
    'cat("__INFO__:英语成绩|缺失=0|总计=30\\n")',
    '```'
  ].join('\n')
  await mockQueueReply(page, validReply)
  const validQuestion = '请对数学成绩和英语成绩做描述性统计'
  await chatSend(page, validQuestion)
  // 第二次发送不应再弹告知
  await sleep(350)
  runner.check('已确认后再次发送不再弹告知', !(await page.ev(DIALOG_VISIBLE)))
  await waitRequests(page, (reqs) => reqs.length >= 2 && reqs[1].stream === true, 'T101 有效方案的 Chat 请求被捕获')
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('.step-card')].some((card) => card.getClientRects().length > 0 && (card.innerText || '').includes('描述性统计')))
    },
    { label: 'Chat 出现描述性统计步骤卡片', timeout: 30000 }
  )
  // 自动解读（非流式）由 mock 返回，回填到卡片
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('MOCK_INTERPRETATION'))
    },
    { label: 'Chat 步骤卡片回填 mock 解读', timeout: 20000 }
  )
  await sleep(400)
  await page.screenshot('06-t101-valid-step')

  const reqs2 = await mockRequests(page)
  const validReq = reqs2[1]
  runner.check('Chat 请求按顺序发出（普通 → 有效方案 → 解读）', reqs2.length >= 3 && reqs2[1].stream === true && reqs2[2].stream === false, JSON.stringify(reqs2.map((r) => r.stream)))
  if (validReq) {
    const dv = dataOf(validReq)
    runner.check('有效方案请求 dataContext 仍为默认仅汇总（未发送原始行）', dv.full.includes('数据预览: 未发送原始行') && !dv.dataSummary.includes('传统 | 男'), clipText(dv.full, 300))
    runner.check('有效方案 Chat 请求用户消息正确', lastUserMessage(validReq) === validQuestion, clipText(lastUserMessage(validReq), 120))
  }
  const interpReq = reqs2[2]
  if (interpReq) {
    const prompt = lastUserMessage(interpReq)
    runner.check('解读请求为非流式（body.stream 不是 true）', interpReq.stream === false)
    runner.check('解读请求是结果解读 prompt（含「撰写一段」/表格与诊断）', prompt.includes('结果解读') || prompt.includes('解读'), clipText(prompt, 160))
    runner.check('默认策略下解读 prompt 明确「原始 R 输出未发送」', prompt.includes('原始 R 输出未发送'), clipText(prompt, 240))
    runner.check('默认策略下解读 prompt 不含原始 R 输出横幅（=== 描述性统计 ===）', !prompt.includes('=== 描述性统计 ==='), clipText(prompt, 240))
    runner.check('解读请求只含 system + user 两条消息（不带整段对话历史）', interpReq.messages.length === 2, `messages=${interpReq.messages.length}`)
  }

  const chatCardText = await page.text('.chat-page .step-card')
  const chatCardSummary = await page.text('.chat-page .step-card summary')
  runner.checkIncludes('Chat 步骤卡片来源为「AI 对话」', chatCardSummary, 'AI 对话')
  runner.checkIncludes('Chat 步骤卡片方法为「描述性统计」', chatCardSummary, '描述性统计')
  runner.checkIncludes('Chat 步骤卡片「执行成功」', chatCardSummary, '执行成功')
  runner.checkIncludes('Chat 步骤卡片 T102 状态「完成」', chatCardSummary, '完成')
  runner.check('Chat 步骤卡片不是诊断告警态', !/完成（/.test(chatCardSummary), clipText(chatCardSummary, 300))
  runner.checkIncludes('Chat 步骤卡片 T101 前提「前提校验已通过」', chatCardSummary, '前提校验已通过')
  runner.checkIncludes('Chat 步骤卡片含参数「变量=数学成绩, 英语成绩」', chatCardText, '变量=数学成绩, 英语成绩')
  runner.checkIncludes('Chat 步骤卡片含三线表「描述性统计结果」', chatCardText, '描述性统计结果')
  runner.checkIncludes('Chat 步骤卡片三线表含数学成绩均值 84.6', chatCardText, '84.6')
  runner.checkIncludes('Chat 步骤卡片回填了解读文本', chatCardText, 'MOCK_INTERPRETATION')
  runner.checkIncludes('Chat 步骤卡片含 R 代码折叠项（R 代码（N 行））', chatCardText, 'R 代码（')

  // 会话快照：planId / 指纹 / precheck / params / interpretation
  const sessionValid = await runner.waitSession(
    (s) => Array.isArray(s.steps) && s.steps.length === 1 && Boolean(s.steps[0]?.interpretation),
    { label: '会话文件记录 T101 有效步骤（含解读）' }
  )
  const validStep = sessionValid.steps[0]
  runner.check('step.source=chat、method=descriptive', validStep.source === 'chat' && validStep.method === 'descriptive', JSON.stringify({ source: validStep.source, method: validStep.method }))
  runner.check('step.planId 形如 plan-descriptive-*', /^plan-descriptive-/.test(validStep.planId || ''), String(validStep.planId))
  runner.check('step.datasetFingerprint 已记录', Boolean(validStep.datasetFingerprint))
  runner.check('step.precheck 记录为已校验且通过', validStep.precheck?.methodKnown === true && validStep.precheck?.checked === true && validStep.precheck?.passed === true, JSON.stringify(validStep.precheck))
  runner.check('step.params.variables 为 [数学成绩, 英语成绩]', JSON.stringify(validStep.params?.variables) === JSON.stringify(['数学成绩', '英语成绩']), JSON.stringify(validStep.params))
  runner.check('step.tables 至少 1 张、interpretation 已存', Array.isArray(validStep.tables) && validStep.tables.length >= 1 && Boolean(validStep.interpretation), `tables=${validStep.tables?.length}`)
  runner.check('步骤仅 1 个（未重复执行）', sessionValid.steps.length === 1)

  /* ══════════════════════════════════════════════════════════════════
   * T101-B：阻塞方案（ttest_independent，教学方法 3 组）→ 不执行、无出口
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('T101-B. Chat r-plan 阻塞方案（t 检验 + 3 组分组变量）→ 不执行、无「仍要运行」')
  const blockedReply = [
    '这个方案想比较三个教学方法组在数学成绩上的差异。',
    '',
    '```r-plan',
    '{"method":"ttest_independent","variables":["数学成绩"],"groupVar":"教学方法"}',
    '```',
    '',
    '```r-execute',
    'cat("SHOULD_NOT_RUN_BLOCKED|1\\n")',
    '```'
  ].join('\n')
  await mockQueueReply(page, blockedReply)
  const blockedQuestion = '比较三种教学方法下数学成绩的差异'
  await chatSend(page, blockedQuestion)
  await waitChatContains(page, '已拦截自动执行', { label: 'Chat 出现「已拦截自动执行」' })
  await waitRequests(page, (reqs) => reqs.length >= 4 && reqs[3].stream === true, 'T101 阻塞方案 Chat 请求被捕获')
  await sleep(900)
  await page.screenshot('07-t101-blocked')

  const messages = await chatMessages(page)
  const blockedMsg = messages.filter((m) => m.role === 'assistant' && m.text.includes('已拦截自动执行')).pop()
  const blockedText = blockedMsg?.text || ''
  runner.check('存在被拦截的 assistant 消息', Boolean(blockedMsg), clipText(messages.map((m) => m.text).join(' || '), 500))
  runner.checkIncludes('消息含「已拦截自动执行」标题', blockedText, '已拦截自动执行')
  runner.checkIncludes('消息说明 R 代码未执行', blockedText, 'R 代码未执行')
  runner.checkIncludes('阻断原因「只能比较 2 个组」', blockedText, '只能比较 2 个组')
  runner.checkIncludes('阻断原因含分组变量「教学方法」与 3 个水平', blockedText, '教学方法')
  runner.checkIncludes('给出 ANOVA 替代建议', blockedText, '单因素方差分析（ANOVA）')
  runner.check('硬阻断消息不出现「了解风险，仍要运行」', !blockedText.includes('了解风险，仍要运行'), clipText(blockedText, 400))
  runner.check('硬阻断消息不出现「已忽略 N 条前提提示」', !/已忽略 \d+ 条前提提示/.test(blockedText), clipText(blockedText, 400))
  runner.check('阻断后步骤卡片仍只有 1 个（未新增 step）', (await page.count('.chat-page .step-card')) === 1, `step cards=${await page.count('.chat-page .step-card')}`)
  runner.check('会话文件 steps 仍为 1（阻断未落 step）', (() => {
    const s = runner.readSession()
    return Array.isArray(s?.steps) && s.steps.length === 1
  })())
  const reqs3 = await mockRequests(page)
  const blockedReq = reqs3[3]
  if (blockedReq) {
    const db = dataOf(blockedReq)
    runner.check('阻塞方案请求已带出上一步骤摘要（此前已执行的分析步骤）', db.full.includes('此前已执行的分析步骤') && db.full.includes('变量=数学成绩, 英语成绩'), clipText(db.full, 400))
    runner.check('阻塞方案请求用户消息正确', lastUserMessage(blockedReq) === blockedQuestion, clipText(lastUserMessage(blockedReq), 120))
  }
  runner.check('阻塞后未产生新的解读请求（请求总数仍为 4）', reqs3.length === 4, `requests=${reqs3.length}`)
  runner.check('阻塞后 R 未执行：会话中不存在 SHOULD_NOT_RUN_BLOCKED 结果', !JSON.stringify(runner.readSession()?.steps || []).includes('SHOULD_NOT_RUN_BLOCKED'))

  /* ══════════════════════════════════════════════════════════════════
   * T100-C：设置页开启预览 2 行 + 自定义敏感列「数学成绩」→ 保存 → 预览/真实请求排除敏感列
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('T100-C. 设置页开启预览 2 行 + 自定义敏感列「数学成绩」→ 保存 → 预览与真实请求')
  await page.ev(() => document.querySelectorAll('.sidebar .nav-item')[4]?.click())
  await page.waitFor(() => {
    const s = document.querySelector('.settings-page')
    return Boolean(s && s.getClientRects().length > 0)
  }, { label: '设置页可见' })
  await sleep(300)

  runner.check('点击「允许数据预览」', await page.clickByText('.settings-page', '允许数据预览', { exact: true }))
  await sleep(250)
  runner.check('点击预览行数「2 行」', await page.clickByText('.settings-page', '2 行', { exact: true }))
  await sleep(250)
  await page.setValue('.settings-page #sharing-sensitive-columns', '数学成绩')
  await sleep(250)
  settingsText = await page.text('.settings-page')
  runner.checkIncludes('选择预览模式后显示生效行数', settingsText, '当前生效：最多发送 2 行原始数据')
  runner.checkIncludes('自定义敏感列生效列表含「学生ID、数学成绩」', settingsText, '学生ID、数学成绩')
  runner.checkIncludes('自定义敏感列提示（精确列名）仍显示', settingsText, '每行一个精确列名（区分大小写）')

  const openSettingsPreview = await page.clickByText('.settings-page', '查看本次将发送给 AI 的内容', { exact: false })
  runner.check('打开设置页预览（未保存的草稿设置）', openSettingsPreview)
  await page.waitFor(
    () => {
      const s = document.querySelector('.settings-page')
      return Boolean(s && [...s.querySelectorAll('pre')].some((e) => e.getClientRects().length > 0 && (e.innerText || '').includes('允许数据预览')))
    },
    { label: '设置页预览更新为开启预览策略' }
  )
  await sleep(250)
  const previewOnSettings = await readPolicyPreview(page, '.settings-page')
  const previewOnSettingsData = previewDataSection(previewOnSettings)
  await page.screenshot('08-t100-settings-preview-on')
  runner.checkIncludes('设置页预览策略「模式：允许数据预览（最多 2 行；敏感列仍会隐藏）」', previewOnSettings, '模式：允许数据预览（最多 2 行；敏感列仍会隐藏）')
  runner.checkIncludes('设置页预览列出自定义敏感列「数学成绩」', previewOnSettings, '自定义敏感列（精确列名）：数学成绩')
  runner.checkIncludes('预览数据上下文含「数据预览（前 2 行；已隐藏 2 个敏感列）」', previewOnSettingsData, '数据预览（前 2 行；已隐藏 2 个敏感列）')
  runner.checkIncludes('预览数据上下文含允许的第 1 行（传统 | 男 | 82 | 160）', previewOnSettingsData, '传统 | 男 | 82 | 160')
  runner.checkIncludes('预览数据上下文含允许的第 2 行（传统 | 男 | 79 | 164）', previewOnSettingsData, '传统 | 男 | 79 | 164')
  runner.check('预览数据上下文不含被隐藏列「学生ID」「数学成绩」', !previewOnSettingsData.includes('学生ID') && !previewOnSettingsData.includes('数学成绩'), clipText(previewOnSettingsData, 600))
  runner.check('预览数据上下文不出现第 3 行（前 2 行限制）', !previewOnSettingsData.includes('女 | 90 | 178'), clipText(previewOnSettingsData, 600))
  runner.check('预览数据上下文不泄露被隐藏列的值（无「| 78 |」数学成绩）', !/\|\s*78\s*\|/.test(previewOnSettingsData), clipText(previewOnSettingsData, 600))

  runner.check('点击「保存 AI 可见数据设置」', await page.clickByText('.settings-page', '保存 AI 可见数据设置', { exact: false }))
  await page.waitFor(
    () => {
      const s = document.querySelector('.settings-page')
      return Boolean(s && (s.innerText || '').includes('✅ 已保存'))
    },
    { label: '策略保存成功提示' }
  )
  const storedPolicy = await page.ev((k) => {
    try {
      return JSON.parse(localStorage.getItem(k) || 'null')
    } catch {
      return null
    }
  }, SHARING_STORAGE_KEY)
  runner.check(
    'localStorage 策略已保存：mode=preview、previewRows=2、sensitiveColumns=[数学成绩]',
    storedPolicy?.mode === 'preview' && storedPolicy?.previewRows === 2 && JSON.stringify(storedPolicy?.sensitiveColumns) === JSON.stringify(['数学成绩']),
    JSON.stringify(storedPolicy)
  )
  await page.clickByText('.settings-page', '收起预览', { exact: false })

  // Chat 侧预览与真实请求
  await page.ev(() => document.querySelectorAll('.sidebar .nav-item')[1]?.click())
  await page.waitFor(() => {
    const c = document.querySelector('.chat-page')
    return Boolean(c && c.getClientRects().length > 0)
  }, { label: 'Chat 页可见' })
  await sleep(300)
  // 打开 Chat 预览
  await page.clickByText('.chat-page', '查看本次将发送给 AI 的内容', { exact: false })
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('pre')].some((e) => e.getClientRects().length > 0 && (e.innerText || '').includes('允许数据预览')))
    },
    { label: 'Chat 预览反映已保存的预览策略' }
  )
  await sleep(250)
  const chatPreviewOn = await readPolicyPreview(page, '.chat-page')
  const chatPreviewOnData = previewDataSection(chatPreviewOn)
  runner.checkIncludes('Chat 预览策略「允许数据预览（最多 2 行）」', chatPreviewOn, '模式：允许数据预览（最多 2 行；敏感列仍会隐藏）')
  runner.checkIncludes('Chat 预览含「自定义敏感列（精确列名）：数学成绩」', chatPreviewOn, '自定义敏感列（精确列名）：数学成绩')
  runner.checkIncludes('Chat 预览数据上下文含允许的 2 行原始数据', chatPreviewOnData, '传统 | 男 | 82 | 160')
  runner.check('Chat 预览数据上下文不含被隐藏列「学生ID」「数学成绩」', !chatPreviewOnData.includes('学生ID') && !chatPreviewOnData.includes('数学成绩'), clipText(chatPreviewOnData, 600))
  await page.screenshot('09-t100-chat-preview-on')
  await page.clickByText('.chat-page', '收起', { exact: true })

  await mockQueueReply(page, 'MOCK_CHAT_PREVIEW: 已按允许预览的策略收到数据。')
  const previewQuestion = '开启预览后请总结数据'
  await chatSend(page, previewQuestion)
  await waitChatContains(page, 'MOCK_CHAT_PREVIEW', { label: '收到开启预览后的 mock 回复' })
  await waitRequests(page, (reqs) => reqs.length >= 5 && reqs[4].stream === true, '开启预览后的 Chat 请求被捕获')
  await sleep(500)
  await page.screenshot('10-t100-preview-on-send')

  const reqs4 = await mockRequests(page)
  const req5 = reqs4[4]
  runner.check('总请求数符合预期：普通 / 有效方案 / 解读 / 阻塞 / 预览后普通 = 5', reqs4.length === 5 && JSON.stringify(reqs4.map((r) => r.stream)) === JSON.stringify([true, true, false, true, true]), JSON.stringify(reqs4.map((r) => r.stream)))
  if (req5) {
    const d5 = dataOf(req5)
    runner.checkIncludes('开启预览后请求 dataContext 含「数据预览（前 2 行；已隐藏 2 个敏感列）」', d5.dataSummary, '数据预览（前 2 行；已隐藏 2 个敏感列）')
    runner.checkIncludes('开启预览后请求 dataContext 含允许的第 1 行（传统 | 男 | 82 | 160）', d5.dataSummary, '传统 | 男 | 82 | 160')
    runner.checkIncludes('开启预览后请求 dataContext 含允许的第 2 行（传统 | 男 | 79 | 164）', d5.dataSummary, '传统 | 男 | 79 | 164')
    runner.check('开启预览后请求数据画像/预览不含被隐藏列「学生ID」「数学成绩」', !d5.dataSummary.includes('学生ID') && !d5.dataSummary.includes('数学成绩'), clipText(d5.dataSummary, 700))
    runner.check('开启预览后请求体不含自动识别标识列「学生ID」', !String(req5.rawBody).includes('学生ID'), 'rawBody 含学生ID')
    runner.check('开启预览后请求数据上下文与 Chat 预览一致（同源）', d5.dataSummary === chatPreviewOnData, `request=${d5.dataSummary.length} chars, preview=${chatPreviewOnData.length} chars`)
    // 有效步骤含自定义敏感列「数学成绩」→ T100 的敏感列策略会把该步骤摘要整体省略，只发一句说明（不泄露列名/参数）
    runner.checkIncludes('开启预览后：涉及敏感列的步骤摘要被省略，仅发「另有 1 个步骤因涉及敏感列未发送摘要」', d5.full, '另有 1 个步骤因涉及敏感列未发送摘要')
    runner.check('开启预览后：dataContext 不再包含被省略步骤的参数（变量=数学成绩）', !d5.full.includes('变量=数学成绩'), clipText(d5.full, 500))
  }
  const finalSession = runner.readSession()
  runner.check('全程 session steps 保持 1 个（阻塞方案未落 step）', Array.isArray(finalSession?.steps) && finalSession.steps.length === 1, `steps=${finalSession?.steps?.length}`)
  runner.check('mock 未捕获任何非 mock.ai 的意外请求', (await mockUnexpected(page)).length === 0, JSON.stringify(await mockUnexpected(page)))
  await page.screenshot('11-t100-final-chat')
}

try {
  await main()
} catch (error) {
  await runner.handleFailure(page, error)
} finally {
  await runner.finish()
}

setTimeout(() => process.exit(process.exitCode || 0), 1500).unref()
