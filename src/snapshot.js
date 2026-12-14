import { createHash } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function within(root, candidate) {
  const rel = relative(root, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function inventory(path) {
  const entries = []
  async function walk(current, key) {
    const before = await lstat(current, { bigint: true })
    if (before.isSymbolicLink()) throw new Error('不支持符号链接或目录联接：' + key)
    if (before.isDirectory()) {
      entries.push({ path: key, type: 'directory' })
      for (const child of (await readdir(current)).sort()) {
        await walk(join(current, child), key === '.' ? child : key + '/' + child)
      }
      return
    }
    if (!before.isFile()) throw new Error('不支持特殊文件：' + key)
    const sha256 = await hashFile(current)
    const after = await lstat(current, { bigint: true })
    if (['ino', 'dev', 'size', 'mtimeNs', 'ctimeNs'].some(field => before[field] !== after[field])) {
      throw new Error('读取期间文件发生变化：' + key)
    }
    entries.push({ path: key, type: 'file', bytes: Number(after.size), sha256 })
  }
  await walk(path, '.')
  return entries
}

export async function createSnapshot(input, output) {
  if (!input || !output) throw new Error('必须指定工程和快照路径')
  const source = resolve(input)
  if (!basename(source).toLowerCase().endsWith('.eprj3')) throw new Error('必须明确指定本地 .eprj3 工程')
  if ((await lstat(source)).isSymbolicLink()) throw new Error('不支持符号链接或目录联接')
  const canonical = await realpath(source)
  const requested = resolve(output)
  const destination = join(await realpath(dirname(requested)), basename(requested))
  if (within(canonical, destination)) throw new Error('快照不能位于源工程内部')

  const initial = await inventory(canonical)
  await mkdir(destination, { mode: 0o700 })
  try {
    const payload = join(destination, 'project.eprj3')
    for (const entry of initial) {
      const segments = entry.path === '.' ? [] : entry.path.split('/')
      const target = join(payload, ...segments)
      if (entry.type === 'directory') await mkdir(target, { mode: 0o700 })
      else await copyFile(join(canonical, ...segments), target, constants.COPYFILE_EXCL)
    }
    const copied = await inventory(payload)
    const final = await inventory(canonical)
    if (JSON.stringify(initial) !== JSON.stringify(copied) || JSON.stringify(initial) !== JSON.stringify(final)) {
      throw new Error('源工程已变化或快照校验失败，没有保留该快照')
    }
    const manifest = { version: 1, algorithm: 'sha256', name: basename(source), entries: copied }
    await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return manifest
  } catch (error) {
    await rm(destination, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
