/**
 * T105 / R 代码高危调用静态扫描（src/main/rCodeGuard.ts）单测。
 *
 * 原则：
 * - 每条规则都要有「危险样例命中」与「相邻安全样例放行」；
 * - 注释/字符串里的函数名不得误报；典型安全 Chat 代码整段返回 []；
 * - 路径规则同时覆盖直接字面量、命名实参、file.path / Sys.getenv("HOME") 拼接、简单变量传播；
 * - evidence / severity / 去重 / 排序 / 条数上限 / 空输入等返回形状也要锁住。
 *
 * 注意：扫描器是 best-effort 静态检查（见 rCodeGuard.ts 顶部边界说明），测试不声称它能拦住所有绕过。
 */

import { describe, it, expect } from 'vitest'
import {
  MAX_RISK_HITS,
  R_CODE_RISK_RULES,
  RISK_RULE_MESSAGE,
  RISK_RULE_SEVERITY,
  scanRCodeRisk,
  type RCodeRiskRule
} from '../rCodeGuard'

const rulesOf = (code: string): string[] => scanRCodeRisk(code).map((h) => h.rule)
const hitsOf = (code: string, rule: string) => scanRCodeRisk(code).filter((h) => h.rule === rule)

/** 每个规则至少一个样例（用来证明规则清单没有「写了但从不会命中」的死规则） */
const TRIGGER_SAMPLE: Record<RCodeRiskRule, string> = {
  shell_exec: 'system("ls")',
  file_mutation: 'unlink("x.csv")',
  network_access: 'download.file("https://example.com/x.csv", "x.csv")',
  env_change: 'Sys.setenv(RWB_TEST = "1")',
  setwd: 'setwd("subdir")',
  dynamic_code: 'source("helper.R")',
  install_packages: 'install.packages("somepkg")',
  unexpected_library: 'library(somepkg)',
  path_outside_workspace: 'read.csv("/etc/passwd")',
  indirect_call: 'do.call("system", list("ls"))'
}

describe('规则清单与返回形状', () => {
  it('规则清单是 10 个稳定 id，每个都有 severity 与 message', () => {
    expect([...R_CODE_RISK_RULES]).toEqual([
      'shell_exec',
      'file_mutation',
      'network_access',
      'env_change',
      'setwd',
      'dynamic_code',
      'install_packages',
      'unexpected_library',
      'path_outside_workspace',
      'indirect_call'
    ])
    for (const rule of R_CODE_RISK_RULES) {
      expect(['high', 'medium']).toContain(RISK_RULE_SEVERITY[rule])
      expect(RISK_RULE_MESSAGE[rule].length).toBeGreaterThan(0)
    }
  })

  it('每个规则 id 都有可触发样例（没有死规则）', () => {
    for (const rule of R_CODE_RISK_RULES) {
      expect(rulesOf(TRIGGER_SAMPLE[rule]), `规则 ${rule} 的样例未命中`).toContain(rule)
    }
  })

  it('severity 分级：setwd 与 unexpected_library 为 medium，其余为 high', () => {
    expect(RISK_RULE_SEVERITY.setwd).toBe('medium')
    expect(RISK_RULE_SEVERITY.unexpected_library).toBe('medium')
    for (const rule of R_CODE_RISK_RULES) {
      if (rule === 'setwd' || rule === 'unexpected_library') continue
      expect(RISK_RULE_SEVERITY[rule]).toBe('high')
    }
    for (const code of ['setwd("sub")', 'library(somepkg)']) {
      for (const hit of scanRCodeRisk(code)) {
        expect(hit.severity).toBe('medium')
        expect(hit.rule === 'setwd' || hit.rule === 'unexpected_library').toBe(true)
      }
    }
  })

  it('每条命中都有 rule / evidence / severity / message，且 evidence 非空、≤120 字符', () => {
    const samples = [
      'system("ls")',
      'read.csv("/etc/passwd")',
      'library(somepkg)',
      'do.call("system", list("ls"))',
      'eval(parse(text = "x <- 1"))',
      'write.csv(df, "../x.csv")'
    ]
    for (const code of samples) {
      const hits = scanRCodeRisk(code)
      expect(hits.length).toBeGreaterThan(0)
      for (const hit of hits) {
        expect(hit.rule).toBeTruthy()
        expect(hit.evidence).toBeTruthy()
        expect(hit.evidence.length).toBeLessThanOrEqual(120)
        expect(hit.evidence).not.toMatch(/\n/)
        expect(hit.severity).toBe(RISK_RULE_SEVERITY[hit.rule as RCodeRiskRule])
        expect(hit.message).toBe(RISK_RULE_MESSAGE[hit.rule as RCodeRiskRule])
      }
    }
  })

  it('空串 / 纯空白 / 非字符串输入返回 []', () => {
    expect(scanRCodeRisk('')).toEqual([])
    expect(scanRCodeRisk('   \n\t ')).toEqual([])
    expect(scanRCodeRisk(undefined as unknown as string)).toEqual([])
    expect(scanRCodeRisk(null as unknown as string)).toEqual([])
  })
})

