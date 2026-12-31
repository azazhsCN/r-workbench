/**
 * v0.3.8 / T113：T106 会话恢复走查（同一 user-data-dir 二次启动）。
 *
 * 第一次启动（run1）：
 *   加载考试成绩示例 → 向导描述性统计 + 生成直方图（带图的 wizard step，结果页停驻）
 *   → Chat 用 r-plan 有效方案再执行一个描述性统计（chat step + 消息 + 自动解读）
 *   → 等会话文件落盘（steps / messages / wizardStepId / currentPage / dataset）→ 退出。
 * 第二次启动（run2，同一 user-data-dir，不加载数据）：
 *   - 恢复到上次页面（Chat）：显示「已恢复上次会话」banner（含上次数据集名）、
 *     恢复的用户消息 / 助手消息 / 步骤卡片；
 *   - 向导恢复到上次结果页：卡片、三线表、直方图仍在，但因当前无数据标
 *     「数据已变更，请重新分析」+「当前没有可用数据…」；
 *   - 加载同一示例数据（指纹一致）→ Chat / 向导两侧 stale 标记消失；
 *   - 加载不同示例数据（问卷）→ 旧步骤重新标 stale（指纹不一致）；
 *   - 点「清空会话」（stub window.confirm=true）→ 消息/steps/向导结果被清空、banner 消失、
 *     会话文件不含历史内容；API Key / 设置不受影响；刷新后无恢复内容（数据本身不持久化）。
 *
 * 用法：node scripts/shots/verify-restore.mjs [--out dir] [--keep-user-data]
 */
import {
  Runner,
  chatMessages,
  chatSend,
  clipText,
  EGRESS_NOTICE_KEY,
  ensureWizardSelect,
  gotoPage,
  installAiFetchMock,
  loadSample,
  mockQueueReply,
  sleep,
  waitAiConfigured,
  waitRDetected,
  waitWizardResult,
  wizardSelectMethod,
  wizardSelectVars,
  wizardStart
} from './lib/harness.mjs'

const runner = new Runner('verify-restore', process.argv.slice(2))
let page = null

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

const CHAT_QUESTION = '请对数学成绩和英语成绩做描述性统计'

function sessionHasContent(s) {
  if (!s) return false
  const steps = Array.isArray(s.steps) ? s.steps : []
  const messages = Array.isArray(s.messages) ? s.messages : []
  return steps.length === 0 && !messages.some((m) => m && m.id !== 'welcome')
}

async function chatStepInfo(p) {
  return p.ev(() => {
    const cards = [...document.querySelectorAll('.chat-page .step-card')].filter((c) => c.getClientRects().length > 0)
    const card = cards[0]
    if (!card) return { count: 0, summary: '', text: '' }
    return {
      count: cards.length,
      summary: card.querySelector('summary')?.innerText || '',
      text: card.innerText || ''
    }
  })
}

async function wizardStepInfo(p) {
  return p.ev(() => {
    const w = document.querySelector('.wizard-page')
    const cards = [...(w?.querySelectorAll('.step-card') || [])].filter((c) => c.getClientRects().length > 0)
    const card = cards[0]
    if (!card) return { count: 0, summary: '', text: '', figure: false, header: '' }
    const img = card.querySelector('figure img')
    return {
      count: cards.length,
      summary: card.querySelector('summary')?.innerText || '',
      text: card.innerText || '',
      figure: Boolean(img && img.getClientRects().length > 0 && img.complete && img.naturalWidth > 0),
      header: w.querySelector('.page-header')?.innerText || ''
    }
  })
}

