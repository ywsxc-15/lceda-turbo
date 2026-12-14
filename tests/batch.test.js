import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executeBatch, planBatch } from '../src/batch.js'

const input = { version: 1, operations: [
  { op: 'place', ref: 'C1', part: 'CAP-100N', x: 0, y: 8 },
  { op: 'connect', ref: 'C1', pin: '1', net: 'VCC' },
  { op: 'connect', ref: 'C1', pin: '2', net: 'GND' },
  { op: 'set_property', ref: 'C1', key: 'Value', value: '100 nF' }
] }

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'lceda-batch-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const calls = []
  const target = 'fixture-1'
  const journal = join(directory, 'workcopy.jsonl')
  const adapter = {
    async prepare() { calls.push('prepare'); return { target, ready: true, snapshotId: 'snapshot-1' } },
    async submit() { calls.push('submit') },
    async inspect({ phase, plan }) {
      calls.push('inspect-' + phase)
      return { target, id: plan.id, settled: true, matches: true, persisted: phase === 'save' }
    },
    async save() { calls.push('save') }
  }
  const opts = { adapter, target, journal, wait: async () => {} }
  async function states() {
    return (await readFile(journal, 'utf8')).trim().split('\n').map(line => JSON.parse(line).state)
  }
  return { directory, calls, adapter, opts, states }
}

test('批处理接收固定声明式清单，不允许代码、重复引脚或顺序错误', () => {
  const p = planBatch(input)
  assert.deepEqual(p.affected, { designators: ['C1'], nets: ['GND', 'VCC'] })
  assert.equal(p.id, planBatch({ operations: structuredClone(input.operations), version: 1 }).id)
  for (const operations of [
    [{ ...input.operations[0], code: 'danger' }],
    [input.operations[1], input.operations[0]],
    [input.operations[1], { ...input.operations[1], net: 'GND' }],
    [{ op: 'raw', ref: 'C1' }]
  ]) assert.throws(() => planBatch({ version: 1, operations }))
})

test('CLI 可以离线规划清单并以 JSON 返回影响范围', async t => {
  const f = await setup(t)
  const path = join(f.directory, 'plan.json')
  await writeFile(path, '\uFEFF' + JSON.stringify(input))
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
  const r = spawnSync(process.execPath, [cli, 'batch-plan', path], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).id, planBatch(input).id)
  await writeFile(path, 'a'.repeat(256 * 1024 + 1))
  assert.equal(spawnSync(process.execPath, [cli, 'batch-plan', path]).status, 1)
})

test('目标和结果经核验后只提交、保存一次，并保留持久日志', async t => {
  const f = await setup(t)
  assert.equal((await executeBatch(input, f.opts)).status, 'complete')
  assert.deepEqual(f.calls, ['prepare', 'submit', 'inspect-submit', 'save', 'inspect-save'])
  assert.deepEqual(await f.states(), ['claimed', 'submit-started', 'submit-verified', 'save-started', 'save-verified', 'complete'])
  await assert.rejects(executeBatch(input, f.opts), { code: 'EEXIST' })
  assert.equal(f.calls.length, 5)
})

test('准备阶段关联到错误目标时不发送写请求', async t => {
  const f = await setup(t)
  f.adapter.prepare = async () => ({ target: 'wrong', ready: true, snapshotId: 'snapshot-1' })
  assert.equal((await executeBatch(input, f.opts)).status, 'prepare-refused')
  assert.deepEqual(f.calls, [])
})

test('提交超时后只核验三次，不重发、不保存', async t => {
  const f = await setup(t)
  const delays = []
  f.adapter.submit = () => { f.calls.push('submit'); return new Promise(() => {}) }
  f.adapter.inspect = async () => { f.calls.push('inspect'); throw new Error('bridge down') }
  const r = await executeBatch(input, { ...f.opts, timeoutMs: 15, wait: async ms => { delays.push(ms) } })
  assert.equal(r.status, 'submit-unresolved')
  assert.deepEqual(delays, [2000, 3000, 5000])
  assert.deepEqual(f.calls, ['prepare', 'submit', 'inspect', 'inspect', 'inspect', 'inspect'])
  assert.ok((await f.states()).includes('submit-unknown'))
})

test('提交响应丢失，但只读核验确认目标与变更后才保存', async t => {
  const f = await setup(t)
  f.adapter.submit = async () => { f.calls.push('submit'); throw new Error('ack lost') }
  assert.equal((await executeBatch(input, f.opts)).status, 'complete')
  assert.deepEqual(f.calls, ['prepare', 'submit', 'inspect-submit', 'save', 'inspect-save'])
})

test('保存响应丢失且未确认落盘时不重复保存', async t => {
  const f = await setup(t)
  f.adapter.save = async () => { f.calls.push('save'); throw new Error('ack lost') }
  const inspect = f.adapter.inspect
  f.adapter.inspect = async args => ({ ...await inspect(args), persisted: false })
  assert.equal((await executeBatch(input, f.opts)).status, 'save-unresolved')
  assert.equal(f.calls.filter(x => x === 'save').length, 1)
  assert.equal(f.calls.filter(x => x === 'inspect-save').length, 4)
})
