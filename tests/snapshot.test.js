import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdir, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { projectInfo, createSnapshot, rollbackSnapshot, verifySnapshot } from '../src/snapshot.js'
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

test('真实工程布局的两种入口保护同一目录并逐字节回滚', async t => {
  const { cwd, options } = await sample(t)
  const root = join(cwd, 'Board'), entry = join(root, 'Board.eprj3')
  const sch = join(root, 'sch', 'Schematic1'), pcb = join(root, 'pcb')
  await mkdir(sch, { recursive: true })
  await mkdir(pcb)
  const file = join(sch, 'P1.esch2'), bytes = Buffer.from([0, 255, 13, 10, 2])
  await writeFile(entry, '{}')
  await writeFile(file, bytes)
  await writeFile(join(pcb, 'PCB1.epcb2'), 'pcb')
  for (const path of [root, entry]) {
    const { snapshotId, snapshotDir } = await createSnapshot(path, options)
    const m = await verifySnapshot(snapshotDir)
    assert.equal(m.type, 'directory')
    assert.equal(m.entryFile, await realpath(entry))
    assert.equal(m.rootPath, await realpath(root))
    assert.deepEqual(m.files.map(f => f.path), ['Board.eprj3', 'pcb/PCB1.epcb2', 'sch/Schematic1/P1.esch2'])
    await writeFile(file, 'corrupt')
    await writeFile(root + '.turbo.lock', '')
    await assert.rejects(rollbackSnapshot(snapshotId, options), /工程锁已存在，请确认无在途任务后清理/)
    await rm(root + '.turbo.lock')
    await rollbackSnapshot(snapshotId, options)
    assert.deepEqual(await readFile(file), bytes)
  }
})

test('目录优先同名入口，歧义拒绝，唯一异名入口按设计目录提升', async t => {
  const { cwd } = await sample(t)
  const dir = join(cwd, 'Custom')
  await mkdir(dir)
  const one = join(dir, 'One.eprj3')
  await writeFile(one, '{}')
  assert.equal((await projectInfo(one)).type, 'file')
  assert.equal((await projectInfo(dir)).entryFile, await realpath(one))
  await mkdir(join(dir, 'pcb'))
  assert.equal((await projectInfo(one)).rootPath, await realpath(dir))
  await writeFile(join(dir, 'Two.eprj3'), '{}')
  await assert.rejects(projectInfo(dir), /唯一/)
  const same = join(dir, 'Custom.eprj3')
  await writeFile(same, '{}')
  assert.equal((await projectInfo(dir)).entryFile, await realpath(same))
})

async function busyDirectory(t, code) {
  const { cwd, options } = await sample(t)
  const root = join(await realpath(cwd), 'Board')
  const original = {
    'Board.eprj3': Buffer.from('{"format":"folder"}'),
    'pcb/A.epcb2': Buffer.from([255, 0, 1]),
    'sch/DC/P1.esch2': Buffer.from([0, 128, 13, 10]),
    '说明.md': Buffer.from('原版')
  }
  for (const [name, bytes] of Object.entries(original)) {
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), bytes)
  }
  const markers = ['lock', 'pending', 'circuit.json'].map(s => root + '.turbo.' + s)
  for (const file of markers) await writeFile(file, 'state')
  const { snapshotId, snapshotDir } = await createSnapshot(join(root, 'Board.eprj3'), options)
  const manifest = await verifySnapshot(snapshotDir)
  assert.deepEqual(manifest.files.map(f => f.path), Object.keys(original).sort())
  for (const file of markers) await rm(file)

  const changed = { ...original, 'Board.eprj3': Buffer.from('{}'),
    'sch/DC/P1.esch2': Buffer.from([2, 255]), 'new.bin': Buffer.from([3]) }
  delete changed['pcb/A.epcb2']
  await rm(join(root, 'pcb/A.epcb2'))
  for (const [name, bytes] of Object.entries(changed)) await writeFile(join(root, name), bytes)
  async function compare(dir, expected) {
    const names = (await readdir(dir, { recursive: true })).map(n => n.replaceAll('\\', '/'))
    assert.deepEqual(names.sort(), ['pcb', 'sch', 'sch/DC', ...Object.keys(expected)].sort())
    for (const [name, bytes] of Object.entries(expected))
      assert.deepEqual(await readFile(join(dir, name)), bytes)
  }
  const rename = t.mock.method(fs, 'rename', async (from, to) => {
    assert.equal(from, root)
    assert.equal(basename(to), 'previous')
    throw Object.assign(new Error(code), { code })
  })
  return { root, original, changed, compare, rename, rollback: () => rollbackSnapshot(snapshotId, options) }
}

for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
  test(code + ' 顶层目录占用，清单排除状态文件并原地恢复全部字节', async t => {
    const { root, original, compare, rename, rollback } = await busyDirectory(t, code)
    const result = await rollback()
    assert.equal(rename.mock.callCount(), 1)
    assert.equal(result.verified, true)
    assert.equal(result.fileCount, Object.keys(original).length)
    await compare(root, original)
  })
}

test('原地安装中途失败，从 previous 还原回滚前的修改、删除和新增项', async t => {
  const { root, changed, compare, rollback } = await busyDirectory(t, 'EPERM')
  const copy = fs.cp
  let installed = 0, restored = 0
  const failure = new Error('模拟复制中断')
  t.mock.method(fs, 'cp', async (from, to, options) => {
    if (dirname(to) === root) {
      if (basename(dirname(from)) === 'next' && ++installed === 2) {
        await compare(join(dirname(dirname(from)), 'previous'), changed)
        throw failure
      }
      if (basename(dirname(from)) === 'previous') restored++
    }
    await copy(from, to, options)
  })
  await assert.rejects(rollback(), error => error === failure)
  assert.equal(installed, 2)
  assert.ok(restored > 0)
  await compare(root, changed)
})

test('非占用类 rename 错误不触发原地替换', async t => {
  const { root, changed, compare, rollback } = await busyDirectory(t, 'EIO')
  await assert.rejects(rollback(), { code: 'EIO' })
  await compare(root, changed)
})
