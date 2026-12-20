# R Workbench

> 🧪 An AI-driven data analysis workbench for the R language

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)]()
[![Version](https://img.shields.io/badge/version-v0.3.7-blue.svg)]()
[![Languages](https://img.shields.io/badge/languages-中文%20%7C%20English-brightgreen.svg)]()

[中文](README.md) | **English**

## Introduction

R Workbench is an **AI-driven data analysis desktop application** built for statistics beginners and researchers. You don't need to learn a statistics package's menu tree, and you don't need to memorise R syntax — **just say what you want to know**.

It breaks a complete statistical analysis into four steps and takes care of each one:

| You only need to | R Workbench handles |
|---------|-----------------|
| State your research question<br>"Is there a difference in satisfaction between genders?" | Understand the intent → match the right statistical method |
| — | Generate clean, readable R code |
| — | Run the real computation on your own machine |
| — | Produce an APA three-line table + chart + written interpretation |

### Three ways to work

- **💬 Conversational** — describe your question in plain language; the AI writes and explains the R code, then you run it with one click
- **📊 Wizard-based** — step-by-step guidance for 24 common methods; just pick your variables, no code required
- **🧭 Traceable** — every analysis becomes a tool card: parameters, three-line tables, charts, diagnostics, interpretation and raw output all expand; the code is always visible and editable

Supports a **bilingual interface (Chinese / English)**, detected from the system locale or switched manually.

### Screenshots

| Home / Quick start | AI chat analysis |
|:---:|:---:|
| ![Home](docs/screenshots/welcome.png) | ![AI chat](docs/screenshots/chat.png) |
| Load a sample dataset in one click, or start from one of four entry points | Describe what you need in plain language; the AI writes and runs the R code. The welcome message lists all 24 methods |

| Wizard-based analysis | Data management |
|:---:|:---:|
| ![Wizard](docs/screenshots/wizard.png) | ![Data management](docs/screenshots/data.png) |
| Step-by-step guidance for 24 methods; just pick your variables | CSV / Excel / SPSS(.sav) import, with a data-quality check on import |

**Smart method recommendation** (new in v0.3.5): after importing data, one click suggests
methods that fit the structure of your data. Choosing one jumps to the wizard with the method
and variables pre-selected. Without an AI key it degrades to rule-based suggestions and still works.

![Smart method recommendation](docs/screenshots/recommend.png)

**Tool cards and multi-analysis reports** (new in v0.3.7): every analysis (wizard or chat) becomes an
expandable step card. Select several steps and export them as one Word report with tables and figures.

| Tool card (v0.3.7) | Multi-analysis report (v0.3.7) |
|:---:|:---:|
| ![Tool card](docs/screenshots/step-card.png) | ![Multi-analysis report](docs/screenshots/report-dialog.png) |
| Parameters / tables / chart / diagnostics / interpretation / raw output (R code collapsed by default) | Pick steps and a title; each section carries its tables, interpretation and captioned figures |

> Screenshots belong to the version noted: `welcome` / `chat` / `wizard` / `data` / `recommend` were captured on **v0.3.5**
> (layout unchanged since), while `step-card` / `report-dialog` were captured on **v0.3.7**.

### Target Users

- 🎓 Undergraduates and graduate students in statistics and related fields
- 📝 Students who need to complete data analysis for their thesis
- 📄 Researchers who need to publish journal papers
- 💻 Beginners who want to learn R but find it too steep a learning curve

## Why R Workbench

### 🔒 Your data never leaves your machine

All statistical computation runs through the R installation on your own computer. **Data files are never uploaded anywhere.** No cloud, no account binding, no internet connection required to run an analysis. For survey microdata, clinical records, or unpublished research data, this is often a hard requirement.

It also means your analytical capability is limited only by the **local R ecosystem** — not by how many methods a platform chooses to expose.

### ✅ The numbers come from real computation, not from the AI

This is the project's core design principle: **the AI understands and explains; it does not calculate.**

- Every statistic (t values, p values, regression coefficients, confidence intervals…) is computed by local R
- The AI only reads the computed results and writes an academically formatted interpretation
- **1215 statistical-correctness assertions** are built in, cross-checked against independent oracles (hand-derived closed forms, exact permutation distributions, second R packages) — and you can run them yourself at any time

### 🛡️ Dirty data won't silently ruin your conclusions

A single mistyped `1000000` can turn an ANOVA from p < 0.001 into p = 0.39 — and most software
will not tell you. This project checks **at import time** and **before every analysis**:

- **Extreme values** (|z| > 4 or beyond the 3× IQR fence), **out-of-range** responses
  (a 7 on a 5-point scale), **excessive missingness** (> 30%), **constant columns**
- Two severity levels — critical issues in red, mild ones in yellow —
  **so that false alarms don't drown out the real ones**
- Click through to the exact row and check the raw data
- **Alerts only; your data is never modified**: removing outliers is a statistical decision
  that belongs to you

> Covers all **22 methods**: the check is hooked into the single data-reading entry point
> rather than added per method — so newly added methods can't miss it.

### 🔍 No black box: code, process and numbers are all transparent

- **R code is visible** — the generated code is shown as-is, not hidden behind an opaque API call
- **Raw output is expandable** — behind every three-line table is genuine R output you can inspect
- **Code is editable** — rewrite it if you disagree, then run it again; you keep the final say
- **Results are reproducible** — every step leaves R code behind, so you can re-run it months later

We believe **lowering the barrier must not come at the cost of verifiability**. Beginners need understandable automation, not another tool that produces output nobody can explain.

### 🆓 Free and open source, MIT licensed

No subscription, no per-use billing, no feature gating. Read all the source, modify it, redistribute it.

## Core Features

### 🧩 Agentic workflow: tool cards, incremental analysis, report entity (v0.3.7)

- **Tool cards** (T50/T51): every run (wizard or chat, success or failure) produces an `AnalysisStep`;
  the wizard result page and the chat page share one expandable card showing parameters, three-line tables,
  charts, diagnostics and warnings, AI interpretation, R code and raw output. Charts generated in the wizard
  become part of the step (saveable as PNG, included in reports) instead of living only in a temporary preview.
- **Incremental analysis** (T52): the chat context now includes a **data profile** (mean / SD / skewness /
  unique values / scale items / grouping hints) + a **5-row preview** + **summaries of executed steps**
  (method / parameters / key values / diagnostics / table titles). On the next turn the AI can see the t, p, r
  values it produced last time and build on them instead of guessing from scratch.
- **Multi-analysis report** (T53): select several analysis steps and export them into one Word document;
  each section has a numbered heading, three-line tables, AI interpretation and captioned figures
  (`Figure 1-1: Histogram`). Up to 30 sections / 50 tables / 30 figures, each PNG ≤ 8 MB. When OfficeCLI is
  unavailable the export degrades to a multi-section HTML report with figures.
- **Statistical preconditions** (T54): before a wizard run starts, the app checks the method assumptions —
  sample size, number of groups, constant columns, expected chi-square frequencies, logistic class counts,
  factor-analysis sample thresholds, duplicate roles and variable types. When a check fails the run is **not**
  executed; the reason and an alternative are shown (e.g. a 3-group t-test becomes a one-way ANOVA suggestion).
  Covers all 24 methods.
- **AI number verification** (T55): numbers quoted in the AI interpretation are checked against the result
  tables, key values and diagnostics (reasonable rounding and scientific notation allowed). Unmatched tokens
  are flagged with their context under the interpretation for manual review. This checks number presence only;
  it does not replace human review of meaning or label pairing.

### 💬 AI Chat Analysis
- Describe your analysis needs in natural language — no need to remember statistical terminology or menu paths
- The AI generates R code and explains it line by line
- Run with one click and get a three-line table + chart + AI interpretation
- **Incremental context** (v0.3.7): the AI sees the data profile, a preview and key statistics from previous steps, so follow-up questions build on earlier results
- Works with OpenAI / DeepSeek / Qwen / Moonshot (Kimi) / **OpenCode Go** and other compatible endpoints, including local models (Ollama / LM Studio)

### 📊 Wizard Analysis
- 24 common statistical methods:
  - Descriptive statistics / Frequency statistics / Group summary
  - Independent samples t-test / Paired samples t-test / One-sample t-test
  - One-way ANOVA
  - Chi-square test / Normality test / Non-parametric test
  - Pearson / Spearman correlation
  - Linear regression
  - **Hierarchical regression** — predictors enter in theory-driven blocks, reporting each block's **ΔR² / ΔF**
    (answers "does this set of variables add explanatory power beyond the controls?")
  - **Logistic regression** — binary and **ordinal** outcomes (proportional-odds model, pure base R, no MASS dependency);
    odds ratios with CIs, pseudo-R², classification accuracy against a baseline
  - Cronbach's α reliability analysis (including **split-half**: Spearman-Brown and Guttman,
    reported alongside the full distribution across every possible split)
  - **Exploratory Factor Analysis (EFA)** — KMO, Bartlett's test, factor loadings
  - **Confirmatory Factor Analysis (CFA)** — pure base R ML estimation; CFI / TLI / RMSEA / SRMR,
    standardised loadings (with SE / z / p / R²), CR / AVE, plus misfit-model discriminant evidence
  - **Content Validity Index (CVI)** — I-CVI, S-CVI/Ave, S-CVI/UA, modified Kappa
  - **Harman's single-factor test** — unrotated principal components; first-component variance share
    and number of components with λ>1, as a common-method-bias screen
  - **Mediation** — indirect / direct / total effects, Bootstrap percentile CIs
    (5000 resamples, fixed seed), Sobel cross-check, proportion mediated, standardised coefficients
  - **Moderation** — interaction term, ΔR²/ΔF, simple slopes at three levels
    (SE via the linear combination L′VL), Johnson-Neyman region
  - **Moderated mediation** — index of moderated mediation, conditional indirect
    effects at three levels of W (Bootstrap CIs)
  - **Path analysis** — equation-by-equation OLS, direct/indirect/total decomposition,
    recursive path tracing, cycle detection
  - **Structural Equation Modeling (SEM)** — pure base R ML estimation (no `lavaan`);
    measurement + structural model, CFI / TLI / RMSEA / SRMR
- Step-by-step guidance with **named variable roles** (mediation/moderation-style methods
  ask for X, M, Y, W explicitly instead of relying on positional meaning)
- **Pre-run statistical preconditions** (v0.3.7): when assumptions fail the run is blocked with the reason and an alternative (see above)
- **Every result is a step card** (v0.3.7): expand it for parameters, R code, diagnostics and raw output; generated charts are stored with the step
- Automatic R code generation and execution — no formulas to write
- **No extra R packages required**: every method relies only on base R and stats
  (EFA, **CFA** and **SEM** included — neither CFA nor SEM depends on `lavaan`;
  mediation/moderation Bootstrap uses hand-written resampling, not the `mediation` package)

### 📈 Visualizations
- 9 academic-standard charts:
  - Scatter plot (+ regression line + R²)
  - Histogram (+ normal curve)
  - Boxplot (group comparison)
  - Bar chart (+ error bars)
  - Line chart (trend display)
  - Density plot
- Academic theme template (APA style) — colours and type sizes suitable for submission
- Export PNG images (300 DPI, print-ready)
- **Charts belong to steps** (v0.3.7): a chart generated in the wizard is written into the current `AnalysisStep` (captioned; save it from the card and include it in reports)

### 📁 Data Management
- Supports CSV, Excel (.xlsx/.xls), SPSS (.sav) formats
- Data preview and variable info
- Automatic variable type detection (numeric/categorical)
- Missing-value statistics with common sentinel recognition (`NA` / `.` / `-999` etc.)
- Automatic Chinese encoding detection (UTF-8 / GBK / GB18030 / Big5) to avoid mojibake

### 📄 Result Export
- Academic three-line table display (APA style: top rule, header rule, bottom rule, no vertical lines)
- AI-generated interpretation written in the style of a paper's Results section
- One-click copy to Word (three-line table formatting preserved)
- **Multi-analysis reports** (v0.3.7): click "Export Word report" on a wizard result or in the chat page, select several steps and get one Word document with section headings, three-line tables, AI interpretations and captioned figures; degrades to a multi-section HTML report when OfficeCLI is unavailable
- Single-analysis export (the wizard's "Export Report") is retained; table titles, headers and notes follow the interface language (English in the English UI, v0.3.7 D07)
- Figures are the PlotViewer's 300 DPI PNGs (1800×1200, inserted 6 in wide in reports)

### 🌐 Multi-language
- Supports **Simplified Chinese** and **English** interfaces
- Defaults to the system language (Chinese locale → Chinese, otherwise English)
- Manual language switch within the app (Settings page)
- Table titles / headers / notes / diagnostics are produced through parser i18n (v0.3.7 D07); Word tables exported from the English UI are English as well
- Language-pack architecture for easy extension to more languages

## Tech Stack

| Module | Technology |
|------|------|
| Desktop framework | Electron 33 |
| Frontend | React 19 + TypeScript 5 + Vite |
| Build tool | electron-vite |
| UI styling | Custom CSS |
| Internationalization | react-i18next + i18next |
| Data parsing | xlsx (SheetJS) + papaparse + sav-reader |
| R execution | child_process + Rscript |
| Plotting | ggplot2 |
| AI interface | OpenAI-compatible API |
| Report export | OfficeCLI |
| Packaging | electron-builder (portable zip) |

## Quick Start

### Prerequisites

1. **Node.js** >= 18
2. **R environment** >= 4.0 ([Download R](https://cran.r-project.org/bin/windows/base/))
3. **AI API Key** (any provider, or a local model):
   - [OpenAI](https://platform.openai.com/api-keys)
   - [DeepSeek](https://platform.deepseek.com/)
   - [Qwen](https://dashscope.console.aliyun.com/)
   - [OpenCode Go](https://opencode.ai/zh/docs/console/go/) (subscription model gateway, from $10/month)

### Install & Run

```bash
# Clone the project
git clone https://github.com/azazhsCN/r-workbench.git
cd r-workbench

# Install dependencies
npm install

# Run in development mode
npm run dev

# Build for production
npm run build

# Build the Windows portable/zip package
npm run build:win
```

### First Use

1. After launching, configure your AI API Key in the "Settings" page
2. Return to Home and click "Sample Data" to try it out
3. Use "Wizard Analysis" or "AI Chat" to complete your analysis

### Using an OpenCode Go subscription

R Workbench supports [OpenCode Go](https://opencode.ai/zh/docs/console/go/) (Go / Go Plus / Go Teams).

1. Subscribe to Go in the OpenCode Console and create an API key (`oc_sk_...`; Go Teams members use their personal key)
2. Open "Settings → AI provider", choose **OpenCode Go**, and paste the API key
3. **The model dropdown is populated live from Go's `/v1/models`** (currently 30 chat models; the catalog changes over time).
   Pick a model (e.g. `deepseek-v4.1-flash`), click "Save settings" and then "Test connection"
4. Click "View Go usage" to see the 5-hour rolling / weekly / monthly usage and reset times

![OpenCode Go settings](docs/screenshots/opencode-go.png)

> Captured on **v0.3.6**: the model dropdown (from `/v1/models`), a successful connection test, and Go usage.

Implementation notes:

- Go's Chat Completions endpoint is `https://opencode.ai/inference/go/openai/v1` and **requires the
  `x-opencode-session` header on every request** (R Workbench generates it and keeps it stable within a conversation)
- Requests identify themselves with `User-Agent: R-Workbench/<version>`
- A key without a Go subscription gets a clear message (403 `EntitlementError`), distinct from "invalid key" (401)
- ⚠️ OpenCode Go is a **third-party model gateway** (opencode.ai): AI chat and result interpretation send prompt
  content to that gateway; **statistical analysis itself still runs in your local R**. Data retention and training
  policies vary by model — see the [OpenCode docs](https://opencode.ai/zh/docs/console/go/).
  R Workbench is not on OpenCode's "validated clients" list, so compatibility is not guaranteed; you can switch
  back to another provider at any time.

## Project Structure

```
r-workbench/
├── src/
│   ├── main/                    # Electron main process
│   │   ├── index.ts             # Window management
│   │   └── ipc.ts               # IPC handlers (files/data/R execution)
│   ├── preload/                 # Preload script (secure bridge)
│   │   └── index.ts
│   ├── renderer/                # React renderer
│   │   └── src/
│   │       ├── components/      # Shared components
│   │       ├── contexts/        # React Context
│   │       ├── data/            # Sample datasets
│   │       ├── i18n/            # Internationalization packs
│   │       │   └── locales/     # zh-CN / en-US
│   │       ├── pages/           # Page components
│   │       ├── services/        # Service layer (AI/R/data/plots)
│   │       └── styles/          # CSS styles
│   └── shared/                  # Shared type definitions
│       ├── types.ts
│       └── docxReport.ts      # multi-analysis report IPC contract (v0.3.7)
├── resources/                   # App resources
├── config/                      # All toolchain config (moved out of root in v0.3.3)
│   ├── electron.vite.config.ts  # electron-vite config
│   ├── tsconfig*.json           # TypeScript project configs
│   ├── vitest.config.ts         # Unit test config
│   ├── eslint.config.mjs        # ESLint config
│   └── .prettierrc              # Prettier config
├── docs/                        # Project documentation
│   ├── REPO_LAYOUT.md           # Repo layout conventions (where new files belong)
│   └── releases/                # Archived per-version release notes (GitHub Releases is authoritative)
├── electron-builder.json5       # Packaging config (must stay in root: referenced by package.json build.extends)
├── scripts/validate/            # Statistical correctness validation
├── .github/workflows/           # GitHub Actions (CI)
└── package.json
```

> **The repo root holds only the 8 files that must be there** (`package.json` / `package-lock.json` /
> `.gitignore` / `README.md` / `README.en.md` / `LICENSE` / `CHANGELOG.md` / `electron-builder.json5`).
> Toolchain config lives in `config/`, documentation in `docs/`. Before adding a file, read
> [`docs/REPO_LAYOUT.md`](docs/REPO_LAYOUT.md) — it explains *why* the split is drawn this way
> and lists **the 4 pitfalls of moving config files** (getting one wrong turns everything red).

## Statistical Correctness Validation

R Workbench ships with a set of reproducible statistical-correctness validation scripts.
The script first loads the **real `rService.ts`** via esbuild, writes the R code that the
22 method generators actually produce into fixtures, executes it with R, and re-computes the
key statistics using **independent oracles** (hand-derived closed forms, exact permutation
distributions, matrix algebra, second R packages). **1215 assertions** across all 24/24 methods.

```bash
# Run validation (requires R >= 4.2; base R is enough, psych::alpha is used as an extra
# cross-check when psych is installed)
npm run validate:stat

# Reverse self-check: inject errors into the oracles and confirm the assertions
# really turn red and the exit code is 1
npm run validate:oracle-failure
```

> Even when R's `bin` directory is not on PATH: `validate:stat` searches common install locations
> (such as `Program Files\R\R-*` on Windows), or set the `RSCRIPT` environment variable to the Rscript path (v0.3.7 D21).

The script **exits non-zero when any assertion fails**, so it works directly as a CI gate, and
it captures R's stderr so that "warning-only" defects such as `sprintf` argument mismatches
(silently dropped fields) count as failures. Since v0.2.6 it validates the application's
actually-generated code rather than a byte-identical copy of the reference implementation.

- Scripts: `scripts/validate/run_validation.R` (fixtures generated by `generate_fixtures.mjs`)
- Results: `scripts/validate/VALIDATION_RESULTS.md`
- Run instructions & validation boundaries: `scripts/validate/README.md`
- Packaged-artifact acceptance (on demand, after `npm run build:win`):
  `npm run verify:sav` / `verify:ipc` / `verify:lazy` / `verify:negcache` / `verify:packaged`
- Release notes: `docs/validation-release.md`

## Contributing

Issues and pull requests are welcome. Because this project has strict requirements on
**statistical correctness**, a new analysis method must ship with all of: an R code generator,
an output parser, field-level assertion tests, and a statistical validation script based on an
independent oracle. See the development plan for details.

## License

[MIT License](LICENSE)

## Acknowledgements

- [R](https://www.r-project.org/) — Statistical computing and graphics
- [Electron](https://www.electronjs.org/) — Cross-platform desktop framework
- [React](https://react.dev/) — UI library
- [ggplot2](https://ggplot2.tidyverse.org/) — Data visualization
- [i18next](https://www.i18next.com/) — Internationalization framework

---

**R Workbench** — Making professional data analysis approachable — and never a black box 🚀
