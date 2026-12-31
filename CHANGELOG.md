# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.8] — 2026-12-31

> **新功能：信任与安全基线** —— AI 外发可控（T100）、方案声明与数据指纹（T101）、
> 结果完整性与诊断状态（T102）、停止 R 与高危 R 代码确认（T105）、会话恢复（T106）、
> 前提校验软阻断出口（T111）、百分数跨尺度数字校验（T112）、统计验证与打包健壮性（T110 / T114）、
> UI 走查脚本入库与 CI 冒烟（T113）。

### 🔐 AI 外发可控：最小化发送 · 首次告知 · 发送前预览（T100）

- 新增 `services/modelSharing.ts`：外发策略 `{ version, mode: 'summary_only' | 'preview',
  previewRows: 0–5, sensitiveColumns: string[], sendRawOutput: boolean }`，默认
  **仅汇总 / 0 行预览 / 不发送原始 R 输出**；持久化在 localStorage `rworkbench_model_sharing`，
  可随时「恢复默认」；另含首次告知确认标记（`rworkbench_model_egress_notice_v1`）。
- 敏感列：自动识别中英文标识列（ID / 学号 / 姓名 / 电话 / 身份证 / 邮箱 / 地址 / 病历号 /
  受试者编号 等），并可自定义精确列名。**敏感列的列名与取值不进入数据画像、数据预览、
  解读表格与关键数值**；涉及敏感列的已执行步骤也不进入步骤摘要（`services/modelSharingSteps.ts`，
  保守策略：任一参数 / 关键数值键 / 表题 / 表头 / 表注 / 诊断命中即整步不外发，只报省略数量）。
- `dataContext.ts` / `interpretService.ts` 接受策略参数：默认不再附带前 5 行原始数据，
  改为「未发送原始行（仅发送画像与聚合统计）」说明；发送原始 R 输出默认关闭；
  预览模式只取非敏感列、最多 N 行；I-9 诊断兜底保留。**不传 policy 的旧调用保持 v0.3.7 行为**。
- 设置页新增「AI 可见数据」区（模式 / 预览行数 / 敏感列 / 发送原始输出 / 恢复默认 / 保存 /
  发送内容预览）；对话页新增「🔎 本次将发送给 AI 的内容」预览面板与一行外发提示；
  首次向 AI 发送前弹出 `ModelEgressNotice`（列出将发送什么、发给哪个服务商、去哪里改，
  **需勾选确认**；取消则保留输入、不发送）。
- 67 条单测（`modelSharing` 45 / `dataContext-egress` 17 / `modelSharingSteps` 5）。
- **边界**：这是最小化发送，**不是匿名化保证**——开启预览或原始输出、或身份可从其余列反推时，
  应用不做匿名化承诺；`sendRawOutput=true` 时原始 R 输出不做脱敏。

### 🧬 方案声明 · 数据指纹 · 过期检测（T101）

- 新增 `services/datasetFingerprint.ts`：`computeDatasetFingerprint(dataset)` → `fp-<16 hex>`
  （两路 FNV；覆盖表头、列类型、行数与逐值；20 万行 × 30 列实测约 154ms）；
  `isStepStale(step, currentFp)`、`filterContextSteps(steps, fp)`、`shortFingerprint`。
  旧步骤（无指纹）在当前无数据时视为过期；有数据时不追溯判过期。
