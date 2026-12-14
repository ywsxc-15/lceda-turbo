import { rm } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { sample } from './sample.js'
import { batch_apply_module } from '../src/batch.js'
import { circuitStatus, withRetryAndBreaker } from '../src/breaker.js'
import { resetCircuit, rollbackSnapshot } from '../src/snapshot.js'

test('只读初次加三次重试，成功即停', async () => {
  for (const limit of [2, 5]) {
    const waits = []
    let calls = 0
    const result = withRetryAndBreaker(() => {
      if (++calls < limit) throw new Error('offline')
      return 'ok'
    }, { sleep: ms => waits.push(ms) })
    if (limit === 2) assert.equal(await result, 'ok')
    else await assert.rejects(result, /offline/)
    assert.equal(calls, Math.min(limit, 4))
    assert.deepEqual(waits, limit === 2 ? [2000] : [2000, 3000, 5000])
  }
})

async function timeout(t) {
  const fixture = await sample(t)
  const { options, projectPath } = fixture
  const calls = [], waits = []
  options.sleep = ms => waits.push(ms)
  options.run = command => {
    calls.push(command)
    if (command === 'doctor') return { connected: true, versionMatch: true }
    if (command === 'session') return [{ status: 'alive', path: projectPath, sessionId: 1 }]
    throw new Error('TIMEOUT')
  }
  return { ...fixture, calls, waits }
}

test('写入仅一次，三次只读核验后 OPEN，诊断一次，后续请求零下发，按快照人工解除', async t => {
  const { projectPath, manifest, options, calls, waits } = await timeout(t)
  let diagnostics = 0
  options.doctorFn = () => ({ count: ++diagnostics })
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN' })
  const report = await circuitStatus(projectPath)
  const { snapshotId } = report
  assert.equal(report.state, 'OPEN')
  assert.equal(report.doctor.count, 1)
  assert.deepEqual(waits, [2000, 3000, 5000])
  assert.deepEqual(report.attempts.map(a => a.action), ['write', 'verify', 'verify', 'verify'])
  assert.deepEqual(calls, ['doctor', 'session', 'invoke', 'doctor', 'session', 'doctor', 'session', 'doctor', 'session'])
  await assert.rejects(resetCircuit(projectPath, 'invalid'), /人工确认/)
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN', report })
  await assert.rejects(rollbackSnapshot(snapshotId, options), { code: 'CIRCUIT_OPEN' })
  assert.equal(calls.length, 9)
  assert.equal(diagnostics, 1)
  assert.equal((await resetCircuit(projectPath, snapshotId)).state, 'CLOSED')
  assert.equal((await rollbackSnapshot(snapshotId, options)).verified, true)
})

test('只接受本次保存回执，连接成功或其他快照回执不足以确认', async t => {
  const { manifest, options, calls, waits } = await timeout(t)
  options.verifyFn = ({ snapshotId }) => ({ snapshotId: waits.length === 1 ? 'old' : snapshotId, saved: true, count: 3 })
  assert.equal((await batch_apply_module(manifest, options)).saved, true)
  assert.deepEqual(waits, [2000, 3000])
  assert.equal(calls.filter(c => c === 'invoke').length, 1)
})

test('核验确认失败立即熔断，诊断异常仍保留报告', async t => {
  const { manifest, options, waits, projectPath } = await timeout(t)
  options.verifyFn = ({ snapshotId }) => ({ snapshotId, saved: false })
  options.doctorFn = () => { throw new Error('offline') }
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN' })
  assert.deepEqual(waits, [2000])
  assert.equal((await circuitStatus(projectPath)).doctor.error, 'offline')
})

test('持续断连时仅重试连接，不能触发嵌套重试', async t => {
  const { manifest, options, calls, waits } = await timeout(t)
  const run = options.run
  options.run = cmd => {
    if (calls.includes('invoke')) {
      calls.push(cmd)
      throw new Error('offline')
    }
    return run(cmd)
  }
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN' })
  assert.deepEqual(calls, ['doctor', 'session', 'invoke', 'doctor', 'doctor', 'doctor'])
  assert.deepEqual(waits, [2000, 3000, 5000])
})

test('快照缺失拒绝重置并保留熔断', async t => {
  const { projectPath, manifest, options } = await timeout(t)
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN' })
  const report = await circuitStatus(projectPath)
  assert.ok(report.recovery.includes(JSON.stringify(projectPath)))
  await rm(report.snapshotDir, { recursive: true })
  await assert.rejects(resetCircuit(projectPath, report.snapshotId), /快照缺失/)
  assert.equal((await circuitStatus(projectPath)).state, 'OPEN')
})
