import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sample } from './sample.js'
import { createSnapshot } from '../src/snapshot.js'
import { diff_since_snapshot, getIndex, query_designators, query_region } from '../src/index.js'

function board() {
  const components = Array.from({ length: 60 }, (_, i) => ({
    primitiveId: 'c' + i, designator: 'C' + (i + 1), pageUuid: i < 30 ? 'A' : 'B',
    x: i % 30, y: 0, footprint: '0603', value: '10μF', nets: ['GND', 'VCC']
  }))
  const wires = [[-5, 0, 5, 0], [-1, 0, 0, 2], [[4, 5, 3, 4], [1, 3, 1, 0]], [0, 0, 2, 2]]
    .map((line, i) => ({ primitiveId: 'w' + i, pageUuid: i === 3 ? 'B' : 'A', net: 'GND', line }))
  return { components, wires }
}

test('60 器件按位号、跨页矩形、穿越线和边界裁剪，完整 JSON 缩减 ≥80%', async t => {
  const { projectPath, options } = await sample(t)
  const data = board(), raw = JSON.stringify(data)
  await writeFile(projectPath, raw)
  const a = await query_designators(projectPath, ['C1', 'C32'], options)
  assert.deepEqual(a.components, [data.components[0], data.components[31]])
  const box = { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  const b = await query_region(projectPath, { ...box, pageUuid: 'A' }, options)
  assert.deepEqual(b.components, data.components.slice(0, 2))
  assert.deepEqual(b.wires, [data.wires[0], data.wires[2]])
  assert.equal((await query_region(projectPath, box, options)).components.length, 4)
  for (const result of [a, b]) {
    assert.equal(result.rawBytes, Buffer.byteLength(raw))
    assert.equal(result.prunedBytes, Buffer.byteLength(JSON.stringify(result)))
    assert.ok(result.reductionRatio >= 0.8 && result.prunedBytes <= result.rawBytes * 0.2)
    t.diagnostic(JSON.stringify([result.rawBytes, result.prunedBytes, result.reductionRatio]))
  }
  await writeFile(projectPath, '{"components":[]}')
  assert.deepEqual((await query_designators(projectPath, ['C1'], options)).components, [])
})

test('目录快照逐文件 SHA-256、器件和导线增删改，无法解析时保留文件差异', async t => {
  const { projectPath, options } = await sample(t)
  await rm(projectPath)
  await mkdir(projectPath)
  const file = join(projectPath, 'page.json')
  const data = board()
  await writeFile(file, JSON.stringify(data))
  await writeFile(join(projectPath, 'old'), 'opaque')
  const { snapshotId } = await createSnapshot(projectPath, options)
  data.components[0].designator = 'U1'
  data.components[0].value = '新值'
  data.wires[0].net = 'VCC'
  for (const group of [data.components, data.wires]) group[1].primitiveId = 'new'
  await writeFile(file, JSON.stringify(data))
  await rm(join(projectPath, 'old'))
  await writeFile(join(projectPath, 'new'), 'opaque')
  const diff = await diff_since_snapshot(snapshotId, options)
  for (const group of [diff.files, diff.structured.components, diff.structured.wires])
    for (const kind of ['added', 'removed', 'modified']) assert.equal(group[kind].length, 1)
  assert.match(diff.files.modified[0].before.sha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(diff.structured.components.modified[0].after, data.components[0])
  assert.equal(diff.structured.wires.modified[0].after.net, 'VCC')
  await writeFile(file, 'opaque')
  assert.equal((await diff_since_snapshot(snapshotId, options)).structured, null)
})

test('活动页只读提取脚本经目标会话执行，断开后复用缓存', async t => {
  const { projectPath, options } = await sample(t)
  const primitive = fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => ['getState_' + k, () => v]))
  const calls = []
  const eda = {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project', name: '样本 A' }) },
    dmt_EditorControl: {
      openDocument(id) { calls.push(id); return 'tab' },
      waitForDocumentReady(id, timeout) { calls.push([id, timeout]); return true }
    },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({ uuid: 'A', documentType: 1 }) },
    sch_PrimitiveComponent: { getAll: (...args) => { calls.push(args); return [primitive({ PrimitiveId: 'c', Designator: 'C1', X: 1, Y: 2,
      Footprint: { name: '0603' }, OtherProperty: { Value: '10μF' }, Net: 'GND' })] } },
    sch_PrimitiveWire: { getAll: () => [primitive({ PrimitiveId: 'w', Net: 'GND', Line: [0, 0, 1, 2] })] }
  }
  async function run(cmd, ...args) {
    if (cmd === 'doctor') return { connected: true, versionMatch: true }
    if (cmd === 'session') return [{ status: 'alive', path: projectPath, sessionId: '7' }]
    assert.equal(cmd, 'invoke')
    assert.deepEqual(args.slice(2), ['--session', '7'])
    const AsyncFunction = (async () => {}).constructor
    return new AsyncFunction('eda', await readFile(args[1], 'utf8'))(eda)
  }
  const index = await getIndex(projectPath, { ...options, run, live: true, targetPageUuid: 'A' })
  assert.deepEqual(calls, ['A', ['tab', 15000], ['part', false]])
  assert.equal(index.components[0].footprint, '0603')
  assert.deepEqual(index.pages, ['A'])
  assert.deepEqual(index.components[0].nets, ['GND'])
  assert.equal(index.wires[0].net, 'GND')
  assert.deepEqual(await getIndex(projectPath, { ...options, run: assert.fail }), index)
})

test('实时活动页不会遮蔽离线多页数据，工程变化后旧活动页失效', async t => {
  const { projectPath, options } = await sample(t)
  await writeFile(projectPath, JSON.stringify(board()))
  const run = cmd => {
    if (cmd === 'doctor') return { connected: true, versionMatch: true }
    if (cmd === 'session') return [{ status: 'alive', path: projectPath, sessionId: '1' }]
    return { pageUuid: 'A', components: [], wires: [] }
  }
  assert.deepEqual((await getIndex(projectPath, { ...options, live: true, run })).pages, ['A'])
  assert.deepEqual((await getIndex(projectPath, options)).pages, ['A', 'B'])
  await writeFile(projectPath, 'opaque')
  await assert.rejects(getIndex(projectPath, options), /--live/)
  assert.equal((await getIndex(projectPath, { ...options, data: board() })).components.length, 60)
  await assert.rejects(getIndex(projectPath, options), /--live/)
})

test('不解析记录流或超过 2 MiB 的 JSON，注入数据不覆盖磁盘索引', async t => {
  const { cwd, options } = await sample(t)
  const root = join(cwd, 'Demo')
  await mkdir(root)
  await writeFile(join(root, 'Demo.eprj3'), '{}')
  const raw = JSON.stringify(board())
  for (const name of ['page.esch2', 'board.epcb2']) await writeFile(join(root, name), raw)
  await writeFile(join(root, 'large.json'), raw + ' '.repeat(2 * 1024 * 1024))
  await assert.rejects(getIndex(root, options), /--live/)
  await writeFile(join(root, 'small.json'), raw)
  const local = await getIndex(root, options)
  assert.equal(local.components.length, 60)
  await getIndex(root, { ...options, data: { components: [] } })
  assert.deepEqual(await getIndex(root, options), local)
})
