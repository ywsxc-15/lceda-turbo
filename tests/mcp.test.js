import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { sample } from './sample.js'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))

test('stdio 握手、通知、工具发现、七工具调用及错误恢复仅输出协议帧', { timeout: 15000 }, async t => {
  const { cwd, manifest, projectPath } = await sample(t)
  const child = spawn(process.execPath, [cli, 'mcp'], { cwd, env: { PATH: '', HTTPS_PROXY: 'http://127.0.0.1:1' } })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
  const frames = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const frame = JSON.parse((await frames.next()).value)
    assert.equal(frame.jsonrpc, '2.0')
    assert.equal(frame.id, id)
    return frame
  }
  async function call(name, args) {
    const { result } = await request('tools/call', { name: 'lceda_' + name, arguments: args })
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const init = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' }
  })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  assert.deepEqual((await request('ping')).result, {})
  const { tools } = (await request('tools/list')).result
  assert.deepEqual(tools.map(tool => tool.name), ['lceda_doctor', 'lceda_snapshot', 'lceda_rollback', 'lceda_batch_apply_module',
    'lceda_query_designators', 'lceda_query_region', 'lceda_diff_since_snapshot'])
  for (const tool of tools) assert.equal(tool.inputSchema.additionalProperties, false)
  for (const tool of tools.slice(3, 6)) {
    assert.equal(tool.inputSchema.properties.sessionId.type, 'string')
    assert.ok(!tool.inputSchema.required.includes('sessionId'))
  }
  assert.equal((await call('doctor', { timeoutMs: 1 })).results.length, 5)
  const { snapshotId } = await call('snapshot', { projectPath })
  await writeFile(projectPath, 'changed')
  assert.equal((await call('rollback', { snapshotId })).verified, true)
  assert.equal(await readFile(projectPath, 'utf8'), 'abc')
  assert.equal((await call('batch_apply_module', { manifest })).dryRun, true)
  await writeFile(projectPath, JSON.stringify({ pages: [{ uuid: 'A', components: [
    { designator: 'U1', primitiveId: '1', x: 1, y: 2 }
  ] }] }))
  const region = { minX: 0, minY: 0, maxX: 2, maxY: 2 }
  assert.equal((await call('query_designators', { projectPath, designators: ['U1'] })).components.length, 1)
  assert.equal((await call('query_region', { projectPath, region })).components[0].pageUuid, 'A')
  assert.equal((await call('diff_since_snapshot', { snapshotId })).files.modified.length, 1)
  for (const [name, args] of [['query_designators', { projectPath, designators: [] }],
    ['query_region', { projectPath, region: { ...region, extra: true } }], ['diff_since_snapshot', { snapshotId: '../' }]])
    assert.equal((await request('tools/call', { name: 'lceda_' + name, arguments: args })).error.code, -32602)
  child.stdin.write('{bad\n')
  assert.equal(JSON.parse((await frames.next()).value).error.code, -32700)
  assert.equal((await request('unknown')).error.code, -32601)
  assert.equal((await request('tools/call', { name: 'lceda_doctor', arguments: { timeoutMs: 0 } })).error.code, -32602)
  const missing = await request('tools/call', { name: 'lceda_snapshot', arguments: { projectPath: 'missing.eprj3' } })
  assert.equal(missing.result.isError, true)
  child.stdin.end()
  assert.equal((await closed)[0], 0)
  assert.equal((await frames.next()).done, true)
  assert.equal(stderr, '')
})
