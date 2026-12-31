/**
 * v0.3.8 / T113：T105 走查 —— Chat 高危 R 代码护栏（取消 / 允许本次运行）+ 长任务「停止 R」取消。
 *
 * 真实 Electron + CDP；AI 回复由页面内 fetch mock 给出（不联网、不写真实 Key）。
 * 首次外发告知在 T100 专用脚本验证；本脚本预置确认标记以聚焦 T105。
 *
 * 覆盖：
 *   A. 护栏取消：mock 返回 `{"method":"unknown"}` + `setwd("..")` 代码
 *      → 自动执行被 guard 拦（R 未运行）→ 消息出现「这段 R 代码包含高风险操作」+ 命中规则/证据
 *      + 「允许本次运行」「取消」；无步骤卡片、会话无 step、输出不含代码中的标记；
 *      点「取消」→ 风险面板收起、仍不执行、仍无 step。
 *   B. 护栏允许：再次发送同代码 → 点「允许本次运行」→ R 成功执行 → 步骤卡片出现
 *      （未知方法 / 执行成功 / 未评估 / 未做前提校验），原始输出含 GUARD_ALLOWED_OK；
 *      step 记录 method=unknown、precheck 未校验（不伪装通过）。
 *   C. R 取消：mock 返回 `{"method":"unknown"}` + `Sys.sleep(30)` 长任务 → 自动执行 →
 *      点消息区「停止 R」→ 约数秒内（远小于 30s）步骤卡片出现「已取消」（不是执行失败），
 *      卡片不渲染红色「错误」区（T113 走查发现、Lead 已修）、不显示错误标题/原始输出折叠；
 *      无残留 Rscript 进程，输出不含任务结束标记。
 *
 * 用法：node scripts/shots/verify-r-guard-cancel.mjs [--out dir] [--keep-user-data]
 */
import { spawnSync } from 'node:child_process'
import {
  Runner,
  chatMessages,
  chatSend,
  clipText,
  installAiFetchMock,
  lastUserMessage,
  loadSample,
  mockQueueReply,
  mockRequests,
  mockUnexpected,
  sleep,
  waitAiConfigured,
  waitChatContains,
  waitRDetected
} from './lib/harness.mjs'

const runner = new Runner('verify-r-guard-cancel', process.argv.slice(2))
let page = null

/** 统计系统里 Rscript 进程数（R 取消后应回到基线；取不到返回 -1 跳过断言） */
function countRscriptProcesses() {
  try {
    if (process.platform === 'win32') {
      const out = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Rscript.exe', '/NH'], {
        encoding: 'utf8',
        windowsHide: true
      }).stdout || ''
      return (out.match(/Rscript\.exe/gi) || []).length
    }
    const out = spawnSync('pgrep', ['-fc', 'Rscript'], { encoding: 'utf8' }).stdout || ''
    return Number(out.trim()) || 0
  } catch {
    return -1
  }
}

