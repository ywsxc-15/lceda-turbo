import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { expectedProject, query, resolveSession } from './batch.js'
import { withRetryAndBreaker } from './breaker.js'
import { digest, inventory, outside, projectInfo, readSnapshot } from './snapshot.js'

const bytes = value => Buffer.byteLength(JSON.stringify(value))
const paths = line => Array.isArray(line?.[0]) ? line : [line]
const id = item => JSON.stringify([item.pageUuid, item.primitiveId])

export function buildIndex(projectPath, data, rawBytes = bytes(data)) {
  const components = [], wires = [], pages = new Set()
  function append(source, page) {
    const common = item => {
      const pageUuid = item.pageUuid ?? page
      if (!item.primitiveId || !pageUuid) throw new Error('缺少图元或图页 ID')
      pages.add(pageUuid)
      return { primitiveId: item.primitiveId, pageUuid }
    }
    for (const c of source.components ?? []) {
      const { designator = '', x, y, footprint = null, value = null, nets = [] } = c
      if (![x, y].every(Number.isFinite) || !Array.isArray(nets)) throw new Error('器件格式错误')
      components.push({ ...common(c), designator, x, y, footprint, value, nets })
    }
    for (const w of source.wires ?? []) {
      if (!paths(w.line).every(p => Array.isArray(p) && p.length >= 4 && p.length % 2 === 0 && p.every(Number.isFinite)))
        throw new Error('导线格式错误')
      wires.push({ ...common(w), net: w.net ?? '', line: w.line })
    }
  }
  for (const p of data.pages ?? []) {
    const uuid = typeof p === 'string' ? p : p.pageUuid ?? p.uuid
    if (!uuid) throw new Error('缺少图页 ID')
    pages.add(uuid)
    append(p, uuid)
  }
  if (data.pageUuid) pages.add(data.pageUuid)
  append(data, data.pageUuid)
  for (const items of [components, wires])
    if (new Set(items.map(id)).size !== items.length) throw new Error('重复图元 ID')
  return { projectPath, updatedAt: new Date().toISOString(), pages: [...pages], components, wires, rawBytes }
}

// 只在编辑器内执行。仅返回活动原理图页的必要字段。
async function extract(eda, targetPageUuid, expected) {
  const proj = await eda.dmt_Project.getCurrentProjectInfo()
  const matchName = name => [proj?.name, proj?.friendlyName].includes(name) || Boolean(proj?.name?.endsWith('/' + name))
  if (!proj?.uuid || !expected || (expected.uuid ? expected.uuid !== proj.uuid : !expected.name || !matchName(expected.name)))
    throw new Error('当前工程不匹配')
  if (targetPageUuid && eda.dmt_EditorControl?.openDocument) {
    const control = eda.dmt_EditorControl
    const tabId = await control.openDocument(targetPageUuid)
    const ready = await control.waitForDocumentReady(tabId || targetPageUuid, 15000)
    if (ready !== true) throw new Error('图页未就绪')
  }
  const page = await eda.dmt_SelectControl.getCurrentDocumentInfo()
  if (page?.documentType !== 1 || !page.uuid || (targetPageUuid && page.uuid !== targetPageUuid)) throw new Error('请激活原理图页')
  const footprint = fp => fp && typeof fp === 'object' ? fp.name ?? fp.uuid ?? null : fp ?? null
  const components = (await eda.sch_PrimitiveComponent.getAll('part', false)).map(c => ({
    primitiveId: c.getState_PrimitiveId(), designator: c.getState_Designator(),
    x: c.getState_X(), y: c.getState_Y(), footprint: footprint(c.getState_Footprint()),
    value: c.getState_OtherProperty()?.Value ?? c.getState_Name(),
    nets: [c.getState_Net()].filter(Boolean)
  }))
  const wires = (await eda.sch_PrimitiveWire.getAll()).map(w => ({
    primitiveId: w.getState_PrimitiveId(), net: w.getState_Net(), line: w.getState_Line()
  }))
  if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== page.uuid)
    throw new Error('提取期间图页已切换')
  return { pageUuid: page.uuid, components, wires }
}

