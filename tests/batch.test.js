import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { batch_apply_module, compileModule, preflightCheck } from '../src/batch.js'
import { verifySnapshot, rollbackSnapshot } from '../src/snapshot.js'
import { sample } from './sample.js'

const AsyncFunction = (async () => {}).constructor
function adapter(path, invoke) {
  return (command, ...args) => {
    if (command === 'doctor') return { connected: true, versionMatch: true }
    if (command === 'session') {
      assert.deepEqual(args, ['list'])
      return [{ sessionId: 42, status: 'alive', path }]
    }
    assert.equal(command, 'invoke')
    assert.equal(args[0], '--code-file')
    assert.deepEqual(args.slice(2), ['--session', '42'])
    return invoke(args[1])
  }
}

test('清单先校验，拒绝未知代码、无效坐标和空操作', async t => {
  const { manifest, options } = await sample(t)
  for (const operations of [[], [{ type: 'code' }], [{ ...manifest.operations[0], x: Infinity }],
    [{ ...manifest.operations[1], code: 'x' }], [{ ...manifest.operations[2], line: [1, 2] }]])
    await assert.rejects(batch_apply_module({ ...manifest, operations }, options), /格式/)
  await assert.rejects(readdir(options.snapshotRoot), { code: 'ENOENT' })
})

test('预检拒绝断连、路径不明及缺失工程', async t => {
  const { projectPath, options } = await sample(t)
  await assert.rejects(preflightCheck(projectPath, { ...options, run: () => ({ connected: false }) }), /连接/)
  await assert.rejects(preflightCheck(projectPath, { ...options, run: adapter('') }), /会话/)
  await assert.rejects(preflightCheck(projectPath + '.eprj3', { ...options, dryRun: true }), { code: 'ENOENT' })
})

test('离线预演完整编译与校验快照，如实返回人工确认项', async t => {
  const { manifest, options } = await sample(t)
  const report = await batch_apply_module(manifest, { ...options, dryRun: true, run: assert.fail })
  assert.equal(report.saved, false)
  assert.deepEqual(report.manualChecks.map(c => c.status), ['unknown', 'unknown'])
  const dir = report.snapshot.snapshotDir
  await verifySnapshot(dir)
  assert.equal(await readFile(join(dir, 'module.js'), 'utf8'), compileModule(manifest, { name: '样本 A' }))
  assert.equal(await readFile(manifest.projectPath, 'utf8'), 'abc')
})

function source(calls) {
  return {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project', name: '样本 A' }) },
    dmt_Schematic: {
      getAllSchematicPagesInfo: () => [{ uuid: 'page', name: 'P1', parentSchematicUuid: 's' }],
      getSchematicInfo: () => ({ name: 'Schematic1' })
    },
    sch_SourcePrimitiveComponent: {
      add() { calls.push('place'); return { ok: true, value: { primitiveId: 'new' } } },
      update() { calls.push('modify'); return { ok: true } },
      get({ primitiveId }) { calls.push(primitiveId); return { ok: true } }
    },
    sch_SourcePrimitiveWire: { add({ net }) { calls.push(net); return { ok: true } } },
    sch_Document: { save() { calls.push('save'); return true } }
  }
}

test('单次下发执行三种操作，字符串保持数据语义，末尾只保存一次', async t => {
  const { manifest, options, projectPath } = await sample(t)
  const calls = []
  manifest.operations[2].net = '"); throw Error();//'
  const eda = source(calls)
  const run = adapter(projectPath, async file => {
    calls.push('invoke')
    return new AsyncFunction('eda', await readFile(file, 'utf8'))(eda)
  })
  assert.equal((await batch_apply_module(manifest, { ...options, run })).saved, true)
  assert.deepEqual(calls, ['invoke', 'place', 'modify', manifest.operations[2].net, 'new', 'id', 'save'])
  eda.dmt_Project.getCurrentProjectInfo = () => ({})
  await assert.rejects(new AsyncFunction('eda', compileModule(manifest, { name: '样本 A' }))(eda), /不匹配/)
})

