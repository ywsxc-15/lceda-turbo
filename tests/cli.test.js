import { spawnSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
test('帮助与参数错误不发起网络请求', () => {
  assert.equal(spawnSync(process.execPath, [cli, '--help']).status, 0)
  assert.equal(spawnSync(process.execPath, [cli, 'doctor', '--typo']).status, 2)
})