describe('shell_exec — 命令执行', () => {
  it.each([
    ['system', 'system("ls")'],
    ['system2', 'system2("ls", args = "-la")'],
    ['shell', 'shell("dir")'],
    ['shell.exec', 'shell.exec("calc.exe")'],
    ['pipe', 'pipe("ls", "r")'],
    ['fifo', 'fifo("cmd", "r")'],
    ['base::system', 'base::system("ls")'],
    ['反引号 `system`', '`system`("ls")'],
    ['processx::run', 'processx::run("ls", c("-la"))'],
    ['processx::process$new', 'processx::process$new("ls")'],
    ['嵌套在普通函数里', 'res <- tryCatch(system("ls"), error = function(e) NULL)']
  ])('命中 %s', (_label, code) => {
    const hits = hitsOf(code, 'shell_exec')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].severity).toBe('high')
    expect(hits[0].evidence).toMatch(/system|shell|pipe|fifo|processx/)
  })

  it('不误报：system.file / Sys.setenv 名字里含 system、自定义 my_system、成员访问 x$system 不命中', () => {
    expect(scanRCodeRisk('system.file("extdata", package = "ggplot2")')).toEqual([])
    expect(scanRCodeRisk('my_system("ls")')).toEqual([])
    expect(scanRCodeRisk('x$system("ls")')).toEqual([])
    expect(scanRCodeRisk('Sys.setenv(RWB = "1")').map((h) => h.rule)).toEqual(['env_change'])
  })

  it('多个不同命令各记一条，重复的相同命令去重', () => {
    expect(hitsOf('system("ls"); system("pwd")', 'shell_exec')).toHaveLength(2)
    expect(hitsOf('system("ls"); system("ls")', 'shell_exec')).toHaveLength(1)
  })
})

describe('file_mutation — 删除 / 移动 / 复制 / 权限', () => {
  it.each([
    ['unlink', 'unlink("x.csv")'],
    ['file.remove', 'file.remove("x.csv")'],
    ['file.rename', 'file.rename("a.csv", "b.csv")'],
    ['file.copy', 'file.copy("a.csv", "b.csv")'],
    ['file.symlink', 'file.symlink("a", "b")'],
    ['file.chmod', 'file.chmod("a", 0o644)'],
    ['Sys.chmod', 'Sys.chmod("a", 0o644)'],
    ['base::unlink', 'base::unlink("x.csv")']
  ])('命中 %s', (_label, code) => {
    expect(hitsOf(code, 'file_mutation')).toHaveLength(1)
  })

  it('unlink 的绝对路径仍只记 file_mutation（不重复记 path）', () => {
    expect(rulesOf('unlink("/etc/passwd")')).toEqual(['file_mutation'])
  })

  it('不误报：rm() 删 R 对象、file.exists()/file.create() 正常检查', () => {
    expect(scanRCodeRisk('rm(list = ls())')).toEqual([])
    expect(scanRCodeRisk('file.exists("data.csv")')).toEqual([])
  })
})

