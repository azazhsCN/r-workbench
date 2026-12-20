#!/usr/bin/env node
/**
 * D21（v0.3.7）：可移植的 Rscript 启动器。
 *
 * 背景：`npm run validate:stat` 原来写死 `Rscript scripts/validate/run_validation.R`。
 * 在 Windows 开发机上 R 的 bin 目录常常不在 PATH（CI 上由 setup-r 自动加），
 * 于是本地维护者跑验证得到 `'Rscript' is not recognized`，容易被误判成"验证挂了"。
 *
 * 用法：
 *   node scripts/validate/run-rscript.cjs scripts/validate/run_validation.R [args...]
 *
 * 查找顺序：
 *   1. 环境变量 `RSCRIPT`（显式指定，优先级最高）
 *   2. PATH 中的 `Rscript`（`where`/`which` 同义实现）
 *   3. R_HOME/bin/Rscript(.exe)
 *   4. Windows 常见安装位置：`C:\Program Files\R\R-*\bin\Rscript.exe`（取版本号最大的）
 *   5. macOS/Linux 常见位置：`/usr/local/bin/Rscript`、`/usr/bin/Rscript`、
 *      `/opt/homebrew/bin/Rscript`、`/Library/Frameworks/R.framework/Resources/bin/Rscript`
 *
 * 找不到时打印可操作的提示并以 code 1 退出（不静默假装成功）。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawnSync } = require('child_process')

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p)
    return st.isFile()
  } catch {
    return false
  }
}

function findOnPath() {
  const pathVar = process.env.PATH || process.env.Path || ''
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = path.join(dir, 'Rscript' + ext)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

function scanWindowsR() {
  if (process.platform !== 'win32') return []
  const roots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  ]
  const found = []
  for (const root of roots) {
    const rDir = path.join(root, 'R')
    let entries = []
    try {
      entries = fs.readdirSync(rDir)
    } catch {
      continue
    }
    for (const name of entries) {
      const exe = path.join(rDir, name, 'bin', 'Rscript.exe')
      if (isExecutableFile(exe)) found.push({ name, exe })
    }
  }
  // 版本号大的优先（R-4.6.0 > R-4.5.2；按字符串倒序对 R-4.x 足够）
  found.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))
  return found.map((f) => f.exe)
}

function findRscript() {
  if (process.env.RSCRIPT) {
    if (isExecutableFile(process.env.RSCRIPT)) return process.env.RSCRIPT
    // RSCRIPT 指向一个 PATH 命令名（如 Rscript）也接受
    if (!process.env.RSCRIPT.includes(path.sep) && !process.env.RSCRIPT.includes('/')) return process.env.RSCRIPT
    return null
  }
  const onPath = findOnPath()
  if (onPath) return onPath

  if (process.env.R_HOME) {
    const exe = path.join(process.env.R_HOME, 'bin', process.platform === 'win32' ? 'Rscript.exe' : 'Rscript')
    if (isExecutableFile(exe)) return exe
  }

  for (const exe of scanWindowsR()) return exe

  const unixCandidates = [
    '/usr/local/bin/Rscript',
    '/usr/bin/Rscript',
    '/opt/homebrew/bin/Rscript',
    '/Library/Frameworks/R.framework/Resources/bin/Rscript'
  ]
  for (const exe of unixCandidates) if (isExecutableFile(exe)) return exe

  return null
}

function main() {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.error('用法: node scripts/validate/run-rscript.cjs <script.R> [args...]')
    process.exit(2)
  }
  const rscript = findRscript()
  if (!rscript) {
    console.error('❌ 找不到 Rscript。')
    console.error('   请任选其一：')
    console.error('   1) 把 R 的 bin 目录加入 PATH（例如 C:\\Program Files\\R\\R-4.6.0\\bin）')
    console.error('   2) 设置环境变量 RSCRIPT 指向 Rscript.exe，例如：')
    console.error('      set RSCRIPT=C:\\Program Files\\R\\R-4.6.0\\bin\\Rscript.exe')
    console.error('   3) 设置 R_HOME 指向 R 安装目录')
    process.exit(1)
  }
  const res = spawnSync(rscript, args, { stdio: 'inherit' })
  if (res.error) {
    console.error(`❌ 启动 Rscript 失败: ${res.error.message}`)
    process.exit(1)
  }
  process.exit(res.status === null ? 1 : res.status)
}

if (require.main === module) {
  main()
} else {
  module.exports = { findRscript, findOnPath }
}