function disconnected(error) {
  return /session[ _-]*(not[ _-]*found|closed|expired|invalid|lost|offline)|disconnect|not[ _-]*connected|connect(ion)?[ _-]*(fail|lost|refused|reset|closed)|ECONN(RESET|REFUSED)|EPIPE|会话不存在|断连|连接失败|连接已断开/i
    .test([error?.code, error?.message, error?.cause?.message].join(' '))
}

async function live(projectPath, root, options) {
  const { run = query, sleep, targetPageUuid } = options
  let refreshing = false
  async function read() {
    const session = await resolveSession(projectPath, run, refreshing ? { ...options, forceRefresh: true } : options)
    const expected = await expectedProject(projectPath)
    const params = JSON.stringify([targetPageUuid, expected])
    const file = join(root, randomUUID() + '.js')
    await writeFile(file, 'return await (' + extract.toString() + ')(eda, ...' + params + ')', { flag: 'wx' })
    try {
      const result = await run('invoke', '--code-file', file, '--session', session.id)
      if (!Array.isArray(result?.components) || !Array.isArray(result.wires)) throw new Error('未收到完整图元摘要')
      return result
    } catch (error) {
      if (disconnected(error)) {
        if (session.file) await rm(session.file, { force: true })
        refreshing = session.cached
      }
      throw error
    } finally {
      await rm(file)
    }
  }
  return withRetryAndBreaker(async () => {
    if (!refreshing) return read()
    // 复用失败只占用一次已有的只读重试，重探失败也不再循环。
    try { return await read() } catch (error) {
      throw Object.assign(error, { confirmedFailure: true })
    }
  }, { sleep })
}

// 只扫描元数据判定缓存是否有效，命中时无需再读取原工程内容。
async function sources(path) {
  const files = []
  async function visit(file) {
    const stat = await lstat(file, { bigint: true })
    if (stat.isDirectory()) {
      for (const name of (await readdir(file)).sort()) await visit(join(file, name))
    } else if (stat.isFile()) files.push([file, Number(stat.size), String(stat.ctimeNs), String(stat.mtimeNs)])
    else throw new Error('拒绝链接或特殊文件')
  }
  await visit(path)
  return { files, stamp: digest(JSON.stringify(files)), size: files.reduce((n, f) => n + f[1], 0) }
}

async function local(projectPath, source, singleFile = false) {
  const pages = [], components = [], wires = []
  let found = false
  for (const [file, size] of source.files) {
    if (size > 2 * 1024 * 1024 || !/\.(json|eprj3)$/i.test(singleFile ? projectPath : file)) continue
    let data
    try {
      data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    } catch (error) {
      if (error instanceof SyntaxError) continue
      throw error
    }
    if (![data?.components, data?.wires, data?.pages].some(Array.isArray)) continue
    found = true
    pages.push(...(data.pages ?? []))
    if (data.pageUuid) pages.push(data)
    else {
      for (const c of data.components ?? []) components.push(c)
      for (const w of data.wires ?? []) wires.push(w)
    }
  }
  return found ? buildIndex(projectPath, { pages, components, wires }, source.size) : null
}

