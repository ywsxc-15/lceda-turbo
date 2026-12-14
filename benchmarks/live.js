// Optional, project-specific live benchmark. Never imported by the offline suite.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { batch_apply_module, query } from '../src/batch.js'
import { circuitStatus } from '../src/breaker.js'
import { digest, inventory, projectInfo, resetCircuit, rollbackSnapshot, verifySnapshot } from '../src/snapshot.js'

const { values } = parseArgs({ options: {
  copy: { type: 'string' }, rounds: { type: 'string', default: '2' },
  mode: { type: 'string', default: 'bench' },
  'load-ms': { type: 'string', default: '120000' }, help: { type: 'boolean' }
} })
const rounds = Number(values.rounds), loadMs = Number(values['load-ms'])
if (values.help || !values.copy) {
  console.log('node benchmarks/live.js --copy <授权隔离副本目录> [--mode bench|fault|all] [--rounds 2] [--load-ms 120000]，会在临时副本实写')
  process.exit(values.help ? 0 : 2)
}
assert.ok(['bench', 'fault', 'all'].includes(values.mode), '无效 --mode')
assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
assert.ok(Number.isSafeInteger(loadMs) && loadMs > 0 && loadMs <= 600000)
const { rootPath: source, entryFile, type } = await projectInfo(values.copy)
assert.ok(type === 'directory' && lstatSync(values.copy).isDirectory())
assert.equal(basename(entryFile), '16P1D_EDA_complete.eprj3')
await inventory(source) // 拒绝链接、特殊文件
const root = mkdtempSync(join(tmpdir(), 'turbo-live-'))
const dcPageUuid = 'b9eecdcb19544ecd910a96f981402e4d'
const cli = process.env.LCEDA_CLI || 'lceda-pro'
const turboCli = resolve(import.meta.dirname, '../src/cli.js')
const counterUrl = new URL('./count-live.mjs', import.meta.url).href
const settings = { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 180000 }

function run(...args) {
  const output = execFileSync(cli, args, { ...settings, timeout: loadMs + 60000 })
  const result = JSON.parse(output)
  if (result.ok !== true) throw new Error(result.error?.message ?? 'CLI failed')
  return result
}

const readyCode = `
  const dcPageUuid = '${dcPageUuid}';
  const p = await eda.dmt_Project.getCurrentProjectInfo();
  const pages = p?.uuid ? await eda.dmt_Schematic.getAllSchematicPagesInfo() : null;
  if (!Array.isArray(pages) || pages.length !== 3 ||
      !pages.some(pg => pg.uuid === dcPageUuid && pg.name === 'DC')) return { ready: false };
  return { ready: true };
`
const targetsCode = `
  const dcPageUuid = '${dcPageUuid}';
  const t = await eda.dmt_EditorControl.openDocument(dcPageUuid);
  if (await eda.dmt_EditorControl.waitForDocumentReady(t || dcPageUuid, 20000) !== true)
    throw new Error('DC document load timeout');
  const parts = await eda.sch_PrimitiveComponent.getAll('part', false);
  if (parts.some(c => /^C90[1-6]$/.test(c.getState_Designator()))) throw new Error('位号已存在')
  if (parts.length < 6) throw new Error('Expected at least six DC parts');
  const targets = parts.slice(0, 6).map(c => ({
    primitiveId: c.getState_PrimitiveId(),
    oldDes: c.getState_Designator(),
    x: c.getState_X(),
    y: c.getState_Y()
  }));
  return { targets };
`

async function waitForTargets(invoke) {
  const deadline = Date.now() + loadMs
  while (Date.now() < deadline) {
    await sleep(2000)
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    if (invoke(readyCode, Math.min(remaining, 90000)).ready) return invoke(targetsCode)
  }
  throw new Error('Project load timeout')
}

const dumpCode = `
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  const out = [];
  for (const p of pages) {
    const t = await eda.dmt_EditorControl.openDocument(p.uuid);
    await eda.dmt_EditorControl.waitForDocumentReady(t || p.uuid, 15000);
    const comps = (await eda.sch_PrimitiveComponent.getAll('part', false)).map(c => ({
      primitiveId: c.getState_PrimitiveId(), designator: c.getState_Designator(),
      x: c.getState_X(), y: c.getState_Y(), footprint: c.getState_Footprint(),
      value: c.getState_OtherProperty()?.Value ?? c.getState_Name(), net: c.getState_Net()
    }));
    const wires = (await eda.sch_PrimitiveWire.getAll()).map(w => ({
      primitiveId: w.getState_PrimitiveId(), net: w.getState_Net(), line: w.getState_Line()
    }));
    out.push({ pageUuid: p.uuid, name: p.name, components: comps, wires });
  }
  return { pages: out };
`
function operationCode(op) {
  return `
    const proj = await eda.dmt_Project.getCurrentProjectInfo();
    const address = { projectId: proj.uuid, schematicName: 'ESP_MCB_SCH', pageName: 'DC' };
    const op = ${JSON.stringify(op)};
    let res;
    if (op.type === 'modify') res = await eda.sch_SourcePrimitiveComponent.update({ ...address, primitiveId: op.primitiveId, designator: op.designator });
    else res = await eda.sch_SourcePrimitiveWire.add({ ...address, line: op.line, net: op.net });
    if (!res?.ok) throw new Error('op failed: ' + JSON.stringify(res?.error));
    const t = await eda.dmt_EditorControl.openDocument('${dcPageUuid}');
    await eda.dmt_EditorControl.waitForDocumentReady(t || '${dcPageUuid}', 15000);
    if (await eda.sch_Document.save() !== true) throw new Error('保存失败');
    return res;
  `
}

