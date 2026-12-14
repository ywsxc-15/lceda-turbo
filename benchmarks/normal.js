import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { batch_apply_module, compileModule, sessionFor } from '../src/batch.js'
import { getIndex, diff_since_snapshot, query_designators, query_region } from '../src/index.js'

const fixture = join(import.meta.dirname, 'fixture.js')
const operations = [
  ...[0, 1, 2, 3].map(i => ({ type: 'place', libraryUuid: 'fixture', name: '100nF',
    x: 100 + i * 20, y: 100, designator: 'C' + (61 + i) })),
  ...[1, 2].map(i => ({ type: 'modify', primitiveId: 'part-' + i, designator: 'C' + (64 + i) })),
  ...[100, 120, 140].map(x => ({ type: 'wire', line: [x, 90, x + 20, 90], net: 'VCC' }))
]
function page(pageUuid, offset) {
  return { pageUuid, wires: [], components: Array.from({ length: 30 }, (_, i) => ({
    primitiveId: 'part-' + (offset + i + 1), designator: 'C' + (offset + i + 1),
    x: i * 20, y: 0, footprint: 'C0603', value: '10μF', nets: ['VCC', 'GND'],
    libraryUuid: 'fixture', name: 'Capacitor', pageUuid
  })) }
}
const initial = [page('P1', 0), page('P2', 30)]
const names = ['C65', 'C66']
const box = { minX: 100, maxX: 160, minY: 90, maxY: 100, pageUuid: 'P1' }

async function trial(dir, turbo) {
  const root = join(dir, 'Demo60'), sch = join(root, 'sch')
  await mkdir(sch, { recursive: true })
  await writeFile(join(root, 'Demo60.eprj3'), '{"uuid":"demo"}')
  for (const p of initial) await writeFile(join(sch, p.pageUuid + '.json'), JSON.stringify(p))
  const manifest = { projectPath: root, pageUuid: 'P1', module: '电源去耦', operations }
  let calls = 0, bytes = 0
  function report(value) {
    bytes += Buffer.byteLength(JSON.stringify(value))
    return value
  }
  function run(...args) {
    calls++
    const response = JSON.parse(execFileSync(process.execPath, [fixture, root, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 }))
    assert.equal(response.ok, true)
    return turbo ? response.value : report(response.value)
  }
  const options = { run, snapshotRoot: join(dir, 'snapshots'), indexRoot: join(dir, 'index'), sessionRoot: join(dir, 'sessions') }
  const start = performance.now()
  if (turbo) {
    const index = await getIndex(root, options)
    report({ source: index.source, updatedAt: index.updatedAt, pages: index.pages,
      components: index.components.length, wires: index.wires.length, rawBytes: index.rawBytes })
    assert.equal(index.components.length, 60)
    const batch = report(await batch_apply_module(manifest, options))
    assert.equal(batch.snapshot.fileCount, 3)
    assert.equal(batch.saved, true)
    const byName = report(await query_designators(root, names, options))
    const region = report(await query_region(root, box, options))
    const diff = report(await diff_since_snapshot(batch.snapshot.snapshotId, options))
    assert.deepEqual(byName.components.map(c => c.designator), names)
    assert.equal(region.components.length, 4)
    assert.equal(region.wires.length, 3)
    assert.equal(diff.structured.components.added.length, 4)
    assert.equal(diff.structured.components.modified.length, 2)
    assert.equal(diff.structured.wires.added.length, 3)
  } else {
    const session = await sessionFor(root, run, options)
    const full = () => run('invoke', '--full', 'all', '--session', session)
    assert.deepEqual(full(), initial)
    for (const op of operations) {
      const file = join(dir, 'op.js')
      await writeFile(file, compileModule({ ...manifest, operations: [op] }, { uuid: 'demo' }))
      assert.equal(run('invoke', '--code-file', file, '--session', session).saved, true)
    }
    // 两次独立的核验请求，各自拉取完整图元。
    assert.deepEqual(full()[0].components.filter(c => names.includes(c.designator)).map(c => c.designator), names)
    const [region] = full()
    assert.equal(region.components.filter(c => c.y === 100).length, 4)
    assert.equal(region.wires.length, 3)
  }
  const ms = performance.now() - start
  const state = await Promise.all(initial.map(async p => JSON.parse(await readFile(join(sch, p.pageUuid + '.json')))))
  assert.deepEqual(state[1], initial[1])
  const parts = state.flatMap(p => p.components)
  assert.equal(parts.length, 64)
  for (const key of ['designator', 'primitiveId']) assert.equal(new Set(parts.map(p => p[key])).size, 64)
  assert.deepEqual(state[0].wires.map(w => w.line), operations.slice(6).map(o => o.line))
  return { state, metrics: { calls, bytes, ms } }
}

export async function normal(temp) {
  const samples = { baseline: [], turbo: [] }
  for (let i = 0; i < 5; i++) {
    const states = []
    for (const mode of i % 2 ? ['turbo', 'baseline'] : ['baseline', 'turbo']) {
      const { state, metrics } = await trial(join(temp, mode + i), mode === 'turbo')
      samples[mode].push(metrics)
      states.push(state)
    }
    assert.deepEqual(...states)
  }
  function median(rows) {
    return Object.fromEntries(['calls', 'ms', 'bytes'].map(k => [k, rows.map(r => r[k]).sort((a, b) => a - b)[2]]))
  }
  const baseline = median(samples.baseline), turbo = median(samples.turbo)
  const reduction = {}
  for (const [key, goal] of Object.entries({ calls: 70, ms: 40, bytes: 80 })) {
    const pct = 100 * (1 - turbo[key] / baseline[key])
    assert.ok(pct >= goal, JSON.stringify({ key, goal, pct, baseline, turbo }))
    reduction[key] = +pct.toFixed(2)
  }
  return { rounds: 5, baseline, turbo, reductionPercent: reduction, identical: true, components: 64 }
}
