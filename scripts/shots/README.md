# scripts/shots —— v0.3.8 UI 走查脚本（真实 Electron + CDP）

本目录的 `verify-*.mjs` 是 **v0.3.8 / T113** 入库的界面走查脚本：启动真实构建产物（`out/`），
通过 `--remote-debugging-port` + CDP 驱动渲染进程，断言真实 DOM / 会话文件 / AI 请求体。
它们**不进入 Vitest**，`npm test` 仍然不需要 Electron / R；这些脚本也不改动产品源码。

> 既有 `capture.mjs` / `verify-apply.mjs` 是 v0.3.5 / v0.3.7 的临时截图/闭环脚本（固定端口、
> 在仓库内建 `_shot-userdata*`），仅作历史参考；新走查请用下面的 `verify-*.mjs`。

## 前置条件

1. Windows 10/11 或 Linux（macOS 未验证）；Node.js 24+；
2. `npm ci`（含 Electron 33 二进制）与 **R 4.x**（应用会自动探测 PATH / Program Files 下的 `Rscript`；
   也可用环境变量 `R_HOME` / `RWB_RSCRIPT` 指定）；**绘图用例（直方图等）另需 R 包 `ggplot2`**
   （`install.packages("ggplot2")`；CI 的 `ui-smoke` job 会自动安装）；
3. 先构建：`npm run build`（`verify-*.mjs` 运行的是 `out/`，不是 `src/` —— 改源码后必须重建）；
4. 不需要联网、不需要真实 API Key、不需要 `officecli`（报告对话框只做 UI 断言，不点原生保存框）。

## 快速开始

```powershell
# 在仓库根目录（r-workbench/）
npm run build
node scripts/shots/verify-workbench.mjs        # 主流程 + T111（约 25s）
node scripts/shots/verify-ai-mock.mjs          # T100/T101（约 17s，AI 全部走页面内 fetch mock）
node scripts/shots/verify-r-guard-cancel.mjs   # T105 护栏 + 停止 R（约 12s）
node scripts/shots/verify-restore.mjs          # T106 同 user-data-dir 二次启动（约 21s）
node scripts/shots/verify-en.mjs               # 可选：英文界面新标签（约 9s）
```

Linux 无头环境（与 CI 相同）：

```bash
xvfb-run -a -s "-screen 0 1400x1000x24" node scripts/shots/verify-workbench.mjs --out /tmp/ui-shots --scale 2
```

每个脚本打印逐条 `✓ / ✗` 断言，结尾给出「X 通过 / Y 失败」；**任何断言失败或脚本异常都会以
非 0 退出**（`process.exitCode = 1`）。失败时会额外保存 `*-FAIL-*.png`、Electron 日志到输出目录，
并打印路径；输出目录不会被自动删除，便于排错。

### 参数

所有 `verify-*.mjs` 共用（见 `lib/harness.mjs`）：

| 选项 | 说明 |
| --- | --- |
| `--electron <path>` | Electron 可执行文件；默认 `node_modules/electron/dist/electron[.exe]`，也可 `RWB_ELECTRON` |
| `--port <n>` | 固定 CDP 端口；默认自动选空闲端口（避免并行/残留冲突） |
| `--user-data-dir <dir>` | 指定 user-data-dir；**默认每次新建临时目录**，脚本结束自动删除（不碰真实用户配置）。显式指定时不会自动删除 |
| `--out <dir>` | 截图 / Electron 日志输出目录；默认 `%TEMP%/rwb-shots/<脚本>-<时间戳>`（Linux: `/tmp/...`） |
| `--scale <n>` | 等待超时倍率（默认 1；CI 传 2，或 `RWB_TIMEOUT_SCALE=2`） |
| `--keep-user-data` | 保留临时 user-data-dir（查看 `session-v1.json` / `config.enc.json` 排错） |
| `--no-screenshots` | 不截图（仍保留日志） |
| `--help` | 显示帮助 |

脚本退出时会先尝试 `window.close()` 优雅关闭应用（让 Chromium 落盘 localStorage / LevelDB），
超时（5s）再终止进程树并清理临时 user-data-dir。