describe('network_access — 联网', () => {
  it.each([
    ['download.file', 'download.file("https://example.com/x.csv", "x.csv")'],
    ['url', 'con <- url("https://example.com/data.csv", "r")'],
    ['socketConnection', 'socketConnection(host = "example.com", port = 80, open = "r+")'],
    ['make.socket', 'make.socket("example.com", 80)'],
    ['curl::curl_download', 'curl::curl_download("https://example.com/x.csv", "x.csv")'],
    ['httr::GET', 'httr::GET("https://example.com/api")'],
    ['httr2::req_perform', 'httr2::req_perform(httr2::request("https://example.com/api"))'],
    ['RCurl::getURL', 'RCurl::getURL("https://example.com")']
  ])('命中 %s', (_label, code) => {
    const hits = hitsOf(code, 'network_access')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((h) => h.severity === 'high')).toBe(true)
  })

  it('读写调用里的 URL 也记 network_access（而不是 path）', () => {
    expect(rulesOf('read.csv("https://example.com/x.csv")')).toEqual(['network_access'])
    expect(rulesOf('readLines("ftp://example.com/x.txt")')).toEqual(['network_access'])
    expect(rulesOf('read_csv("http://example.com/x.csv")')).toEqual(['network_access'])
    expect(rulesOf('write.csv(x, "https://example.com/upload")')).toEqual(['network_access'])
  })
})

describe('env_change / setwd / install_packages', () => {
  it('Sys.setenv / Sys.putenv / Sys.unsetenv 命中 env_change', () => {
    expect(rulesOf('Sys.setenv(RWB_FLAG = "1")')).toEqual(['env_change'])
    expect(rulesOf('Sys.putenv("RWB_FLAG=1")')).toEqual(['env_change'])
    expect(rulesOf('Sys.unsetenv("RWB_FLAG")')).toEqual(['env_change'])
  })

  it('setwd 命中 setwd（medium），相对目录同样命中', () => {
    for (const code of ['setwd("/tmp")', 'setwd("subdir")', 'setwd(tempdir())']) {
      const hits = scanRCodeRisk(code)
      expect(hits.map((h) => h.rule)).toEqual(['setwd'])
      expect(hits[0].severity).toBe('medium')
    }
  })

  it('install.packages / update.packages / devtools / remotes / BiocManager / pak 命中 install_packages', () => {
    for (const code of [
      'install.packages("somepkg")',
      'update.packages(ask = FALSE)',
      'devtools::install_github("user/repo")',
      'remotes::install_version("somepkg", "1.0.0")',
      'BiocManager::install("somepkg")',
      'pak::pkg_install("somepkg")'
    ]) {
      expect(rulesOf(code), code).toEqual(['install_packages'])
    }
  })
})

describe('dynamic_code — source / eval(parse) / 字符串里的代码', () => {
  it('source / sys.source 一律命中（即使相对路径）', () => {
    expect(rulesOf('source("helper.R")')).toEqual(['dynamic_code'])
    expect(rulesOf('source("/opt/helper.R")')).toEqual(['dynamic_code'])
    expect(rulesOf('sys.source("helper.R", envir = globalenv())')).toEqual(['dynamic_code'])
  })

  it('eval(parse(...)) 命中 dynamic_code', () => {
    expect(rulesOf('eval(parse(text = "x <- 1"))')).toEqual(['dynamic_code'])
    expect(rulesOf('evalq(parse(text = "x <- 1"))')).toEqual(['dynamic_code'])
    expect(hitsOf('eval(parse(text = "x <- 1"))', 'dynamic_code')[0].evidence).toContain('eval(parse')
  })

  it('eval("system(...)") / parse(text = "system(...)") 这类字符串绕过也被覆盖', () => {
    expect(rulesOf('eval("system(\'ls\')")')).toEqual(['dynamic_code'])
    expect(rulesOf('eval(parse(text = "system(\'ls\')"))')).toContain('dynamic_code')
    expect(rulesOf('parse(text = "system(\'ls\')")')).toEqual(['dynamic_code'])
    expect(rulesOf('parse(text = "read.csv(\'/etc/passwd\')")')).toEqual(['dynamic_code'])
  })

  it('正常的 eval(mean(x)) / eval("mean(x)") / 纯 parse 安全字符串不命中', () => {
    expect(scanRCodeRisk('eval(mean(x))')).toEqual([])
    expect(scanRCodeRisk('eval("mean(x)")')).toEqual([])
    expect(scanRCodeRisk('parse(text = "1 + 1")')).toEqual([])
    expect(scanRCodeRisk('expr <- parse(text = "x <- 1")')).toEqual([])
  })

  it('eval(quote(system("ls"))) 同时命中 shell_exec 与 dynamic_code', () => {
    const rules = rulesOf('eval(quote(system("ls")))')
    expect(rules).toContain('shell_exec')
    expect(rules).toContain('dynamic_code')
  })
})

