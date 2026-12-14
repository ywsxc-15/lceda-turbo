#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { doctor, maxTimeout } from './doctor.js'
import { createSnapshot, rollbackSnapshot } from './snapshot.js'
import { batch_apply_module } from './batch.js'
import { serve } from './mcp.js'

const [command, ...args] = process.argv.slice(2)
const usage = `用法：lceda-turbo doctor [--timeout <ms>] [--json]
      lceda-turbo snapshot <projectPath> [--json]
      lceda-turbo rollback <snapshotId> [--json]
      lceda-turbo batch <manifest.json> [--dry-run] [--json]
      lceda-turbo mcp`

function summary(r) {
  if (!r) return '无法解析'
  return [r.status || '无状态码', r.tunnel && 'CONNECT=' + r.tunnel,
    r.ms != null && r.ms + 'ms', r.error].filter(Boolean).join(' ')
}

function printDoctor(report) {
  for (const r of report.results) {
    console.log(r.host, '[' + r.source + ']', '当前', summary(r.current), '| 直连', summary(r.direct), '|', r.diagnosis)
  }
  console.log('总耗时', report.elapsedMs, 'ms')
  if (report.rules) {
    console.log('Clash/Mihomo（放在 rules 中宽泛规则之前）\n' + report.rules.mihomo)
    console.log('Windows 代理例外（用分号追加）\n' + report.rules.windows)
    console.log('NO_PROXY（用逗号追加）\n' + report.rules.noProxy)
  }
  if (report.results.some(r => r.diagnosis === '双路径异常'))
    console.log('双路径异常，请用 doctor --timeout 8000 复测，或排查透明代理/TUN。')
}

function flag(name) {
  const index = args.indexOf(name)
  if (index < 0) return false
  args.splice(index, 1)
  return true
}

function invalid() {
  console.error(usage)
  process.exitCode = 2
}

async function main() {
  if (command === '--help' || args.includes('--help')) return console.log(usage)
  if (command === 'mcp') return args.length ? invalid() : serve()
  if (command === 'doctor' && args[0] === '--timeout' && args[1] === '--json') return invalid()
  const json = flag('--json')
  if (command === 'doctor') {
    let timeoutMs
    if (args.length) {
      if (args.length !== 2 || args[0] !== '--timeout' || !/^[1-9]\d*$/.test(args[1]) ||
          Number(args[1]) > maxTimeout) return invalid()
      timeoutMs = Number(args[1])
    }
    const report = await doctor({ timeoutMs })
    if (json) console.log(JSON.stringify(report))
    else printDoctor(report)
    if (report.results.some(r => !['正常','当前已直连'].includes(r.diagnosis))) process.exitCode = 1
    return
  }
  const dryRun = command === 'batch' && flag('--dry-run')
  if (args.length !== 1 || args[0].startsWith('--')) return invalid()
  let result
  if (command === 'snapshot') result = await createSnapshot(args[0])
  else if (command === 'rollback') result = await rollbackSnapshot(args[0])
  else if (command === 'batch') result = await batch_apply_module(JSON.parse(await readFile(args[0], 'utf8')), { dryRun })
  else return invalid()
  console.log(JSON.stringify(result, null, json ? 0 : 2))
}

try {
  await main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