### 环境变量

- `RWB_ELECTRON`：Electron 路径（同 `--electron`）；
- `RWB_TIMEOUT_SCALE`：超时倍率（同 `--scale`）；
- `RWB_SABOTAGE=step-card|status-badge|report-button`：**失败能力自检**（仅 `verify-workbench.mjs`），
  在运行时故意破坏 DOM，脚本必须以非 0 退出，见下文。

## 脚本与覆盖

| 脚本 | 覆盖的 v0.3.8 行为（任务） | 断言数（2026-12-31 本机 Windows / R 4.6.0 / 最新 out） |
| --- | --- | --- |
| `verify-workbench.mjs` | **主流程（无 AI）**：考试成绩示例 → 向导描述性统计（数学成绩/英语成绩）→ 步骤卡片「执行成功 / 完成 / 前提校验已通过」+ 三线表（含缺失=0 回归）+ R 代码（默认折叠、展开核对）→ 直方图 `figure img` → 报告对话框（列出步骤、默认勾选）；再跑相关分析 → 报告对话框列出 2 步且默认全选。<br>**T111**：问卷数据 性别×学历 卡方（2×3 低期望频数）→ 软阻断面板 →「返回修改」→ 再阻断 →「了解风险，仍要运行」→ 结果含卡方表 +「已忽略 1 条前提提示（用户确认）」+「前提校验未通过（已确认风险并继续）」+ 会话 step 记录 `preconditionOverrides`/`precheck.passed=false`；报告对话框保留覆盖提示且旧步骤默认排除；**手动 CSV 2×2** → 确认后原始输出含 `FISHER|`；3 组 t 检验硬阻断 →「执行前检查未通过」+「只能比较 2 个组」+ ANOVA 建议，无「仍要运行」，不执行、不新增 step。 | **110** |
| `verify-ai-mock.mjs` | **T100**：设置页「AI 可见数据」（默认仅汇总、自动识别敏感列 学生ID、预览明确「数据预览: 未发送原始行」）；Chat 🔒 提示与发送前预览；首次发送告知（取消不发送不记确认、二次发送重弹并重置勾选；勾选确认后发送）；抓包断言默认请求 `dataContext` 不含原始行 / 学生ID、含「数据预览: 未发送原始行」，且预览与实际请求同源；开启预览（2 行）+ 自定义敏感列「数学成绩」→ 保存 → 预览与真实请求均仅含允许的 2 行、排除 学生ID/数学成绩；涉及敏感列的步骤摘要被省略。<br>**T101**：有效 r-plan（descriptive）→ 自动执行 → Chat 步骤卡片「执行成功/完成/前提校验已通过」+ 三线表 + 自动解读；step 记 `planId`/指纹/`params`；解读请求默认不含原始 R 输出；阻塞 r-plan（ttest_independent + 教学方法 3 组）→「已拦截自动执行」+「只能比较 2 个组」+ ANOVA 建议，无「仍要运行」，不新增 step、无解读请求。 | **144** |
| `verify-r-guard-cancel.mjs` | **T105**：未知方法 + `setwd("..")` → 护栏「这段 R 代码包含高风险操作」+ 命中规则/证据 +「允许本次运行 / 取消」→ 取消后 R 未执行、无 step；再次发送 → 允许本次运行 → R 成功执行 → 步骤卡片（未知方法/执行成功/未评估/未做前提校验，原始输出含代码标记）；长任务 `Sys.sleep(30)` →「停止 R」→ 数秒内出现「已取消」步骤（非执行失败），**不出现红色「错误」区/原始输出折叠**，无残留 Rscript 进程，step 记 `cancelled=true`/`success=false`。 | **60** |
| `verify-restore.mjs` | **T106**：同一临时 user-data-dir 两次启动。run1：向导描述性 + 直方图 + Chat 有效方案步骤/消息/解读 → 等会话文件落盘后退出；run2：恢复到 Chat（banner「已恢复上次会话」+ 上次数据集名 + 消息 + 步骤卡片/表/解读），向导恢复到结果页（表 + 直方图仍在）；无数据时两侧标「数据已变更，请重新分析」+「当前没有可用数据…」；加载同一示例 → 指纹匹配、stale 消失；加载不同示例 → stale 重现；「清空会话」（stub confirm）→ 消息/steps/向导结果清空、banner 消失、会话文件无历史、API Key/语言/告知标记保留；刷新后默认回欢迎页、无恢复内容、数据不持久化。 | **59** |
| `verify-en.mjs`（可选） | 英文界面 en-US：向导 `Completed` / `Preconditions passed`；T111 软阻断英文标题与按钮、`1 pre-check warning(s) ignored (confirmed by user)` / `Preconditions not met (continued after confirming risk)` / `Completed (diagnostic warnings)`；Chat 硬阻断 `Auto-execution blocked` / `compares exactly 2 groups` / `one-way ANOVA`，无 Run anyway。 | **30** |