async function main() {
  runner.header([
    '覆盖：T106 同一 user-data-dir 二次启动恢复（消息/步骤/向导结果/图）；无数据时 stale 提示；',
    '      加载同一数据指纹匹配 → stale 消失；加载不同数据 → stale 重现；清空会话（含刷新后不恢复、API Key 不受影响）。',
    `本次临时 user-data-dir 将跨两次启动复用：${runner.userDataDir}`
  ])

  /* ══════════════════════════════════════════════════════════════════
   * run1：产生向导步骤（含图）+ Chat 步骤（含消息/解读）并落盘
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('run1：产生向导步骤（含直方图）+ Chat 步骤（含消息与解读）并等待会话落盘')
  page = await runner.launch({ label: 'run1' })
  await runner.prepare(page, { lang: 'zh-CN', ai: true, ackNotice: true })
  await waitAiConfigured(page)
  await waitRDetected(page)
  await installAiFetchMock(page, { interpretReply: 'MOCK_INTERPRETATION: 这是 mock 回复的结果解读。' })

  await loadSample(page, '考试成绩数据')
  await ensureWizardSelect(page)
  await wizardSelectMethod(page, '描述性统计')
  await wizardSelectVars(page, { vars: ['数学成绩', '英语成绩'] })
  await wizardStart(page)
  await waitWizardResult(page)
  const plotClicked = await page.clickByText('.wizard-page .step-card', '直方图', { exact: false })
  runner.check('run1：向导描述性统计已出结果并点击「直方图」', plotClicked)
  await page.waitFor(
    () => {
      const img = document.querySelector('.wizard-page .step-card figure img')
      return Boolean(img && img.getClientRects().length > 0 && img.complete && img.naturalWidth > 0)
    },
    { label: 'run1：直方图 figure img 渲染', timeout: 30000 }
  )
  await sleep(300)
  await page.screenshot('01-run1-wizard-result-with-plot')

  // Chat：r-plan 有效方案 → 自动执行 → 消息 + step + 解读
  await gotoPage(page, 'chat')
  await mockQueueReply(page, validReply)
  await chatSend(page, CHAT_QUESTION)
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('.step-card')].some((card) => card.getClientRects().length > 0 && (card.innerText || '').includes('描述性统计')))
    },
    { label: 'run1：Chat 步骤卡片出现', timeout: 30000 }
  )
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('MOCK_INTERPRETATION'))
    },
    { label: 'run1：Chat 步骤卡片回填 mock 解读', timeout: 20000 }
  )
  await sleep(400)
  await page.screenshot('02-run1-chat-step')

  const saved1 = await runner.waitSession(
    (s) =>
      Array.isArray(s.steps) &&
      s.steps.length === 2 &&
      s.steps[0]?.source === 'wizard' &&
      s.steps[0]?.plots?.length === 1 &&
      s.steps[1]?.source === 'chat' &&
      Boolean(s.steps[1]?.interpretation) &&
      Array.isArray(s.messages) &&
      s.messages.some((m) => m.role === 'user' && String(m.content || '').includes(CHAT_QUESTION)) &&
      typeof s.wizardStepId === 'string' &&
      s.wizardStepId === s.steps[0].id &&
      s.currentPage === 'chat',
    { label: 'run1：会话文件含 2 steps + 消息 + wizardStepId + currentPage=chat', timeout: 12000 }
  )
  const wizardStepId = saved1.wizardStepId
  runner.check('run1：会话保存 2 个步骤（向导 + Chat）', saved1.steps.length === 2, `steps=${saved1.steps.length}`)
  runner.check('run1：向导步骤带 1 张图（step.plots）且 wizardStepId 指向它', saved1.steps[0].plots.length === 1 && wizardStepId === saved1.steps[0].id, `plots=${saved1.steps[0].plots.length}`)
  runner.check('run1：Chat 步骤带解读并记录 planId / 指纹', saved1.steps[1].source === 'chat' && Boolean(saved1.steps[1].interpretation) && /^plan-descriptive-/.test(saved1.steps[1].planId || '') && Boolean(saved1.steps[1].datasetFingerprint), JSON.stringify({ planId: saved1.steps[1].planId, interp: Boolean(saved1.steps[1].interpretation) }))
  runner.check('run1：会话保存用户消息与助手消息', saved1.messages.some((m) => m.role === 'user' && String(m.content || '').includes(CHAT_QUESTION)) && saved1.messages.some((m) => m.role === 'assistant' && String(m.content || '').includes('r-plan')), clipText(JSON.stringify(saved1.messages.map((m) => m.role)), 120))
  runner.check('run1：会话记录上次数据集标识（考试成绩数据.csv）', saved1.dataset?.name === '考试成绩数据.csv' && Boolean(saved1.dataset?.fingerprint), JSON.stringify(saved1.dataset))
  runner.check('run1：会话记录 currentPage=chat', saved1.currentPage === 'chat', String(saved1.currentPage))
  const fingerprint1 = saved1.steps[0].datasetFingerprint
  runner.check('run1：向导与 Chat 步骤数据指纹一致', saved1.steps[0].datasetFingerprint === saved1.steps[1].datasetFingerprint, `${String(fingerprint1).slice(0, 12)} / ${String(saved1.steps[1].datasetFingerprint).slice(0, 12)}`)

  // 等一小会儿，确保消息/步骤的防抖自动保存都已落盘（再退出）
  await sleep(900)
  const savedFinal1 = runner.readSession()
  runner.check('run1：退出前会话文件仍有 2 个步骤（自动保存未丢失）', savedFinal1?.steps?.length === 2, `steps=${savedFinal1?.steps?.length}`)
  await page.screenshot('03-run1-before-exit')
  await runner.stop({ label: 'run1' })
  await sleep(500)

  /* ══════════════════════════════════════════════════════════════════
   * run2：同一 user-data-dir 重启 → 恢复 + stale + 清空
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('run2：同一 user-data-dir 二次启动 → Chat/向导恢复内容，无数据时 stale')
  page = await runner.launch({ label: 'run2' })
  // 不调用 prepare（不重设语言/不清存储）；等待会话恢复完成
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('已恢复上次会话'))
    },
    { label: 'run2：Chat 页出现「已恢复上次会话」banner', timeout: 20000 }
  )
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('.step-card')].some((card) => card.getClientRects().length > 0))
    },
    { label: 'run2：Chat 恢复步骤卡片', timeout: 15000 }
  )
  await sleep(500)
  await page.screenshot('04-run2-chat-restored-stale')

  runner.check('run2：恢复到上次页面 Chat', await page.isVisible('.chat-page'))
  const chatText2 = await page.text('.chat-page')
  runner.checkIncludes('run2：banner「已恢复上次会话」', chatText2, '已恢复上次会话')
  runner.checkIncludes('run2：banner 显示上次数据集「考试成绩数据.csv」', chatText2, '上次数据集：考试成绩数据.csv')
  runner.checkIncludes('run2：banner 有「清空会话」按钮', chatText2, '清空会话')
  const msgs2 = await chatMessages(page)
  runner.check('run2：恢复用户消息与助手消息（3 条：欢迎 + 提问 + 回复）', msgs2.length === 3 && msgs2.some((m) => m.role === 'user' && m.text.includes(CHAT_QUESTION)) && msgs2.some((m) => m.role === 'assistant' && m.text.includes('描述性统计')), `messages=${msgs2.length}`)
  const chatInfo2 = await chatStepInfo(page)
  runner.check('run2：Chat 恢复 1 个步骤卡片', chatInfo2.count === 1, `count=${chatInfo2.count}`)
  runner.checkIncludes('run2：Chat 恢复卡片方法「描述性统计」', chatInfo2.summary, '描述性统计')
  runner.checkIncludes('run2：Chat 恢复卡片「执行成功」「完成」「前提校验已通过」', chatInfo2.summary, '前提校验已通过')
  runner.checkIncludes('run2：Chat 恢复卡片含三线表', chatInfo2.text, '描述性统计结果')
  runner.checkIncludes('run2：Chat 恢复卡片含 AI 解读', chatInfo2.text, 'MOCK_INTERPRETATION')
  runner.checkIncludes('run2：无数据时 Chat 卡片标「数据已变更，请重新分析」', chatInfo2.summary, '数据已变更，请重新分析')
  runner.checkIncludes('run2：无数据时 Chat 卡片说明「当前没有可用数据…」', chatInfo2.text, '当前没有可用数据，无法确认该步骤是否仍然有效')

  // 向导：应恢复到上次结果页（卡片 / 表 / 图 + stale）
  await gotoPage(page, 'wizard')
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      return Boolean(w && [...w.querySelectorAll('.step-card')].some((c) => c.getClientRects().length > 0))
    },
    { label: 'run2：向导恢复结果页步骤卡片', timeout: 15000 }
  )
  await sleep(600)
  await page.screenshot('05-run2-wizard-restored-stale')
  const wizInfo2 = await wizardStepInfo(page)
  runner.check('run2：向导恢复到「分析结果」页', wizInfo2.header.includes('分析结果'), clipText(wizInfo2.header, 120))
  runner.checkIncludes('run2：向导恢复卡片标题「描述性统计」', wizInfo2.summary, '描述性统计')
  runner.checkIncludes('run2：向导恢复卡片「执行成功」「完成」「前提校验已通过」', wizInfo2.summary, '前提校验已通过')
  runner.check('run2：向导恢复卡片保留三线表', wizInfo2.text.includes('描述性统计结果') && wizInfo2.text.includes('数学成绩'), clipText(wizInfo2.text, 200))
  runner.check('run2：向导恢复卡片保留直方图（figure img 解码成功）', wizInfo2.figure === true)
  runner.checkIncludes('run2：无数据时向导卡片标「数据已变更，请重新分析」', wizInfo2.summary, '数据已变更，请重新分析')
  runner.checkIncludes('run2：无数据时向导卡片说明「当前没有可用数据…」', wizInfo2.text, '当前没有可用数据，无法确认该步骤是否仍然有效')

  /* ── 加载同一示例数据：指纹匹配 → stale 消失 ───────────────────── */
  runner.section('run2：加载同一示例数据（指纹一致）→ Chat / 向导 stale 标记消失')
  await loadSample(page, '考试成绩数据')
  // loadSample 后仍在向导（上次结果页），等待 stale 标记消失
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      const card = w && [...w.querySelectorAll('.step-card')].find((c) => c.getClientRects().length > 0)
      return Boolean(card && !(card.querySelector('summary')?.innerText || '').includes('数据已变更'))
    },
    { label: 'run2：加载同数据后向导 stale 消失', timeout: 15000 }
  )
  await sleep(500)
  await page.screenshot('06-run2-same-data-wizard-fresh')
  const wizInfo3 = await wizardStepInfo(page)
  runner.check('run2：加载同数据后向导 stale 徽标消失', !wizInfo3.summary.includes('数据已变更，请重新分析'), clipText(wizInfo3.summary, 200))
  runner.check('run2：加载同数据后向导正文无「当前没有可用数据」提示', !wizInfo3.text.includes('当前没有可用数据'), clipText(wizInfo3.text, 200))
  runner.checkIncludes('run2：加载同数据后向导仍显示「前提校验已通过」与表/图', wizInfo3.summary, '前提校验已通过')
  runner.check('run2：加载同数据后向导卡片仍有表与直方图', wizInfo3.text.includes('描述性统计结果') && wizInfo3.figure === true)

  await gotoPage(page, 'chat')
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      const card = c && [...c.querySelectorAll('.step-card')].find((x) => x.getClientRects().length > 0)
      return Boolean(card && !(card.querySelector('summary')?.innerText || '').includes('数据已变更'))
    },
    { label: 'run2：加载同数据后 Chat stale 消失', timeout: 15000 }
  )
  await sleep(400)
  await page.screenshot('07-run2-same-data-chat-fresh')
  const chatInfo3 = await chatStepInfo(page)
  runner.check('run2：加载同数据后 Chat stale 徽标消失', !chatInfo3.summary.includes('数据已变更，请重新分析'), clipText(chatInfo3.summary, 200))
  runner.check('run2：加载同数据后 Chat 正文无「当前没有可用数据」提示', !chatInfo3.text.includes('当前没有可用数据'), clipText(chatInfo3.text, 200))
  runner.checkIncludes('run2：加载同数据后 banner 仍在（恢复提示保留直到清空）', await page.text('.chat-page'), '已恢复上次会话')
  const savedAfterReload = runner.readSession()
  runner.check('run2：加载同数据后会话仍保存 2 个步骤', savedAfterReload?.steps?.length === 2, `steps=${savedAfterReload?.steps?.length}`)

  /* ── 加载不同示例数据：指纹不一致 → stale 重新出现 ─────────────── */
  runner.section('run2：加载不同示例数据（问卷）→ 旧步骤重新标 stale')
  await loadSample(page, '问卷调查数据')
  await page.waitFor(
    () => {
      const w = document.querySelector('.wizard-page')
      const card = w && [...w.querySelectorAll('.step-card')].find((c) => c.getClientRects().length > 0)
      return Boolean(card && (card.querySelector('summary')?.innerText || '').includes('数据已变更'))
    },
    { label: 'run2：加载不同数据后向导重新标 stale', timeout: 15000 }
  )
  await sleep(400)
  await page.screenshot('08-run2-different-data-wizard-stale')
  const wizInfo4 = await wizardStepInfo(page)
  runner.checkIncludes('run2：加载不同数据后向导卡片重新标「数据已变更，请重新分析」', wizInfo4.summary, '数据已变更，请重新分析')
  runner.check('run2：加载不同数据后向导卡片仍有旧表（不丢历史）', wizInfo4.text.includes('描述性统计结果'), clipText(wizInfo4.text, 200))

  /* ── 清空会话 ───────────────────────────────────────────────────── */
  runner.section('run2：点「清空会话」（confirm=true）→ 消息/steps/向导结果清空；API Key 保留')
  await gotoPage(page, 'chat')
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && [...c.querySelectorAll('.step-card')].some((x) => x.getClientRects().length > 0))
    },
    { label: 'run2：清空前 Chat 卡片可见' }
  )
  await page.ev(() => {
    window.__rwbConfirmCalls = []
    window.confirm = (msg) => {
      window.__rwbConfirmCalls.push(String(msg))
      return true
    }
  })
  const clearClicked = await page.clickByText('.chat-page', '清空会话', { exact: false })
  runner.check('run2：点击 banner 的「清空会话」', clearClicked)
  await page.waitForAbsent(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('已恢复上次会话'))
    },
    { label: 'run2：清空后 banner 消失' }
  )
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      const w = document.querySelector('.wizard-page')
      return Boolean(
        c &&
          c.querySelectorAll('.step-card').length === 0 &&
          w &&
          w.querySelectorAll('.step-card').length === 0 &&
          w.querySelectorAll('.wizard-card').length > 0
      )
    },
    { label: 'run2：清空后 Chat/向导步骤清空、向导回到选择方法' }
  )
  await sleep(700)
  await page.screenshot('09-run2-cleared')
  const confirmCalls = await page.ev(() => window.__rwbConfirmCalls || [])
  runner.check('run2：清空会话前弹出确认文案', confirmCalls.length >= 1 && String(confirmCalls[confirmCalls.length - 1]).includes('确定清空当前会话'), clipText(JSON.stringify(confirmCalls), 200))
  const clearedMsgs = await chatMessages(page)
  runner.check('run2：清空后 Chat 只剩欢迎消息', clearedMsgs.length === 1 && clearedMsgs[0].role === 'assistant' && clearedMsgs[0].text.includes('AI 数据分析助手'), `messages=${clearedMsgs.length}`)
  runner.check('run2：清空后 Chat 无用户消息', !clearedMsgs.some((m) => m.role === 'user'))
  const clearedChatInfo = await chatStepInfo(page)
  runner.check('run2：清空后 Chat 无步骤卡片', clearedChatInfo.count === 0, `count=${clearedChatInfo.count}`)
  const clearedWizardCards = await page.count('.wizard-page .wizard-card', { visibleOnly: false })
  runner.check('run2：清空后向导回到「选择方法」（24 张方法卡片）', clearedWizardCards === 24, `cards=${clearedWizardCards}`)
  const clearText = await page.text('.chat-page')
  runner.check('run2：清空后 Chat 不再显示恢复 banner / 清空按钮', !clearText.includes('已恢复上次会话') && !clearText.includes('清空会话'))
  // 会话文件：主进程已清空；Chat/Steps 的自动保存随后可能重写「空会话」（无步骤、无非欢迎消息）
  let sessionAfterClear = runner.readSession()
  const clearDeadline = Date.now() + 6000
  while (Date.now() < clearDeadline) {
    sessionAfterClear = runner.readSession()
    if (sessionAfterClear === null || sessionHasContent(sessionAfterClear)) break
    await sleep(200)
  }
  runner.check(
    'run2：清空后会话文件无历史步骤/消息（文件被删除或仅剩空欢迎语）',
    sessionAfterClear === null || sessionHasContent(sessionAfterClear),
    clipText(JSON.stringify({ steps: sessionAfterClear?.steps?.length, messages: sessionAfterClear?.messages?.length }), 200)
  )
  runner.check('run2：清空后向导 wizardStepId 不再指向旧步骤', !sessionAfterClear || sessionAfterClear.wizardStepId == null || !String(sessionAfterClear.wizardStepId).length, String(sessionAfterClear?.wizardStepId))

  // 清空会话不影响 API Key / 语言设置
  const keyAfterClear = await page.ev(async () => await window.api.config.loadApiKey('openai'))
  runner.check('run2：清空会话后 API Key 仍保留（不误删配置）', keyAfterClear === 'sk-mock-key')
  runner.check('run2：清空会话后语言设置仍为 zh-CN', (await page.ev(() => localStorage.getItem('rworkbench_language'))) === 'zh-CN')
  runner.check('run2：清空会话后告知确认标记仍保留', (await page.ev((k) => {
    try {
      return JSON.parse(localStorage.getItem(k) || 'null')?.acknowledged === true
    } catch {
      return false
    }
  }, EGRESS_NOTICE_KEY)) === true)

  /* ── 刷新：无恢复内容；数据本身不持久化 ─────────────────────────── */
  runner.section('run2：刷新页面 → 默认回到欢迎页、无恢复内容（数据不持久化）')
  await page.reload()
  await page.waitFor(() => {
    const w = document.querySelector('.welcome-page')
    return Boolean(w && w.getClientRects().length > 0)
  }, { label: 'run2：刷新后默认回到欢迎页', timeout: 20000 })
  await sleep(1200)
  await page.screenshot('10-run2-after-reload')
  const welcomeAfterReload = await page.text('.welcome-page')
  runner.check('run2：刷新后默认停在欢迎页（清空快照后 currentPage 回默认 welcome）', welcomeAfterReload.includes('R Workbench') || welcomeAfterReload.includes('示例数据'), clipText(welcomeAfterReload, 160))
  await gotoPage(page, 'chat')
  await sleep(600)
  const afterReloadText = await page.text('.chat-page')
  runner.check('run2：刷新后不再出现恢复 banner', !afterReloadText.includes('已恢复上次会话') && !afterReloadText.includes('清空会话'))
  const msgsAfterReload = await chatMessages(page)
  runner.check('run2：刷新后 Chat 只有欢迎消息（无历史）', msgsAfterReload.length === 1 && !msgsAfterReload.some((m) => m.role === 'user'), `messages=${msgsAfterReload.length}`)
  runner.check('run2：刷新后无步骤卡片（Chat）', (await page.count('.chat-page .step-card')) === 0)
  runner.check('run2：刷新后无步骤卡片（向导）', (await page.count('.wizard-page .step-card', { visibleOnly: false })) === 0)
  runner.checkIncludes('run2：刷新后数据未恢复（Chat 状态栏数据未加载，符合「数据不持久化」）', afterReloadText, '数据: ❌ 未加载')
  runner.check('run2：刷新后向导回到选择方法（24 张卡片）', (await page.count('.wizard-page .wizard-card', { visibleOnly: false })) === 24)
  await gotoPage(page, 'wizard')
  await sleep(300)
  await page.screenshot('11-run2-after-reload-wizard-select')
  const wizardTextAfterReload = await page.text('.wizard-page')
  runner.checkIncludes('run2：刷新后向导页提示需先导入数据（无恢复结果）', wizardTextAfterReload, '请先在「数据管理」页面导入数据后再进行分析')
  runner.check('run2：刷新后会话文件仍无历史步骤/消息', (() => {
    const s = runner.readSession()
    return s === null || sessionHasContent(s)
  })())
}

try {
  await main()
} catch (error) {
  await runner.handleFailure(page, error)
} finally {
  await runner.finish()
}

setTimeout(() => process.exit(process.exitCode || 0), 1500).unref()