async function waitRscriptAtMost(limit, { timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout
  let count = countRscriptProcesses()
  while (Date.now() < deadline && count > limit) {
    await sleep(250)
    count = countRscriptProcesses()
  }
  return count
}

const lastVisibleCard = () =>
  page.ev(() => {
    const cards = [...document.querySelectorAll('.chat-page .step-card')].filter((c) => c.getClientRects().length > 0)
    const card = cards[cards.length - 1]
    if (!card) return { summary: '', text: '' }
    return { summary: card.querySelector('summary')?.innerText || '', text: card.innerText || '' }
  })

async function expandLastCardRawOutput() {
  await page.ev(() => {
    const cards = [...document.querySelectorAll('.chat-page .step-card')].filter((c) => c.getClientRects().length > 0)
    const card = cards[cards.length - 1]
    const details = [...(card?.querySelectorAll('details') || [])].find((d) =>
      (d.querySelector('summary')?.innerText || '').includes('原始 R 输出')
    )
    if (details) details.open = true
  })
  await sleep(200)
  return page.ev(() => {
    const cards = [...document.querySelectorAll('.chat-page .step-card')].filter((c) => c.getClientRects().length > 0)
    const card = cards[cards.length - 1]
    const details = [...(card?.querySelectorAll('details') || [])].find((d) =>
      (d.querySelector('summary')?.innerText || '').includes('原始 R 输出')
    )
    return details ? details.innerText || '' : ''
  })
}

async function main() {
  runner.header([
    '覆盖：T105 高危 R 代码护栏（取消不执行 / 允许本次后执行）；T105 长任务「停止 R」（已取消，非失败）。',
    'AI 走页面内 fetch mock；首次外发告知已预置确认（T100 由 verify-ai-mock.mjs 专门验证）。'
  ])

  page = await runner.launch({ label: 'main' })
  await runner.prepare(page, { lang: 'zh-CN', ai: true, ackNotice: true })
  await waitAiConfigured(page)
  await waitRDetected(page)
  await installAiFetchMock(page, { interpretReply: 'MOCK_INTERPRETATION: 不应被调用（本脚本无结果表）。' })

  const chatStatus = await page.ev(() => document.querySelector('.chat-page')?.textContent || '')
  runner.checkIncludes('Chat 状态栏显示 AI 已配置', chatStatus, '✅ 已配置')
  runner.checkIncludes('Chat 状态栏显示 R 已检测', chatStatus, '✅ R 4.')
  runner.check('已预置告知确认标记（跳过首次告知）', (await page.ev(() => {
    try {
      return JSON.parse(localStorage.getItem('rworkbench_model_egress_notice_v1') || 'null')?.acknowledged === true
    } catch {
      return false
    }
  })) === true)

  await loadSample(page, '考试成绩数据')
  await page.ev(() => document.querySelectorAll('.sidebar .nav-item')[1]?.click())
  await page.waitFor(() => {
    const c = document.querySelector('.chat-page')
    return Boolean(c && c.getClientRects().length > 0)
  }, { label: 'Chat 页可见' })
  await sleep(350)

  /* ══════════════════════════════════════════════════════════════════
   * A. 护栏：取消不执行
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('A. T105 高危代码护栏：取消 → R 未执行、不生成 step')
  const guardReply = [
    '这段自定义代码需要切换工作目录，请核对后再决定是否运行。',
    '',
    '```r-plan',
    '{"method":"unknown"}',
    '```',
    '',
    '```r-execute',
    'setwd("..")',
    'cat(paste0("GUARD_", "ALLOWED_OK|1"), "\\n")',
    '```'
  ].join('\n')
  await mockQueueReply(page, guardReply)
  await chatSend(page, '请帮我运行一段需要切换工作目录的 R 代码')
  await waitChatContains(page, '这段 R 代码包含高风险操作', { label: '出现 T105 护栏风险面板', timeout: 20000 })
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('允许本次运行'))
    },
    { label: '护栏面板出现「允许本次运行」' }
  )
  await sleep(500)
  await page.screenshot('01-t105-guard-blocked')

  const guardMessages1 = await chatMessages(page)
  const guardMsg1 = guardMessages1.filter((m) => m.role === 'assistant' && m.text.includes('这段 R 代码包含高风险操作')).pop()
  const guardText1 = guardMsg1?.text || ''
  runner.checkIncludes('护栏标题「这段 R 代码包含高风险操作」', guardText1, '这段 R 代码包含高风险操作')
  runner.checkIncludes('护栏说明默认不会自动执行', guardText1, '默认不会自动执行')
  runner.checkIncludes('命中规则含「切换工作目录」（setwd）', guardText1, '切换工作目录')
  runner.checkIncludes('命中证据含 setwd(.', guardText1, 'setwd')
  runner.checkIncludes('提供「允许本次运行」按钮', guardText1, '允许本次运行')
  runner.checkIncludes('提供「取消」按钮', guardText1, '取消')
  runner.check('护栏拦住后未生成步骤卡片', (await page.count('.chat-page .step-card')) === 0, `step cards=${await page.count('.chat-page .step-card')}`)
  // 代码里用 paste0 拆开标记：显示出来的 R 代码不含 GUARD_ALLOWED_OK；若 R 被执行，只有输出/原始输出会含该标记
  runner.check('R 未执行：聊天文本不含运行输出标记 GUARD_ALLOWED_OK', (await page.text('.chat-page')).includes('GUARD_ALLOWED_OK') === false)

  // 点「取消」→ 风险面板收起、R 仍未执行
  const cancelGuardClicked = await page.clickByText('.chat-page', '取消', { exact: true })
  runner.check('点击护栏面板「取消」', cancelGuardClicked)
  await page.waitForAbsent(
    () => {
      const c = document.querySelector('.chat-page')
      return Boolean(c && (c.innerText || '').includes('这段 R 代码包含高风险操作'))
    },
    { label: '取消后风险面板收起' }
  )
  await sleep(900)
  await page.screenshot('02-t105-guard-cancelled')
  const guardAfterCancel = await page.text('.chat-page')
  runner.check('取消后风险面板消失（含「允许本次运行」）', !guardAfterCancel.includes('允许本次运行') && !guardAfterCancel.includes('这段 R 代码包含高风险操作'))
  runner.check('取消后仍无步骤卡片', (await page.count('.chat-page .step-card')) === 0)
  runner.check('取消后 R 仍未执行（无 GUARD_ALLOWED_OK）', !guardAfterCancel.includes('GUARD_ALLOWED_OK'))
  runner.check('取消后代码块仍可见（用户可稍后手动执行/核对）', guardAfterCancel.includes('setwd("..")') && guardAfterCancel.includes('执行代码'))
  const sessionAfterGuardCancel = runner.readSession()
  runner.check('取消后会话 steps 为空（未落 step）', Array.isArray(sessionAfterGuardCancel?.steps) && sessionAfterGuardCancel.steps.length === 0, `steps=${sessionAfterGuardCancel?.steps?.length}`)
  const reqs1 = await mockRequests(page)
  runner.check('护栏拦截阶段仅 1 个 AI 请求（未触发解读/重试）', reqs1.length === 1 && reqs1[0].stream === true, JSON.stringify(reqs1.map((r) => r.stream)))

  /* ══════════════════════════════════════════════════════════════════
   * B. 护栏：允许本次运行 → R 成功执行 → step
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('B. T105 高危代码护栏：允许本次运行 → 执行 → 步骤卡片（未做前提校验）')
  await mockQueueReply(page, guardReply)
  await chatSend(page, '再试一次，这次我会确认风险')
  await waitChatContains(page, '允许本次运行', { label: '再次出现护栏面板' })
  await waitChatContains(page, '这段 R 代码包含高风险操作', { label: '再次出现护栏标题' })
  const allowClicked = await page.clickByText('.chat-page', '允许本次运行', { exact: false })
  runner.check('点击「允许本次运行」', allowClicked)
  try {
    await page.waitFor(
      () => {
        const c = document.querySelector('.chat-page')
        return Boolean(c && [...c.querySelectorAll('.step-card')].some((card) => card.getClientRects().length > 0 && (card.innerText || '').includes('未知方法')))
      },
      { label: '允许后生成 R 步骤卡片', timeout: 30000 }
    )
  } catch (error) {
    runner.check('允许本次运行后 R 执行并生成步骤卡片', false, error.message)
  }
  await sleep(500)
  await page.screenshot('03-t105-guard-allowed')

  runner.check('允许后仅新增 1 个步骤卡片', (await page.count('.chat-page .step-card')) === 1, `step cards=${await page.count('.chat-page .step-card')}`)
  const allowedCard = await lastVisibleCard()
  runner.checkIncludes('步骤卡片方法为「未知方法」', allowedCard.summary, '未知方法')
  runner.checkIncludes('步骤卡片来源「AI 对话」', allowedCard.summary, 'AI 对话')
  runner.checkIncludes('步骤卡片「执行成功」', allowedCard.summary, '执行成功')
  runner.checkIncludes('T102 状态徽标为「未评估」（未知方法无契约）', allowedCard.summary, '未评估')
  runner.checkIncludes('T101 前提徽标「未做前提校验」（不伪装通过）', allowedCard.summary, '未做前提校验')
  runner.checkIncludes('卡片正文说明未做前提校验（这不代表前提已满足）', allowedCard.text, '这不代表前提已满足')
  runner.checkIncludes('卡片正文说明未声明可识别的分析方法', allowedCard.text, '未声明可识别的分析方法')
  runner.check('允许执行后风险面板已收起', !allowedCard.text.includes('这段 R 代码包含高风险操作') && !(await page.text('.chat-page')).includes('允许本次运行'))
  const allowedRaw = await expandLastCardRawOutput()
  runner.checkIncludes('原始 R 输出含代码执行标记 GUARD_ALLOWED_OK|1（R 确实运行了）', allowedRaw, 'GUARD_ALLOWED_OK|1')

  const sessionAfterAllow = await runner.waitSession((s) => Array.isArray(s.steps) && s.steps.length === 1, {
    label: '会话记录允许执行后的 chat step'
  })
  const allowedStep = sessionAfterAllow.steps[0]
  runner.check('允许执行的 step.source=chat、method=unknown', allowedStep.source === 'chat' && allowedStep.method === 'unknown', JSON.stringify({ source: allowedStep.source, method: allowedStep.method }))
  runner.check('step.planId 形如 plan-unknown-*', /^plan-unknown-/.test(allowedStep.planId || ''), String(allowedStep.planId))
  runner.check('step.precheck 记录为未校验（methodKnown=false, checked=false, passed=false）', allowedStep.precheck?.methodKnown === false && allowedStep.precheck?.checked === false && allowedStep.precheck?.passed === false, JSON.stringify(allowedStep.precheck))
  runner.check('step.success=true 且 result 含 GUARD_ALLOWED_OK', allowedStep.success === true && String(allowedStep.result || '').includes('GUARD_ALLOWED_OK'), clipText(String(allowedStep.result || ''), 160))
  runner.check('step.rCode 保留原始代码（含 setwd）', String(allowedStep.rCode || '').includes('setwd("..")'))

  /* ══════════════════════════════════════════════════════════════════
   * C. R 取消：Sys.sleep(30) 长任务 → 停止 R → 已取消（非失败）
   * ══════════════════════════════════════════════════════════════════ */
  runner.section('C. T105 长任务「停止 R」：Sys.sleep(30) → 已取消（不是失败），R 进程结束')
  const cancelReply = [
    '下面运行一个需要较长时间的自定义 R 任务（约 30 秒），可随时停止。',
    '',
    '```r-plan',
    '{"method":"unknown"}',
    '```',
    '',
    '```r-execute',
    'cat(paste0("CANCEL_", "STARTED|1"), "\\n")',
    'Sys.sleep(30)',
    'cat(paste0("CANCEL_", "FINISHED|1"), "\\n")',
    '```'
  ].join('\n')
  const rBaseline = countRscriptProcesses()
  console.log(`  （停止前 Rscript 进程数基线：${rBaseline}）`)
  await mockQueueReply(page, cancelReply)
  const tSend = Date.now()
  await chatSend(page, '请运行一个 30 秒的长任务，然后我会停止它')
  await page.waitFor(
    () => {
      const c = document.querySelector('.chat-page')
      if (!c) return false
      return [...c.querySelectorAll('button')].some((b) => b.getClientRects().length > 0 && (b.innerText || '').includes('停止 R'))
    },
    { label: '长任务运行中显示「停止 R」按钮', timeout: 20000 }
  )
  await sleep(600) // 让 R 真正跑起来（Sys.sleep(30) 保证仍在运行）
  await page.screenshot('04-t105-long-task-running')
  const runningText = await page.text('.chat-page')
  runner.checkIncludes('长任务消息显示执行中（⏳ 执行中...）', runningText, '执行中')
  runner.check('长任务运行期间尚未生成新 step（仍为 1 个）', (await page.count('.chat-page .step-card')) === 1)
  runner.checkIncludes('运行中的消息区提供「停止 R」按钮', runningText, '停止 R')

  const tStop = Date.now()
  const stopClicked = await page.clickByText('.chat-page', '停止 R', { exact: false })
  runner.check('点击「停止 R」', stopClicked)
  let cancelLatencyMs = -1
  try {
    await page.waitFor(
      () => {
        const c = document.querySelector('.chat-page')
        return Boolean(c && [...c.querySelectorAll('.step-card')].filter((card) => card.getClientRects().length > 0).length >= 2)
      },
      { label: '取消后生成「已取消」步骤卡片', timeout: 12000 }
    )
    cancelLatencyMs = Date.now() - tStop
  } catch (error) {
    runner.check('停止 R 后生成步骤卡片', false, error.message)
  }
  await sleep(900)
  await page.screenshot('05-t105-cancelled-step')
  runner.check('停止 R 后远快于 30s 任务结束（< 10s）', cancelLatencyMs >= 0 && cancelLatencyMs < 10000, `点击停止 → 卡片出现 ${cancelLatencyMs}ms（自发送起 ${Date.now() - tSend}ms）`)

  const cancelledCard = await lastVisibleCard()
  runner.checkIncludes('取消步骤卡片方法为「未知方法」', cancelledCard.summary, '未知方法')
  runner.checkIncludes('取消步骤卡片执行状态为「已取消」', cancelledCard.summary, '已取消')
  runner.check('取消步骤卡片不显示「执行失败」', !cancelledCard.summary.includes('执行失败') && !cancelledCard.text.includes('执行失败'), clipText(cancelledCard.summary, 300))
  runner.check('取消步骤卡片不显示 T102 诊断状态徽标（已取消不参与完成度评估）', !/完成（|未评估/.test(cancelledCard.summary), clipText(cancelledCard.summary, 300))
  // T113 走查发现、Lead 已修：取消不是失败——卡片不再渲染红色「错误」区（也不再把占位 errors 当原始输出）
  runner.check('取消步骤卡片不出现红色「错误」区 / 错误标题', !cancelledCard.text.includes('错误'), clipText(cancelledCard.text, 400))
  runner.check('取消步骤卡片不显示「原始 R 输出」折叠（占位 errors 不当原始输出）', !cancelledCard.text.includes('原始 R 输出'))
  runner.checkIncludes('取消步骤卡片仍标注「未做前提校验」', cancelledCard.summary, '未做前提校验')
  runner.check('取消后聊天页不再显示「停止 R」/「执行中」', !(await page.text('.chat-page')).includes('停止 R') && !(await page.text('.chat-page')).includes('执行中'))
  const cancelText = await page.text('.chat-page')
  runner.check('取消后未出现任务结束标记 CANCEL_FINISHED（30s 任务确实被中止）', !cancelText.includes('CANCEL_FINISHED'))
  const cancelRaw = await expandLastCardRawOutput()
  runner.check('取消步骤原始输出不含 CANCEL_FINISHED', !cancelRaw.includes('CANCEL_FINISHED'), clipText(cancelRaw, 300))

  const sessionAfterCancel = await runner.waitSession(
    (s) => Array.isArray(s.steps) && s.steps.length === 2 && s.steps[1]?.cancelled === true,
    { label: '会话记录已取消的 step（cancelled=true）' }
  )
  const cancelledStep = sessionAfterCancel.steps[1]
  runner.check('step.cancelled=true 且 success=false（取消不是成功执行）', cancelledStep.cancelled === true && cancelledStep.success === false, JSON.stringify({ cancelled: cancelledStep.cancelled, success: cancelledStep.success }))
  runner.check('step.method=unknown，precheck 未校验', cancelledStep.method === 'unknown' && cancelledStep.precheck?.methodKnown === false && cancelledStep.precheck?.checked === false, JSON.stringify({ method: cancelledStep.method, precheck: cancelledStep.precheck }))
  runner.check('step.result 不含 CANCEL_FINISHED', !String(cancelledStep.result || '').includes('CANCEL_FINISHED'), clipText(String(cancelledStep.result || ''), 160))
  // main/RService 契约未改：取消时仍返回 errors:['已取消']；UI（AnalysisStepCard）对 cancelled 不渲染错误区。
  runner.check(
    '取消步骤的 errors 保留契约值 ["已取消"]（不夹带 R 报错/堆栈）',
    Array.isArray(cancelledStep.errors) && cancelledStep.errors.length === 1 && cancelledStep.errors[0] === '已取消',
    JSON.stringify(cancelledStep.errors)
  )

  // R 进程结束确认：等进程数回落到基线（Windows 数 Rscript.exe；Linux 用 pgrep）
  const afterRCount = await waitRscriptAtMost(rBaseline, { timeout: 8000 })
  console.log(`  （取消后 Rscript 进程数：${afterRCount}，基线 ${rBaseline}）`)
  await sleep(1200)
  const laterText = await page.text('.chat-page')
  runner.check('取消 1.2s 后未出现延迟完成/迟到的 step', !laterText.includes('CANCEL_FINISHED') && (await page.count('.chat-page .step-card')) === 2)
  runner.check(
    '取消后无残留 Rscript 进程（≤ 基线；取不到进程列表时跳过）',
    afterRCount < 0 || rBaseline < 0 || afterRCount <= rBaseline,
    `after=${afterRCount}, baseline=${rBaseline}`
  )

  const reqsFinal = await mockRequests(page)
  runner.check('T105 全程共 3 个流式 Chat 请求（取消 → 允许 → 长任务），无多余解读请求', reqsFinal.length === 3 && reqsFinal.every((r) => r.stream === true), JSON.stringify(reqsFinal.map((r) => r.stream)))
  runner.check('每次请求都带最新用户消息', reqsFinal.map((r) => lastUserMessage(r)).every((q) => q.length > 0), clipText(JSON.stringify(reqsFinal.map((r) => lastUserMessage(r).slice(0, 16))), 200))
  runner.check('mock 未捕获任何非 mock.ai 的意外请求', (await mockUnexpected(page)).length === 0)
  runner.check('Chat 页最终有 2 个步骤卡片（允许执行 + 已取消）', (await page.count('.chat-page .step-card')) === 2, `step cards=${await page.count('.chat-page .step-card')}`)

  // 额外：R 取消后 R 仍可用（新请求可正常执行）—— 只做轻量确认：状态栏仍显示 R 已就绪
  const chatFinal = await page.ev(() => document.querySelector('.chat-page')?.textContent || '')
  runner.checkIncludes('取消后状态栏仍显示 R 已检测（可继续分析）', chatFinal, '✅ R 4.')
  await page.screenshot('06-t105-final')
}

try {
  await main()
} catch (error) {
  await runner.handleFailure(page, error)
} finally {
  await runner.finish()
}

setTimeout(() => process.exit(process.exitCode || 0), 1500).unref()
