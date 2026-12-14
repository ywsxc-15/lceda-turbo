import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createSnapshot, rollbackSnapshot, verifySnapshot } from '../src/snapshot.js'
import { sample } from './sample.js'

test('单文件清单记录已知 SHA-256，拒绝被篡改的副本与清单', async t => {
  const { projectPath, options } = await sample(t)
  const { snapshotId, snapshotDir } = await createSnapshot(projectPath, options)
  const manifest = await verifySnapshot(snapshotDir)
  assert.equal(manifest.type, 'file')
  assert.equal(manifest.files[0].sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  await writeFile(projectPath, 'changed')
  await writeFile(join(snapshotDir, 'data'), 'bad')
  await assert.rejects(rollbackSnapshot(snapshotId, options), /SHA-256/)
  await writeFile(join(snapshotDir, 'manifest.json'), '{}')
  await assert.rejects(verifySnapshot(snapshotDir), /清单/)
  assert.equal(await readFile(projectPath, 'utf8'), 'changed')
})

test('目录回滚恢复二进制、空目录与删除项，清除新增文件', async t => {
  const { cwd, options } = await sample(t)
  const dir = join(cwd, 'dir.eprj3')
  await mkdir(join(dir, 'nested', 'empty'), { recursive: true })
  const file = join(dir, 'nested', 'data')
  const bytes = Buffer.from([0, 255, 128])
  await writeFile(file, bytes)
  await writeFile(join(dir, 'a'), 'original')
  await assert.rejects(createSnapshot(dir, { snapshotRoot: join(dir, 'inside') }), /工程外/)
  const { snapshotId, snapshotDir } = await createSnapshot(dir, options)
  assert.deepEqual((await verifySnapshot(snapshotDir)).files.map(f => f.path), ['a', 'nested/data'])
  await rm(join(dir, 'nested'), { recursive: true })
  await writeFile(join(dir, 'a'), '坏')
  await writeFile(join(dir, 'extra'), 'extra')
  assert.equal((await rollbackSnapshot(snapshotId, options)).fileCount, 2)
  assert.deepEqual(await readdir(dir), ['a', 'nested'])
  assert.deepEqual(await readdir(join(dir, 'nested', 'empty')), [])
  assert.deepEqual(await readFile(file), bytes)
  assert.equal(await readFile(join(dir, 'a'), 'utf8'), 'original')
})

test('拒绝路径穿越、占用锁和目标形态改变', async t => {
  const { projectPath, options } = await sample(t)
  const { snapshotId } = await createSnapshot(projectPath, options)
  await assert.rejects(rollbackSnapshot('../bad', options), /无效/)
  await writeFile(projectPath + '.lock', '')
  await assert.rejects(rollbackSnapshot(snapshotId, options), /锁定/)
  await rm(projectPath)
  await mkdir(projectPath)
  await assert.rejects(rollbackSnapshot(snapshotId, options), /形态/)
})