> 断言数会随文案/流程微调变化；以脚本实际输出为准。上述数字来自 v0.3.8 收尾时最新 `out/` 的本机实测。

### 不在这些脚本里（仍需手动 / 后续）

- **真实 AI 服务商**（OpenAI / DeepSeek / 通义 / OpenCode Go 等）：AI 用例只验证应用侧组装与门禁，
  全部走页面内 fetch mock；真实服务需人工用真 Key 验证（本任务不联网、不写真实 Key）。
- **officecli / 原生保存框 / 真正生成 .docx 报告**：`ReportExportButton` 对话框只验证到「列出步骤/默认勾选/提示」，
  不点「导出」；`verify-workbench` 只点「取消」关闭。原生对话框与 docx 生成由打包版冒烟/人工覆盖。
- **完整 59 项历史走查**：本目录是 v0.3.8 关键路径重写版，不逐条复刻 v0.3.7 临时脚本的 59 项。
- **真实 R 超时 60s**、向导/PlotViewer 的「停止 R」按钮：仅 Chat 长任务取消在 `verify-r-guard-cancel` 中自动覆盖。
- **英文界面全量文案**：`verify-en` 只查 v0.3.8 新标签/新流程。（既有观察：向导配置页部分区块标题仍硬编码中文，
  属于 v0.3.8 之前的 i18n 欠账，不在本版范围，脚本不断言这些标题。）
- **macOS**：未验证。

## CI：`ui-smoke` job（`.github/workflows/ci.yml`）

`ui-smoke`（Ubuntu + `xvfb-run` + `r-lib/actions/setup-r@v2` + Electron 33）：

1. `npm ci` → `npm run build`；`setup-r` 后先安装 `ggplot2`（优先 Posit 二进制源，回退 CRAN；
   缺它时直方图/散点图无法生成——v0.3.8 首跑即因此失败，其余断言 106/108 通过）；
2. `xvfb-run -a -s "-screen 0 1400x1000x24" node scripts/shots/verify-workbench.mjs --out "$RUNNER_TEMP/ui-smoke-shots/workbench" --scale 2`；
3. 同法运行 `verify-ai-mock.mjs`；
4. `if: always()` 上传 `ui-smoke-shots` artifact（截图 + Electron 日志，保留 7 天）。

CI **只跑稳定子集**（`verify-workbench` + `verify-ai-mock`）。`verify-r-guard-cancel`（R 进程取消、
进程数检查）与 `verify-restore`（双次启动、依赖优雅退出落盘）在 Windows 本机稳定通过，但涉及进程生命周期 /
跨启动落盘，暂不放入 CI；`verify-en` 为可选语言检查。`gates` 的 Ubuntu/Windows matrix 与
`stat-validation.yml` 均未改动。`npm test` 仍为纯 Vitest（不依赖 Electron/R）。

> 本机无法执行 GitHub Actions；已用 PyYAML 校验 `ci.yml` 结构与语法（`gates` + `ui-smoke` 两个 job），
> 并在 Windows 本机实测了 CI 将运行的两个脚本（及 `--scale 2` 等价等待逻辑）。

## 失败能力自检（故意改坏 → 必须非 0）

