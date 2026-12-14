import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

test('离线验收覆盖正常、熔断恢复及代理三条路径', () => {
  const result = JSON.parse(execFileSync(process.execPath,
    [join(import.meta.dirname, '../benchmarks/run.js'), '--case', 'all', '--json'],
    { encoding: 'utf8', windowsHide: true }))
  assert.equal(result.environment, 'offline-fixture')
  assert.equal(result.normal.rounds, 5)
  assert.equal(result.fault.sha256MatchPercent, 100)
  assert.equal(result.proxy.hosts, 5)
})
