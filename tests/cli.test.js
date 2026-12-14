import { spawnSync } from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sample } from './sample.js'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
test('帮助与参数错误不发起网络请求', () => {
  assert.equal(spawnSync(process.execPath, [cli, '--help']).status, 0)
  assert.equal(spawnSync(process.execPath, [cli, 'doctor', '--typo']).status, 2)
})

test('拒绝缺值、非正整数和重复的超时参数', () => {
  for (const args of [[], ['0'], ['-1'], ['2.5'], ['1e3'], ['--json', '8000'], ['1', '--timeout', '2']])
    assert.equal(spawnSync(process.execPath, [cli, 'doctor', '--timeout', ...args]).status, 2)
})

test('缺少 curl 时仅文本报告末尾给出双路径复测提示', () => {
  const env = { PATH: '', HTTPS_PROXY: 'http://127.0.0.1:1' }
  const run = (...args) => spawnSync(process.execPath, [cli, 'doctor', ...args], { env, encoding: 'utf8' })
  assert.equal(JSON.parse(run('--json').stdout).timeoutMs, 4250)
  const result = run('--json', '--timeout', '8000')
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).timeoutMs, 8000)
  assert.doesNotMatch(result.stdout, /复测/)
  assert.match(run().stdout.trim(), /双路径异常.*--timeout 8000.*TUN。$/)
})

test('CLI 快照、回滚和 batch 预演使用同一工作目录', async t => {
  const { cwd, manifest, projectPath } = await sample(t)
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const { snapshotId } = run('snapshot', projectPath)
  await writeFile(projectPath, 'changed')
  assert.equal(run('rollback', snapshotId).verified, true)
  assert.equal(await readFile(projectPath, 'utf8'), 'abc')
  await writeFile(join(cwd, 'module.json'), JSON.stringify(manifest))
  assert.equal(run('batch', 'module.json', '--dry-run').count, 3)
})
