#!/usr/bin/env node
import { createReadStream } from 'node:fs'
import { planBatch } from './batch.js'
import { doctor } from './doctor.js'
import { createSnapshot } from './snapshot.js'

const [command, ...args] = process.argv.slice(2)
const usage = '用法：lceda-turbo doctor [--json]\n  lceda-turbo snapshot <工程.eprj3> <新快照目录> --closed\n  lceda-turbo batch-plan <清单.json>'
function summary(r) {
  if (!r) return '无法解析'
  return [r.status || '无状态码', r.tunnel && 'CONNECT=' + r.tunnel,
    r.ms != null && r.ms + 'ms', r.error].filter(Boolean).join(' ')
}
if (command === '--help' || args.includes('--help')) {
  console.log(usage)
} else if (command === 'batch-plan' && args.length === 1 && !args[0].startsWith('-')) {
  try {
    const pieces = []
    let bytes = 0
    for await (const chunk of createReadStream(args[0])) {
      bytes += chunk.length
      if (bytes > 256 * 1024) throw new Error('清单不得超过 256 KiB')
      pieces.push(chunk)
    }
    const json = Buffer.concat(pieces).toString('utf8').replace(/^\uFEFF/, '')
    console.log(JSON.stringify(planBatch(JSON.parse(json))))
  } catch (error) {
    console.error('清单校验失败：' + error.message)
    process.exitCode = 1
  }
} else if (command === 'snapshot' && args.length === 3 && args[2] === '--closed' &&
  !args[0].startsWith('-') && !args[1].startsWith('-')) {
  try {
    console.log(JSON.stringify(await createSnapshot(args[0], args[1])))
  } catch (error) {
    console.error('快照失败：' + error.message)
    process.exitCode = 1
  }
} else if (command !== 'doctor' || args.some(a => a !== '--json')) {
  console.error(usage)
  process.exitCode = 2
} else {
  const report = await doctor()
  if (args.includes('--json')) console.log(JSON.stringify(report))
  else {
    for (const r of report.results) {
      console.log(r.host, '[' + r.source + ']', '当前', summary(r.current), '| 直连', summary(r.direct), '|', r.diagnosis)
    }
    console.log('总耗时', report.elapsedMs, 'ms')
    if (report.rules) {
      console.log('Clash/Mihomo（放在 rules 中宽泛规则之前）\n' + report.rules.mihomo)
      console.log('Windows 代理例外（用分号追加）\n' + report.rules.windows)
      console.log('NO_PROXY（用逗号追加）\n' + report.rules.noProxy)
    }
  }
  if (report.results.some(r => !['正常','当前已直连'].includes(r.diagnosis))) process.exitCode = 1
}