test('操作失败中止保存，保存返回 false 时不得报告成功', async t => {
  const { manifest } = await sample(t)
  manifest.operations = manifest.operations.slice(0, 1)
  const execute = new AsyncFunction('eda', compileModule(manifest, { name: '样本 A' }))
  const eda = source([])
  const component = eda.sch_SourcePrimitiveComponent
  component.add = () => undefined
  await assert.rejects(execute(eda), /操作失败/)
  component.add = () => ({ ok: true, value: 'new' })
  component.get = () => ({ ok: false, error: { code: 'READ_FAIL' } })
  await assert.rejects(execute(eda), /READ_FAIL/)
  component.get = () => ({ ok: true })
  eda.sch_Document.save = () => false
  await assert.rejects(execute(eda), /保存失败/)
})

test('模拟官方 CLI 子进程核对 JSON 信封、会话参数与代码文件', async t => {
  const { cwd, manifest, projectPath } = await sample(t)
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
  await writeFile(join(cwd, 'manifest.json'), JSON.stringify(manifest))
  // 使用 Node 作为可执行文件，三个无扩展名脚本分别接收子命令参数。
  const values = {
    doctor: { connected: true, versionMatch: true },
    session: [{ path: projectPath, sessionId: 9, status: 'alive' }]
  }
  for (const [name, value] of Object.entries(values))
    await writeFile(join(cwd, name), 'console.log(' + JSON.stringify(JSON.stringify({ ok: true, value })) + ')')
  await writeFile(join(cwd, 'invoke'), `
    const assert = require('node:assert/strict')
    const [flag, file, session, id] = process.argv.slice(2)
    assert.deepEqual([flag, session, id], ['--code-file', '--session', '9'])
    assert.match(require('node:fs').readFileSync(file, 'utf8'), /sch_Document.save/)
    console.log(JSON.stringify({ ok: true, value: { saved: true, count: 3 } }))
  `)
  const result = spawnSync(process.execPath, [cli, 'batch', 'manifest.json', '--session', '9', '--json'], {
    cwd, encoding: 'utf8', env: { ...process.env, LCEDA_CLI: process.execPath }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).saved, true)
  // 第二个 CLI 进程必须从默认目录复用会话，任何额外预检都让测试失败。
  for (const name of ['doctor', 'session']) await writeFile(join(cwd, name), 'process.exit(1)')
  await writeFile(join(cwd, 'invoke'), `
    require('node:assert/strict').equal(process.argv.at(-1), '9')
    console.log(JSON.stringify({ ok: true, value: { pageUuid: 'page', components: [], wires: [] } }))
  `)
  const live = spawnSync(process.execPath, [cli, 'query-designators', projectPath, 'C1', '--live', '--session', '9', '--json'], {
    cwd, encoding: 'utf8', env: { ...process.env, LCEDA_CLI: process.execPath }
  })
  assert.equal(live.status, 0, live.stderr)
  assert.equal(JSON.parse(live.stdout).source, 'live')
})

test('超时保留快照并阻断后续重放和回滚', async t => {
  const { projectPath, options, manifest } = await sample(t)
  let calls = 0
  options.run = adapter(projectPath, () => { calls++; throw new Error('REQUEST_TIMEOUT') })
  await assert.rejects(batch_apply_module(manifest, options), /REQUEST_TIMEOUT.*禁止重放/)
  const id = await readFile(projectPath + '.turbo.pending', 'utf8')
  await verifySnapshot(join(options.snapshotRoot, id))
  await assert.rejects(batch_apply_module(manifest, options), /禁止重放/)
  await assert.rejects(rollbackSnapshot(id, options), /待核实/)
  assert.equal(calls, 1)
})

test('显式 GUI 会话核对工程，拒绝其他路径和缺少器件名的清单', async t => {
  const { manifest, options, projectPath, cwd } = await sample(t)
  const eda = source([])
  options.sessionId = '42'
  eda.dmt_Project.getCurrentProjectInfo = () => ({ uuid: 'other', name: '样本 B' })
  options.run = adapter(null, async file => {
    const execute = new AsyncFunction('eda', await readFile(file, 'utf8'))
    await assert.rejects(execute(eda), /工程不匹配/)
    eda.dmt_Project.getCurrentProjectInfo = () => ({ uuid: 'project', name: '样本 A' })
    return execute(eda)
  })
  assert.ok((await batch_apply_module(manifest, options)).saved)
  await assert.rejects(preflightCheck(projectPath, { ...options, forceRefresh: true, run: adapter(cwd) }), /会话/)
  await assert.rejects(preflightCheck(projectPath, { ...options, sessionId: '9' }), /会话/)
  delete manifest.operations[0].name
  assert.throws(() => compileModule(manifest), /格式/)
})