function make9Ops(targets) {
  const ops = targets.map((t, idx) => ({
    type: 'modify',
    primitiveId: t.primitiveId,
    designator: `C90${idx + 1}`
  }))
  ops.push({ type: 'wire', net: 'TP_RAIL_1', line: [1020, 650, 1080, 650] })
  ops.push({ type: 'wire', net: 'TP_RAIL_2', line: [1020, 600, 1080, 600] })
  ops.push({ type: 'wire', net: 'TP_RAIL_3', line: [1020, 550, 1080, 550] })
  return ops // 9 deterministic Source operations (6 modify + 3 wire)
}

function baseline({ invoke, ops }) {
  let bytes = 0, lcedaSubprocessCalls = 0
  function record(result) {
    lcedaSubprocessCalls++
    bytes += Buffer.byteLength(JSON.stringify(result))
    return result
  }
  const start = performance.now()
  assert.equal(record(run('doctor')).value.connected, true)
  record(run('session', 'list'))
  record(invoke(dumpCode))
  for (const op of ops) record(invoke(operationCode(op)))
  record(invoke(dumpCode))
  const final = record(invoke(dumpCode))
  const elapsedMs = Math.round(performance.now() - start)
  const components = final.pages.find(p => p.pageUuid === dcPageUuid).components
  return { elapsedMs, agentToolCalls: null, lcedaSubprocessCalls, bytes,
    verifiedCount: verify(ops, components) }
}

function verify(ops, components) {
  const expected = ops.filter(op => op.type === 'modify').map(op => op.designator)
  const found = components.map(c => c.designator).filter(d => expected.includes(d))
  assert.deepEqual(found.sort(), expected.sort())
  return found.length
}

function turbo({ cwd, project, ops, sid }) {
  const manifest = join(cwd, 'mod9.json')
  writeFileSync(manifest, JSON.stringify({ projectPath: project, module: 'DC模块9项批量改版',
    pageUuid: dcPageUuid, operations: ops }))
  let agentToolCalls = 0, bytes = 0
  const countFile = join(cwd, 'calls')
  function command(...args) {
    const out = execFileSync(process.execPath, ['--import', counterUrl, turboCli, ...args, '--json'],
      { ...settings, cwd, env: { ...process.env, TURBO_LIVE_COUNT: countFile } })
    agentToolCalls++
    bytes += Buffer.byteLength(out)
    return JSON.parse(out)
  }
  const start = performance.now()
  const batch = command('batch', manifest, '--session', sid)
  assert.equal(batch.saved, true)
  const liveStart = performance.now()
  const query = command('query-designators', project, 'C901,C902,C903,C904,C905,C906',
    '--page', dcPageUuid, '--live', '--session', sid)
  const liveQueryMs = Math.round(performance.now() - liveStart)
  const indexCacheBytes = lstatSync(join(cwd, '.turbo', 'index', digest(realpathSync(project)) + '.live.json')).size
  assert.ok(indexCacheBytes > 0)
  command('query-region', project, '1000,520,1100,680', '--page', dcPageUuid)
  command('diff', batch.snapshot.snapshotId)
  const elapsedMs = Math.round(performance.now() - start)
  return { elapsedMs, agentToolCalls, lcedaSubprocessCalls: readFileSync(countFile).length,
    bytes, liveQueryMs, indexCacheBytes, verifiedCount: verify(ops, query.components) }
}