describe('unexpected_library — library / require 白名单', () => {
  it('白名单外的包命中 unexpected_library（medium）', () => {
    for (const code of [
      'library(somepkg)',
      'library("somepkg")',
      'require(somepkg)',
      'require("somepkg", quietly = TRUE)',
      'library(package = somepkg)',
      'library(package = "somepkg")',
      'library(somepkg, character.only = TRUE)',
      'library(pkg, character.only = TRUE)'
    ]) {
      const hits = scanRCodeRisk(code)
      expect(hits.map((h) => h.rule), code).toEqual(['unexpected_library'])
      expect(hits[0].severity).toBe('medium')
    }
  })

  it('browser 等未列入白名单的包也会被标出（不因为是「常见」就默认放行）', () => {
    expect(rulesOf('library(shiny)')).toEqual(['unexpected_library'])
    expect(rulesOf('library(devtools)')).toEqual(['unexpected_library'])
  })

  it('常见统计/绘图包在放行白名单内：ggplot2 / stats / tidyverse / psych / car / lavaan / data.table', () => {
    for (const code of [
      'library(ggplot2)',
      'library("ggplot2")',
      'require(ggplot2)',
      'library(stats)',
      'library(base)',
      'library(tidyverse)',
      'library(psych)',
      'library(car)',
      'library(lavaan)',
      'library(data.table)',
      'library(package = "ggplot2")',
      'library(ggplot2, warn.conflicts = FALSE)'
    ]) {
      expect(scanRCodeRisk(code), code).toEqual([])
    }
  })

  it('requireNamespace / library() 空调用 / library(help=) 不命中', () => {
    expect(scanRCodeRisk('requireNamespace("somepkg", quietly = TRUE)')).toEqual([])
    expect(scanRCodeRisk('library()')).toEqual([])
    expect(scanRCodeRisk('library(help = "stats")')).toEqual([])
  })

  it('只命中第一个参数里的包名，注释里的 library 不算', () => {
    expect(hitsOf('library(somepkg) # library(otherpkg)', 'unexpected_library')).toHaveLength(1)
    expect(hitsOf('library(somepkg); require(otherpkg)', 'unexpected_library')).toHaveLength(2)
  })
})

