# R Workbench

> 🧪 AI 驱动的 R 语言数据分析工作台

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)]()
[![Version](https://img.shields.io/badge/version-v0.3.7-blue.svg)]()
[![Languages](https://img.shields.io/badge/languages-中文%20%7C%20English-brightgreen.svg)]()

**中文** | [English](README.en.md)

## 简介

R Workbench 是一款面向统计学初学者与研究者的 **AI 驱动数据分析桌面应用**。你不需要学习统计软件的菜单，也不需要背 R 语法——**用一句话说清你想知道什么**，剩下的交给它。

它把一次完整的统计分析拆成四步，每一步都替你接住：

| 你只需要 | R Workbench 负责 |
|---------|-----------------|
| 一句研究问题<br>「不同性别在满意度上有没有差异？」 | 理解需求 → 匹配合适的统计方法 |
| — | 生成规范、可读的 R 代码 |
| — | 在你的电脑上执行真实计算 |
| — | 输出学术三线表 + 图表 + 结果解读 |

### 三种使用方式

- **💬 对话式** — 用自然语言描述研究问题，AI 生成 R 代码并解释，一键执行看结果
- **📊 向导式** — 24 种常用方法分步引导，选变量即可，无需接触代码
- **🧭 可追溯** — 每次分析都沉淀为一张工具卡片：参数、三线表、图、诊断、解读与原始输出都能展开，代码随时可查、可改

支持**中英文双语界面**，自动跟随系统语言，也可手动切换。

### 界面预览

| 首页 / 快速开始 | AI 对话分析 |
|:---:|:---:|
| ![首页](docs/screenshots/welcome.png) | ![AI 对话分析](docs/screenshots/chat.png) |
| 一键加载示例数据，或从四个入口开始 | 用自然语言描述需求，AI 生成 R 代码并执行；欢迎语列出全部 24 种方法 |

| 向导式分析 | 数据管理 |
|:---:|:---:|
| ![向导式分析](docs/screenshots/wizard.png) | ![数据管理](docs/screenshots/data.png) |
| 24 种方法分步引导，选变量即可 | 支持 CSV / Excel / SPSS(.sav)，导入即做质量体检 |

**智能方法推荐**（v0.3.5 新增）：导入数据点一下，根据数据结构推荐可行的分析方法，
点击即可跳转到向导页并预选方法与变量。未配置 AI 时降级为规则层，仍然可用。

![智能方法推荐](docs/screenshots/recommend.png)

**工具卡片与多分析报告**（v0.3.7 新增）：每次分析（向导或对话）都沉淀为可展开的步骤卡片；
多个步骤可勾选后一次导出为一份含图表的 Word 报告。

| 工具卡片（v0.3.7） | 多分析报告（v0.3.7） |
|:---:|:---:|
| ![工具卡片](docs/screenshots/step-card.png) | ![多分析报告](docs/screenshots/report-dialog.png) |
| 参数 / 三线表 / 图 / 诊断 / 解读 / 原始输出（R 代码默认折叠） | 勾选步骤、填写标题；每节含表、解读与带图注的图 |

> 截图拍摄于对应版本：`welcome` / `chat` / `wizard` / `data` / `recommend` 为 v0.3.5 实拍
> （此后布局未变），`step-card` / `report-dialog` 为 v0.3.7 实拍。

### 适用人群

- 🎓 统计学相关专业的专科生、本科生、入门研究生
- 📝 需要完成毕业论文数据分析的学生
- 📄 需要发表期刊论文的研究者
- 💻 想学 R 但被门槛挡住，希望"边用边看"的初学者

## 为什么选择 R Workbench

### 🔒 数据不出本机

所有统计分析都通过你本地安装的 R 执行，**数据文件从不离开你的电脑**。没有云端上传、没有账号绑定、不需要联网也能分析。对涉及问卷原始数据、临床数据、未发表研究数据的场景，这一点往往是硬性要求。

同时这也意味着：你的分析能力**只受本地 R 生态限制**，而不是某个平台愿意开放多少方法。

### ✅ 数字来自真实计算，不是 AI 编出来的

这是本项目的核心设计原则：**AI 负责理解与解释，不负责算数。**

- 统计量（t 值、p 值、回归系数、置信区间……）全部由本地 R 计算得出
- AI 只读取计算结果，负责撰写符合学术规范的文字解读
- 内置 **1215 项统计正确性断言**，用独立 oracle（手算闭式解、精确置换分布、第二 R 包）交叉复算，可随时自行运行验证

### 🛡️ 脏数据不会悄悄毁掉你的结论

一个录错的 `1000000` 足以让 ANOVA 从 p < 0.001 变成 p = 0.39，而软件通常不会提醒你。
本项目在**导入时**与**每次分析前**都会检查：

- **极端值**（|z| > 4 或超出 3 倍 IQR 围栏）、**值域越界**（5 点量表里出现 7）、
  **缺失过多**（> 30%）、**常数列**
- 分级呈现：严重问题红色警告，轻微问题黄色提示——**避免误报把真警报淹没**
- 可点击定位到具体行号，直接核对原始数据
- **只提示，绝不修改你的数据**：自动剔除是统计决定，应该由你来做

> 覆盖全部 **22 个方法**：检查挂在统一的数据读取入口上，
> 不是"给每个方法单独加一遍"——所以新增方法也不会漏。

### 🔍 拒绝黑箱：代码、过程、数字全部透明

- **R 代码可见**：AI 生成的代码原样展示，不是隐藏的黑盒调用
- **原始输出可展开**：三线表背后是真实的 R 输出，随时核对
- **代码可改**：不满意就自己改，改完再跑——你始终保留最终控制权
- **结果可复现**：每一步都有 R 代码留痕，几个月后回来还能重跑

我们相信：**降低门槛不应该以牺牲可验证性为代价**。初学者需要的是看得懂的自动化，而不是又一个"点了就出结果但不知道为什么"的软件。

### 🆓 免费开源，MIT 许可

没有订阅、没有按次计费、没有功能阉割。你可以查看全部源码、自行修改、二次分发。

## 核心功能

### 🧩 Agent 化：工具卡片 · 增量分析 · 报告实体（v0.3.7）

- **工具卡片**（T50/T51）：每次执行（向导或对话，成功或失败）都生成一个 `AnalysisStep`；
  向导结果页与对话页统一用一张可展开的卡片展示参数、三线表、图、诊断与警告、AI 解读、R 代码与原始输出。
  在向导里生成图后，图会写入该步骤（可保存 PNG / 进入报告），不再只留在临时预览里。
- **增量分析**（T52）：对话的上下文包含 **数据画像**（均值 / SD / 偏度 / 唯一值 / 量表题项 / 分组线索）
  + **前 5 行预览** + **已执行步骤摘要**（方法 / 参数 / 关键数值 / 诊断 / 表名）。下一轮追问时，
  AI 能看到上一轮算出的 t、p、r 等结果并据此继续，而不是从零开始猜。
- **多分析报告**（T53）：把多个分析步骤勾选进同一份 Word：每节含编号标题、三线表、AI 解读、
  图与图注（`图 1-1：直方图`）；最多 30 节 / 50 表 / 30 图，单张 PNG ≤8MB。
  OfficeCLI 不可用时自动降级导出 HTML（多节含图）。
- **统计前提校验**（T54）：点「开始分析」前先检查方法前提——样本量、分组数、常量列、卡方期望频数、
  Logistic 类别数、因子分析样本门槛、角色重复/类型错误等；不满足时**不执行**，直接给出原因与替代建议
  （如 t 检验遇到 3 组 → 建议单因素方差分析）。覆盖全部 24 个方法。
- **AI 数字校验**（T55）：自动核对 AI 解读里的数字是否出现在结果表 / 关键数值 / 诊断中
  （允许合理舍入与科学计数）；对不上时在解读下方标出 token 与上下文，提示人工核对。
  只核对数字是否出现，不替代对语义与标签对应的人工审读。

### 💬 AI 对话分析
- 用自然语言描述分析需求，无需记忆统计术语或菜单路径
- AI 自动生成 R 代码并逐行解释
- 一键执行，直接得到三线表 + 图表 + AI 解读
- **增量上下文**（v0.3.7）：AI 能看到数据分布摘要、预览与已执行步骤的关键统计量，支持基于上一轮结果继续追问
- 支持 OpenAI / DeepSeek / 通义千问 / Moonshot (Kimi) / **OpenCode Go** 等兼容接口，也可接本地模型（Ollama / LM Studio）

### 📊 向导式分析
- 24 种常用统计分析方法：
  - 描述性统计 / 频数统计 / 分类汇总
  - 独立样本 t 检验 / 配对样本 t 检验 / 单样本 t 检验
  - 单因素方差分析 (ANOVA)
  - 卡方检验 / 正态性检验 / 非参数检验
  - Pearson / Spearman 相关分析
  - 线性回归
  - **层次回归** — 自变量按理论顺序分区块进入，输出每块的 **ΔR² / ΔF**
    （回答"在控制了前一组变量之后，这一组是否还有独立解释力"）
  - **Logistic 回归** — 二分类与**有序分类**（比例优势模型，纯 base R，不依赖 MASS）；
    优势比 OR 及其 CI、伪 R²、分类准确率（含基线对照）
  - Cronbach's α 信度分析（含**折半信度**：Spearman-Brown 与 Guttman，
    并给出全部分半方式的分布范围）
  - **探索性因子分析 (EFA)** — KMO、Bartlett 球形检验、因子载荷
  - **验证性因子分析 (CFA)** — 纯 base R 的 ML 估计，CFI / TLI / RMSEA / SRMR、
    标准化载荷（含 SE / z / p / R²）、CR / AVE，附失配模型判别力证据
  - **内容效度指数 (CVI)** — I-CVI、S-CVI/Ave、S-CVI/UA、修正 Kappa
  - **Harman 单因子检验** — 未旋转主成分，首成分解释率与 λ>1 成分数，筛查共同方法偏差
  - **中介效应** — 间接/直接/总效应、Bootstrap 百分位 CI（5000 次，固定种子）、
    Sobel 对照、比例中介、标准化系数
  - **调节效应** — 交互项、ΔR²/ΔF、三个水平的简单斜率（SE 用线性组合 L′VL）、
    Johnson-Neyman 区间
  - **有调节的中介** — index of moderated mediation、三水平条件间接效应（Bootstrap CI）
  - **路径分析** — OLS 逐方程、直接/间接/总效应分解、递归路径追踪、环路检测
  - **结构方程模型 (SEM)** — 纯 base R 的 ML 估计（不依赖 lavaan）、
    测量模型 + 结构模型、CFI / TLI / RMSEA / SRMR
- 分步引导，**按变量角色**选择（中介/调节等方法按 X、M、Y、W 具名指定，
  不再靠"第几个变量"隐含含义）
- **执行前统计前提校验**（v0.3.7）：不满足方法前提时不执行，给出原因与替代建议（见上）
- **每个结果都是步骤卡片**（v0.3.7）：可展开查看参数、R 代码、诊断与原始输出；生成的图随步骤保存
- 自动生成 R 代码并执行，无需手写公式
- **无需额外安装 R 包**：全部方法仅依赖 base R 与 stats
  （EFA、**CFA**、**SEM** 也如此——CFA/SEM 不依赖 `lavaan`，
  中介/调节的 Bootstrap 用手写重抽样，不依赖 `mediation`）

### 📈 可视化图表
- 9 种学术规范图表：
  - 散点图（+ 回归线 + R²）
  - 直方图（+ 正态曲线）
  - 箱线图（分组对比）
  - 柱状图（+ 误差线）
  - 折线图（趋势展示）
  - 核密度图
- 学术主题模板（APA 规范），配色与字号适合直接投稿
- 导出 PNG 图片（300 DPI，满足印刷要求）
- **图随步骤走**（v0.3.7）：向导中生成的图写入当前 `AnalysisStep`（带图注，可在卡片内保存、并随多分析报告导出）

### 📁 数据管理
- 支持 CSV、Excel (.xlsx/.xls)、SPSS (.sav) 格式
- 数据预览与变量信息展示
- 自动识别变量类型（数值/分类）
- 缺失值统计与常用缺失值哨兵识别（`NA` / `.` / `-999` 等）
- 中文编码自动探测（UTF-8 / GBK / GB18030 / Big5），避免乱码

### 📄 结果导出
- 学术三线表展示（APA 规范：顶线、表头线、底线，无竖线）
- AI 自动生成结果解读，符合论文"结果"章节的写法
- 一键复制到 Word（保留三线表格式）
- **多分析报告**（v0.3.7）：在向导结果页或对话页点「导出 Word 报告」，勾选多个步骤 → 一份 Word：
  节标题 + 三线表 + AI 解读 + 图（带图注）；OfficeCLI 缺失时自动降级为 HTML（多节含图）
- 单次导出（向导的「导出报告」）保留；导出的表题 / 表头 / 表注跟随界面语言（英文界面下为英文，v0.3.7 D07）
- 图片为 PlotViewer 的 300 DPI PNG（1800×1200，报告内宽 6in）

### 🌐 多语言
- 支持**简体中文**与 **English** 双语界面
- 默认跟随系统语言（中文环境显示中文，否则英文）
- 软件内可手动切换（设置页）
- 表格 / 诊断 / 表题 / 表头 / 表注均由解析器 i18n 输出（v0.3.7 D07）；英文界面下导出的 Word 表格亦为英文
- 采用语言包架构，方便后续扩展更多语言

## 技术栈

| 模块 | 技术 |
|------|------|
| 桌面框架 | Electron 33 |
| 前端 | React 19 + TypeScript 5 + Vite |
| 构建工具 | electron-vite |
| UI 样式 | 自定义 CSS |
| 国际化 | react-i18next + i18next |
| 数据解析 | xlsx (SheetJS) + papaparse + sav-reader |
| R 执行 | child_process + Rscript |
| 绘图 | ggplot2 |
| AI 接口 | OpenAI 兼容 API |
| 报告导出 | OfficeCLI |
| 打包 | electron-builder (zip 绿色版) |

## 快速开始

### 前置条件

1. **Node.js** >= 18
2. **R 环境** >= 4.0（[下载 R](https://cran.r-project.org/bin/windows/base/)）
3. **AI API Key**（任选一个服务商，或使用本地模型）：
   - [OpenAI](https://platform.openai.com/api-keys)
   - [DeepSeek](https://platform.deepseek.com/)
   - [通义千问](https://dashscope.console.aliyun.com/)
   - [OpenCode Go](https://opencode.ai/zh/docs/console/go/)（$10/月起的订阅制模型网关）

### 安装运行

```bash
# 克隆项目
git clone https://github.com/azazhsCN/r-workbench.git
cd r-workbench

# 安装依赖
npm install

# 开发模式运行
npm run dev

# 构建生产版本
npm run build

# 打包 Windows 绿色版（zip）
npm run build:win
```

### 首次使用

1. 启动后进入「设置」页面配置 AI API Key
2. 回到首页，点击「示例数据」快速体验
3. 使用「向导式分析」或「AI 对话」完成分析

### 使用 OpenCode Go 订阅

R Workbench 支持 [OpenCode Go](https://opencode.ai/zh/docs/console/go/)（Go / Go Plus / Go Teams 订阅）。

1. 在 OpenCode Console 订阅 Go 并创建 API Key（`oc_sk_...`；Go Teams 成员用个人 Key）
2. 打开「设置 → AI 服务配置」，选择 **OpenCode Go**，粘贴 API Key
3. **模型下拉列表会自动从 Go 的 `/v1/models` 拉取**（当前 30 个 chat 模型，会随官方更新变化）；
   选择模型（如 `deepseek-v4.1-flash`）后点「保存设置」→「验证连接」
4. 点「查看 Go 用量」可看 5 小时滚动 / 每周 / 每月三档用量与重置时间

![OpenCode Go 设置页](docs/screenshots/opencode-go.png)

> 截图实拍于 **v0.3.6**：模型下拉（来自 `/v1/models`）、验证连接成功、Go 用量三档。

实现说明：

- OpenCode Go 的 Chat Completions 地址为 `https://opencode.ai/inference/go/openai/v1`，
  且**要求每个请求带 `x-opencode-session` 会话头**（R Workbench 自动生成并在同一对话内保持稳定）
- 请求的 `User-Agent` 标识为 `R-Workbench/<版本号>`
- 没有 Go 订阅的 Key 会得到明确提示（403 `EntitlementError`），与「Key 无效（401）」区分开
- ⚠️ OpenCode Go 是**第三方模型网关**（opencode.ai）：AI 对话与结果解读会把提示内容发送到该网关；
  **统计分析本身仍在本地 R 执行**。各模型的数据留存/训练政策不同，详见
  [OpenCode 官方文档](https://opencode.ai/zh/docs/console/go/)。
  R Workbench 不在 OpenCode 官方「已验证客户端」名单内，兼容性不保证；如遇服务侧限制可随时切回其他服务商。

## 项目结构

```
r-workbench/
├── src/
│   ├── main/                    # Electron 主进程
│   │   ├── index.ts             # 窗口管理
│   │   └── ipc.ts               # IPC 处理器（文件/数据/R执行）
│   ├── preload/                 # 预加载脚本（安全桥接）
│   │   └── index.ts
│   ├── renderer/                # React 渲染进程
│   │   └── src/
│   │       ├── components/      # 通用组件
│   │       ├── contexts/        # React Context
│   │       ├── data/            # 示例数据
│   │       ├── i18n/            # 国际化语言包
│   │       │   └── locales/     # zh-CN / en-US
│   │       ├── pages/           # 页面组件
│   │       ├── services/        # 服务层（AI/R/数据/图表）
│   │       └── styles/          # CSS 样式
│   └── shared/                  # 共享类型定义
│       ├── types.ts
│       └── docxReport.ts      # 多分析报告 IPC 契约（v0.3.7）
├── resources/                   # 应用资源
├── config/                      # 所有工具链配置（v0.3.3 起从根目录迁入）
│   ├── electron.vite.config.ts  # electron-vite 配置
│   ├── tsconfig*.json           # TypeScript 项目配置
│   ├── vitest.config.ts         # 单元测试配置
│   ├── eslint.config.mjs        # ESLint 配置
│   └── .prettierrc              # Prettier 配置
├── docs/                        # 项目文档
│   ├── REPO_LAYOUT.md           # 仓库结构约定（新增文件该放哪）
│   └── releases/                # 各版发布说明归档（权威仍以 GitHub Releases 为准）
├── electron-builder.json5       # 打包配置（需留在根目录，package.json 的 build.extends 指向它）
├── scripts/validate/            # 统计正确性验证脚本
├── .github/workflows/           # GitHub Actions（CI）
└── package.json
```

> **根目录只放 8 个必须在此的文件**（`package.json` / `package-lock.json` / `.gitignore` /
> `README.md` / `README.en.md` / `LICENSE` / `CHANGELOG.md` / `electron-builder.json5`）。
> 工具链配置统一在 `config/`，文档在 `docs/`。新增文件前请先看
> [`docs/REPO_LAYOUT.md`](docs/REPO_LAYOUT.md)——里面写了"为什么这样分"和
> **移动配置文件的 4 个必踩的坑**（改错会全线红）。

## 统计正确性验证

R Workbench 内置一组可复现的统计正确性验证脚本。脚本会先用 esbuild 加载**真实的
`rService.ts`**，把 22 个方法生成器实际产出的 R 代码写入 fixtures，再交给 R 执行，
并用**独立 oracle**（手算闭式解、精确置换分布、矩阵代数、第二 R 包）复算关键统计量，
逐项比对。共 **1215 项断言**，覆盖 **24/24 个方法**。

```bash
# 运行验证（需 R >= 4.2；base R 即可，装有 psych 时会额外用 psych::alpha 交叉验证）
npm run validate:stat

# 反向自证：向 oracle 注入错误，确认断言真的会变红且退出码为 1
npm run validate:oracle-failure
```

> R 的 `bin` 目录不在 PATH 时也能跑：`validate:stat` 会自动查找 Windows `Program Files\R\R-*` 等常见安装位置，
> 也可用 `RSCRIPT` 环境变量显式指定 Rscript 路径（v0.3.7 D21）。

脚本在断言失败时**以非 0 退出码结束**（可直接作为 CI 门禁），并会捕获 R 的 stderr，
把 `sprintf` 参数不匹配这类"只发 warning、静默丢字段"的问题判为失败。
自 v0.2.6 起，验证的是应用真实生成的代码，而不再是与参考实现逐字符相同的副本。

- 脚本：`scripts/validate/run_validation.R`（fixtures 由 `generate_fixtures.mjs` 生成）
- 结果：`scripts/validate/VALIDATION_RESULTS.md`
- 运行说明与验证边界：`scripts/validate/README.md`
- 打包产物验收（按需运行，需先 `npm run build:win`）：
  `npm run verify:sav` / `verify:ipc` / `verify:lazy` / `verify:negcache` / `verify:packaged`
- 发布说明：`docs/validation-release.md`

## 参与贡献

欢迎提交 Issue 与 Pull Request。由于本项目对**统计结果正确性**有较高要求，新的分析方法
必须同时提供：R 代码生成器、输出解析器、字段级断言测试，以及基于独立 oracle 的
统计验证脚本。详见开发计划文档。

## 开源许可

[MIT License](LICENSE)

## 致谢

- [R 语言](https://www.r-project.org/) — 统计计算与图形
- [Electron](https://www.electronjs.org/) — 跨平台桌面框架
- [React](https://react.dev/) — 用户界面库
- [ggplot2](https://ggplot2.tidyverse.org/) — 数据可视化
- [i18next](https://www.i18next.com/) — 国际化框架

---

**R Workbench** — 让专业数据分析不再有门槛，也不再是黑箱 🚀