脚本前端断言针对真实 DOM 文案/结构；若卡片不渲染、状态徽标缺失或报告按钮消失，对应断言失败或脚本抛错 →
退出码 1。可用 `RWB_SABOTAGE` 在运行时模拟（不改源码）：

```powershell
$env:RWB_SABOTAGE='step-card';     node scripts/shots/verify-workbench.mjs   # 删掉步骤卡片 → 断言失败
$env:RWB_SABOTAGE='status-badge';  node scripts/shots/verify-workbench.mjs   # 改坏「前提校验已通过」徽标 → 断言失败
$env:RWB_SABOTAGE='report-button'; node scripts/shots/verify-workbench.mjs   # 隐藏「导出 Word 报告」按钮 → 脚本异常
Remove-Item Env:RWB_SABOTAGE
```

三种情况均在 v0.3.8 收尾时实测为 `exit=1`（见 `_notes_v038_t113.md`）。正常走查不要设置该变量。

## 排错

- **先看 Console 输出**：每条断言都带实际文本片段（截断）；失败项会在结尾汇总；
- **看输出目录**：`*-FAIL-*.png`、`electron-*.log`（Electron stdout/stderr）；脚本同时打印输出目录路径；
- **会话文件**：`--keep-user-data` 后查看临时目录的 `session-v1.json`（`readSession()` 即读它）；
- **R 未检测到**：确认 `Rscript --version`（Windows 还可用 `R_HOME` / `RWB_RSCRIPT`）；CI 用 setup-r；
- **首次启动慢**：Windows 上 Electron 冷启动 + R 探测通常 < 8s；CI 用 `--scale 2` 放大超时；
- **端口/单实例冲突**：默认自动选空闲端口；不要同时用同一 `--user-data-dir` 启动两个脚本；
- **改了 UI 文案**：集中改 `lib/harness.mjs` 的导航/向导/预览 helper 与各脚本文案断言；文案是走查契约的一部分。

## 设计说明（为什么这样写）

- **真实构建产物**：启动 `electron .`（`out/`），不 mock React 组件、不注入测试专用 DOM；断言只读真实 UI；
- **临时 user-data-dir**：每个脚本默认 `mkdtemp` 新建，结束清理；`verify-restore` 显式在两次启动间复用同一个临时目录；
- **AI fetch mock 在页面内**：`installAiFetchMock(page)` 替换 `window.fetch`，仅允许 `http://mock.ai/`；
  流式返回 SSE `data: {...delta...}\n\n` + `data: [DONE]\n\n`，非流式返回 `{choices:[{message:{content}}]}`；
  记录每个请求的 url/body/headers 供断言；API Key 只用假值 `sk-mock-key`（存于本次临时 user-data-dir）；
- **抓包断言与预览同源**：`extractDataContext()` 取请求的「数据上下文」系统消息并剥离步骤摘要/模板；
  与 `buildModelSharingPreviewText` 的「数据上下文」小节比对，验证「预览 = 实际请求」；
- **会话断言**：除 UI 外直接读主进程写的 `session-v1.json`，校验 `preconditionOverrides`、`precheck.passed=false`、
  `planId`、`cancelled`、`wizardStepId`、`currentPage` 等字段（不依赖 DOM 文本猜测）；
- **优雅退出**：`Runner.stop()` 先 `window.close()` 等进程自然退出，再兜底强杀；避免 Chromium 未落盘
  localStorage 造成「API Key/设置跨重启丢失」的假失败（实测硬杀会丢；正常关闭不会）。

## 相关文件

- `lib/harness.mjs`：CDP 客户端 / Runner（断言计数、截图、日志、临时 user-data-dir、优雅退出）/
  页面操作（导航、示例与手动数据、向导、预览、AI fetch mock、会话文件读取）；
- `verify-workbench.mjs`、`verify-ai-mock.mjs`、`verify-r-guard-cancel.mjs`、`verify-restore.mjs`、`verify-en.mjs`；
- `capture.mjs`、`verify-apply.mjs`：历史脚本（见文件头注释）；
- 走查记录：仓库上级目录 `_notes_v038_t113.md`。
