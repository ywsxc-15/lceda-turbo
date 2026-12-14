import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs, { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { circuitStatus, guardWrites } from './breaker.js'

export const digest = data => createHash('sha256').update(data).digest('hex')
const root = options => resolve(options.snapshotRoot ?? '.turbo/snapshots')
async function info(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export async function projectInfo(path) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('需要 .eprj3 工程路径')
  const stat = await lstat(path)
  if (!stat.isFile() && !stat.isDirectory()) throw new Error('不支持链接或特殊工程')
  const input = await realpath(path)
  const dir = stat.isDirectory() ? input : dirname(input)
  const entries = await readdir(dir, { withFileTypes: true })
  const files = entries.filter(e => e.isFile() && /\.eprj3$/i.test(e.name))
  const same = files.find(e => e.name.toLowerCase() === basename(dir).toLowerCase() + '.eprj3')
  let rootPath = input, entryFile = input
  if (stat.isDirectory()) {
    const entry = same ?? (files.length === 1 ? files[0] : null)
    if (entry) entryFile = await realpath(join(dir, entry.name))
    else if (!/\.eprj3$/i.test(input)) throw new Error('无法确定唯一 .eprj3 工程入口')
  } else {
    if (!/\.eprj3$/i.test(input)) throw new Error('需要 .eprj3 工程路径')
    const layout = entries.some(e => e.isDirectory() && /^(sch|pcb)$/i.test(e.name))
    let folderFormat = false
    if (!layout && !same && files.length === 1 && stat.size <= 2 * 1024 * 1024) {
      try { folderFormat = JSON.parse(await readFile(input, 'utf8'))?.format === 'folder' } catch {}
    }
    if (files.length === 1 && (layout || same || folderFormat)) rootPath = dir
  }
  return { projectPath: rootPath, rootPath, entryFile,
    type: stat.isDirectory() || rootPath !== input ? 'directory' : 'file' }
}

export async function inventory(path, name) {
  const files = [], directories = []
  async function visit(target, key) {
    const stat = await lstat(target)
    if (stat.isDirectory()) {
      if (key) directories.push(key)
      for (const child of (await readdir(target)).sort())
        await visit(join(target, child), key ? key + '/' + child : child)
    } else if (stat.isFile()) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(target)) hash.update(chunk)
      files.push({ path: key || name, sha256: hash.digest('hex') })
    } else throw new Error('拒绝链接或特殊文件：' + target)
  }
  await visit(path, '')
  return { files, directories }
}

async function check(path, manifest) {
  const { type, projectPath, files, directories } = manifest
  if ((await lstat(path)).isFile() !== (type === 'file') ||
      !isDeepStrictEqual(await inventory(path, basename(projectPath)), { files, directories }))
    throw new Error('文件列表或 SHA-256 校验失败')
}

export async function outside(project, dir) {
  let ancestor = dir
  while (!await info(ancestor)) {
    if (ancestor === dirname(ancestor)) throw new Error('快照路径不可用')
    ancestor = dirname(ancestor)
  }
  const diff = relative(project, await realpath(ancestor))
  if (!diff || (diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)))
    throw new Error('快照必须位于工程外')
}

export async function createSnapshot(path, options = {}) {
  const project = await projectInfo(path)
  const { projectPath } = project
  await outside(projectPath, root(options))
  const manifest = { ...project, createdAt: new Date().toISOString(), nonce: randomUUID(),
    ...await inventory(projectPath, basename(projectPath)) }
  const data = JSON.stringify(manifest, null, 2)
  const snapshotId = digest(data)
  const snapshotDir = join(root(options), snapshotId)
  await mkdir(root(options), { recursive: true })
  await mkdir(snapshotDir)
  await fs.cp(projectPath, join(snapshotDir, 'data'), { recursive: true })
  await check(projectPath, manifest)
  await writeFile(join(snapshotDir, 'manifest.json'), data, { flag: 'wx' })
  await verifySnapshot(snapshotDir)
  return { snapshotId, snapshotDir, projectPath, fileCount: manifest.files.length, verified: true }
}