// 仅在真实保存返回后丢弃回执。若实际调用失败，不允许自动重置。
async function fault({ cwd, project, sid, ops }) {
  const manifest = { projectPath: project, module: 'DC 回执超时', pageUuid: dcPageUuid, operations: ops }
  const calls = [], delays = []
  let writes = 0, injected = false
  const options = {
    sessionId: sid, snapshotRoot: join(cwd, 'snapshots'), sessionRoot: join(cwd, 'sessions'),
    sleep(ms) { delays.push(ms); return sleep(ms) },
    doctorFn: () => query('doctor'),
    run(cmd, ...args) {
      calls.push(cmd)
      if (cmd !== 'invoke') return query(cmd, ...args)
      assert.equal(++writes, 1, '禁止重放')
      const saved = query(cmd, ...args)
      assert.ok(saved.saved === true && saved.count === ops.length)
      injected = true
      throw new Error('INJECTED_REQUEST_TIMEOUT')
    }
  }
  const open = { code: 'CIRCUIT_OPEN' }
  await assert.rejects(batch_apply_module(manifest, options), open)
  const { state, attempts, snapshotId, snapshotDir } = await circuitStatus(project)
  assert.equal(state, 'OPEN')
  assert.ok(injected)
  assert.deepEqual(delays, [2000, 3000, 5000])
  assert.deepEqual(attempts.map(a => a.action), ['write', 'verify', 'verify', 'verify'])
  assert.deepEqual(calls, ['doctor', 'session', 'invoke', ...Array(3).fill(['doctor', 'session']).flat()])
  const before = await verifySnapshot(snapshotDir)
  assert.equal(before.files.length, 7)
  const initialWrites = writes
  await assert.rejects(batch_apply_module(manifest, options), open)
  await assert.rejects(rollbackSnapshot(snapshotId, options), open)
  assert.equal(writes, initialWrites)
  await assert.rejects(resetCircuit(project, '0'.repeat(64)), /人工确认/)
  assert.equal((await circuitStatus(project)).state, 'OPEN')
  const reset = await resetCircuit(project, snapshotId)
  assert.equal(reset.state, 'CLOSED')
  return async function afterClose() {
    const changed = await inventory(project)
    assert.ok(before.files.some(f => /\.esch2$/i.test(f.path) &&
      changed.files.some(c => c.path === f.path && c.sha256 !== f.sha256)), '未检测到原理图落盘变化')
    const restored = await rollbackSnapshot(snapshotId, options)
    assert.ok(restored.verified)
    assert.deepEqual(await inventory(project), { files: before.files, directories: before.directories })
    return { injection: 'timeout-after-save', writes, verifyDelaysMs: delays, stateBeforeReset: state,
      writesWhileOpen: writes - initialWrites, wrongIdRejected: true, stateAfterReset: reset.state,
      sessionExited: true, restoredFiles: restored.fileCount, sha256MatchPercent: 100 }
  }
}

const sessions = () => run('session', 'list').value
const id = s => String(s.sessionId)
function matches(s, project, entry) {
  if (!s.path || s.status !== 'alive') return false
  let target
  try { target = realpathSync(s.path) } catch { return false }
  return target === realpathSync(project) || target === realpathSync(entry)
}

async function closeSession(sid) {
  run('session', 'close', '--session', sid, '--destroy')
  for (let i = 0; i < 15; i++) {
    await sleep(1000)
    const session = sessions().find(s => id(s) === sid)
    if (!session) return
    if (session.status === 'alive') continue
    if (session.status === 'closed') run('session', 'abort', '--session', sid)
    return
  }
  throw new Error('测试会话未退出，请关闭对应测试窗口并等待进程退出')
}

async function measure(method, targets) {
  const cwd = mkdtempSync(join(root, method.name + '-'))
  const project = join(cwd, '16P1D_EDA_complete')
  const entry = join(project, basename(entryFile))
  cpSync(source, project, { recursive: true, filter(path) {
    const stat = lstatSync(path)
    assert.ok(stat.isDirectory() || stat.isFile())
    return true
  } })
  const prior = new Set(sessions().map(id))
  let sid, result
  try {
    const opened = run('open', '--path', entry).value
    assert.ok(opened.sessionId != null && !prior.has(id(opened)), '拒绝复用已有会话')
    const session = sessions().find(s => id(s) === id(opened))
    assert.ok(session && matches(session, project, entry), '无法确认临时工程路径')
    sid = id(session)
    function invoke(code, timeoutMs = 90000) {
      const file = join(cwd, 'invoke.js')
      writeFileSync(file, code)
      return run('invoke', '--ext-uuid', 'eda', '--code-file', file, '--session', sid, '--timeout', String(timeoutMs)).value
    }
    const info = await waitForTargets(invoke)
    if (targets.length) assert.deepEqual(info.targets, targets)
    else targets.push(...info.targets)
    result = await method({ cwd, project: realpathSync(project), sid, invoke, ops: make9Ops(targets) })
  } finally {
    // open 超时也可能已创建窗口。仅清理本次新增且路径精确匹配的会话。
    const owned = sid ? [sid] : sessions().filter(s => !prior.has(id(s)) && matches(s, project, entry)).map(id)
    for (const sessionId of owned) await closeSession(sessionId)
    await sleep(3000)
    assert.ok(!sessions().some(s => owned.includes(id(s)) || matches(s, project, entry)), '测试会话仍在列表中')
  }
  return method === fault ? result() : result
}

const report = { environment: 'live-eda', node: process.version, platform: process.platform,
  mode: values.mode, plannedRounds: values.mode === 'fault' ? 0 : rounds, loadMs, runs: [] }
try {
  const targets = []
  for (let i = 0; i < report.plannedRounds; i++) {
    const pair = { round: i + 1 }
    for (const method of i % 2 ? [turbo, baseline] : [baseline, turbo])
      pair[method.name] = await measure(method, targets)
    report.runs.push(pair)
    console.error('完成轮次', i + 1, '/', rounds)
  }
  if (values.mode !== 'bench') report.fault = await measure(fault, targets)
  rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 500 })
} catch (error) {
  report.failed = true
  console.error('检查测试窗口、进程与临时目录', root, error.message)
  process.exitCode = 1
} finally {
  console.log(JSON.stringify(report, null, 2))
}
