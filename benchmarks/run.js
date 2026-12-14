import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { batch_apply_module } from '../src/batch.js'
import { circuitStatus } from '../src/breaker.js'
import { doctor } from '../src/doctor.js'
import { inventory, resetCircuit, rollbackSnapshot } from '../src/snapshot.js'
import { diff_since_snapshot } from '../src/index.js'
import { normal } from './normal.js'

const domains = ['lceda.cn', 'pro.lceda.cn', 'oshwhub.com', 'szlcsc.com', 'passport.jlc.com']
async function diagnostic(proxy) {
  const paths = []
  const report = await doctor({
    system: {}, env: { HTTPS_PROXY: proxy, NO_PROXY: '' },
    probeFn(host, via) {
      const i = domains.indexOf(host)
      assert.ok(i >= 0)
      if (via) assert.equal(via, proxy)
      paths.push([host, Boolean(via)])
      // 拦截、绕路、双路径失败、仅直连失败、正常。
      if (via ? i === 0 || i === 2 : i === 2 || i === 3)
        return { status: null, error: '连接失败', ms: 1 }
      return { status: 200, error: null, ms: via && i === 1 ? 450 : 100 }
    }
  })
  assert.deepEqual(paths, domains.flatMap(d => [[d, false], [d, true]]))
  return report
}

async function proxy() {
  const start = performance.now()
  const report = await diagnostic('http://127.0.0.1:1')
  const auth = await diagnostic('http://fixture-user:fixture-secret@127.0.0.1:1')
  assert.doesNotMatch(JSON.stringify(auth), /fixture-user|fixture-secret|127\.0\.0\.1/)
  assert.deepEqual(report.results.map(r => r.diagnosis),
    ['疑似代理拦截或故障', '疑似代理绕路', '双路径异常', '直连异常', '正常'])
  assert.deepEqual(report.affected, domains.slice(0, 2))
  assert.deepEqual(report.rules, {
    mihomo: '- DOMAIN,lceda.cn,DIRECT\n- DOMAIN,pro.lceda.cn,DIRECT',
    windows: 'lceda.cn;pro.lceda.cn', noProxy: 'lceda.cn,pro.lceda.cn'
  })
  const ms = performance.now() - start
  assert.ok(ms < 5000)
  return { ms, probe: 'stub', hosts: report.results.length, affected: report.affected, rules: report.rules }
}

async function fault(temp) {
  const root = join(temp, 'Board'), entry = join(root, 'Board.eprj3')
  const sch = join(root, 'sch', 'Schematic1'), pcb = join(root, 'pcb')
  await mkdir(sch, { recursive: true })
  await mkdir(pcb)
  const page = join(sch, 'P1.esch2')
  await writeFile(entry, '{"uuid":"B"}')
  await writeFile(page, Buffer.from([255, 10, 0, 2, 13]))
  await writeFile(join(pcb, 'PCB1.epcb2'), 'pcb')
  const before = await inventory(root)
  const manifest = { projectPath: entry, pageUuid: 'P1', module: '故障',
    operations: [{ type: 'modify', primitiveId: 'cap', designator: 'C1' }] }
  const delays = [], calls = []
  let diagnostics = 0
  const options = {
    snapshotRoot: join(temp, 'snapshots'), sessionRoot: join(temp, 'sessions'),
    sleep: ms => delays.push(ms),
    doctorFn() { diagnostics++; return diagnostic('http://127.0.0.1:1') },
    async run(cmd) {
      calls.push(cmd)
      if (cmd === 'session') return [{ sessionId: '1', status: 'alive', path: entry }]
      if (cmd === 'doctor') return { connected: true, versionMatch: true }
      assert.equal(cmd, 'invoke')
      await writeFile(page, 'partial')
      throw new Error('REQUEST_TIMEOUT')
    },
    verifyFn() { calls.push('verify'); throw new Error('REQUEST_TIMEOUT') }
  }
  const open = { code: 'CIRCUIT_OPEN' }
  await assert.rejects(batch_apply_module(manifest, options), open)
  const report = await circuitStatus(root)
  const { snapshotId } = report
  assert.equal(report.state, 'OPEN')
  assert.equal(diagnostics, 1)
  assert.equal(report.doctor.results.length, 5)
  assert.deepEqual(delays, [2000, 3000, 5000])
  assert.deepEqual(report.attempts.map(a => a.action), ['write', 'verify', 'verify', 'verify'])
  const diff = await diff_since_snapshot(snapshotId, options)
  assert.deepEqual(diff.files.modified.map(f => f.after.path), ['sch/Schematic1/P1.esch2'])
  const count = calls.length
  await assert.rejects(batch_apply_module({ ...manifest, projectPath: root }, options), open)
  await assert.rejects(rollbackSnapshot(snapshotId, options), open)
  assert.equal(calls.length, count)
  assert.deepEqual(calls, ['doctor', 'session', 'invoke', ...Array(3).fill(['doctor', 'session', 'verify']).flat()])
  await assert.rejects(resetCircuit(root, '0'.repeat(64)), /人工确认/)
  assert.equal((await resetCircuit(entry, snapshotId)).state, 'CLOSED')
  assert.ok((await rollbackSnapshot(snapshotId, options)).verified)
  assert.deepEqual(await inventory(root), before)
  return { writes: 1, verifyDelaysMs: delays, clock: 'accelerated', stateBeforeReset: report.state,
    doctorHosts: report.doctor.results.length, writesWhileOpen: calls.length - count,
    restoredFiles: before.files.length, sha256MatchPercent: 100 }
}

const cases = { normal, fault, proxy }
async function main() {
  const { values } = parseArgs({ options: { case: { type: 'string', default: 'all' }, json: { type: 'boolean' } } })
  const key = values.case
  if (key !== 'all' && !Object.hasOwn(cases, key)) throw new Error('--case all|normal|fault|proxy')
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'turbo-bench-'))
  try {
    const result = { environment: 'offline-fixture' }
    for (const name of key === 'all' ? Object.keys(cases) : [key]) result[name] = await cases[name](temp)
    console.log(JSON.stringify(result, null, values.json ? 0 : 2))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
main().catch(error => {
  console.error(error.stack)
  process.exitCode = 1
})
