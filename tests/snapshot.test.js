import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createSnapshot } from '../src/snapshot.js'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'lceda-turbo-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { source: join(root, '测试 工程.eprj3'), output: join(root, 'snapshot') }
}
const bytes = Buffer.from([0, 255, 146, 10])
const sha = createHash('sha256').update(bytes).digest('hex')

test('CLI 快照保留单文件原始字节并输出 SHA-256', async t => {
  const { source, output } = await fixture(t)
  await writeFile(source, bytes)
  const result = spawnSync(process.execPath, [cli, 'snapshot', source, output, '--closed'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(result.stdout)
  assert.deepEqual(manifest.entries, [{ path: '.', type: 'file', bytes: 4, sha256: sha }])
  assert.deepEqual(JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')), manifest)
  assert.deepEqual(await readFile(join(output, 'project.eprj3')), bytes)
  assert.deepEqual(await readFile(source), bytes)
})

test('目录快照保留相对路径、空目录和哈希', async t => {
  const { source, output } = await fixture(t)
  await mkdir(join(source, 'parts', '空目录'), { recursive: true })
  await writeFile(join(source, 'parts', 'board.bin'), bytes)
  const manifest = await createSnapshot(source, output)
  assert.deepEqual(manifest.entries, [
    { path: '.', type: 'directory' },
    { path: 'parts', type: 'directory' },
    { path: 'parts/board.bin', type: 'file', bytes: 4, sha256: sha },
    { path: 'parts/空目录', type: 'directory' }
  ])
  assert.deepEqual(await readFile(join(output, 'project.eprj3', 'parts', 'board.bin')), bytes)
})

test('拒绝置于源目录内的快照，不覆盖已有目的地', async t => {
  const { source, output } = await fixture(t)
  await mkdir(source)
  await mkdir(output)
  await writeFile(join(output, 'keep'), 'unchanged')
  await assert.rejects(createSnapshot(source, join(source, 'bad')), /不能位于源工程内部/)
  await assert.rejects(createSnapshot(source, output), { code: 'EEXIST' })
  assert.equal(await readFile(join(output, 'keep'), 'utf8'), 'unchanged')
})

test('拒绝跟随源工程中的目录联接或符号链接', async t => {
  const { source, output } = await fixture(t)
  await mkdir(source)
  await symlink(source, join(source, 'loop'), 'junction')
  await assert.rejects(createSnapshot(source, output), /符号链接或目录联接/)
  await assert.rejects(readFile(join(output, 'manifest.json')), { code: 'ENOENT' })
})

test('未确认关闭工程时，CLI 拒绝创建快照', async t => {
  const { source, output } = await fixture(t)
  await writeFile(source, bytes)
  const result = spawnSync(process.execPath, [cli, 'snapshot', source, output], { encoding: 'utf8' })
  assert.equal(result.status, 2)
  await assert.rejects(readFile(join(output, 'manifest.json')), { code: 'ENOENT' })
})