export async function getIndex(path, options = {}) {
  const { projectPath } = await projectInfo(path)
  const root = resolve(options.indexRoot ?? '.turbo/index')
  await outside(projectPath, root)
  await mkdir(root, { recursive: true })
  const key = join(root, digest(projectPath))
  const file = key + '.json', liveFile = key + '.live.json'
  const source = await sources(projectPath)
  async function cached(name) {
    try {
      const cache = JSON.parse(await readFile(name, 'utf8'))
      if (cache.source !== 'data' && cache.stamp === source.stamp && cache.projectPath === projectPath) return cache
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }
  // 多页离线索引和活动页分别缓存。首次离线读取才尝试解析本地文件。
  const data = options.live ? await live(projectPath, root, options) : options.data
  const cache = data ? null : await cached(file)
  if (cache && !cache.opaque) return cache
  const index = data ? buildIndex(projectPath, data) : cache ?? await local(projectPath, source)
  if ((await sources(projectPath)).stamp !== source.stamp) throw new Error('索引期间工程已变化')
  if (!cache) {
    const target = options.live ? liveFile : data ? key + '.data.json' : file
    const tmp = target + '.' + randomUUID()
    if (index) {
      index.stamp = source.stamp
      index.source = options.live ? 'live' : data ? 'data' : 'local'
    }
    await writeFile(tmp, JSON.stringify(index ?? { projectPath, stamp: source.stamp, opaque: true }), { flag: 'wx' })
    await rename(tmp, target)
  }
  if (index && !index.opaque) return index
  const last = await cached(liveFile)
  if (!last) throw new Error('无可解析的原理图 JSON 或有效索引，请用 --live 提取活动页')
  return last
}

function measure(rawBytes, payload) {
  const result = { ...payload, rawBytes, prunedBytes: 0, reductionRatio: 0 }
  // 包括统计字段本身，固定小数精度以稳定序列化长度。
  for (let i = 0; i < 8; i++) {
    result.prunedBytes = bytes(result)
    result.reductionRatio = rawBytes ? Math.floor((1 - result.prunedBytes / rawBytes) * 10000) / 10000 : 0
    if (bytes(result) === result.prunedBytes) return result
  }
  result.prunedBytes = bytes(result)
  return result
}

export async function query_designators(path, designators, options) {
  const index = await getIndex(path, options)
  const wanted = new Set(designators)
  return measure(index.rawBytes, { source: index.source, updatedAt: index.updatedAt,
    components: index.components.filter(c => wanted.has(c.designator)) })
}

// 逐段求 x、y 两个轴上允许的参数区间，包含擦边和两端都在框外的穿越线。
function intersects(points, box) {
  for (let i = 2; i < points.length; i += 2) {
    let start = 0, end = 1
    for (const [offset, min, max] of [[0, box.minX, box.maxX], [1, box.minY, box.maxY]]) {
      const a = points[i + offset - 2], delta = points[i + offset] - a
      if (!delta) {
        if (a < min || a > max) end = -1
      } else {
        const u = (min - a) / delta, v = (max - a) / delta
        start = Math.max(start, Math.min(u, v))
        end = Math.min(end, Math.max(u, v))
      }
    }
    if (start <= end) return true
  }
  return false
}

export async function query_region(path, region, options) {
  const { minX, minY, maxX, maxY, pageUuid } = region
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || minX > maxX || minY > maxY)
    throw new Error('区域坐标无效')
  const index = await getIndex(path, { ...options, targetPageUuid: options?.targetPageUuid ?? pageUuid })
  const match = item => pageUuid === undefined || item.pageUuid === pageUuid
  return measure(index.rawBytes, { source: index.source, updatedAt: index.updatedAt,
    components: index.components.filter(c => match(c) && c.x >= minX && c.x <= maxX && c.y >= minY && c.y <= maxY),
    wires: index.wires.filter(w => match(w) && paths(w.line).some(p => intersects(p, region))) })
}

function changes(before, after, key = id) {
  const old = new Map(before.map(item => [key(item), item]))
  const added = [], modified = []
  for (const item of after) {
    const previous = old.get(key(item))
    if (!previous) added.push(item)
    else if (!isDeepStrictEqual(previous, item)) modified.push({ before: previous, after: item })
    old.delete(key(item))
  }
  return { added, removed: [...old.values()], modified }
}

export async function diff_since_snapshot(snapshotId, options = {}) {
  const { dir, manifest, current } = await readSnapshot(snapshotId, options)
  const { projectPath } = current
  const previous = await sources(join(dir, 'data')), source = await sources(projectPath)
  const { files } = await inventory(projectPath, basename(projectPath))
  const payload = { snapshotId, files: changes(manifest.files, files, f => f.path), structured: null }
  try {
    const a = await local(projectPath, previous, manifest.type === 'file'), b = await local(projectPath, source)
    if (a && b) payload.structured = {
      components: changes(a.components, b.components), wires: changes(a.wires, b.wires)
    }
  } catch (error) {
    if (error.code) throw error
    payload.warning = error.message
  }
  if ((await sources(projectPath)).stamp !== source.stamp) throw new Error('对比期间工程已变化')
  return measure(previous.size + source.size, payload)
}