- 新增 `services/chatPlan.ts`：AI 在 `r-execute` 之前输出 ```` ```r-plan ```` JSON 围栏，声明
  `method`（注册表 id，大小写不敏感归一）/ `variables` / `groupVar` / `roles` / `options` /
  `texts`；未知方法归一为 `unknown` 且保留 `rawMethod`，缺 method 视为无方案；
  提示词通过 `getChatPlanInstruction(locale)` 追加到 system prompt（不进 locale 键）。
- `AnalysisStep` 新增可选字段 `planId / datasetFingerprint / datasetName / precheck /
  preconditionOverrides / cancelled`，步骤摘要新增「数据指纹」「前提校验」行；
  `AnalysisStepsContext` 在**切换数据集时不再清空步骤**，改为按指纹标记过期；
  对话页 AI 上下文只带未过期步骤。
- 对话自动执行前先按方案做前提校验：有 issue 时**不执行、不建步骤**，在消息下展示原因、
  替代建议与（仅软提示时）「了解风险，仍要运行」；无法识别方法的方案仍允许执行，
  但步骤标记「未做前提校验」。向导执行同样记录方案编号、指纹与校验结果。
- 步骤卡片显示「数据已过期」横幅（含新旧指纹摘要）；报告导出默认不勾选过期步骤，
  需勾选「仍要包含已过期的步骤」并再次确认。`AnalysisStepsContext` 暴露 `datasetFingerprint /
  hydrated / restoredAt / restoredDataset`。
- 新单测 62 条（`datasetFingerprint` 21 + `chatPlan` 38 + `analysisSteps` 新增 3）。

### 📋 结果完整性与诊断状态（T102）

- 新增 `services/methodOutputContracts.ts`：24 个方法 / 56 项必需输出的契约；
  `evaluateStepOutput(step)` → 完整性（`complete / incomplete / not_assessed`）+
  诊断质量（`passed / warning / failed / not_assessed`）+ 缺失输出 / 角色 / 键与诊断发现；
  `getStepStatusKey(assessment)` 输出 5 档状态标签；`describeMissingOutputs(a, 'zh-CN' | 'en-US')`。
- 诊断规则与真实 R 输出对齐：Welch 不单独判 warning（只看假设检验诊断）；方差齐性 p<.05、
  残差正态 p<.05 判 warning；KMO<.6 判 failed、.6–.7 判 warning；Bartlett p≥.05 判 failed；
  缺关键诊断判 warning；执行失败 / 有错误 → 结果不完整；未知方法 → 未评估。
- 步骤卡片头部新增完成状态徽标（与「执行成功/失败」分列），卡片内提示缺失项、
  诊断未通过 / 诊断提示、未做前提校验、已确认风险继续与数据过期；
  报告导出对话框逐项列出不完整 / 诊断未通过 / 未做校验 / 已覆盖软提示 / 选中过期步骤，
  有缺失时导出按钮改为「仍然导出」。158 条单测（含 27 份真实 R 输出样例判定）。
- **边界**：状态只检查契约输出是否齐全与诊断信号，不等于科学复核通过。

### ⏹️ 停止 R · 高危 R 代码确认 · 进程树清理（T105）

- 主进程新增 `src/main/rCodeGuard.ts`：`scanRCodeRisk(code)` 10 条规则——`shell_exec`、
  `file_mutation`、`network_access`、`env_change`、`setwd`、`dynamic_code`、
  `install_packages`、`unexpected_library`（包白名单 + 动态包名）、`path_outside_workspace`、
  `indirect_call`；放行 `read.csv("data.csv")`、相对路径输出、`library(ggplot2 / tidyverse /
  psych / car / lavaan …)` 等常见写法，注释与字符串里的函数名不误报；支持单层变量赋值传播；
  `RISK_RULE_MESSAGE` 中文兜底。
- `r:execute` 接受第 3 参 `{ runId?, guard?, allowRisky? }`，`r:plot` 接受 `{ runId? }`，
  新增 `r:cancel(runId)`；旧 2 参调用完全兼容。命中风险时默认**不执行 R**（不建临时目录），
  返回 `{ blocked: true, riskHits }`；`allowRisky: true` 时执行并回传 `riskHits`。
- 真实取消：实测 Windows `Rscript.exe` 为链式 3 进程，Node 的 AbortSignal / child.kill
  只能杀 launcher；改为 `taskkill /pid <pid> /T /F` 杀整棵进程树（POSIX 为 SIGTERM→SIGKILL），
  `r:execute` / `r:plot` 返回 `cancelled: true`；`--vanilla` 仅加在 execute / plot。
- 对话页：自动执行传入 `guard: true`；命中时展示风险规则与命中片段，可「允许本次运行」
  或取消；执行中可点「停止 R」，取消的步骤记 `cancelled` 并显示「已取消」，不触发 AI 解读。
  向导页与绘图（`PlotViewer`）同样支持停止；绘图取消返回 `cancelled: true` 并以提示色展示。
- 取消态渲染修正（ui-smoke 在真实 UI 发现）：`AnalysisStepCard` 不再把取消时 `errors: ['已取消']`
  的占位信息渲染成红色「错误」区，也不当作原始输出展示；只保留橙色「已取消」徽标与摘要行。
  新增静态 UI 契约测试 3 条（`analysisStepCardUi.test.ts`）。
- 114 条规则单测；另有未入库的真实 handler 探针 59 项（取消 218–262ms 返回、R 进程与临时目录清零、
  guard blocked 未执行、同 runId 覆盖、60s 超时等）。
- **边界**：护栏为 best-effort 静态扫描，不是沙箱；多跳变量、封装/包内调用、间接求值可能绕过。
  未做应用退出时的取消 hook；`maxBuffer` 超限仍沿旧行为。

### 💾 会话恢复：重启续看消息与步骤（T106）

- 主进程新增 `src/main/sessionStore.ts` + `src/shared/session.ts`：`<userData>/session-v1.json`；
  读-改-写串行队列、临时文件 + rename 原子写、顶层浅合并（`messages / steps / dataset /
  modelSharingPolicy / currentPage / wizardStepId` 及未知字段整体替换）、单文件上限 100MB；
  损坏 / 超限文件备份为 `session-v1.corrupt-*` / `session-v1.oversize-*` 后返回 `null`；
  递归剔除 `apiKey / secret / password / accessToken / authorization / privateKey` 等键
  （`sensitiveColumns`、`token` 不误伤）；`load` 只读不改写旧文件。
- 新 IPC `session:load / session:patch / session:clear`；preload 暴露 `window.api.session`；
  renderer `services/sessionStore.ts` 封装（永不抛）。
- 恢复：对话消息（剥离执行中 / 解读中瞬态）、分析步骤、上次所在页面、向导结果页
  （经 `wizardStepId` 找回步骤）；500ms 防抖自动保存，恢复完成前不写盘避免覆盖旧快照；
  数据文件本身不保存，未重新载入前旧步骤按指纹显示过期。
- 对话页新增恢复横幅与「清空会话」（二次确认；同步清空步骤、重置向导页并通知各页）；
  「AI 可见数据」策略仍以 localStorage 为准，快照中只记录当前值。
- 38 条存储单测（roundtrip、并发串行、非法 patch 不破坏旧文件、超大 / 损坏备份、脱敏、清空）。
- **边界**：不保存数据集；清空后自动保存可能重建一个空快照文件（内容为空）；
  自动保存不含恢复前瞬态；不保存 API Key。

### ✅ 前提校验软阻断出口（T111）

- `preconditions.ts`：`PreconditionIssue` 新增 `overridable?: boolean`；仅
  `expectedFrequencyLow`（卡方低期望频数，全部）与 `logisticSmallClass`（Logistic 小样本类别，全部）
  标记可覆盖；新增 `canOverrideIssues(issues)`（非空且全部可覆盖）；`checkPreconditions` 拦截语义不变。
- 向导：面板区分「执行前检查」（硬阻断）与「以下提示可在确认风险后继续」（软提示）：
  列出继续运行的风险与替代建议，提供「了解风险，仍要运行」与「返回修改」；
  确认后步骤记录 `precheck.passed=false`、`preconditionOverrides` 与 `issueKeys`。
  对话路径（方案驱动）同样支持软覆盖。
- 硬阻断（样本量、分组数、常量列、角色重复/类型错误、因子分析样本门槛等）**永不**给出继续按钮。
- 218 条单测（206 → 218）。

### 🔢 数字校验：百分数跨尺度容差（T112）

- 仅对带 `%` / `％` 的 token，且事实值 `|fact| ≤ 1` 时，额外允许 `fact × 100` 走同一套
  舍入 / 有效数字 / 科学计数规则（单向）；非百分比 token 与 `|fact| > 1` 的换算不变，
  百分点比较保持原样，事实集与返回结构不变。
- 行为变化：EFA 真实输出「78.0%」对应共同度 0.7803 现在通过（旧版因截断被标未匹配）；
  测试由 116 增至 126 条（原「比例与百分数不互换」取舍改为 0–1 比例 ↔ 百分比单向互通）。
- **边界**：整数百分比（≤99）仍按小整数跳过；跨尺度只看值域不看语义；
  如把 0.74 写成 74.0% 会通过，而写成 74%（整数）不核对。

### 🧪 统计验证健壮性（T110）

- `run_validation.R` 顶部 locale 自适应：仅在 `C / POSIX` 时尝试
  `C.UTF-8 → en_US.UTF-8 → en_US.utf8 → 系统默认`，仍非 UTF-8 时在生成断言前以 exit 2 退出；
  不改写调用者的其他 locale。实测 Windows C locale 自适应到 `en_US.UTF-8`，1215 PASS。
- `prove_failure_ability.R`：备份 + 无条件恢复（`on.exit` / 异常 / 中断）、保留退出码语义
  （0 通过 / 1 未被捕获 / 2 harness 出错 / 130 中断）；实测 14 项注入全部变红
  （PASS 1153 / FAIL 62），运行前后 `VALIDATION_RESULTS.md` SHA-256 一致、无 `_failure_demo.R` /
  `_hooked_demo` 残留。
- CI（`stat-validation.yml`）在 R 验证**之前**断言提交版 `VALIDATION_RESULTS.md` 为干净基线：
  `fixtures 目录：generated`、无 `_hooked_demo`、汇总 PASS 1215/1215、无 FAIL 明细、
  PASS 明细行数 = 1215；工作流自身改动也触发。

### 📦 打包排除开发文件（T114）

- `electron-builder.json5` 的 `files` 排除 `scripts/**`、`docs/**`、`config/**`、`.github/**`、
  `CHANGELOG.md`、`*.bat`、`.npmrc`；保留 `out/`、生产 `node_modules/`、`package.json`、
  `LICENSE`、`README*.md`；`rScripts` / `officecli` / 图标仍走 `extraResources`。
- 实测（2026-12-31 重打包）：`app.asar` **40,172,025 → 25,887,757 字节**（-14.3 MB，-35.6%）；
  `asar list` 顶层仅剩 `LICENSE / node_modules / out / package.json / README.md / README.en.md`，
  无 `scripts/`、`docs/`、`config/`、`.github/`、`CHANGELOG.md`、`*.bat`、`.npmrc`；
  `npm run verify:packaged` 全 PASS（asar 内主进程可启动、25 个 IPC handler、shipped officecli 1.0.169、
  sav 导入、真实 R 检测、r:plot 1800×1200 非空白、API Key 存取）；
  打包版启动冒烟通过（页面加载、设置页「AI 可见数据」、欢迎页版本 v0.3.8）。
  Windows 绿色版 zip：`130,027,740` 字节（v0.3.7 为 `134,069,145`，-4.0 MB）。

### 🧭 UI 走查脚本入库 + CI 最小冒烟（T113）

- 新增 `scripts/shots/lib/harness.mjs`（CDP 客户端 / Runner / 场景 helper：自动选空闲端口、
  每个脚本独立临时 `--user-data-dir` 并自动清理、页面内 `window.fetch` AI mock、临时 user-data-dir
  优雅关闭以让 Chromium 落盘 localStorage、失败截图 + Electron 日志 + 非 0 退出）。
- 新增 5 个走查脚本（真实 Electron + 真实 R；AI 全走 mock，不联网、不写真 Key）：
  `verify-workbench.mjs`（主流程 + T111 软/硬阻断）、`verify-ai-mock.mjs`（T100/T101 + 预览与请求同源）、
  `verify-r-guard-cancel.mjs`（T105 护栏 + 取消/停止 R + 进程数）、`verify-restore.mjs`
  （T106 同 user-data-dir 二次启动：消息/步骤/向导结果/过期/重载/清空）、`verify-en.mjs`（英文新标签）。
- 本机实测（Windows 11 / R 4.6.0 / 最新 out）**5 个脚本共 403 项断言全 PASS**：
  workbench 110 / ai-mock 144 / r-guard-cancel 60 / restore 59 / en 30；合计约 69s。
- 失败能力：`RWB_SABOTAGE=step-card|status-badge|report-button` 在运行时改坏 DOM，
  `verify-workbench` 均以 exit 1 结束（3 种情况实测，日志在临时目录）。
- CI（`ci.yml`）新增独立 job **`ui-smoke`**（Ubuntu + `xvfb-run` + `setup-r@v2` + Electron 33）：
  只跑稳定子集 `verify-workbench` + `verify-ai-mock`（`--scale 2`），失败非 0；截图/Electron 日志
  `if: always()` 上传 artifact（保留 7 天）。`gates` matrix 与 `npm test` 不受影响；
  其余 3 个脚本（进程取消 / 双启动恢复 / 英文）保持本地手动，README 有说明。
- `scripts/shots/README.md`：本地跑法、参数、覆盖矩阵、CI 范围、排错、失败能力自检、未覆盖项。
- 走查发现并已修复（见下方「修复」）：描述性缺失列、取消态红色错误区。另记录既有英文向导配置页
  部分区块标题仍为中文（TECH_DEBT D33，不在本版范围）。
- **边界**：CI 首跑在 GitHub 验证（本地无法执行 Actions）；真实 AI / officecli 原生保存框 /
  完整 v0.3.7 59 项历史走查 / macOS / 60s R 超时 / 向导与 PlotViewer 的停止按钮不在自动走查内。

### 🐛 修复：描述性统计「缺失」列恒为「—」

- `resultParser.parseDescriptive` 之前只收 `__INFO__|` 开头的行，而 R 生成器实际输出
  `__INFO__:<变量>|缺失=N|总计=M`，导致描述性统计三线表的「缺失」列永远取不到值、恒为「—」
  （v0.3.7 既有缺陷；旧单测 fixture 也是冒号形式，但没断言该列）。现在两种形态都解析，
  0 缺失显示 0、有缺失显示实际个数；新增回归测试（`parser-fields.test.ts`）。

### 质量

| 检查项 | v0.3.7 | v0.3.8 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 994（29 文件） | **1465**（38 文件；+471：T100 67 / T101 62 / T102 158 / T105 117 / T106 38 / T111 12 / T112 10 / 描述性缺失列回归 1 / 其余既有用例调整与 dataContext 相关 6） |
| 统计验证 | 1215 断言 | 1215 断言（无统计生成器改动；locale 自适应 + 提交版基线断言） |
| 失败能力 | 14 处注入 | 14 处注入全部变红；恢复后结果文件逐字节一致 |
| 真实 UI 走查（CDP） | 3 个脚本 59 项 | **5 个脚本 403 项全 PASS**（workbench 110 / ai-mock 144 / r-guard-cancel 60 / restore 59 / en 30）；CI `ui-smoke` 跑前 2 个 |

### 已知局限 / 未做

- 外发控制是**最小化发送**而非匿名化；`sendRawOutput=true` 不脱敏；敏感列靠列名识别 + 手动配置，
  不能识别内容里的身份信息或从其余列反推身份。
- 数据指纹只判断「数据是否变化」，不判断方法是否仍适用；切换数据集后旧步骤保留但标为过期；
  重新载入完全相同的表格数据后过期自动解除。
- R 代码护栏为 best-effort 静态扫描而非沙箱（多跳/封装/包内调用可绕过）；向导生成器代码不扫描；
  取消后进程被强制结束，已写出的临时文件可能残留（每次运行使用独立临时目录并在结束时清理）。
- 会话恢复不保存数据集与 API 配置；清空会话后可能重建空快照；不保存恢复前的瞬态执行状态。
- 软阻断仅覆盖卡方低期望频数与 Logistic 小样本类别两类；其余前提问题仍是硬阻断。
- 数字校验的百分数换算只在百分比 token 且 `|fact| ≤ 1` 时单向生效，整数百分比仍跳过。
- 对话中 AI 未声明方案或声明未知方法时仍允许执行，但步骤标为「未做前提校验」；
  方案声明依赖模型遵循提示词，不是强约束。
- 质量检查 / 数字校验 / 结果状态都不等于科学复核；报告导出仍不自动点穿原生保存对话框。

## [0.3.7] — 2026-12-20

> **新功能：Agent 化** —— 工具卡片（T50/T51）、增量分析（T52）、多分析报告实体（T53）、
> 执行前统计前提校验（T54）、AI 数字校验（T55）；并清算 v0.3.5 遗留的 D07（表题 i18n）与
> D21（Rscript PATH）。

### 🃏 工具卡片：每次分析都成为可追溯的 AnalysisStep（T50 + T51）

- 新增 `AnalysisStep` 产物模型（`services/analysisSteps.ts`）与跨页面共享的
  `AnalysisStepsContext`（wizard ↔ chat）：一次执行 = `id / source / method / params /
  rCode / result / success / errors / warnings / tables / diagnostics / keyValues / plots /
  interpretation / timestamp`；**失败也记步骤**（下一轮 AI 能看到错误并修正）。
  切换数据集时自动清空（避免旧数据的结果被新数据误用）。
- 新增 `AnalysisStepCard`：参数 / 三线表 / 图表 / 诊断与警告 / AI 解读 / R 代码 / 原始输出收在一张
  可展开的卡片里；**R 代码与原始输出默认折叠**（生成器代码可达 400+ 行，压过结果会让首屏看不到表）。
- 向导结果页与 Chat 执行结果统一用该卡片（取代两处各自内联的表格/解读/原始输出 JSX）；
  Chat 不再丢 diagnostics（`parsed.diagnostics` 此前解析了但没用）。
- PlotViewer 的图提升进 step：生成成功 → `appendPlot` → 卡片内显示图（带图注与「保存图片」）；
  向导里 PlotViewer 只负责选图型/生成，不再重复预览，也不再重复跑一次分析代码与 AI 解读。
- `common.tip` 语言键缺失（界面显示字面量 `common.tip:`，v0.3.5 遗留）已补；
  `step.count.*` 改为「表 n / 图 n」（避免英文 `1 tables`）。

### 🔁 增量分析：AI 能看到数据结构与上轮结果（T52，关闭 D20）

- `services/dataContext.ts`：`buildDataContextSummary()` 用 `DatasetProfile`（均值/SD/偏度/峰度/
  唯一值/量表题项/分组线索/ID 列/专家评分结构）+ 前 5 行预览（单元格截断、总长封顶）。
- `services/analysisSteps.ts`：`buildStepsContext()` 把已执行步骤压成摘要（方法 / 参数 / 关键数值 /
  诊断 / 警告 / 表名 / 图名），默认 3000 字符，**优先保留最近步骤**并注明省略。
- `ChatPage.getDataContext()` = 数据摘要 + 步骤摘要；下一轮 AI 可基于上轮 t / p / r 继续分析。
  R 原始输出不进上下文（摘要只取结构化事实，避免 token 膨胀）。
- 实测（CDP 抓包）：Chat 请求的 system 消息含列画像（均值 84.6 / SD 7.637）、前 5 行预览、
  分组线索、3 个已执行步骤摘要（含 `r=0.9282`）。

### 📑 报告实体：多分析 → 一份 Word，含图（T53）

- 新 IPC `officecli:generateReport`（共享契约 `DocxReportRequest/Result`，见 `src/shared/docxReport.ts`）：
  1..30 节；跨节 ≤50 表 / ≤30 图；图仅接受 `data:image/png;base64,` + PNG magic + ≤8MB；
  标题/节标题/图注上限与中文错误定位（「第 X 节第 Y 张表/图：…」）。
  排版：报告标题 18pt / 节标题 16pt / 表题 14pt / 图注斜体 10pt。
- 主进程用 officecli `create → batch（insert 表 + 图片段 \`/body/p[N]\`）→ close → copy`；
  与单次 `generateDocx` 共用 `runDocxBatch` / 表命令构造，单次导出语义逐字节不变（17/17 对比）。
- `ReportExportButton`（Chat 状态栏 + 向导结果页）：列出本次所有步骤（来源/方法/表图数/参数），
  勾选 + 自定义标题；每节 = 编号标题 + 三线表 + AI 解读 + 图（`图 {step}-{n}：{图型}`）。
  officecli 缺失时**降级导出 HTML**（多节含图），不静默失败。
- 真实 CLI e2e：3 节 / 3 表 / 2 图（`docs/screenshots` 真实图片）→ 582KB docx，`officecli validate`
  通过；包内 2 张 PNG 字节 = 原图。PlotViewer 的图 1800×1200、报告内宽 6in（= 300 DPI）。
  真实 handler 探针：成功 + 5 类失败（越界路径 / 坏 PNG / 超限等）均按契约返回。

### 🚦 统计前提校验：执行前拦截 + 替代建议（T54）

- `services/preconditions.ts`：`checkPreconditions(input)` 纯函数（不 import i18n），覆盖全部 24 个方法；
  规则与生成器硬门槛对齐：有效样本量、每组 n、分组水平数（t 恰好 2 组 / ANOVA ≥2 组）、常量列、
  卡方期望频数（>20% 单元格 <5 或最小 <1；2×2 给出 Fisher 建议）、Logistic 水平 2–10 与最小类别 ≥5、
  EFA n≥max(30,p+2)、CFA/SEM n≥100、中介类 n≥50、路径/层次区块/角色重复/类型/缺失等。
- 向导「开始分析」前校验；有 issue → **留在配置页**展示原因 + 建议（如 t 检验 3 组 → 建议 ANOVA），不执行 R。
- 34 个 i18n 键（24 消息 + 10 建议）中英双语；206 条单测（24 方法典型数据放行 + 各规则正反例）。
- 边界：仅向导路径拦截；chat 由 AI 生成 R 后自动执行的路径不做前置校验（本版范围）。

### 🔢 AI 数字校验：解读里的数字有据可查（T55）

- `services/numberVerification.ts`：从 tables（表头/单元格/表注）+ keyValues 值 + diagnostics 值建事实集，
  扫描解读中的数字（百分比 / 科学计数 / 千分位 / 负号 / `p < .001` 等），按小数位 half-up 舍入对齐、
  至少 2 位有效数字；科学计数法另允许 0.1% 相对容差。
- 步骤卡片在解读下方展示：有数字被核对且全部匹配 → `✓ 数字核对：n 个数字与结果一致`；
  有未匹配 → 黄色告警 + token + 上下文，提示人工核对（不修改解读原文）。
- 定向跳过：小整数（|v|≤99，组数/题项数/df 等）、年份、常用阈值（.05/.01/.001/.95/…）。
- **边界（刻意）**：只核对数字是否在结果中出现，**不判断语境/标签对应/显著性表述**；
  派生数字（如 R²→百分比）、只在 rawOutput 的中间量、1 位有效数字粗舍入可能被报未匹配；
  小整数/阈值不核对（漏报面）。116 条单测覆盖舍入/截断/符号/百分比/计数/真实 parser 输出集成。

### 🌐 D07：表题 / 表头 / 表注 / 诊断 i18n

- `parseROutput(output, translator?)` 新增可选 `ParserTranslator`；不传时**逐字回退中文**（既有测试不变）。
  `parserTranslate.ts` 提供 i18next 注入；Wizard / Chat / PlotViewer 调用点全部接入。
- 新增 `parser.*` 522 键/语言（zh/en 键集一致）：56 个表题、274 个表头键、56 个表注位点（Logistic 双表注
  共 57 个表注键）、诊断 label / 固定枚举值 / 行标签 / 参考标准。英文界面表题/表头/表注/诊断均为英文
  （26 份样例全量无 CJK 测试）。
- 中文输出保持不变；`keyValues` 键名不动（下游 T52/T55 依赖）；R 自由文本（`CONCL`、`*_NOTE` 等）保持原样。
- 修复两处依赖中文文案的内部判断：Logistic `isOrdinal` 改从 `LOGIT_SPEC` 取；MM 表注 Bootstrap 配置
  改引用建表时保存的对象，不再按中文标题匹配。
- 英文界面实测：Descriptive 表题 `Table 1. Descriptive statistics`、表头 `Variable/N/M/SD/...`、表注全英文。

### 🛠 D21：`npm run validate:stat` 本地不再必失败

- 新增 `scripts/validate/run-rscript.cjs`：查找 Rscript 顺序 = `RSCRIPT` 环境变量 → PATH → `R_HOME/bin`
  → Windows 常见安装（`Program Files\R\R-*\bin`，取版本号最大）→ macOS/Linux 常见路径；
  找不到时打印可操作提示并 exit 1。
- `validate:stat` / `validate:oracle-failure` 改走该启动器（CI 行为不变）。
- 本机实测 `npm run validate:stat`：**24/24 方法，1215 断言 PASS，exit 0**；
  `VALIDATION_RESULTS.md` 刷新为本次运行时间。

### 质量

| 检查项 | v0.3.6 | v0.3.7 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 554（23 文件） | **994**（29 文件，+440：D07 76 / T54 206 / T55 116 / T53 23 / step+report 19） |
| 统计验证 | 1215 断言 | 1215 断言（无统计生成器改动） |
| 真实 UI 走查（CDP） | 真实 Key 走查 | 3 个脚本共 59 项断言全 PASS：主流程 16 / T54·T55·T52 28 / 英文 15（AI 用 mock fetch，不耗 token） |
| 失败能力 | 14 处注入 | 增量：2 处变异（`buildStepsContext` 恒空、`reportSections` 丢图）均变红；T54/T55 正反例 322 条 |

### 已知局限 / 未做

- T55 只核对数字出现性，不校验语义；边界见上。
- T54 在 2×2 低期望频数时阻断卡方（生成器本可附 Fisher 行）——当前建议合并类别/增样本；未做「仍要运行」豁免。
- 报告导出 UI 的保存对话框是原生对话框：自动化走查验证到步骤勾选/对话框/payload 映射与真实 officecli 主进程
  （e2e + handler 探针）；未在自动化里点穿原生保存框。
- D22（`resultSchema.ts` / `jstr…jemit` 死代码）本版未清理；T50 基于现有 `ParsedAnalysis` 设计，不依赖 JSON 通道。
- 未做 tools / function calling；「连续分析」由 T52 的回灌 + 下一轮提问实现。
- 中英文 `common.tip` 缺键顺带修复（v0.3.5 遗留）；英文界面语言包全量键一致性保持（1099 键/语言）。

## [0.3.6] — 2026-12-17

> **新功能：OpenCode Go 订阅兼容。** 订阅 Go 后可直接在 R Workbench 里用 Go 的模型跑 AI 对话与结果解读。
> 已用真实 Go Key + `deepseek-v4.1-flash` 在 Electron 界面里实测通过（验证连接、用量、真实对话）。

### 🆕 OpenCode Go 订阅兼容

在「设置 → AI 服务配置」新增 **OpenCode Go** 服务商（Go / Go Plus / Go Teams）。

- **正确的端点**：Chat Completions 为 `https://opencode.ai/inference/go/openai/v1`
  （必须是 `/inference/go`，不是按量付费的 `/inference`）
- **必需的会话头**：OpenCode Go 要求每个请求带 `x-opencode-session: ses_...`
  （实测缺了会 HTTP 400 `MissingSessionID`）。同一对话内稳定（用于路由与 prompt cache），
  仅对 Go 发送；其他服务商不受影响
- **动态模型目录**：设置页从 `GET /v1/models` 拉取模型（当前 37 个 → 过滤为 30 个 chat 模型），
  下拉选择 + 手动输入兜底；不写死白名单（官方明确模型会增减）
- **用量面板**：`GET /v1/usage` → 5 小时滚动 / 每周 / 每月三档百分比、状态与重置时间（本地时区）
- **错误区分**：401 无效 Key；**403 `EntitlementError` → 「该 Key 没有 OpenCode Go 订阅」**；
  429 → 用量限额（验证连接判为「已连通但被限额」而非失败）；404 模型不存在
- **User-Agent**：请求标识为 `R-Workbench/<版本号>`（官方要求客户端用自己的 UA，而非通用 SDK 名）
- 统一请求出口：`buildAiHeaders()` 是唯一的 header 构造处；`设置页的验证连接` 也收拢进
  `aiService.verifyConnection()`（原本自己 fetch，不会带 Go 的会话头）

**实测（2026-12-17，真实 Go Key）**：
- 模型下拉 30 个 chat 模型，含 `deepseek-v4.1-flash`（DeepSeek V4.1 Flash 1214 · Go 月额度 $100）
- 「验证连接」→ `✅ 连接成功！模型 deepseek-v4.1-flash 可用`
- 用量面板：rolling / weekly / monthly 三档与重置时间正常显示
- AI 对话真实返回（streaming）

### 文档与验证

- 重新生成 `scripts/validate/VALIDATION_RESULTS.md`：此前提交版是 v0.3.5 注入实验遗留的
  `PASS 1213 / FAIL 2`（`fixtures 目录 _hooked_demo`）；当前代码实测 **1215 断言全 PASS**
- README / README.en 新增「使用 OpenCode Go 订阅」章节（步骤、实现说明、隐私与第三方网关提示）

### 质量

| 检查项 | v0.3.5 | v0.3.6 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 534（22 文件） | **554**（23 文件，新增 OpenCode Go 20 条） |
| 统计验证 | 1215 断言 | 1215 断言（无统计代码改动） |
| 失败能力 | 14 处注入 | 14 处注入；另证：去掉会话头 → 4 条 OpenCode Go 测试变红 |

### 已知局限

- 未覆盖 Go Teams 多成员 / 服务账号 Key 的真实场景（只用个人 Key 实测）
- 用量面板需手动点「查看 Go 用量」刷新；未做 429 后自动重试或自动切换服务商
- 未在真实 403（无订阅）与 429（限额）场景下用真实账号实测，仅单测覆盖错误分类
- R Workbench 不在 OpenCode 官方「已验证客户端」名单内，兼容性不保证
- AI 流量经 opencode.ai 网关，各模型留存 0–55 天不等；统计分析仍在本地 R 执行（README 已说明）

## [0.3.5] — 2026-11-23

> **新功能：智能方法推荐。同时彻底修复第三方 v0.3.4 报告中的 8 条 issue。**
> 所有 issue 均由 Lead 独立实测复核后才采纳，不是直接采信报告。

### 🆕 智能方法推荐（T70-T73）

导入数据后点一下，AI 看数据结构，推荐适合的分析方法并简介。

方案来自 v0.3.3 的原型验证：**规则层只做"排除不可能的"，AI 层做"排序并解释"**。
纯规则排序已被原型证伪——在典型问卷数据上会推荐出 21/24 个方法，等于没推荐。

- `columnProfile.ts`：数据画像（唯一值 / 偏度 / 语义线索）
- `recommendRules.ts`：24 个方法逐条规则，输出 `applicable` / `reasonKey` / `params`
- `recommendService.ts`：AI 排序 + 4 条降级路径（无 API Key 时仍可用规则层）
- 入口：向导页 + 数据页。点推荐 → 写入 DataContext 单向通道 → 切到向导页 → 预选方法与变量

**验收实测**：典型问卷数据可行集合 **7 个**（要求 ≤8）；`cvi` 在非专家数据上排除、
专家数据上保留。

**开发中抓到 3 个真实缺陷**：
1. 5 点李克特被当成 5 个人群 → 会推荐"按 q1 分组做 ANOVA"
2. 一刀切排除量表题项会误杀 0/1 二分类结局（Logistic 最标准用法）
3. `correlation` 缺样本量门槛（n=8 仍判可行）

### 🔴 修复 I-1：二元 Logistic 分类准确率恒错（off-by-one）

独立实测：app 输出 **0.1617**，正确值 **0.7400**，基线 0.6233。
比数字错更严重的是它会触发"模型没有预测价值"的警告——
**主动否定一个 LR χ²=173.7、Nagelkerke=0.34 的有效模型**。

修法：统一在 1 基空间比较（有序分支原本就是 1 基）。

### 🔴 修复 I-2：完全分离时静默输出无意义系数

实测：`converged=FALSE`、b=1483.6、SE=100498、OR 下界印成 `0.0000`
（看起来像"效应为零"，与事实恰好相反），**零告警**。
原实现用 `suppressWarnings` 吞掉了唯一线索。

修法：事后检查 `converged` + 系数/SE 数值哨兵；OR 的 CI 用**指数判据**输出 NA
（不能用 `is.finite(0)`——`exp(-114000)` 返回真零）。

### 🟠 修复 I-9：R 端警告在解析层丢失

Lead 实测 6 个场景丢失 **19 条**警告句，包括 `MM_NOTE` 的"结局方程未纳入 W"。
这是 v0.3.3/v0.3.4 最值钱的自我限制声明。

修法：加**通用收集器**——凡 `*_WARN`/`*_NOTE` 结尾且未被显式处理的标签统一收进
diagnostics，而不是逐个补 11 个标签（项目已有 `detectAnalysisType` / `methodLabel`
从白名单改自动派生的先例）。修复后 22 条警告 100% 保留。

同时修了 `interpretService` 的「（无）」兜底与 `rawOutput` 截断隐患
（`CONCL` / `WARN` / `NOTE` 优先保留）。

### 🟠 修复 I-3 / I-4 / I-5：测试覆盖补齐

- **I-3**：I-1 能在 1081 断言全绿下存活，是因为只断言"有没有报基线"，
  没断言"算得对不对"。新增 `LOGIT_ACC.accuracy_correct`、
  `SPLIT_HALF.r` / `.spearman_brown` / `.guttman` 独立 oracle。
  **Lead 注入验证**：把 off-by-one 改回去 → accuracy_correct 立刻 FAIL（0.74 vs 0.1617）。
- **I-4**：TS 源码扫描清单硬编码 6 项，磁盘上有 7 个生成器。改为 `readdirSync` 动态枚举。
- **I-5**：折半信度全部分支零覆盖（fixture 全是 k=5 奇数）。新增 `reliability_even6` / `wide14`。

### 🟠 修复 I-6 / I-7：AI 通道与向导通道对齐

- **I-6**：`r:execute` 包装模板此前不含 `R_COMMON`，AI 自己写 `read.csv` 时零警告——
  而目标用户更可能从对话框开始。现在在 AI 代码执行前注入**只读**体检。
  真实 R 实测：含 1e6 的 5 点量表输出 `DQ_WARN|q1|outlier` +
  `DQ_WARN|q1|out_of_range`，与向导通道一致。
- **I-7**：AI 提示词方法清单只列 8 个方法而注册表有 24 个。
  改为 `buildMethodListPrompt()` 运行时自动派生，`{METHOD_LIST}` 真替换
  （此前 locale 有占位符但**无任何替换逻辑**，AI 会收到字面串）。

**I-8** 是正面确认（包名白名单、无工具调用），无需修复，已记入文档。

### 开发中踩的坑（已记入 DEVLOG）

- **JSON 转义**：`\\\\"` 过度转义导致 JSON 字符串提前终止，全项目 typecheck 红 13 个错误
- **TS 模板字符串反引号**：R 注释里写反引号（第三次踩），esbuild 编译失败
- **`exp()` 下溢判据**：`is.finite(0)` 为真，必须比指数本身
- **"改了但没接线"再现**：locale 放了占位符但无替换逻辑；DataPage 接了 prop 但没调用

### 质量

| 检查项 | v0.3.4 | v0.3.5 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 438 | **534**（22 文件） |
| 统计验证 | 24/24，1081 断言 | **24/24，1215 断言** |
| 失败能力注入点 | 12 | **14** |
| i18n | — | 475 键 × 2 语言一致 |

### 已知局限

- 未运行 Electron 界面；表格渲染与视觉呈现仍需人工确认
- 准分离未实测（I-2 只覆盖完全分离），数值哨兵是为覆盖它设计的
- 智能推荐的点选预选做了状态通道与纯逻辑测试，未做 DOM 渲染测试
- `ai.interpretPrompt.requireWarnings` 用 `defaultValue` 兜底，正式文案待补 locale

## [0.3.4] — 2026-11-04

> **功能版本：信度/回归增强 + 两个新方法。** 方法总数 22 → **24**。
> 延续零外部 R 包依赖红线：有序 Logistic 用纯 base R 极大似然实现，不依赖 `MASS`。
>
> 本版**第一次包含 v0.3.3 的全部正确性修复**（CR 符号、离群值、数据静默修改等），
> 从 v0.3.2 或更早版本升级的用户请一并阅读 [0.3.3] 段落。

### 🆕 新方法：层次回归（Hierarchical Regression）

把自变量按**理论顺序**分成若干区块，逐块进入模型，输出每块的增量解释力。

**为什么需要它**：普通线性回归只给一个"最终模型 R²"，无法回答
「在控制了年龄性别之后，工作满意度是否还有独立解释力」这类问题——
这正是社科论文最常见的分析结构。

**输出**：
- 逐区块的 R²、调整 R²、**ΔR²**、**ΔF** 及其 p 值
- 各区块新增变量的回归系数
- 强制自检：`ΣΔR²` 必须等于最终模型 R²（不等则 `stop`）

**用法**：在"区块划分"里用 `|` 分隔各块，如 `age,gender | x1,x2 | x3`。

> **开发中抓到的真实缺陷**：第一版把 ΔF 的分子自由度写成「区块序号」而非
> 「累计变量个数」，导致含多变量的区块 ΔF 算大一倍（实测 9.95 vs `anova()` 的 4.97）。
> 修正后与 `anova(m1, m2)` **逐位一致**，并加了专门的失败能力注入点守住它。

### 🆕 新方法：Logistic 回归（二元 + 有序）

**二元模式**（因变量 2 类）：输出系数、优势比 OR 及其 95% CI、模型整体似然比检验、
McFadden / Cox-Snell / Nagelkerke 伪 R²、**分类准确率与基线对照**。

**有序模式**（因变量 3–10 类有序）：采用**比例优势模型**（proportional odds），
**纯 base R 手写极大似然 + BFGS 优化，不依赖 `MASS::polr`**。

有序模式额外输出：
- 类别阈值估计
- **比例优势假设的描述性检查**（各阈值下分别做二元 logit，斜率应相近；
  差异过大时明确警告"该假设可能不成立，结论不可靠"）

> **开发中抓到的两个真实缺陷**：
> 1. **截距与阈值不可同时识别**——比例优势模型里只有 `cut_j − b0` 可识别，
>    同时估计会让 Hessian 奇异。实测含截距时条件数 4.27e6、截距 SE 算出 83.9（无意义）；
>    去掉截距后条件数降到 **4.64**，且与 `MASS::polr` 一致到 **1e-05**。
> 2. **`optim(BFGS)` 不返回 hessian**——原代码 `solve(op$hessian)` 直接失败，
>    导致所有标准误变成 NA。改为自己用中心差分计算 Hessian。

### 🔧 信度分析增强：折半信度

新增 **Spearman-Brown 分半信度** 与 **Guttman 分半系数**。

**为什么额外报告"全部分半方式的分布"**：折半信度的结果**强烈依赖怎么分半**。
实测一份 6 题 2 因子量表，10 种可能分半方式给出的 Spearman-Brown 从 **0.1499 到 0.7856**
——相差 5 倍，而"前后分半"恰好落在最差的那一端。

只报一种分半方式等于给用户一个随机数。因此本版：
- 报告标准前后分半（最常用、可复现）
- **额外报告全部 k!/… 种分半的 min / 中位数 / max / 均值**
- 跨度 > 0.15 时明确警告"结果依赖分半方式，请勿把任何一个数值当作定论"
- 题目数为奇数时明确说明"无法均分，统计性质不严格成立，请以 α 为准"

### 验证

| 检查项 | v0.3.3 | v0.3.4 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 438 | **438**（18 文件） |
| 统计验证 | 22/22 方法，1022 断言 | **24/24 方法，1081 断言** |
| 失败能力注入点 | 10 | **12**（1081 → 54 FAIL，exit 1） |
| fixtures 场景 | 33 | **36** |

**新方法的独立 oracle**（均与被测实现走不同计算路径）：

- **层次回归**：实现用公式法算 ΔF，oracle 用 `anova(m1, m2)` 这个完全不同的入口
- **二元 Logistic**：实现用 `glm(binomial)`，oracle 用**手写 IRLS** 重新迭代
- **有序 Logistic**：实现用 `optim(BFGS)`，oracle 用 `MASS::polr` 交叉验证
  （实测系数一致到 1.5e-05；MASS 缺失时 SKIP 而非失败）
- **参数化无关不变式**：`OR = exp(b)`、`LR χ² = null_deviance − resid_deviance`、
  McFadden R² 公式、预测概率和为 1、阈值严格递增

**真值恢复**（fixture 由固定种子生成，真实系数已知）：

```
层次回归      ΔR² 逐块递减 0.405 → 0.0505 → ~0，最后一块 ΔF 不显著（真值贡献 0.02）
二元 Logistic  b(x1)=1.12（真值 1.2）、b(x2)=-0.66（真值 -0.8）
有序 Logistic  与 MASS::polr 一致到 1.5e-05
```

### 已知局限

- **两个新方法没有专用可视化**：层次回归复用散点图/直方图，Logistic 复用散点图/箱线图。
  没有 ROC 曲线、没有 ΔR² 柱状图——本版优先保证方法可用与数值正确。
- **Logistic 只支持二元与有序**，不支持多分类无序（多项 Logistic）。
  因变量类别数 > 10 时明确 `stop` 而非给错结果。
- **有序模型的比例优势检查是描述性的**，不是正式统计检验（如 Brant 检验）。
- 伪 R² 不能解释为"解释了多少方差"，文档中已反复强调。

## [0.3.3] — 2026-11-03

> **正确性优先版本。** 本版**不新增任何分析方法**，只修"会让用户拿到错误结论"的缺陷。
> 起因是第三方对 v0.3.2 做了独立可靠性验证（Ubuntu + R 4.3.3 + lavaan/psych/boot 交叉复算），
> 查出 3 个会让结论反转或误判的问题。
>
> 数字精度本身没问题——**10 条缺陷里没有一条是"算错了数字"**，真实脏数据上偏差仍在 1e-5 量级。
> 问题集中在三类：**符号约定**、**设定与校验的可见性**、**验证基线覆盖面**。

> 📦 **本版不单独发布安装包。**
> 这是一次纯正确性修复，没有新功能可供体验，因此不占用一个 Release 位。
> 代码已合入 master 并打了 `v0.3.3` 标签，修复内容将随下一个功能版本（v0.3.4）一并发布。
>
> ⚠️ **若你曾用 v0.3.2 报告过 CFA 的组合信度（CR）**：请检查量表是否含反向计分题。
> 含反向题时 v0.3.2 的 CR 会被低估约 0.38（例如真实 0.83 被报成 0.44），
> 建议用本版重跑后更正。

### 🔴 跟进修复 — 数据质量检查此前只接了 1/22 个方法（F1/F2/F3/F4）

**这是本版的第二次修正。** 第三方对 v0.3.3 做了跟进验证，发现上面那批修复里
**数据质量检查是"模块做完、没接线"**：`r_quality_check_all()` 在整个项目里
**只有一个调用点**（信度分析），其余 21 个方法仍然静默。

实测（同一份干净 fixture 只注入 1 个 `1e6`）：

| 方法 | 修复前 | 修复后 |
|---|---|---|
| reliability | ✅ 有 `DQ_WARN` | ✅ |
| **anova** | ❌ F=0.9999、p=0.39，**零警告** | ✅ 报 `DQ_WARN` |
| **correlation** | ❌ 静默 | ✅ 报 `DQ_WARN` |
| **cfa** | ❌ 仍报"模型拟合良好" | ✅ 报 `DQ_WARN` |

而 ANOVA / 相关 / t 检验恰恰是最容易被单个录入错误摧毁的方法。

#### F1：改成"结构上不可能漏"的接线方式

不是补 21 个调用点——那正是缺陷的成因（每新增一个方法就要记得再写一次，漏了不报错）。
而是把 `READ_CSV` 从 `read.csv(...)` **表达式**改成**包装函数调用** `rwb_read(dataFile)`：

```r
rwb_read <- function(dataFile) {
  d <- read.csv(dataFile, ..., na.strings = <同源哨兵>)
  num_cols <- names(d)[vapply(d, is.numeric, logical(1))]
  if (length(num_cols) > 0) r_quality_check_all(d, num_cols)
  d
}
```

因为 22 个生成器本来都写成 `data <- ${READ_CSV}`，改这一处即全覆盖。
**未来新增方法结构上不可能再漏**（不读数据就没法分析）。

> 配套在验证脚本里加了 **33 条结构断言**（每个场景一条 `data_quality.hooked`）：
> 只要生成的脚本不再走 `rwb_read`，立刻变红。实测把 `READ_CSV` 改回裸 `read.csv`
> 会触发 **33 条 FAIL**——这条防线是有效的。

#### F2：量表上限自动推断（此前值域检查形同不存在）

`out_of_range` 依赖调用方传 `likert_max`，但**没有任何调用方传**，
所以该分支从未触发过（CFA 数据里 q3 含 7 和 0，正常跑完无提示）。

现在改为保守推断：全整数、min≥0、唯一值 2–10 的列视为定序题项，
若 ≥60% 的候选题项共享同一最大值且 ≤10，就认定它是量表上限；**推断失败则不猜**。

实测：5 点量表里注入 `7` 和 `0` → 正确报 `DQ_WARN|q5|out_of_range|2`；
干净的 1–5 数据不误报。

#### F3：接入导入流程与界面（此前纯函数无人调用）

`checkDataQuality()` 有实现、有单测，但 **DataPage / 导入流程零调用点**——
纯函数正确、用户完全看不到。现在：

- `ParseResult` 新增 `qualityIssues` 字段，在**统一的构造点**计算，
  所以 CSV / Excel / .sav 三条导入路径**一次接线全部覆盖**
- `DataPage` 新增质量警告条：严重级红色、轻微级黄色，显示变量名 + 类型 + 数量，
  并可**点击定位到数据预览的对应行**（2 秒渐隐高亮）
- 干净数据上整块 UI 不渲染（不制造噪音）
- 明确标注"以上仅为提醒，软件没有修改你的任何数据"

#### F4：分级 + 样本量自适应（消除误报导致的"告警疲劳"）

此前对所有极值都报 `DQ_WARN` 且文案一律写"may change significance"，
实测 **n=12 的干净数据就有 4 条误报**——用户会习惯性忽略，真出事时也就不看了。

改为两级 + 样本量自适应（R 侧与 TS 侧逐条对应）：

| 样本量 | 严重级 `DQ_WARN` | 轻微级 `DQ_NOTE` |
|---|---|---|
| n ≥ 20 | \|z\| > 4 或超 3×IQR | \|z\| > 3 或超 1.5×IQR |
| **n < 20** | 同上 | **不报**（小样本近围栏全是噪声） |

**实测验收**：`reliability.csv`（n=12 干净数据）从 4 条误报 → **0 条**。

> 顺带修了一个真实漏报：**IQR=0 时（≥75% 同值，李克特极常见）z 规则在小样本下失效**。
> 实测 `[10,10,10,10,9999]` 在旧逻辑下一条都不报——单个极端值把 sd 拉大了，
> \|z\| 只有 1.79。现已补"相对众数偏离"的补位规则，该场景现在正确报 `DQ_WARN`。

### 🔴 修复 — CFA 组合信度 CR 对负标准化载荷做代数求和（D01）

**这是本版最严重的缺陷。** 含反向计分题（负载荷）的量表，CR 被严重低估。

```r
# 修复前：带符号求和，异号载荷互相抵消
sum_lam <- sum(lam_j)                  # Σλ = 0.93
cr_j <- (sum_lam^2) / (sum_lam^2 + sum_err)   # CR = 0.4359

# 修复后：用 |λ|（载荷的符号只反映计分方向，不改变该题承载的真分数方差）
sum_abs_lam <- sum(abs(lam_j))         # Σ|λ| = 2.37
cr_j <- (sum_abs_lam^2) / (sum_abs_lam^2 + sum_err)   # CR = 0.8339
```

实测（6 题 2 因子，F1 含一个 −0.72 的负载荷题）：

| | 修前 | 修后 | 真值 |
|---|---|---|---|
| CR | **0.4359** | **0.8339** | — |
| 低估幅度 | **−0.398** | — | — |

**关键不变式被违反**：`CR = (Σλ)²/((Σλ)²+Σθ)` 与 `AVE = Σλ²/(Σλ²+Σθ)` 在 λ 同号时必然 `CR ≥ AVE`；
修复前实测 `CR 0.4359 < AVE 0.6270`。现在**全场景强制断言 `CR ≥ AVE`**。

> **为什么问卷场景特别危险**：量表几乎必然含反向计分题（满意度、心理健康、自尊量表皆有），
> 而 CR 是报告量表质量的必需指标——用户会得出"我的量表不可靠"的**相反结论**。

### 🔴 新增 — 数据质量检查：离群值 / 值域越界（D02 / D03）

此前**完全没有**离群值检测（`outlier` / `IQR` / `离群` 全项目零命中）。
实测只把 **1 个单元格**改成 `1e6`：

| | 正常 | 注入 1 个 1e6 |
|---|---|---|
| ANOVA | F=229.13, p=5.6e-28（极显著） | F=0.9998, **p=0.374**（不显著） |
| Cronbach's α | 0.8434 | **−0.0000** |

**结论完全翻转，全程 rc=0、零警告。** 用户无从知道结果已被一个录入错误摧毁。

现在新增 `dataQuality.ts` 模块 + R 端 `r_quality_check_all()`，检查四类问题：
- **极端值**：`|z| > 3` 或超出 IQR 1.5 倍围栏（两者取并集：z 敏感、IQR 稳健）
- **值域越界**：调用方声明量表点数时检查 `min/max`
- **高缺失**：缺失率 > 30%
- **常量列**：唯一值 = 1

R 端输出 `DQ_WARN|变量|类型|计数|详情`，解析器转成用户可见的诊断警告。

### 🔴 新增 — R 层缺失哨兵纵深防御（D03）

`read.csv` 此前**没有 `na.strings`**。JS 侧确实兜住了（`DEFAULT_MISSING_SENTINELS`），
所以产品路径下没有现网 bug——但任何绕过 JS 层的路径（手工准备的数据、外部脚本、
将来的新执行入口）都会静默出错。实测把 `-999` 直接写进 CSV，ANOVA 均值从 **−115.75 变成 10.43**。

现在 `READ_CSV` 的 `na.strings` 与 JS 端**共用同一常量**（单一真相，不得两处各写一份）。

> ⚠️ **刻意不把 `99/999` 加入默认哨兵**：默认当缺失会静默污染统计量
> （百分制 99 分、年龄 99 岁可能是有效观测）。这条判断被保留，并加了机器化看守断言。

### 🟠 修复 — 信度分析不再静默修改用户数据（D05）

原实现会自动翻转与总分负相关的题项（`(min+max) - x`）——**用户提交的原始数据被静默改过**，
这与本项目「过程透明、可随时接管」的产品红线直接冲突。

现在改为：
- **明确告知**：输出 `RELIABILITY_NOTE` 说明翻转了哪些题、依据什么相关、翻转方式是什么，
  并声明「你的原始数据未被修改，但本次 alpha 用的是翻转后的值」
- **补上失效诊断**：CITC < 0 时输出 `RELIABILITY_WARN`，提示可能是未重编码的反向题
- **补上异质性诊断**：删除某题后 α 会上升时提示该题可能测量了不同内容

> 仍然自动反向是刻意的：检出未重编码的反向题后不处理，α 会严重偏低
> （实测同一数据 0.6130 → 0.8617），用户更难发现原因。**关键是「做了要说」。**

### 🟠 修复 — 有调节的中介：模型设定对用户可见（D04）

`Y` 方程用的是 `Y ~ M + X_c`，**未纳入 W 的主效应**。这是 Hayes Model 7 的一种常见设定取舍
（不同文献与实现并不一致），**不是计算错误**——但当 W 在理论上直接影响 Y 时，
b 路径与 index 会偏离「含 W」的设定（实测 0.7%~7.2%）。

问题是**该取舍用户看不到**。现在 `MM_NOTE` 明确声明 Y 方程的完整组成，并补充能力边界：
仅支持调节前半段路径（X→M），**第二阶段调节（Model 14）、双阶段调节（Model 15）、
多重中介链均不支持**。

### 🟢 修复 — 术语与文档（D10 / D11）

- **"整列删除" → "逐行删除（listwise / 个案剔除）"**（10 处）。原实现是 `complete.cases()` 的
  逐行删除，而这行文字会给学生看、可能被抄进论文方法部分
- README 断言数 310 → **956**（原文第 54 行写"310 项"、第 225 行写"839 项"，同一文件自相矛盾；
  中英文 README 共四处引用已全部统一为 956）
- `CFA_RELIAB` 补充字段语义表头与说明（原输出只有裸数字，第 3 列极易被误读为 Cronbach's α）
- 有调节的中介补充"Y 方程未纳入 W 主效应"与能力边界声明

### 🟠 验证基线补齐（D06）

**为什么 839 断言全绿仍漏掉 CR 低估 0.38？** 因为 30 个 fixture 全是理想数据：
载荷全是同向正数（`sum` 与 `sum(abs)` 恒等）、X²=0.0000、CFI=1、真值被精确复现。

本版补齐：

| 补充 | 内容 |
|---|---|
| `cfa_reverse` 场景 | 某因子含负载荷题项（F1 载荷 0.85 / 0.80 / **−0.72**） |
| `cfa_likert` 场景 | 5 点整数李克特 + 天花板效应 + MCAR/MAR 混合缺失 + 越界值/极端值 |
| `path_overid` 场景 | 过度识别的路径分析（此前该边界"零测试覆盖"） |
| **全局不变式断言** | `CR ≥ AVE`、`0 < CR ≤ 1`——**不依赖 fixture 覆盖**，符号约定一错就必红 |
| CI 强化 | 安装 `psych` + `boot`，并以 `RWB_REQUIRE_PSYCH=1` 运行，让两条**第二实现交叉断言从 SKIP 变成强制门禁** |

> `lavaan` 仍是"存在则跑、不存在则 SKIP"——它提供额外背书，但不该成为阻塞发布的必要条件
> （与"base R 零依赖"的产品红线一致）。

### 失败能力证明

`prove_failure_ability.R` 现覆盖 **10 处语义注入**（新增 D01 的 CR 符号、以及
"绕过统一读表入口"这一项结构性质），
并新增一道防护：**注入副本若自身语法错误导致一条断言都不产生，直接 exit 2 并报明原因**。

### 🟢 补强 — 连续变量在干净数据上不再报轻微极端值

第三方 issue 顺带指出：CFA fixture（n=800 的连续合成数据）在**完全干净**的状态下
仍会输出 6 行 `DQ_NOTE`。

根因是数学事实——**1.5×IQR 围栏在正态数据上本来就会命中约 0.6% 的观测**，
那是分布的固有性质，不是数据有问题。对量表题项报 note 有意义（5 点量表出现 9
值得看一眼），但对连续变量（年龄、收入、量表总分）报 note 几乎全是噪声。

**这与我修 F4 的逻辑是同一个：误报会让真警报失效。**

修法：新增 `rq_is_scale_column()`（R）/ `isLikertLikeColumn()`（TS），
判据与量表上限推断的"候选"一致（全整数 / min≥0 / 唯一值 2–10）。
**只有量表列才报 `DQ_NOTE`，连续列只报 `DQ_WARN`。**

| 场景 | 修复前 | 修复后 |
|---|---|---|
| CFA 连续变量 n=800（干净） | 6 行 `DQ_NOTE` | **0 行** |
| 连续变量 n=200（干净） | 有 note | **0 行** |
| **5 点量表列含轻微偏离** | 报 note | **仍报 note**（关键的未被误伤验证） |

### 🟢 补强 — F3 界面接线的可复现验证

上一轮 F3 只在代码层确认，没有验证"用户真的会看到"。项目当前没有 React 测试库
（引入会改变现有 18 个测试文件的 `environment: 'node'` 配置），因此改为
**静态契约测试**（`dataQualityUi.test.ts`，8 条）：

- 从 `ParseResult` 读取 `qualityIssues` 并计算严重级别
- 干净数据不渲染任何质量 UI（条件必须是 `length > 0`）
- 严重/轻微用不同配色与图标（⛔ / ⚠️）
- 每条显示变量名与类型标签
- "定位到该行"按钮按 `data-preview-row` 查找，且数据表行真的带这个属性
- 明确告知"软件没有修改你的数据"
- 中英文各 8 个 i18n 键齐全

变异测试：把 `qualityIssues` 的读取改成 `[]`（模拟"忘了接线"）→ 1 条变红；还原后全绿。

> ⚠️ 测试文件里已写明边界：这是**静态契约检查**，能抓"接线被删掉"，
> **抓不到**"颜色好不好看、点击滚动是否流畅"。视觉呈现仍需人工过一遍——
> **不把静态检查伪装成视觉验证。**

### 🔴 补强 — `data_quality.hooked` 断言曾经恒为真（门禁形同虚设）

**这是本版第三次修正，也是最能说明"断言本身也要被验证"的一次。**

上面「验证基线补齐」一节里，我加了一条结构断言 `data_quality.hooked`，
用来防止「将来有人绕过统一读表入口 `rwb_read()`」。问题是——**它永远为真**：

```r
# 当时的判据
uses_unified_read <- grepl("rwb_read(dataFile)", script_src, fixed = TRUE)
```

`R_COMMON` 会被拼进每一个生成脚本，而它里面恰好有一句**注释**：

```
# 所有生成器都写成 data <- rwb_read(dataFile)，因此把体检挂在这里 = 22 个方法全覆盖，
```

于是无论生成代码实际怎么读数据，`grepl` 都命中这句注释 → 恒为 `TRUE`。

**实测后果**（第三方按此复现，我本地也确认）：

| | 正常版 | 绕过版（mediation 改回裸 `read.csv`） |
|---|---|---|
| 注入单个 `1e6` 后的 DQ 输出 | 3 行 | **0 行**（体检完全失效） |
| `data_quality.hooked` | PASS | **PASS（本应 FAIL）** |
| 断言总数 / 退出码 | 1022 PASS / 0 | **1022 PASS / 0** |

即：读表入口已被绕过、离群值体检对该方法完全失效，而 CI 不会有任何提示。

> **教训：一条不可失败的断言比没有断言更糟——它让人以为有保护。**
> 用文本检索做结构断言时**必须先剔除注释**：注释描述的是"应该怎样"，
> 不是"实际怎样"，拿它当判据等于拿说明书当证据。

**修复：四层防线，任一失效其余仍能拦**（单层都可能再被击穿）：

| 层 | 判据 | 位置 |
|---|---|---|
| 1 | 剔除注释后，必须存在**可执行语句** `data <- rwb_read(dataFile)` | `run_validation.R` |
| 2 | 反向判据：`read.csv(` 只允许出现 **1 次**（`rwb_read` 定义内部） | `run_validation.R` |
| 3 | "绕过统一入口"加入失败能力 harness（第 10 处注入），让这道门禁**自身可失败** | `prove_failure_ability.R` |
| 4 | **TS 源码层**扫描：生成器不得出现字面量 `read.csv(` | `r-source-hygiene.test.ts` |

第 4 层额外价值：它**不依赖 fixture 是否重新生成**——CI 里有人忘了跑
`generate_fixtures.mjs` 也能拦住，且报错精确到文件。

**验证结果**（全部实测）：

```
正常脚本          data_quality.hooked PASS，no_bare_read 计数 = 1，1022 断言全 PASS
绕过读表入口      4 条 FAIL（hooked MISSING + no_bare_read 计数 2），exit 1
harness 第 10 处  绕过 mediation 后 2 条 data_quality.* 变红，判别力 ✓
TS 源码层注入     在 mediation.ts 写裸 read.csv → 1 条测试变红
```

### 失败能力证明

> 为什么要加这道防护：本次开发中就踩过一次——注入串里把换行写成字面 `` `n ``，
> 导致脚本解析失败、**所有**注入点都显示"未变红"。那看起来像"验证全线失守"，
> 实际是"注入脚本本身坏了"。不加防护就会把注入失误误判成"整套验证没有判别力"。

### 质量

| 检查项 | v0.3.2 | v0.3.3 |
|---|---|---|
| typecheck:node / web | 0 / 0 错误 | 0 / 0 错误 |
| lint | 0 error / 0 warning | 0 error / 0 warning |
| 单元测试 | 370 | **438**（18 文件） |
| 统计验证 | 17/17 方法，839 断言 | **22/22 方法，1022 断言** |
| 失败能力注入点 | 8 | **9**（1022 → 50 FAIL，exit 1） |
| fixtures 场景 | 30 | **33** |
| 数据质量检查覆盖面 | 无此功能 | **22/22 方法 + 界面可见**（F1/F3） |

### 已知局限

- 数据质量检查**只报告不修改**：不自动剔除离群值（剔除是统计决定，应由用户做），
  `na.strings` 也只影响读取、不动磁盘文件
- 值域检查只在调用方声明量表点数时进行——不知道范围就不猜
- IQR = 0 时弃权（≥50% 观测同值，李克特极常见）：此时无法区分录入错误与真实少数派
- D12（`pPair` 对 `p = NA` 的兜底）、D13（仓库根目录整理）、D14（Release 附件命名）
  等 P2/P3 项仍留在 `TECH_DEBT.md`，本版未处理

## [0.3.2] — 2026-11-02

> **因果链五方法：中介 / 调节 / 有调节的中介 / 路径分析 / SEM。**
> 延续零外部 R 包依赖的工程红线：中介与调节的 Bootstrap 用**手写重抽样**
> （不依赖 `mediation` / `boot` 包），SEM 用**纯 base R 的 ML 估计**（不依赖 `lavaan`）。
> 方法总数 17 → **22**。

### 新增 — 中介效应（Mediation）

- 模型：`M = i₁ + aX + e₁`；`Y = i₂ + c'X + bM + e₂`，总效应 `c = c' + a·b`。
- **核心自检**：带截距 OLS 下 `c − c' − a·b` **恒等于 0**，实现把它当硬断言
  （超过 1e-8 直接 `stop()`，不输出废数据）。实测 `|c − c' − a·b| = 0.000e+00`。
- **Bootstrap 是主推断**：间接/直接/总效应的 CI 一律取自重抽样的**百分位分位数**
  （`B = 5000`，固定种子 20260101），Sobel 正态度检验只作对照一并输出。
  契约明确要求 `ci_method` 如实标注，**不得**标 bca 却给 percentile。
- 三条效应**共用同一批重抽样索引**——否则 `indirect = a·b` 会把两批不同样本的
  估计相乘，CI 失去意义。
- `prop_mediated` 在 `total ≈ 0`（|total| ≤ 1e-8）时输出 `NA`，**绝不输出 Inf**
  （Inf 会被下游 `toNum()` 读成 null 或字符串，表格里凭空多出一个无穷大比率）。
- 标准化系数按契约口径：对 X/M/Y 分别做 z 分数后**重跑两个回归**，
  而不是用 `b·sdₓ/sd_y` 手工换算。

### 新增 — 调节效应（Moderation）

- 模型：`Y = b₀ + b₁X + b₂W + b₃(X·W) + e`，**默认对 X 与 W 中心化**并声明。
- **简单斜率的 SE 用线性组合**：`se = √(L′VL)`，`L = [0,1,0,w₀]`，`V = vcov(fit)`。
  > ⚠️ 契约点名的错误做法：在 w₀ 附近取子集重新回归算 SE 会给出**系统性偏小**的
  > SE，从而伪造显著。本实现的 oracle 专门做了对照断言
  > （`MOD_SLOPE.se_uses_linear_combination`，比较"与正确值"和"与子集重跑值"的距离）。
- ΔR²/ΔF 的对照模型是 `Y ~ X + W`（只含主效应）。
- **ΔF 必须等于交互项 t 的平方**（同一模型的两种呈现），实现内部自检。
- Johnson-Neyman 区间（可选，求解失败不中断主分析）。

### 新增 — 有调节的中介（Moderated Mediation）

- W 调节 **X→M** 这条路径（前半段调节）：
  `M = a₁ + a₂X + a₃W + a₄(X·W) + e`；`Y = c' + bM + cX + e`。
- 条件间接效应 `(a₂ + a₄W)·b`；**index of moderated mediation = a₄·b**。
- `MM_INDEX` 的 CI **必须来自 Bootstrap**（不能只用 Sobel 近似）。
- 条件间接效应报告 3 个水平（W 在 mean−1SD / mean / mean+1SD）。
- **强制提示**：index 显著 ≠ 每个水平都显著，两者必须分开报告。

### 新增 — 路径分析（Path Analysis）

- 观测变量路径分析，用户给变量 + 路径列表（`"X > M, M > Y, X > Y"`）。
- 每个内生变量跑一个 OLS：`dv ~ 所有指向它的节点`。
- 效应分解：`direct` + `indirect`（所有中介通路的乘积和）= `total`，
  且**必须验证** `total == direct + indirect`。无中介通路时 `indirect` 输出 0 而非 NA。
- 环路检测后 `stop()`（有环的路径图无法做效应分解）。

#### ⚠️ OLS 逐方程 vs 联合 ML 的等价性边界（必须向用户说清）

本版路径分析用 **OLS 逐方程估计**，不是 ML-SEM。两者的关系是：

- **恰好识别（just-identified）时二者等价**：没有全局约束时，逐方程 OLS 与
  联合 ML 给出**同一组**路径系数估计。此时"用 OLS"不损失任何精度。
- **过度识别（over-identified）时不等价**：一旦模型有全局约束
  （例如强制某两条路径相等、或变量间存在递推之外的相关），OLS 逐方程就**忽略**
  这些约束，结果与 ML 不同；而且 OLS 无法给出全局拟合指标（CFI/RMSEA）。
- 因此**本版路径分析不输出 CFI/TLI/RMSEA**——那不是"漏了"，而是 OLS 逐方程
  本就无法估计它们。需要全局拟合指标请用 SEM（第五节）。
- 产品在 `PATH_NOTE` 里显式声明这一点，避免用户把"逐方程 OLS"误当成 ML-SEM 结果。

### 新增 — 结构方程模型（SEM）

- 支持 2–4 个潜变量、每潜变量 2–6 个指标、潜变量间递归路径。
- **ML 拟合**，与 CFA 同一框架：`F_ML = ln|Σ| + tr(RΣ⁻¹) − ln|R| − p`；
  拟合指标公式与 v0.3.1 的 CFA **完全一致**（复用同一套）。
- 潜变量标准化识别（潜变量方差固定为 1）：结构模型 `η = Bη + ζ`，
  `Φ = (I−B)⁻¹Ψ(I−B)⁻ᵀ`，`Ψⱼ = 1 − R²ⱼ` 按拓扑序递推。
- `optim(method="BFGS")` + 5 个起点取 F 最小，固定种子可复现。
- 标准误：数值 Hessian `V = 2/(n−1)·H⁻¹`。
- **`B` 的填充方向必须是 `B[被解释行, 解释列]`** —— 原型第一版写成
  `matrix(c(1,g,0,1), byrow=TRUE)` 导致 `I−B` 奇异
  （`Lapack dgesv: system is exactly singular`），整个 SEM 完全不可用。
  本版在代码与注释里都钉死了这个方向。
- `diag(Φ) = 1` 在拟合完成后显式验证，不满足直接 `stop()`，绝不输出看似正常的废数据。

#### 判别力证据（真实运行）

| 场景 | 结构路径 γ | 估计值 | p | CFI | 判读 |
|---|---|---|---|---|---|
| `sem`（真值 γ=.5） | 0.5 | **0.5000** | **1.64e-34** | 1.0000 | 路径显著 ✓ |
| `sem_null`（真值 γ=0） | 0 | **0.0000** | **1.0000** | 1.0000 | 路径不显著 ✓ |

> ⚠️ **一个容易写错的判别力设计**：`sem_null` 的数据本身就是两因子正交（γ=0），
> 所以"γ=0 的模型"是**正确模型**，它的 CFI 当然等于 1。
> 用"CFI 变差"当判别力是把**模型拟合**与**效应存在**混为一谈
> （本版 oracle 第一稿就这么写错了，被自己的基线跑红抓到）。
> 正确的判别力是：**结构路径的显著性**必须随真值变化。

### 验证 — 独立 oracle 统计验证体系扩展到 22 方法 / 839 断言

统计验证从 v0.3.1 的 17 方法 / 536 断言扩展到 **22 方法 / 839 断言**，
`Rscript scripts/validate/run_validation.R` 全 PASS 且退出码 0。
fixtures 从 22 场景 / 17 方法扩展到 **30 场景 / 22 方法**。

新增 oracle 全部走**与被测实现不同的计算路径**（本项目铁律；v0.2.5 曾因
"参考实现和被测实现是同一段字符串"而污染 README）：

- **中介**：实现用 `lm.fit()` 取系数；oracle 用**显式矩阵代数**
  `solve(crossprod(X)) %*% crossprod(X, y)` 手算，完全不碰 `lm`。
  Bootstrap 由实现手写 `sample.int` 重抽样；oracle 用 **`boot::boot()` + `boot::boot.ci()`**
  （R 推荐包 v1.3.32）独立做，`R = 2000`（与实现的 5000 不同）。
  实测间接效应 CI 两条路径：oracle `[0.226268, 0.380351]` vs 实现 `[0.2238, 0.3861]`。
- **调节**：**两套参数化**交叉验证——实现对 X/W 中心化后建模，
  oracle 用**未中心化**的原始变量建模，交互项系数必须**完全相等**
  （中心化是线性变换，不改变交互项）。实测差 **6.95e-14**。
  简单斜率 SE 用线性组合独立复算，并额外断言"更接近 L′VL 而非子集重跑"。
- **有调节的中介**：`index = a₄·b` 与 **Bootstrap 乘积分布的均值**两条路径对照
  （实测 `0.149452` vs `0.149577`）。另有不变量：
  `(W=+1SD 的 indirect) − (W=−1SD 的 indirect) = 2·SD·index`。
- **路径分析**：实现按内生变量逐方程拟合后递归；oracle 用**邻接矩阵的通路枚举**
  （显式枚举 X→Y 的所有无环通路求乘积和）——不同的算法结构。
  断言 `total == direct + indirect`（容差 1e-3）。
- **SEM**：与 v0.3.1 的 CFA oracle 同一策略——实现对 `Φ` 用结构 B 矩阵 + `optim(BFGS)`，
  oracle 用 **Cholesky/相关参数化 + `nlm`**；`ln|Σ|` 用特征值展开
  （实现用 `determinant()`）、`Σ⁻¹` 用 `chol2inv(chol())`。
  实测 F_ML 代入后 chisq=1.79e-08、CFI/TLI/RMSEA/SRMR 全部一致。
  另有与参数化无关的不变式：`diag(Σ) = 1`、`df = p(p+1)/2 − npar`。

#### fixtures 的真值恢复精度（真实实测）

全部数据**确定性构造**（固定种子 LCG + Box-Muller + Gram-Schmidt 精确正交化），
因此 OLS 系数**精确**等于数据生成时的真值（误差仅来自 4 位小数舍入）：

| 场景 | 真值 | 实测恢复 | 误差 |
|---|---|---|---|
| mediation `a` | 0.500 | **0.499999** | 1e-06 |
| mediation `b` | 0.600 | **0.599999** | 1e-06 |
| mediation `c'` | 0.200 | **0.200003** | 3e-06 |
| mediation `c` | 0.500 | **0.500002** | 2e-06 |
| mediation 恒等式 `\|c−c'−a·b\|` | 0 | **1.11e-16** | — |
| mediation `prop_mediated` | 0.600 | **0.599995** | 5e-06 |
| moderation `b1` | 0.300 | **0.300113** | 1.1e-04 |
| moderation `b2` | 0.400 | **0.398840** | 1.2e-03 |
| moderation `b3` | 0.500 | **0.499968** | 3.2e-05 |
| moderation_null `b3` | 0 | **0.000080** | 8e-05 |
| modmed `a2` / `a4` / `b` | .4 / .3 / .5 | **.3997 / .2996 / .4988** | ≤ 2e-03 |
| modmed `index` | 0.150 | **0.149452** | 5.5e-04 |
| path direct / indirect / total | .2 / .3 / .5 | **.199998 / .300003 / .500001** | ≤ 3e-06 |
| SEM γ | 0.500 | **0.5000** | < 1e-04 |
| SEM 载荷 | .80/.75/.70, .82/.76/.71 | **.8000/.7500/.7000, .8200/.7600/.7100** | < 1e-04 |
| SEM 相关阵 vs 理论模型 | — | **max\|Δ\| = 3.77e-06** | — |

#### 失败能力实证（真实运行，可复现）

`Rscript scripts/validate/prove_failure_ability.R`（`npm run validate:oracle-failure`）：

**第 0 步先检查基线是否全 PASS** —— 基线有 FAIL 时"注入后 exit 1"证明不了任何事
（那个 exit 1 可能与注入无关）。本 harness 把这一步做成硬前置。

八处注入（v0.3.1 三处 + v0.3.2 五处）：

| # | 方法 | 注入内容 | 变红的断言 |
|---|---|---|---|
| 1 | Harman | 首成分占比 × 2 | `HARMAN_SUMMARY.first_pct` / `ok` / `CONCL.direction` |
| 2 | CFA | 零模型卡方符号取反 | `CFA_NULLMODEL.chisq` / `CFI` / `TLI` |
| 3 | CVI | 阈值 0.83 → 0.75 | `p_c` / `kappa` / `verdict` |
| 4 | 中介 | 间接效应 `a*b` → `a+b` | `MED_EFFECT.indirect` / `prop_mediated` / `MED_SOBEL.z` |
| 5 | 调节 | 交互项系数 × 1.5 | `MOD_COEF.x_w.coef` |
| 6 | 有调节中介 | index `a4*b` → `a2*b` | `MM_INDEX.index` / `cond_gap_equals_2sd_index` |
| 7 | 路径分析 | indirect 置 0 | `PATH_EFFECT.indirect` / `total` / `total_gt_direct` |
| 8 | SEM | CFI 与 TLI 互换 | `SEM_FIT.cfi` |

实测：**基线 839 断言全 PASS（exit 0）→ 注入后 PASS 797 / FAIL 42（exit 1）**，
八处注入**各自**都有对应断言变红（harness 逐点核对，只有一处生效会判 harness 自身失败）。

> 💡 本 harness 在开发期**自己抓到过一个盲区**：第 5 处注入最初改的是
> `b3_centered` 变量，但那只喂给"中心化不变式"断言，不驱动 `MOD_COEF.x_w`，
> 于是 Moderation 那一栏显示"未变红（盲区！）"。改成注入真正驱动断言的系数后才通过。
> 这说明"注入要落在**被断言消费的那条数据流**上"，随便改个变量名不算证明。

### 修复 — 开发期发现并修复的缺陷

1. **`sem.ts` 模板字符串内的反引号导致编译失败**（阻断级）：R 注释里写了
   Markdown 反引号，把 TS 模板字符串提前关闭，esbuild 报
   `Expected ";" but found "f_spread"`，**全部 fixtures 生成失败**。
   这正是 `r-source-hygiene.test.ts` 专门防护的事故类型（v0.3.1 已记录"实际踩到 3 次"）。
   R 代码里确实需要反引号时（如 R 的非标准变量名）必须用 `\x60` 或 `${'`'}` 转义。
2. **SEM 多起点一致性判据误报**：原实现用**相对**极差判"多解"，在 F_ML 收敛到
   接近 0（近乎完美拟合）时必然误报——实测 F_ML 在 `4.814e-11` 与 `4.826e-11` 之间，
   绝对差仅 **1.2e-13**（纯浮点噪声），相对极差却是 **0.0024**，于是给用户弹
   "多解风险，请复核模型设定"。这是拿噪声吓人，且让人怀疑一个其实完美的拟合。
   **修法**：以**绝对差**为主判据（`f_spread > 1e-6` 才警告），提示语改报绝对极差+容差。
   修正后实测：`F_ML 绝对极差 2.31e-14（容差 1e-06，一致）`。
3. **oracle 自身的判别力设计错误**（开发期自查发现）：`sem_null` 最初断言
   "CFI 必须变差"，但该数据本身 γ=0，所以 γ=0 模型是**正确模型**、CFI 自然为 1。
   把"模型拟合"与"效应存在"混为一谈。已改为断言**结构路径不显著**（p > .05）。

### 其它

- `generate_fixtures.mjs` 的**正交化函数修复**：原实现的 Gram-Schmidt 投影写成
  `x − dot·q`，漏掉了 `dot / ‖q‖²` 的归一化，导致"看起来做了正交化、实际没做"
  （实测 `cor(z_x, e₁)` 高达 **0.996**，比完全不做更危险）。
  修复后 `cor ≈ 1e-17`。这个修正**也让 v0.3.1 的 CFA fixtures 更准**
  （`max|cor − 模型|` 从 9.7e-04 降到 **4.9e-06**）。
- 调节/有调节的中介的残差必须对**全部回归项**正交，包括乘积项 `X·W`。
  只对 X、W 正交化会让 b₃ 算出 0.475 而非 0.500（开发期实测）。

## [0.3.1] — 2026-10-25

> **问卷效度进阶：验证性因子分析（CFA）、内容效度指数（CVI）、Harman 单因子检验。**
> 三个方法延续 v0.3.0 的工程红线：**零外部 R 包依赖**。
> CFA 用纯 base R 实现极大似然估计，**不依赖 `lavaan`**——本机实测 lavaan 未安装，
> 若依赖它，整条验证线在干净机器上无法运行。
> 方法总数 14 → **17**。

### 新增 — 验证性因子分析（CFA）

- **新增「验证性因子分析」向导方法**，检验量表的结构效度。纯 base R 实现
  ML 估计：角度参数化保证 Φ（因子相关矩阵）合法 + `optim(method = "BFGS")`
  + 3 个起点取 F 最小者。
- **算法要点（与 lavaan 的口径对齐）**：
  - 参数量 `npar = 2p + k(k−1)/2`（p 个载荷 + p 个误差方差 + k(k−1)/2 个因子相关）；
    `df = p(p+1)/2 − npar`。`df < 0` 判为不可识别并明确报错，`df = 0` 为恰好识别。
  - 拟合函数 `F_ML = ln|Σ| + tr(RΣ⁻¹) − ln|R| − p`，`χ² = (n−1)·F_ML`。
  - 零模型 `χ²_null = −(n−1)·ln|R|`，`df_null = p(p−1)/2`。
  - `CFI = 1 − max(χ²−df,0) / max(χ²−df, χ²_null−df_null, 0)`；
    `TLI = (χ²_null/df_null − χ²/df) / (χ²_null/df_null − 1)`；
    `RMSEA = √(max(χ²−df,0)/(df·(n−1)))`；`SRMR` 按 √σ_jj 双重标准化后取残差均方根。
    三者在 `df ≤ 0` 时分别取 1、1、0（无判别力，输出提示）。
- **符号统一**：因子方向不定，整列取反不改变拟合。按"列内 |载荷| 最大者为正"
  翻转，**并同步翻转 Φ 的对应行与列**。不这样做会出现整列负载荷且 φ 符号相反
  ——这是开发原型时实测到的真实缺陷。
- **标准化载荷的 delta 法标准误**：`V = 2/(n−1)·H⁻¹`（H 为 F_ML 的数值 Hessian），
  再对"标准化载荷关于全部参数"的数值 Jacobian 做 delta 法传播。
  同时给出 `SE` / `z` / `p` / `R²`。
- **输出三组指标**：模型拟合指标（含判定）、标准化载荷表（题项/因子/载荷/SE/z/p/R²）、
  因子相关与信效度（`CFA_RELIAB`：CR / AVE / √AVE）。
- **Heywood 检测**：任一误差方差 ≤ 1e−6 或 |标准化载荷| > 1 时输出 `CFA_NOTE`
  提醒解落在边界。
- **样本量门槛**：`n ≥ 100` 才做 CFA，不足直接 `stop()` 并给出明确文案。

#### 判别力证据（本版验收的核心）

用**确定性生成**的已知真值数据（6 题项、2 因子、n = 800、真值载荷
0.85/0.80/0.75 | 0.82/0.78/0.72、φ12 = 0.35）验证：

| 模型 | χ² | df | CFI | TLI | RMSEA | SRMR |
|---|---|---|---|---|---|---|
| 正确模型（2 因子） | 0.0021 | 8 | **1.0000** | 1.0080 | 0.0000 | 0.0002 |
| 失配模型（同一数据强制 1 因子） | 749.5719 | 9 | **0.6218** | 0.3697 | 0.3209 | 0.1887 |

CFI 从 1.0000 掉到 0.6218（差 0.3782）——证明该指标**不是恒等于 1 的摆设**，
而是真的能区分正确与错误模型。标准化载荷的最大恢复误差为 0.0002，
φ12 估计 0.3497（真值 0.35）。另用 9 题项 3 因子数据验证因子数**不是碰巧等于 2**
（该场景 CFI 同样为 1.0000，三因子相关 0.30/0.25/0.20 全部恢复）。

#### ⚠️ 已知局限：EFA → CFA 同源样本

因子归属由**同一脚本内的 EFA**（主成分 + varimax）自动导出，即本版实现的
"EFA → CFA 串联"。这带来一个**必须向用户说明的局限**：

- 结构是在**同一份数据**上探索出来、又用同一份数据去验证的，
  属于**探索—验证同源**。这种做法会**高估**模型拟合优度：
  数据里偶然存在的题项聚簇会被 EFA 捕捉，再被 CFA 当成先验结构确认。
- 理想做法是在**独立样本**上复核（交叉验证 / 分半样本）。本版做不到
  （单文件导入 + 单次分析的产品形态），因此在 `CFA_NOTE` 中显式提示用户。
- 这不是实现缺陷，而是**方法学边界**；README 的验证边界一节也有同样声明。

### 新增 — 内容效度指数（CVI）

- **新增「内容效度指数」向导方法**，用于评价量表题项的内容效度。
  数据形态为**行 = 专家、列 = 题项**的 1–4 相关性评分矩阵。
- **输出两层指标**：
  - 逐题：I-CVI（评 ≥3 的专家数 / 专家总数）、修正 Kappa `k*`、`Pc`、判读结论
  - 量表级：S-CVI/Ave（各 I-CVI 均值，建议 ≥ 0.90）、
    S-CVI/UA（全部专家均评 ≥3 的题项比例，建议 ≥ 0.80）
- **I-CVI 判定阈值随专家数变化**（Lynn 1986；Polit & Beck 2006 /
  Polit, Beck & Owen 2007）：
  `n ≤ 5 → 1.00`、`6 ≤ n ≤ 8 → 0.83`、`n ≥ 9 → 0.78`。
  阈值必须与离散可达性一致：n = 6 时 5/6 = 0.8333 恰好达标；
  n = 9 时 7/9 = 0.7778 **不达标**，必须 8/9 = 0.8889。
- **修正 Kappa** `k* = (I-CVI − Pc)/(1 − Pc)`，
  `Pc = C(n, A)/2^n`（**单点二项系数**，不是尾概率和），`A = ceiling(阈值 × n)`。
  易错点：写成尾概率和时 n=6、A=5 会得到 7/64 = 0.109375，而正确单点值为
  6/64 = 0.09375。
- **四级判读**（Cicchetti & Sparrow）：`优秀`(k* > .74) / `良好`(.60–.74) /
  `尚可`(.40–.60) / `需修改`(< .40)。
- **数据校验**：取值必须为整数且落在 1–4、不得有缺失，否则 `stop()` 并明确指出
  是哪位专家的哪个题项。

### 新增 — Harman 单因子检验（共同方法偏差）

- **新增「Harman 单因子检验」向导方法**。未旋转主成分分析，
  输出特征值 > 1 的成分及其方差解释率，并给出首成分解释率。
- **判据**：首成分解释率 `< 40%` **且** 特征值 > 1 的成分多于 1 个 →
  未发现严重共同方法偏差。
- **判据的判别力用两组数据双向验证**：

  | 数据 | 首成分解释率 | λ>1 成分数 | 判定 |
  |---|---|---|---|
  | 中等相关（两个 3 题簇） | 37.55% | 2 | 未发现严重偏差 |
  | 单一强因子（载荷≈0.8） | 70.14% | 1 | 存在明显偏差 |

  两组分居 40% 判据两侧，若判据写反必有一条变红。
- **必须输出方法学提醒**：Harman 检验**灵敏度低**，只能作为初步筛查，
  **不能证明**不存在共同方法偏差。这句话在产品输出里是强制的，不是可选文案。

### 验证 — 独立 oracle 统计验证体系扩展到 17 方法 / 536 断言

统计验证从 v0.3.0 的 14 方法 / 310 断言扩展到 **17 方法 / 536 断言**，
`Rscript scripts/validate/run_validation.R` 全 PASS 且退出码 0。

新增 oracle 全部走**与被测实现不同的计算路径**（这是本项目对"验证"的硬要求，
v0.2.5 曾因"参考实现和被测实现是同一段字符串"而污染 README）：

- **CFA**：实现用「角度参数化 Φ + `optim(BFGS)`」，oracle 用
  「Φ 的 Cholesky 下三角自由估计 + `nlm` 的 Newton 型优化」——
  两者参数向量的含义都不同。另有三处路径差异：`ln|Σ|` 用特征值展开
  （实现用 `determinant()`）、`Σ⁻¹` 用 `chol2inv(chol())`（实现用 `solve()`）。
  两套优化器在 6 个 fixture 上给出的 `F_ML` **相对差 5.8e-10**。
  另有与参数化无关的不变式断言：`diag(Σ) = 1`（相关阵拟合）、
  `Σλ² + θ_std = 1`、`df = p(p+1)/2 − (2p + k(k−1)/2)`。
- **CVI**：oracle 用**逐专家穷举计数**独立算 I-CVI 与 S-CVI/UA，
  Kappa 用 `choose()` 独立算 `Pc`；阈值表在 oracle 里**重写一份**，
  不读实现的阈值向量（这条设计在本版直接抓到了阈值表的口径错误）。
- **Harman**：oracle 用 `eigen(cor(X))` 独立算首特征值占比，
  与被测的 `prcomp()` 路径比对；另用 SVD 奇异值做**第二重自校验**
  （两条 oracle 路径互相差 1.8e-15）。

#### 失败能力实证（可复现）

验证脚本能"变红"这件事本身也必须被证明，否则无法区分
"真的通过"和"永远不会失败"。新增 `scripts/validate/prove_failure_ability.R`：
向三处 oracle 注入**语义错误**（不是语法错误——语法错误只能证明 parse 失败），
确认断言变红且退出码为 1。

| 注入点 | 注入内容 | 结果 |
|---|---|---|
| Harman | 首成分占比 × 2 | `HARMAN_SUMMARY.first_pct` / `ok` / `CONCL.direction` 变红 |
| CFA | 零模型卡方符号取反 | `CFA_NULLMODEL.chisq` / `CFI` / `TLI` 变红 |
| CVI | 阈值 0.83 → 0.75 | `p_c` / `kappa` / `verdict` 变红 |

实测：**536 断言 → PASS 510 / FAIL 26，退出码 1**；三个注入点各自都有断言变红
（harness 会逐点核对，只有一处生效会判 harness 自身失败）。

### 修复 — 开发期发现并修复的 3 个真实缺陷

本版的验证体系在开发期抓到了三个缺陷，全部记录在案（**验证的价值在于发现问题，
而不是给出绿灯**）：

1. **CFA 在 `n_fac ≥ 2` 时必然崩溃**：`phi_idx` 只填了下三角，
   但取值用了 `phi_idx[a, b]`（a < b 落在上三角 = 0），
   `se_phi[0]` 得到 `numeric(0)`，`if (is.finite(numeric(0)))` 抛
   "missing value where TRUE/FALSE needed"。**2 因子与 3 因子两个场景全部崩**，
   只有 k=1 的失配场景能跑完。修复为 `phi_idx[b, a]`。
2. **CVI 阈值表口径错误**：初稿把"6–8 位专家"的阈值写成 0.78 / 0.75（偏松），
   比文献宽松，后果是 **n=6 时仅 5/6 认同会被误判为合格**——
   这是一条会直接写进论文的效度结论。已按 Lynn 1986 / Polit et al. 2007
   修正为 0.83，并同步修正 `Pc` 的 `A = ceiling(阈值 × n)`。
3. **CFA 的 `unstd_load` 与 `std_load` 恒等**：因为拟合用的是相关矩阵 R，
   模型隐含 Σ 的对角线恒为 1，于是 `std_lam = λ/√diag(Σ) = λ`，
   两个字段永远相同——**声明了两个字段却永远给同一个数**，
   正是本项目最忌讳的那类隐性缺陷。修复为
   `unstd_load = std_load × sd(原始列)`，这与"对原始协方差矩阵拟合得到的
   未标准化载荷"等价，有真实含义。验证侧加了紧断言
   `unstd_load / sd(原始列) ≈ std_load`，可同时抓住"两者恒等"与"换错尺度"。

### 其它

- `scripts/validate/generate_fixtures.mjs`：新增 6 个场景（CFA 2 因子 /
  CFA 3 因子 / CFA 失配 / CVI / Harman 中等相关 / Harman 强相关），
  fixtures 从 16 场景 14 方法扩展到 **22 场景 17 方法**。
  数据全部**确定性生成**：用固定种子的线性同余发生器 + Box-Muller 造序列，
  再 Gram-Schmidt **精确正交化**，因此样本相关矩阵精确等于 `ΛΦΛ' + Θ`，
  「载荷恢复误差」断言可以收紧到 0.02（若用近似正交数据，该断言会退化为
  只能证明"大致正确"）。
- 每列刻意给**不同的均值与尺度**（sd 0.70 → 1.45）。若不这样做，
  原始尺度载荷与标准化载荷在数值上几乎相等，缺陷 3 就永远抓不到。
- `scripts/validate/README.md`、`VALIDATION_RESULTS.md` 同步更新。

## [0.3.0] — 2026-10-22

> **问卷效度线开启 + 结构化结果协议 + AI 自动执行。**
> 全部新增功能均**零外部 R 包依赖**（不依赖 psych / lavaan / jsonlite），
> 只要装了 R 就能用——这是本版最重要的工程决策。

### 新增 — 探索性因子分析（EFA）

- **新增「探索性因子分析」向导方法**，用于检验量表结构效度。输出三张三线表：
  1. **KMO 与 Bartlett 球形检验**（含判定：极佳/适合/尚可/勉强/不适合）
  2. **方差解释**（特征值、方差解释率、累计解释率）
  3. **旋转后因子载荷矩阵**（动态列，含共同度）
- **纯 base R 实现，不依赖 `psych`**。问卷效度是社科论文刚需，而 `psych` 是
  编译型重包（依赖 `mnormt` 等），装不上的机器会让整条问卷线不可用。
  EFA 的全部计算都能用 base R + `stats` 完成：
  - 相关矩阵、Bartlett 球形检验（闭式解 `-(n-1-(2p+5)/6)·ln|R|`）
  - KMO（基于相关矩阵逆的偏相关）
  - 特征值分解、主成分法载荷
  - varimax 正交旋转（`stats::varimax` 本身就是 base R 自带）
- **6 个独立 oracle 交叉验证，误差全部为 0**：
  Bartlett 两种等价算法、特征值和 = p、KMO 两种求逆算法、
  旋转前后共同度不变（正交旋转保范数）、旋转矩阵正交性 T'T = I。
- **载荷符号统一**：特征向量符号是任意的，不处理会出现整列负载荷导致无法解释。
  按"列内绝对值最大者为正"翻转（与 psych 惯例一致）。
- **已用已知因子结构数据验证**：2 因子模型下 q1-q4 与 q5-q8 逐题归并正确，
  交叉载荷接近 0，载荷值 0.84–0.91。

### 新增 — 结构化结果协议（`resultSchema.ts`）

- 定义 14 种方法的**结构化结果类型**，字段名与 R 端 JSON 一一对应、不做二次映射。
- 这是对 v0.2.x 解析层脆弱性的**根治**：此前 R 端 `cat()` 人读文本、TS 端用
  固定下标猜，已造成四次真实事故（ANOVA 读错列、负数被删、独立样本 t 的均值差
  取错、单样本 t 的 CI 下限取成 p 值）。有了类型协议后，**下标错位不再可能**。
- 同期在 `rService` 的 `R_COMMON` 中加入 base R 实现的 JSON 序列化辅助函数
  （`jstr`/`jnum`/`jbool`/`jarr_num`/`jarr_str`/`jp`/`jdiag`/`jemit`），
  **不依赖 `jsonlite`**（它不在 base/recommended 集合里）。
  实测可精确保留 `1.6696692e-31` 这类极小 p 值。

### 新增 — AI 自动执行

- **AI 生成 R 代码后默认自动执行**，用户无需再点一次「执行」。
  对话页状态栏新增「自动执行」开关，可关闭回到"先看代码再手动执行"的教学模式，
  选择持久化保存。
- **产品红线不变**：自动执行时代码块、三线表、原始输出**始终可见**，
  用户随时可以关闭开关接管。目标是"可解释的自动化"，不是黑箱。

### 修复 — 开发过程中发现并防护的三类事故

开发本版时在同一个地方反复踩坑，因此补了 `r-source-hygiene.test.ts`（28 个用例）：

- **`R_COMMON` 内出现反引号会提前关闭 TS 模板字符串**（实际踩到 3 次）。
  `R_COMMON` 用 `String.raw` 包裹，内部任何一个反引号——哪怕写在 R 注释里——
  都会让模板在该处结束，后续 R 代码被当成 JS 解析，整个文件编译失败。
- **R 注释里的不配对双引号会破坏"剥离字符串"类工具**（实际踩到 1 次）。
  导致测试报出假的"多余的 }"。
- **配置文件带 UTF-8 BOM**（实际踩到 1 次）。用 PowerShell 的 `Set-Content`
  改 `package.json` 版本号时写入了 BOM，Vite 加载配置时报
  `SyntaxError: Unexpected token`，构建失败。

### 验证方式

| 检查项 | 结果 |
|--------|------|
| `npm run typecheck:node` / `typecheck:web` | 分别 0 错误 |
| `npm run lint` | **0 error / 0 warning**（v0.2.6 为 6 warning） |
| `npm test` | 12 文件 / **213 测试全通过**（v0.2.6 为 158） |
| `npm run build` | 成功 |
| `Rscript scripts/validate/run_validation.R` | **14/14 方法，310 断言全通过**（原 13/282） |
| EFA 独立 oracle | Bartlett 用 `determinant()`、KMO 用 `chol2inv()` —— 与实现走不同路径；另含共同度不变量、Σλ=p、结构效度 |
| EFA 变异测试 | KMO 公式改错 → FAIL；**因子数硬编码为 2 → 3 条断言 FAIL**（3 因子数据集专为此设计） |
| EFA 端到端（真实 R 4.6.0） | 2 因子与 3 因子结构逐题归并正确；单因子 + 缺失值场景 7/7 通过 |

### 改进 — 静态检查全清（6 → 0 warning）

发布前审查发现 lint 有 6 条 warning，全部来自**违反 React Fast Refresh 约定**
（组件文件既导出组件又导出常量/函数，会让热更新悄悄失效）和**测试文件的未使用变量**。
本次不通过 `eslint-disable` 压制，而是**把导出搬到正确的位置**：

- `ThreeLineTable.tsx` 里的 `threeLineTableToHTML` / `escapeHtml` / `formatCellValue`
  抽到纯 TS 模块 `threeLineTableUtils.ts`。顺带消除了同一函数定义在两个地方的
  影子重复（此前 React 组件与 HTML 导出各写一份 `formatCell`）。
- `WizardPage.tsx` 里的 `AnalysisMethod` 类型与 `METHODS` 数组抽到 `data/methodRegistry.ts`，
  使"方法注册表"成为一个独立可测模块，同时恢复 Fast Refresh 的局部热更新。
- 三个 Context 文件（`AIContext` / `DataContext` / `RContext`）的 `useAI` / `useData`
  / `useR` 通过 ESLint 的 `allowExportNames` 声明为**有意导出**——Provider + hook
  同文件是 React 官方文档推荐模式，二者天然不能分离。
- 删除测试文件中未使用的 `readNextSavRow` 导入与废弃的 `extractArrayLiteral` 辅助函数。

> **审查发现并修复的发布阻塞项**：
> 1. **EFA 未进入统计验证体系** —— 上线后完全不在 282 断言覆盖内，正确性只靠临时脚本。
>    已纳入 `run_validation.R`，并新增 3 因子数据集 + `n_factors_matches_truth` 断言。
> 2. **负特征值导致载荷表变 NaN 且不报错** —— 相关矩阵接近奇异、或用户指定因子数
>    接近 p−1 时，`sqrt(负特征值)` 产生 NaN 沿整个载荷矩阵扩散，用户拿到废数据却
>    以为成功。已加入截断（噪声级负值置 0）+ 因子数自动收缩 + 明确提示。
> 3. **README 方法数未同步** —— 仍写「13 种」，实际已 14 种。

## [0.2.7] — 2026-10-22

> **这是一个必须升级的版本。** v0.2.6 的 t 检验三线表存在**静默的数值错误**：
> 独立样本 t 检验的「均值差」显示成了「95% CI 下限」，单样本 t 检验的
> 「95% CI 下限」显示成了 **p 值**、「Cohen's d」显示成了 **CI 上限**。
> 这些数字不会报错、不会警告，会被用户直接写进论文。
>
> **凡在 v0.2.6 中报告过独立样本 t 检验或单样本 t 检验结果的用户，必须用 v0.2.7 重跑。**
>
> 另外，R 的 warning（"卡方近似可能不正确""存在结点无法计算精确 p 值"等）
> 自 v0.2.6 起声明了字段却从未赋值，前端警告面板**始终为空**，
> 用户无法察觉统计前提已不满足。本版一并修复。

### 修复 — 统计数值错误（严重）

- **独立样本 t 检验：「均值差」列取错了字段。** `resultParser` 把 `f[6]`（=CI 下限）
  同时用作"均值差"和"CI 下限"，导致表格显示 `-11.2805`，而真值是 `f[5] = -7.2449`。
  更隐蔽的是 `keyValues['均值差']` 用的是正确的 `f[5]`——**用户看到的表与研究结论引用的
  是两个不同的数**。现改为 `f[5]`。
- **单样本 t 检验：CI 下限与 Cohen's d 各错一位。** 生成器输出为
  `t|df|p|pRaw|ci1|ci2|d`，解析器却把 `f[4]`（=p 原始值）当成 CI 下限、
  把 `f[6]`（=ci2）重复当成 CI 上限和 Cohen's d。实测 CI 下限显示成 `0.9328`（那是 p 值）、
  Cohen's d 显示成 `2.2636`（那是 CI 上限），真值分别为 `-2.0827` 与 `0.0150`。现已改正。

### 修复 — R 警告被静默丢弃（严重）

- **`warnings` 字段声明了却从未赋值。** `shared/types.ts:19` 早在 v0.2.6 就声明了
  `RExecuteResult.warnings`，但 `r:execute` 与 `r:plot` 的返回对象从未给它赋值，
  于是 `RService.execute` 拿到的 `warnings` **恒为 `[]`**，
  `ChatPage` 的警告面板与向导页的诊断区**永远不显示任何内容**。
  现新增 `parseRWarnings()`，从 R 的 stderr 中提取 warning（`options(warn = 1)` 已确保
  warning 即时写入 stderr），并在 `r:execute` / `r:plot` 的成功与失败路径全部接通。
  已用真实 R 4.6.0 验证：`Warning in chisq.test(m) : Chi-squared approximation may be incorrect`
  可被正确提取。

### 新增 — 字段级解析断言（防止同类回归）

- **新增 `parser-fields.test.ts`（12 个用例）。** 此前对 t 检验的表格断言只有
  `expect(tables.length).toBeGreaterThan(0)`——**只断言"有表"，不断言"数对不对"**，
  这正是上述两个错误能在 158 个测试全绿的情况下存活一整个版本的原因。
  新测试对 t 检验 / ANOVA / 描述性统计的**每个单元格断言具体数值**，
  并强制**表与 `keyValues` 一致**（同一统计量不得出现两个值）。
- **失败能力已证**：把独立样本 t 的 `f[5]` 改回 `f[6]`，新测试立即报 5 处失败。
- 新增 `rWarnings.test.ts`（8 个用例），覆盖 R 的四种 warning 形态
  （单行 / 块标题 / 多行续行 / `In addition:` 汇总块）与边界条件。

### 新增 — R 源码卫生防护（3 类真实事故的自动化检查）

`r-source-hygiene.test.ts`（25 个用例）。这些检查针对开发过程中反复踩到、
且**不会报错**的三类坑：

- **`R_COMMON` 内出现反引号会提前关闭 TS 模板字符串。** `R_COMMON` 用
  `String.raw` 包裹，内部任何一个反引号（哪怕写在注释里）都会让模板在该处
  结束，后续 R 代码被当成 JS 解析，整个文件编译失败。开发中实际踩到三次。
- **R 注释里的不配对双引号会破坏"剥离字符串"类工具。** `generator-parse`
  的 `structuralIssues` 需先剥离 R 字符串字面量再数括号；注释里出现
  `"a\\"b\c"` 这种文本会让剥离器把注释当成字符串开头，一路错位并报出假的
  "多余的 }"。开发中实际踩到一次。
- **R 的 `else` 必须用花括号包裹**，否则 `unexpected 'else'`（v0.2.5 有 6 个
  方法因此从未运行）。

### 验证方式

| 检查项 | 结果 |
|--------|------|
| `npm run typecheck:node` | 0 错误 |
| `npm run typecheck:web` | 0 错误 |
| `npm run lint` | 0 error / 6 warning（与 v0.2.6 持平） |
| `npm test` | 12 文件 / **203 测试全通过**（原 158 + 新增 45） |
| `npm run build` | 成功 |
| `Rscript scripts/validate/run_validation.R` | 13/13 方法，**282 断言全通过** |
| 变异测试（D1 缺陷） | 注入后 5 处断言立即失败 |
| 变异测试（卫生检查） | 注释加不配对引号 → 检查变红 |
| 真实 R 4.6.0 warning 提取 | `Chi-squared approximation may be incorrect` 正确提取 |
| 真实 R `parse()` 校验生成器 | 6/6 生成器输出合法 |

## [0.2.6] — 2026-09-04

> **这是一个必须升级的版本。** v0.2.5 存在多处会静默产出错误结果、甚至完全无法运行的缺陷：
> 13 种分析方法中只有 1 种能端到端产出三线表，`.sav` 导入只导入 1 行数据，
> 且工程门禁（typecheck / CI / 验证脚本）全部失效，无法发现上述任何问题。
>
> **凡在 v0.2.5 中用 `.sav` 跑过分析的用户，必须用 v0.2.6 重新导入并重跑，不得沿用旧结果。**

### 修复 — 数据丢失（严重）

- **`.sav`（SPSS）导入每份文件只导入 1 行数据。** 上游依赖 `sav-reader@2.0.8`（npm 最新版）的
  `readNextRow()` / `readAllRows()` 在任何字节码压缩（`$FL2`）的 `.sav` 上都会在第 1 行之后误报 EOF：
  `CommandReader.peekByte()` 在 8 字节命令块剩余字节全为 0 时返回 `undefined`，且未处理 SPSS EOF 码 252
  （`str += null` 还会伪造一行 `{name:"null"}`）。
  **v0.2.5 对每个压缩 `.sav` 只导入 1 个 case，却照常输出统计结果**（n=1）。
  现改为自实现的修正版逐行读取（`src/main/savImport.ts`），
  并以 R `foreign::read.spss` 对 30 万行文件的前 20 万行做逐值交叉验证（n / sum(id) / sum(x) / sum(y) 完全一致）。
- **SPSS 数值列全部被标记为字符串列。** `v.type === 'numeric'` 与数值枚举（`numeric = 0`）比较恒假，
  导致向导页的数值方法选不到任何变量。现与数值枚举比较（实测 3 个数值列，旧代码 0 个）。
- **打包版 Word 导出永久失效。** `extraResources.to` 落地为 `resources/officecli.exe`，
  而检测代码只查找 `resources/bin/officecli.exe`（仅开发模式可用）。现两边统一为 `bin/`。
- **20 万行上限完全失效。** `sav.meta.nrows` 在 `SavMeta` 上不存在，条件恒真且
  `readAllRows()` 会先把全部行读入内存再被 `slice()` 丢弃。现改为逐行增量读取并在上限停止，
  返回 `truncated` 标志与真实总行数。

### 修复 — 分析方法（13 种中 12 种此前不可用）

- **6 个方法产出的 R 代码 R 本身无法解析。** `else` 被写在 `if` 体的下一行（R 语法要求同行或使用花括号），
  导致配对样本 t 检验、单样本 t 检验、卡方检验、相关分析、信度分析、非参数检验
  **从未成功运行过一次**，用户看到的是英文 `unexpected 'else'`。现统一改为花括号形式。
- **线性回归生成非法公式。** `lm("y" ~ "x")` 会被 R 判为 `invalid term in model formula`，
  **回归功能从未执行过**。现改用 `reformulate()`。
- **7 个方法不产出三线表与 AI 解读。** `detectAnalysisType` 的 `' N='` 启发式置于判定链首位，
  而分组统计行恰好都是 `组1 (0): N=19` 形式，于是 t 检验、ANOVA、单样本 t、非参数检验全被判为
  描述性统计 → `tables` 为空 → 三线表与 AI 解读双双消失。现改为只认生成器输出的唯一横幅
  `=== 方法名 ===`；无法识别时返回 `unknown` 而非猜测，并补齐正态性 / 频数 / 分类汇总三个缺失解析器。
- **ANOVA 的 F 与 p 从错误的列读出，且把结论写反。** 实测解析出 `F = 2, p = 2`（真值 `F = 119.2645, p = 1.67e-31`），
  注记写成"组间差异不显著"。现锚定到数据行并补齐 `Df / SS / MS / η² / ω² / Tukey HSD` 事后检验。
- **含负值的变量被静默删除。** 数值捕获组 `[\d.]` 不含负号与科学计数，
  实测 4 个变量只解析出 1 行。现改为以 `|` 分隔的明确字段，数值统一走 `toNum()`。
- **标准化回归系数实际是零阶相关系数。** 逐变量做简单回归得到的是 `cor(xⱼ, y)`，不是标准化偏回归系数，
  符号都可能相反（实测 x2 报 +0.22，真值 −0.15）。现对整个设计矩阵标准化后做多元回归，
  与独立 oracle `b·sd(x)/sd(y)` 逐位一致。
- **信度分析不支持反向计分。** 一个 α = 0.89 的良好量表会被判为"信度不佳"。
  现自动识别并与总分负相关的项目做反向计分，并补充标准化 α、α 的 95% 置信区间与逐项删除分析。
- **7 处 `sprintf` 格式串参数个数不匹配**，R 仅发出 warning（而应用丢弃 stderr），
  字段被静默丢弃（例如分类汇总的 `max` 列、回归的残差标准误）。

### 修复 — p 值报告

- **所有方法使用 `sprintf("%.4f")` 输出 p 值**，`1.29e-10` 会显示为 `0.0000`，论文无法报告 `p < .001`。
  现统一为 APA 风格（`p < 0.001` 或保留 3 位小数），同时输出保留 8 位有效数字的原始数值供判断与 AI 解读使用。
- **合法的 `p = 0` 被 `||` 当成缺失值**，产生 `kv.p = 1` 传给 AI，导致"结论写极显著、Prompt 里 p = 1"的矛盾。
  现全部改用 `??`。

### 修复 — 绘图（6 种图表中 5 种有实缺陷）

- **字体硬编码导致全部图表失败。** `font_add("simhei", "simhei.ttc")` 写死了在多数机器上不存在的文件名
  （通常只有 `simhei.ttf`）；且 `source("theme_academic.R")` 位于 `tryCatch` 之外，
  错误完全逃逸出应用错误处理——装了 `showtext` 的用户会遇到 16/16 图表失败且无任何提示。
  现用 `font_files()` 解析真实路径、以 `try()` 包裹、失败安全回退，并将 `source()` 移入 `tryCatch`。
- **调色板只有 6 色却用于 `scale_fill_manual`**，分组数 ≥ 7 时直接报错并留下全白 PNG
  （实测 8 组：`Insufficient values in manual scale. 8 needed but only 6 provided.`）。现改为动态调色板。
- **"均值柱状图 / 条目均值图"实际绘制的是计数**（ANOVA 场景把连续变量转成 32 个 x 类别的梳状图）。
  现实现真正的 `stat_summary(fun = mean)` + `mean_se` 误差线，条目均值图用 `colMeans`。
- **折线图按数据框行序连线**（锯齿状，与旁边的相关系数相互矛盾），现按 x 排序。
- **散点图无 R² 标注；直方图叠加的是核密度估计而非正态曲线；柱状图无误差线**（README 声称均有）。
- **缺失值静默丢点**（ggplot 的 `Removed N rows` 警告走 stderr 被丢弃），现显式过滤并标注剔除数量。
- **兜底主题本身是坏的**：`save_plot(p, f, w, h)` 形参名与生成代码的 `width = / height =` 不匹配，
  且缺少全部 `rwb_*` 助手。

### 修复 — 数据导入

- **CSV 导入完全不可用。** `dialog.readFile()` 未传 `asText` → `content` 恒为 `null` →
  任何 `.csv` 都会报"不支持的文件格式: .csv"。现改为始终返回原始字节，由渲染进程解码。
- **GBK/GB18030 中文 CSV 乱码。** 主进程硬编码以 UTF-8 读取。现新增编码探测
  （BOM → 严格 UTF-8 → GB18030 → Big5，附用户手动覆盖），实测 GBK 文件 0 处替换字符。
- **Excel 日期变成浮点序列号**（`2024-01-14` → `45306.0005`），并被当作数值变量送进 R。
  现启用 `cellDates` 并对 SheetJS 的 1ms 回读误差做吸附；另补齐多 sheet 选择、空表头重命名、
  无缓存值的公式单元格告警与错误值按缺失处理。
- **分隔符未探测**：分号 CSV 塌成单列 `a;b;c`。现启用自动探测。
- **`dynamicTyping` 破坏标识列**：学号 `007` 变成 `7`（不同 ID 被合并成同一组），
  布尔列被误判为数值变量。现移除该选项，类型推断统一交给 `analyzeColumns`。
- **缺失值哨兵未识别**：`NA`/`.` 使列变成 `unknown` 而在向导中彻底消失，`-999` 被计为有效观测
  （可让均值偏移约 500 个单位）。现归一化哨兵集合（`NA`/`N/A`/`.`/`-999`/`-99` 等），
  `99`/`999` 作为 SPSS 惯例由用户显式启用（因为 99 分、99 岁都是真实观测）。
- **Papa.parse 的错误被忽略**：字段数不匹配的行被静默错位，现上浮为带行号的警告。

### 修复 — 工程门禁

- **`npm run typecheck` 共 13 个错误**（node 3 + web 10），且因 `&&` 短路导致 web 目标从不执行、
  极易误判为"只有 3 个问题"。现两个目标**分别** 0 错误。
- **`window.api` 静默退化为 `any`。** `electron.d.ts` 的 `../preload/index` 指向不存在的路径，
  在 `skipLibCheck: true` 下被忽略，这正是 IPC 契约漂移长期无法被类型系统发现的通道。
  现引入 `@preload/*` 别名（实测注入类型错误可报出完整 `AppAPI` 形状）。
- **唯一 CI 的验证任务永远返回成功。** `run_validation.R` 结尾只 `cat()` 汇总、无退出码控制，
  实测把 `EPS` 改为 `-1` 后 `PASS: 0 / 33` 仍 **exit 0**。
- **统计验证脚本是同义反复。** 14 处 `compare_code()` 的"参考实现"与"工作台实现"是**逐字符相同**的字符串，
  即同一段代码与自己比较，永远通过，且从不读取或执行 `rService.ts`。
  现改为从真实 `rService.ts` 生成 R 代码，并用 **14 个独立 oracle**（手算闭式解、精确置换分布、
  矩阵代数、第二 R 包）复算 **282 个断言**；**失败能力已证**（把 `sd` 改成 `var` → FAIL 3, exit 1）。
- **新增 CI 门禁**（`.github/workflows/ci.yml`，ubuntu + windows 矩阵，typecheck 两个目标分步执行、lint、test、build）。
- **新增测试框架与 158 个测试**（Vitest），包括"横幅 → 解析器"契约测试、
  生成器产出必须能被 R `parse()`、以及遍历所有生成器 `sprintf` 的格式串/参数个数一致性检查。
- **构建产物未压缩且无代码分割**：入口 chunk 1518 KB。现开启 minify 与 vendor 拆分，入口降至 **165 KB**。
- **打包体积**：见"已知问题"。

### 修复 — 其它

- **i18n 插值在两种语言里全部失效**（24 处），界面直接显示字面 `{total}` / `{version}` / `{path}` / `{ext}`。
  原因是 i18next 默认分隔符为 `{{ }}` 而语言包使用单花括号。现设 `prefix: '{'` / `suffix: '}'`，
  348 个键在中英文间完全对齐、0 处占位符不一致。
- **AI 配置首次启动不可用。** `aiService.ts` 的 `rest` 未定义 → `ReferenceError` 被 `catch {}` 吞掉 →
  `config` 永不赋值且旧版明文 API Key 永久残留在 `localStorage`。现补回解构（并真正清除明文 key）。
- **CSP 阻止所有本地 AI 端点**（Ollama / LM Studio），现允许 `http://localhost:*` 与 `http://127.0.0.1:*`。
- **设置页连接测试在每次重启后必定失败**（key 只在 safeStorage，页面从不调用 `loadApiKey`）；
  切到"自定义"服务商时保留上一家的 baseUrl（可能把 Key 发往非预期端点）。
- **切换页面会销毁进行中的分析**：`switch` 渲染导致打开"设置"即卸载对话页，
  整段 AI 对话、已执行的 R 结果、三线表与图表全部丢失。现 5 个页面常驻挂载。
- **R 执行失败会永久卡在"执行中"**（无 `try/finally`）；流式请求无超时、无中止。
- **`fs:writeFile` + 无 `will-navigate` 防护 + `openExternal` 无协议白名单**构成写文件后打开执行的链路，
  现补导航防护、协议白名单、单实例锁、生产环境禁用 DevTools。
  **注意**：`r:execute` 本身就是任意 R 代码执行原语，因此路径白名单**不构成安全边界**；
  该信任模型已在文档中明确说明。
- **`officecli:generateDocx` 为 20×10 表格创建 226 个进程**（每单元格一次），现为 3 次（create / batch / close）。
- **权限处理器**：一刀切拒绝所有权限会静默破坏渲染进程的复制按钮
  （`navigator.clipboard.writeText` 需要 `clipboard-sanitized-write`），现仅放行该权限。

### 已知问题（计划于 v0.3.x 处理）

- 打包产物的 asar 仍包含 `scripts/validate/**`（含生成的 R fixtures）、`vitest.config.ts`、
  `docs/screenshots/` 与完整 `node_modules`（894 项）；已备好 `files` 白名单方案，
  但应用后需重新打包**并启动一次打包后的应用**验证。
- `r:packages` 安装失败时仍返回 `{ installed: [] }`，设置页看不到失败原因。
- macOS / Linux 未做真机验证：仅证明非 Windows 分支"不报错且安全回退"，
  未验证真机中文字体渲染与 DMG / AppImage 打包。
- 未对打包后的 Electron 应用做人工 GUI 走查（无显示环境）。
- 保留 6 个 lint warning（5 个 `react-refresh/only-export-components`，其中 1 个源于为测试导出 `METHODS`；
  1 个未使用变量）。

### 验证方式

| 检查项 | 结果 |
|--------|------|
| `npm run typecheck:node` | 0 错误 |
| `npm run typecheck:web` | 0 错误 |
| `npm run lint` | 0 error / 6 warning |
| `npm test` | 9 个文件 / **158 个测试全通过** |
| `npm run build` | 成功，入口 chunk 165 KB，最大 429 KB |
| `Rscript scripts/validate/run_validation.R` | 13/13 方法，**282 断言全通过**，注入错误时 exit 1 |
| 端到端（真实 R 4.6.0） | **13/13 方法**横幅识别 + 非空三线表 + 数据行 |
| ANOVA 基准（iris） | `F = 119.2645, p = 1.67e-31` |
| 打包产物验收（`npm run verify:packaged`） | `officecli:detect → found: true`（1.0.153），20 个 handler 注册成功，`.sav` 6 行 / 20 万行截断通过 |

## [0.2.5] — 2026-07-03

- 国际化（react-i18next）：中文 / 英文语言包与软件内切换。
- 发布方式由 NSIS 安装包改为 zip 绿色版（免安装、无需管理员权限）。

## [0.2.3] — 2026-06-30

- 审查问题修复（ANOVA 临时变量名、统一转义、组序稳定、`.sav` 解析上限）。

## [0.2.2] — 2026-07-02

- 二次审查修复（PlotViewer 影子 `rEscape`、`global.css` 选择器、`r:detect` 改用 `execFile`）。
- 开源发布准备：MIT LICENSE、package.json 元数据、应用图标、electron-builder 全平台配置。

## [0.2.1] — 2026-06-30

- 审查问题修复：`r:plot` 主题加载与 `tryCatch`、R 包管理白名单、`rEscape` 统一、临时目录清理。

## [0.2.0] — 2026-06-30

- 图表引擎：`theme_academic.R` 学术主题、`plotService.ts`、`PlotViewer`、`r:plot` / `r:packages` / `r:install`。
- 新增 5 种分析方法（单样本 t 检验、正态性检验、非参数检验、频数统计、分类汇总）。

## [0.1.3] — 2026-06-30

- 安全加固：3 Blocking + 8 Should-fix（`make.names` 构造公式、`execFileAsync` 替代 `execAsync`、`savePath` 校验等）。

## [0.1.2] — 2026-06-26

- Bug 修复与技术债务清理：ANOVA 括号不匹配、`RExecuteResult` 类型对齐、3 种方法迁移到 `rService`、死代码清理。

## [0.1.1] — 2026-06-25

- 学术三线表（APA 规范）、R 输出解析器、AI 结果解读、OfficeCLI Word 报告导出。

## [0.1.0] — 2026-06-15

- 首个版本：Electron + React + TypeScript 脚手架、IPC 通信、数据导入（CSV / Excel / SPSS）、
  AI 对话、向导式分析（8 种方法）、示例数据集、HTML 报告导出。
