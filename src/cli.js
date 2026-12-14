#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { doctor, maxTimeout } from './doctor.js'
import { createSnapshot, projectInfo, resetCircuit, rollbackSnapshot } from './snapshot.js'
import { circuitStatus } from './breaker.js'
import { diff_since_snapshot, query_designators, query_region } from './index.js'
import { batch_apply_module } from './batch.js'
import { serve } from './mcp.js'

const [command, ...args] = process.argv.slice(2)
const usage = `用法：lceda-turbo doctor [--timeout <ms>] [--json]
      lceda-turbo snapshot <projectPath> [--json]
      lceda-turbo rollback <snapshotId> [--json]
      lceda-turbo batch <manifest.json> [--dry-run] [--session <id>] [--json]
      lceda-turbo query-designators <projectPath> <C1,C2> [--page <uuid>] [--live] [--session <id>] [--json]
      lceda-turbo query-region <projectPath> <minX,minY,maxX,maxY> [--page <uuid>] [--live] [--session <id>] [--json]
      lceda-turbo diff <snapshotId> [--json]
      lceda-turbo circuit-status <projectPath> [--json]
      lceda-turbo circuit-reset <projectPath> --confirm <snapshotId> [--json]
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
  let sessionId
  const pos = args.indexOf('--session')
  if (pos >= 0 && ['batch', 'query-region', 'query-designators'].includes(command)) {
    sessionId = args[pos + 1]
    if (!sessionId?.trim() || sessionId.startsWith('--')) return invalid()
    args.splice(pos, 2)
  }
  const dryRun = command === 'batch' && flag('--dry-run')
  if (!args.length || args[0].startsWith('--')) return invalid()
  let result
  if (command === 'query-designators' || command === 'query-region') {
    const live = flag('--live')
    const [path, csv, page, pageUuid] = args
    const values = csv?.split(',').map(v => v.trim())
    if (!values?.every(Boolean) || csv.startsWith('--')) return invalid()
    if (args.length !== 2 && !(args.length === 4 && page === '--page' && pageUuid.trim() && !pageUuid.startsWith('--')))
      return invalid()
    if (command === 'query-designators') {
      result = await query_designators(path, values, { live, sessionId, targetPageUuid: pageUuid })
    } else {
      const coords = values.map(Number)
      const [minX, minY, maxX, maxY] = coords
      if (coords.length !== 4 || !coords.every(Number.isFinite) || minX > maxX || minY > maxY) return invalid()
      result = await query_region(path, { minX, minY, maxX, maxY, pageUuid }, { live, sessionId })
    }
  } else if (command === 'circuit-reset') {
    if (args.length !== 3 || args[1] !== '--confirm' || !/^[a-f0-9]{64}$/.test(args[2])) return invalid()
    result = await resetCircuit(args[0], args[2])
  } else if (args.length !== 1) return invalid()
  else if (command === 'circuit-status') result = await circuitStatus((await projectInfo(args[0])).projectPath)
  else if (command === 'diff') result = await diff_since_snapshot(args[0])
  else if (command === 'snapshot') result = await createSnapshot(args[0])
  else if (command === 'rollback') result = await rollbackSnapshot(args[0])
  else if (command === 'batch') result = await batch_apply_module(JSON.parse(await readFile(args[0], 'utf8')), { dryRun, sessionId })
  else return invalid()
  console.log(JSON.stringify(result, null, json ? 0 : 2))
}

try {
  await main()
} catch (error) {
  console.error(error.report ? JSON.stringify({ code: error.code, ...error.report }) : error.message)
  process.exitCode = 1
}
