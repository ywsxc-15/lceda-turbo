import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { batch_apply_module, sessionFor } from '../src/batch.js'
import { getIndex } from '../src/index.js'
import { sample } from './sample.js'

async function fixture(t) {
  const data = await sample(t)
  const calls = []
  const cli = { id: '1', path: data.projectPath, invoke: () => ({ pageUuid: 'P', components: [], wires: [] }) }
  function run(command, ...args) {
    calls.push(command === 'invoke' ? 'invoke:' + args.at(-1) : command)
    if (command === 'doctor') return { connected: true, versionMatch: true }
    if (command === 'session') {
      assert.deepEqual(args, ['list'])
      return [{ sessionId: cli.id, status: 'alive', path: cli.path }]
    }
    assert.equal(command, 'invoke')
    return cli.invoke(args.at(-1), args[1])
  }
  Object.assign(data.options, { run, live: true })
  return { ...data, calls, cli, run }
}

test('batch 后 live 复用目录和入口的同一会话，显式 ID 和自动匹配相互隔离', async t => {
  const { cwd, calls, cli, manifest, options, run } = await fixture(t)
  const root = join(cwd, 'Board')
  await mkdir(root)
  cli.path = join(root, 'Board.eprj3')
  await writeFile(cli.path, '{"uuid":"B"}')
  manifest.projectPath = root
  cli.invoke = () => ({ saved: true, count: manifest.operations.length })
  await batch_apply_module(manifest, { ...options, sessionId: 1 })
  cli.invoke = () => ({ components: [], wires: [] })
  await getIndex(cli.path, { ...options, sessionId: '1' })
  assert.deepEqual(calls, ['doctor', 'session', 'invoke:1', 'invoke:1'])
  cli.id = '2'
  assert.equal(await sessionFor(root, run, options), '2')
  assert.equal(await sessionFor(root, run, { ...options, sessionId: '2' }), '2')
  assert.deepEqual(calls.slice(4), ['doctor', 'session', 'doctor', 'session'])
})

test('默认 TTL 为 30 秒，命中不续期，损坏记录重新探测', async t => {
  const { projectPath, options, cli, run, calls } = await fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const lookup = () => sessionFor(projectPath, run, options)
  assert.equal(await lookup(), '1')
  cli.id = '2'
  t.mock.timers.tick(29999)
  assert.equal(await lookup(), '1')
  t.mock.timers.tick(1)
  assert.equal(await lookup(), '2')
  const [file] = await readdir(options.sessionRoot)
  await writeFile(join(options.sessionRoot, file), '{')
  assert.equal(await lookup(), '2')
  assert.deepEqual(calls, Array(3).fill(['doctor', 'session']).flat())
})

test('缓存会话失效后 live 清理并重新探测一次，后续使用新 ID', async t => {
  const { projectPath, options, cli, run, calls } = await fixture(t)
  await sessionFor(projectPath, run, options)
  cli.id = '2'
  cli.invoke = id => {
    if (id === '1') throw Object.assign(new Error('missing'), { code: 'SESSION_NOT_FOUND' })
    return { components: [], wires: [] }
  }
  await getIndex(projectPath, options)
  await getIndex(projectPath, options)
  assert.deepEqual(calls, ['doctor', 'session', 'invoke:1', 'doctor', 'session', 'invoke:2', 'invoke:2'])
})

test('缓存回退后仍断连则停止并清除失效记录', async t => {
  const { projectPath, options, cli, run, calls } = await fixture(t)
  await sessionFor(projectPath, run, options)
  cli.invoke = () => { throw new Error('连接失败') }
  await assert.rejects(getIndex(projectPath, options), /连接失败/)
  assert.deepEqual(calls, ['doctor', 'session', 'invoke:1', 'doctor', 'session', 'invoke:1'])
  assert.deepEqual(await readdir(options.sessionRoot), [])
})

test('缓存写失败绝不重放，三次 verify 均强制 doctor 和 session list', async t => {
  const { projectPath, options, manifest, cli, run, calls } = await fixture(t)
  await sessionFor(projectPath, run, options)
  calls.length = 0
  cli.invoke = () => { throw new Error('SESSION_NOT_FOUND') }
  await assert.rejects(batch_apply_module(manifest, options), { code: 'CIRCUIT_OPEN' })
  assert.deepEqual(calls, ['invoke:1', ...Array(3).fill(['doctor', 'session']).flat()])
})

for (const cached of [false, true]) {
  for (const mode of ['batch', 'live']) {
    test(mode + (cached ? ' 在 30 秒缓存内切换工程' : ' 首次自动匹配后切换工程') + '，拒绝同名不同 UUID', async t => {
      const { projectPath, manifest, options, cli, run, calls } = await fixture(t)
      await writeFile(projectPath, '{"uuid":"A","name":"样本 A"}')
      if (cached) await sessionFor(projectPath, run, options)
      calls.length = 0
      const eda = { dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'B', name: '样本 A' }) } }
      cli.invoke = async (_, file) => {
        const AsyncFunction = (async () => {}).constructor
        return new AsyncFunction('eda', await readFile(file, 'utf8'))(eda)
      }
      const action = mode === 'batch' ? batch_apply_module(manifest, options) : getIndex(projectPath, options)
      await assert.rejects(action, /当前工程不匹配/)
      assert.deepEqual(calls.slice(0, cached ? 1 : 3), cached ? ['invoke:1'] : ['doctor', 'session', 'invoke:1'])
    })
  }
}