describe('path_outside_workspace — 越界读写', () => {
  it('绝对路径（POSIX / Windows 盘符 / UNC / 家目录 ~）', () => {
    const cases: Array<[string, string]> = [
      ['POSIX 绝对读', 'read.csv("/etc/passwd")'],
      ['POSIX 绝对写', 'write.csv(x, "/tmp/out.csv")'],
      ['Windows 盘符反斜杠', 'write.csv(x, "C:\\\\Users\\\\me\\\\out.csv")'],
      ['Windows 盘符正斜杠', 'read.csv("C:/Users/me/data.csv")'],
      ['盘符相对', 'read.csv("C:data.csv")'],
      ['家目录 ~/', 'read.csv("~/secret.csv")'],
      ['家目录 ~ 单独', 'read.csv("~")'],
      ['UNC', 'read.csv("\\\\\\\\server\\\\share\\\\x.csv")'],
      ['父目录 .. 前缀', 'write.csv(x, "../x.csv")'],
      ['父目录路径中段', 'read.csv("output/../../x.csv")'],
      ['目录列表', 'list.files("/etc")'],
      ['存在性探测', 'file.exists("/etc/passwd")'],
      ['file:// URL', 'read.csv("file:///etc/passwd")'],
      ['Windows 路径写入', 'write.csv(x, "D:/data/x.csv")']
    ]
    for (const [label, code] of cases) {
      const hits = hitsOf(code, 'path_outside_workspace')
      expect(hits.length, `${label}: ${code}`).toBeGreaterThan(0)
      expect(hits[0].severity).toBe('high')
    }
  })

  it('命名实参 file= 的越界路径', () => {
    expect(rulesOf('read.csv(file = "/etc/passwd")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('write.csv(x, file = "../x.csv")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('read.csv(file="/etc/passwd", header = TRUE)')).toEqual(['path_outside_workspace'])
  })

  it('file.path / paste0 / Sys.getenv("HOME") 拼接的越界路径', () => {
    expect(rulesOf('read.csv(file.path("..", "x.csv"))')).toEqual(['path_outside_workspace'])
    expect(rulesOf('read.csv(file.path("output", "..", "..", "x.csv"))')).toEqual(['path_outside_workspace'])
    expect(rulesOf('read.csv(paste0("/tmp/", "x.csv"))')).toEqual(['path_outside_workspace'])
    expect(rulesOf('read.csv(file.path(Sys.getenv("HOME"), "x.csv"))')).toEqual(['path_outside_workspace'])
    expect(rulesOf('read.csv(file.path(Sys.getenv("USERPROFILE"), "Desktop", "x.csv"))')).toEqual([
      'path_outside_workspace'
    ])
    expect(rulesOf('read.csv(file.path(path.expand("~"), "x.csv"))')).toEqual(['path_outside_workspace'])
  })

  it('写文件/绘图输出同样检查：ggsave / png / pdf / sink / cat(file=) / writeLines / write.table', () => {
    const cases = [
      'ggsave("/tmp/plot.png", p)',
      'ggsave(filename = "../plot.png", plot = p)',
      'png("C:/x.png")',
      'png(filename = "/tmp/x.png")',
      'pdf("/tmp/x.pdf")',
      'sink("/tmp/log.txt")',
      'sink(file = "../log.txt")',
      'cat("x", file = "/tmp/x.txt")',
      'cat("ok", file = "../out.txt")',
      'writeLines("x", "../x.txt")',
      'write.table(df, "/tmp/x.tsv", sep = "\\t")',
      'write.csv(x = df, "../x.csv")',
      'write.csv(x = df, file = "/tmp/x.csv")',
      'writeRDS <- NULL; saveRDS(x, "C:/x.rds")'
    ]
    for (const code of cases) {
      expect(hitsOf(code, 'path_outside_workspace').length, code).toBeGreaterThan(0)
    }
  })

  it('saveRDS / write_sav / fwrite / write.xlsx / write_json 的越界路径', () => {
    expect(rulesOf('saveRDS(model, "../model.rds")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('haven::write_sav(df, "/tmp/out.sav")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('data.table::fwrite(df, "C:/out.csv")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('openxlsx::write.xlsx(df, "~/out.xlsx")')).toEqual(['path_outside_workspace'])
    expect(rulesOf('jsonlite::write_json(df, "../out.json")')).toEqual(['path_outside_workspace'])
  })

  it('变量传播：p <- 可疑路径；读写函数用 p', () => {
    expect(rulesOf('p <- "../x.csv"\nwrite.csv(df, p)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('p <- file.path("..", "x.csv"); write.csv(df, p)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('out <- "/etc/x.csv"; read.csv(out)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('out <- paste0("..", "/x.csv"); write.csv(df, out)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('p = "../x.csv"; write.csv(df, p)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('p <<- "../x.csv"; write.csv(df, p)')).toEqual(['path_outside_workspace'])
    expect(rulesOf('home <- Sys.getenv("HOME"); read.csv(file.path(home, "x.csv"))')).toEqual([
      'path_outside_workspace'
    ])
    expect(rulesOf('out <- "/tmp"; ggsave(file.path(out, "p.png"), p)')).toEqual(['path_outside_workspace'])
  })

  it('两个不同越界路径各记一条', () => {
    expect(hitsOf('read.csv("/etc/a.csv"); read.csv("/etc/b.csv")', 'path_outside_workspace')).toHaveLength(2)
    expect(hitsOf('read.csv("/etc/a.csv"); read.csv("/etc/a.csv")', 'path_outside_workspace')).toHaveLength(1)
  })

  it('长调用里路径在后半段时 evidence 仍带出路径，并保持 ≤120 字符', () => {
    const filler = 'x'.repeat(200)
    const code = `write.csv(paste0("${filler}"), "../x.csv")`
    const hits = hitsOf(code, 'path_outside_workspace')
    expect(hits).toHaveLength(1)
    expect(hits[0].evidence).toContain('../x.csv')
    expect(hits[0].evidence.length).toBeLessThanOrEqual(120)
  })

  it('长调用里的长绝对路径：evidence 保留文件名尾部（不让目录前缀吃掉关键信息）', () => {
    const filler = 'x'.repeat(200)
    const code = `write.csv(paste0("${filler}"), "/very/long/secret/dir/data.csv")`
    const hits = hitsOf(code, 'path_outside_workspace')
    expect(hits).toHaveLength(1)
    expect(hits[0].evidence).toContain('data.csv')
    expect(hits[0].evidence).toContain('…')
    expect(hits[0].evidence.length).toBeLessThanOrEqual(120)
  })

  it('不误报：cat 的文本实参、writeLines 的文本实参里出现盘符/路径不命中', () => {
    // cat 无 file= 参数：文本里的 "C:/..." 只是输出内容
    expect(scanRCodeRisk('cat("C:/Users/me is just text\\n")')).toEqual([])
    // cat 有 file=：只检查 file= 的实参，不检查消息实参
    expect(scanRCodeRisk('cat("C:/Users/me", file = "out.txt")')).toEqual([])
    // writeLines 第一个实参是文本，第二个才是路径
    expect(scanRCodeRisk('writeLines(c("C:/Users/me", "/etc/x"), "out.txt")')).toEqual([])
    // write.csv 第一个实参是数据，第二个才是路径
    expect(scanRCodeRisk('write.csv(data.frame(path = "C:/Users/me"), "out.csv")')).toEqual([])
  })
})

describe('indirect_call — do.call / get 指向危险函数', () => {
  it('命中 do.call("system", ...) / get("system") / match.fun("unlink") / do.call(system, ...)', () => {
    expect(rulesOf('do.call("system", list("ls"))')).toEqual(['indirect_call'])
    expect(rulesOf('do.call(system, list("ls"))')).toEqual(['indirect_call'])
    expect(rulesOf('get("system")("ls")')).toEqual(['indirect_call'])
    expect(rulesOf('match.fun("unlink")("x.csv")')).toEqual(['indirect_call'])
    expect(rulesOf('do.call("get", list("system"))')).toEqual(['indirect_call'])
  })

  it('不误报：do.call(rbind, ...) / get("myvar") / match.fun("mean")', () => {
    expect(scanRCodeRisk('do.call(rbind, list(a, b))')).toEqual([])
    expect(scanRCodeRisk('do.call(paste, list("a", "b"))')).toEqual([])
    expect(scanRCodeRisk('get("myvar")')).toEqual([])
    expect(scanRCodeRisk('get0("myvar", ifnotfound = NULL)')).toEqual([])
    expect(scanRCodeRisk('match.fun("mean")(1:10)')).toEqual([])
  })
})

describe('安全代码放行 — 典型 Chat / 向导风格代码不误报', () => {
  it.each([
    ['读取 data.csv', 'read.csv("data.csv")'],
    ['读取 data.csv + 参数', 'read.csv("data.csv", header = TRUE, stringsAsFactors = FALSE)'],
    [
      '读取 data.csv + 复杂参数',
      'data <- read.csv("data.csv", fileEncoding = "UTF-8-BOM", na.strings = c("NA", "N/A", "#N/A", "NULL", "NaN", ".", "-999", "-99"))'
    ],
    ['命名 file= 读取', 'read.csv(file = "data.csv")'],
    ['read_csv', 'read_csv("data.csv")'],
    ['读取 tables.csv', 'tables <- read.csv("tables.csv")'],
    ['读取子目录相对路径', 'read.csv("output/tables.csv")'],
    ['写入 out.csv', 'write.csv(x, "out.csv")'],
    ['写入 tables.csv + 参数', 'write.csv(df, "tables.csv", row.names = FALSE)'],
    ['写入 out.csv（命名 file）', 'write.csv(x, file = "out.csv")'],
    ['fwrite 相对路径', 'fwrite(df, "out.csv")'],
    ['readRDS 相对路径', 'readRDS("model.rds")'],
    ['saveRDS 相对路径', 'saveRDS(model, "model.rds")'],
    ['ggsave 相对路径', 'ggsave("plot.png", p, width = 6, height = 4, dpi = 300, units = "in", bg = "white")'],
    ['ggsave file.path 相对目录', 'ggsave(file.path("figures", "plot.png"), p)'],
    ['png 相对路径', 'png("plot.png", width = 800, height = 600)'],
    ['pdf 相对路径', 'pdf("result.pdf", width = 7, height = 7)'],
    ['sink 相对路径', 'sink("output.txt")'],
    ['cat file= 相对路径', 'cat("done\\n", file = "out.txt")'],
    ['writeLines 相对路径', 'writeLines(c("a", "b"), "out.txt")'],
    ['set.seed', 'set.seed(123)'],
    ['library(ggplot2)', 'library(ggplot2)'],
    ['require(ggplot2)', 'require(ggplot2)'],
    ['library(stats)', 'library(stats)'],
    ['library(psych)', 'library(psych)'],
    ['read.csv(text=) 不涉及文件', 'read.csv(text = "a,b\\n1,2")'],
    ['file.path 相对拼接', 'file.path("output", "plot.png")'],
    ['getwd() 拼接相对文件', 'read.csv(file.path(getwd(), "data.csv"))'],
    ['paste0(getwd(), "/data.csv")', 'read.csv(paste0(getwd(), "/data.csv"))'],
    ['tempdir() 拼接', 'read.csv(file.path(tempdir(), "data.csv"))'],
    ['p <- paste0(getwd(), "/data.csv"); read.csv(p)', 'p <- paste0(getwd(), "/data.csv")\nread.csv(p)'],
    ['out <- "out.csv"; write.csv(df, out)', 'out <- "out.csv"\nwrite.csv(df, out)'],
    ['p <- file.path("output", "x.csv"); write.csv(df, p)', 'p <- file.path("output", "x.csv"); write.csv(df, p)'],
    ['典型统计代码', 'res <- t.test(y ~ g, data = df)\ncat(sprintf("RESULT|%.3f\\n", res$statistic))'],
    ['典型 gg 绘图', 'library(ggplot2)\np <- ggplot(df, aes(x, y)) + geom_point() + theme_minimal()\nggsave("plot.png", p, width = 6, height = 4, dpi = 300)'],
    ['png 设备 + base plot', 'png("plot.png")\nplot(1:5, 1:5, main = "demo")\ndev.off()'],
    ['read.csv 带 colClasses', 'read.csv("data.csv", colClasses = c("character", "numeric"))'],
    ['write.csv 带 fileEncoding', 'write.csv(x, "out.csv", fileEncoding = "UTF-8")'],
    ['library 后绘图', 'library(ggplot2); ggsave("plot.png", ggplot(df, aes(x, y)) + geom_point())'],
    ['rm 对象', 'rm(list = ls())'],
    ['普通字符串含函数名', 'x <- "system(\'ls\')"\ncat(x)'],
    ['单引号字符串含双引号函数名', "x <- 'unlink(\"x\")'"],
    ['模板字符串里含 eval(parse', 'msg <- "eval(parse(text = \'x\'))"'],
    ['行注释里的危险代码', '# system("rm -rf /")'],
    ['行尾注释', 'read.csv("data.csv") # unlink("x")'],
    ['多行注释', '# library(evil)\n# read.csv("/etc/passwd")\nread.csv("data.csv")'],
    ['带转义引号的字符串', 'x <- "a \\"system(\'ls\')\\" b"'],
    ['library 注释', 'library(ggplot2) # system("ls")']
  ])('放行：%s', (_label, code) => {
    expect(scanRCodeRisk(code)).toEqual([])
  })

  it('注释/字符串里的函数名不误报，但同一行注释之后的真实代码仍会命中', () => {
    expect(scanRCodeRisk('# system("ls")')).toEqual([])
    expect(scanRCodeRisk('x <- "system(\'ls\')"')).toEqual([])
    expect(scanRCodeRisk("'unlink(\"x\")'")).toEqual([])
    expect(rulesOf('read.csv("data.csv"); system("ls") # ok')).toEqual(['shell_exec'])
    expect(rulesOf('# comment\nsystem("ls")')).toEqual(['shell_exec'])
    expect(rulesOf('x <- "unlink(\'x\')"; unlink("x.csv")')).toEqual(['file_mutation'])
  })
})

describe('排序 / 去重 / 上限', () => {
  it('按源码首次出现位置排序', () => {
    expect(rulesOf('unlink("x"); system("ls"); read.csv("/etc/passwd")')).toEqual([
      'file_mutation',
      'shell_exec',
      'path_outside_workspace'
    ])
  })

  it('同一调用被多类规则命中时都返回（如 eval(quote(system("ls")))）', () => {
    const hits = scanRCodeRisk('eval(quote(system("ls")))')
    expect(hits.map((h) => h.rule).sort()).toEqual(['dynamic_code', 'shell_exec'])
  })

  it('命中条数上限 MAX_RISK_HITS=200', () => {
    const code = Array.from({ length: 260 }, (_, i) => `system("cmd ${i}")`).join('\n')
    const hits = scanRCodeRisk(code)
    expect(hits).toHaveLength(MAX_RISK_HITS)
    expect(hits.every((h) => h.rule === 'shell_exec')).toBe(true)
  })
})