export async function verifySnapshot(snapshotDir) {
  const data = await readFile(join(snapshotDir, 'manifest.json'))
  if (digest(data) !== basename(snapshotDir)) throw new Error('快照清单校验失败')
  const manifest = JSON.parse(data)
  await check(join(snapshotDir, 'data'), manifest)
  return manifest
}

export async function withProjectLock(project, action, resetId) {
  const lock = project + '.turbo.lock'
  const handle = await open(lock, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error('工程锁已存在，请确认无在途任务后清理')
    throw error
  })
  try {
    if (resetId === undefined) await guardWrites(project)
    if (resetId === undefined && await info(project + '.turbo.pending')) throw new Error('前次写入待核实，禁止重放或回滚')
    const { entryFile, type } = await projectInfo(project)
    if (await info(project + '.lock') || (entryFile !== project && await info(entryFile + '.lock')) ||
        (type === 'directory' && await info(join(project, '.lock'))))
      throw new Error('工程已锁定')
    if (resetId !== undefined) await guardWrites(project, resetId)
    return await action()
  } finally {
    await handle.close()
    await rm(lock)
  }
}

export async function resetCircuit(path, confirmedSnapshotId) {
  const { projectPath } = await projectInfo(path)
  if (!confirmedSnapshotId) throw new Error('需要人工确认快照 ID')
  return withProjectLock(projectPath, () => circuitStatus(projectPath), confirmedSnapshotId)
}

export async function readSnapshot(snapshotId, options = {}) {
  if (!/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('无效快照 ID')
  const dir = join(root(options), snapshotId)
  const manifest = await verifySnapshot(dir)
  const { projectPath, type } = manifest
  const current = await projectInfo(projectPath)
  if (current.projectPath !== projectPath || current.type !== type) throw new Error('目标路径或形态已改变')
  await outside(projectPath, dir)
  return { dir, manifest, current }
}

async function syncDirectoryInPlace(sourceDir, targetDir) {
  for (const name of await readdir(targetDir)) {
    await rm(join(targetDir, name), { recursive: true, force: true })
  }
  for (const name of await readdir(sourceDir)) {
    await fs.cp(join(sourceDir, name), join(targetDir, name), { recursive: true })
  }
}

export async function rollbackSnapshot(snapshotId, options = {}) {
  const { dir, manifest, current } = await readSnapshot(snapshotId, options)
  const { projectPath, type } = manifest
  return withProjectLock(projectPath, async () => {
    const before = { ...current, ...await inventory(projectPath, basename(projectPath)) }
    const stage = await mkdtemp(join(dirname(projectPath), '.turbo-restore-'))
    const next = join(stage, 'next'), previous = join(stage, 'previous')
    let inplace = false
    try {
      await fs.cp(join(dir, 'data'), next, { recursive: true })
      await check(next, manifest)
      await check(projectPath, before)
      try {
        await fs.rename(projectPath, previous)
      } catch (error) {
        if (type !== 'directory' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
        // Windows 下客户端或终端常持有顶层目录监视句柄导致顶层 rename 报 EPERM，改走完整备份后的目录内原地恢复。
        inplace = true
        await fs.cp(projectPath, previous, { recursive: true })
        await check(previous, before)
      }
    } catch (error) {
      await rm(stage, { recursive: true, force: true })
      throw error
    }
    let installed = false
    try {
      if (inplace) await syncDirectoryInPlace(next, projectPath)
      else await fs.rename(next, projectPath)
      installed = true
      await check(projectPath, manifest)
      await check(previous, before)
    } catch (error) {
      if (inplace) {
        await check(previous, before)
        await syncDirectoryInPlace(previous, projectPath)
        await check(projectPath, before)
      } else {
        if (installed) await fs.rename(projectPath, next)
        await fs.rename(previous, projectPath)
      }
      throw error
    }
    await rm(stage, { recursive: true, force: true })
    return { snapshotId, projectPath, fileCount: manifest.files.length, verified: true }
  })
}
