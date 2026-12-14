import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, stat, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { createSnapshot, digest, outside, projectInfo, withProjectLock } from './snapshot.js'
import { withRetryAndBreaker } from './breaker.js'

export function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false }
}
export const nonempty = { type: 'string', pattern: '\\S' }
const number = { type: 'number' }
export const manifestSchema = object({
  projectPath: nonempty, module: nonempty, pageUuid: nonempty,
  operations: { type: 'array', minItems: 1, items: { oneOf: [
    object({ type: { const: 'place' }, libraryUuid: nonempty, name: nonempty, uuid: nonempty,
      designator: nonempty, x: number, y: number }, ['type', 'libraryUuid', 'name', 'x', 'y']),
    object({ type: { const: 'modify' }, primitiveId: nonempty, designator: nonempty }),
    object({ type: { const: 'wire' }, net: nonempty, line: {
      type: 'array', minItems: 4, maxItems: 4, items: number
    } })
  ] } }
})

// 只解析本项目声明的 Schema 子集，CLI 和 MCP 共享同一份约束。
export function valid(schema, value) {
  if (schema.oneOf) return schema.oneOf.filter(s => valid(s, value)).length === 1
  if ('const' in schema) return value === schema.const
  if (schema.type === 'array') return Array.isArray(value) && value.length >= schema.minItems &&
    value.length <= (schema.maxItems ?? Infinity) && value.every(v => valid(schema.items, v))
  if (schema.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    schema.required.every(k => Object.hasOwn(value, k)) && Object.keys(value).every(k =>
      Object.hasOwn(schema.properties, k) && valid(schema.properties[k], value[k]))
  if (schema.type === 'integer') return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum
  if (schema.type === 'number') return Number.isFinite(value)
  return typeof value === schema.type && (!schema.pattern || new RegExp(schema.pattern).test(value))
}

export function query(...args) {
  let output
  try {
    output = execFileSync(process.env.LCEDA_CLI || 'lceda-pro', args, {
      encoding: 'utf8', windowsHide: true, timeout: args[0] === 'invoke' ? 65000 : 15000,
      maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (error) {
    if (!error.stdout) throw new Error('CLI 调用失败 ' + error.code)
    const failure = JSON.parse(error.stdout)
    throw new Error(failure.error?.code || 'CLI 异常退出', { cause: failure.error })
  }
  const result = JSON.parse(output)
  if (result.ok !== true) throw new Error(result.error?.code || 'CLI 查询失败', { cause: result.error })
  return result.value
}

export async function sessionFor(projectPath, run, options) {
  return (await resolveSession(projectPath, run, options)).id
}

async function cachedSession(file, key, requested, ttl) {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 4096) return
    const cached = JSON.parse(await readFile(file, 'utf8'))
    if (cached?.key !== key || !Number.isSafeInteger(cached.checkedAt)) return
    const age = Date.now() - cached.checkedAt
    if (age >= 0 && age < ttl && typeof cached.id === 'string' && cached.id.trim() &&
        (requested === null || requested === cached.id)) return cached.id
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
}

export async function resolveSession(projectPath, run, options = {}) {
  const { sessionId, sessionTtlMs = 30000, forceRefresh } = options
  const { rootPath, entryFile } = await projectInfo(projectPath)
  const requested = sessionId == null ? null : String(sessionId)
  const key = digest(JSON.stringify([rootPath, entryFile, requested]))
  const dir = resolve(options.sessionRoot ?? '.turbo/sessions')
  const file = join(dir, key + '.json')
  const enabled = Number.isSafeInteger(sessionTtlMs) && sessionTtlMs > 0
  if (enabled) {
    await outside(rootPath, dir)
    if (forceRefresh) await rm(file, { force: true }).catch(() => {}) // 清理失败也必须实时核验
    else {
      const id = await cachedSession(file, key, requested, sessionTtlMs)
      if (id) return { id, cached: true, file }
    }
  }
  const status = await run('doctor')
  if (status.connected !== true || status.versionMatch !== true) throw new Error('请检查编辑器连接与版本')
  const matches = []
  for (const s of await run('session', 'list')) {
    if (s.status !== 'alive' || (sessionId != null && String(s.sessionId) !== String(sessionId))) continue
    if (!s.path) {
      if (sessionId != null) matches.push(s)
      continue
    }
    if (!isAbsolute(s.path)) continue
    const path = await realpath(s.path).catch(() => null)
    if (path === rootPath || path === entryFile) matches.push(s)
  }
  if (matches.length !== 1 || matches[0].sessionId == null || !String(matches[0].sessionId).trim())
    throw new Error('目标工程没有唯一匹配的活动会话')
  const id = String(matches[0].sessionId)
  if (enabled) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + randomUUID()
    try {
      await writeFile(tmp, JSON.stringify({ key, id, checkedAt: Date.now() }), { flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true })
    }
  }
  return { id, cached: false, file: enabled ? file : null }
}

export async function preflightCheck(path, options = {}) {
  const { projectPath } = await projectInfo(path)
  const session = options.dryRun ? null : await withRetryAndBreaker(
    () => resolveSession(projectPath, options.run ?? query, options), { sleep: options.sleep })
  const snapshot = await createSnapshot(projectPath, options)
  return {
    projectPath, sessionId: session?.id ?? null, connection: session ? 'connected' : 'skipped', snapshot,
    manualChecks: ['动态铺铜实时重建', '实时 DRC'].map(setting => ({ setting, status: 'unknown',
      action: '请在编辑器中人工确认，当前原理图接口无法可靠读取' }))
  }
}

// 显式 GUI 会话可能没有路径。优先比对本地工程 UUID，缺失时核对名称。
export async function expectedProject(path) {
  const { entryFile } = await projectInfo(path)
  const file = await stat(entryFile)
  if (file.isFile() && file.size <= 2 * 1024 * 1024) {
    const raw = await readFile(entryFile, 'utf8')
    try {
      const meta = JSON.parse(raw.trim())
      if (meta?.uuid) return { uuid: meta.uuid }
      if (meta?.friendlyName || meta?.name) return { name: meta.friendlyName || meta.name }
    } catch { /* 非 JSON 入口按文件名核对 */ }
  }
  return { name: basename(entryFile).replace(/\.eprj3$/i, '') }
}

// 仅将受控函数体和 JSON 数据写入 invoke 载荷。
async function apply(eda, pageUuid, operations, expected) {
  const proj = await eda.dmt_Project.getCurrentProjectInfo()
  const projectId = proj?.uuid
  const matchName = name => [proj?.name, proj?.friendlyName].includes(name) || Boolean(proj?.name?.endsWith('/' + name))
  if (!projectId || !expected || (expected.uuid ? expected.uuid !== projectId : !expected.name || !matchName(expected.name)))
    throw new Error('当前工程不匹配')
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo()
  const exact = pages?.filter(p => p.uuid === pageUuid)
  const matches = exact?.length ? exact : pages?.filter(p => p.name === pageUuid)
  const page = matches?.length === 1 && matches[0]
  if (!page?.name || !page.parentSchematicUuid) throw new Error('原理图页不匹配')
  const sch = await eda.dmt_Schematic.getSchematicInfo(page.parentSchematicUuid)
  if (!sch?.name) throw new Error('缺少原理图名称')
  const address = { projectId, schematicName: sch.name, pageName: page.name }
  const components = eda.sch_SourcePrimitiveComponent
  const reads = []
  function checked(res, type) {
    if (res?.ok !== true) throw new Error(res?.error?.code || type + ' 操作失败')
    return res.value
  }
  for (const op of operations) {
    if (op.type === 'place') {
      const value = checked(await components.add({ ...address, libraryUuid: op.libraryUuid,
        name: op.name, x: op.x, y: op.y, ...(op.designator ? { designator: op.designator } : {}) }), op.type)
      const primitiveId = typeof value === 'string' ? value : value?.primitiveId
      if (!primitiveId) throw new Error('缺少新增器件 primitiveId')
      reads.push({ primitiveId, type: op.type })
    } else if (op.type === 'modify') {
      checked(await components.update({ ...address, primitiveId: op.primitiveId, designator: op.designator }), op.type)
      reads.push(op)
    } else {
      checked(await eda.sch_SourcePrimitiveWire.add({ ...address, line: op.line, net: op.net }), op.type)
    }
  }
  for (const { primitiveId, type } of reads) {
    let res = await components.get({ ...address, primitiveId })
    for (let retry = 0; res?.ok !== true && retry < 2; retry++) {
      await new Promise(r => setTimeout(r, 400))
      res = await components.get({ ...address, primitiveId })
    }
    checked(res, type)
  }
  if (eda.dmt_EditorControl?.openDocument) {
    const tabId = await eda.dmt_EditorControl.openDocument(page.uuid)
    if (eda.dmt_EditorControl.waitForDocumentReady &&
        await eda.dmt_EditorControl.waitForDocumentReady(tabId || page.uuid, 15000) !== true)
      throw new Error('图页未就绪')
  }
  if (await eda.sch_Document.save() !== true) throw new Error('保存失败')
  return { saved: true, count: operations.length, ...address }
}

export function compileModule(manifest, expected) {
  if (!valid(manifestSchema, manifest)) throw new Error('模块清单格式错误')
  return 'return await (' + apply.toString() + ')(eda, ' + JSON.stringify(manifest.pageUuid) +
    ', ' + JSON.stringify(manifest.operations) + ', ' + JSON.stringify(expected) + ')'
}

export async function batch_apply_module(manifest, options = {}) {
  if (!valid(manifestSchema, manifest)) throw new Error('模块清单格式错误')
  const { projectPath } = await projectInfo(manifest.projectPath)
  return withProjectLock(projectPath, async () => {
    const checks = await preflightCheck(projectPath, options)
    const code = compileModule(manifest, await expectedProject(projectPath))
    const report = { ...checks, module: manifest.module, count: manifest.operations.length,
      dryRun: Boolean(options.dryRun), saved: false }
    const file = join(checks.snapshot.snapshotDir, 'module.js')
    await writeFile(file, code, { flag: 'wx' })
    if (options.dryRun) return report
    const pending = projectPath + '.turbo.pending'
    await writeFile(pending, checks.snapshot.snapshotId, { flag: 'wx' })
    const run = options.run ?? query
    const snapshotId = checks.snapshot.snapshotId
    function confirm(result) {
      if (result?.saved === false) throw Object.assign(new Error('确认保存失败'), { confirmedFailure: true })
      if (result?.saved !== true || result.count !== report.count) throw new Error('未收到完整保存确认')
    }
    await withRetryAndBreaker(async () => {
      confirm(await run('invoke', '--code-file', file, '--session', checks.sessionId))
    }, {
      projectPath, snapshotId, snapshotDir: checks.snapshot.snapshotDir, sleep: options.sleep, doctorFn: options.doctorFn,
      async verify() {
        const id = await sessionFor(projectPath, run, { ...options, forceRefresh: true })
        if (id !== checks.sessionId) throw Object.assign(new Error('会话已改变'), { confirmedFailure: true })
        // 连接恢复不能证明本次模块已保存。只有绑定这次快照的回执才可解除待核实状态。
        const receipt = await options.verifyFn?.({ projectPath, snapshotId, sessionId: id })
        if (receipt?.snapshotId !== snapshotId) throw new Error('连接恢复，写入结果仍未知')
        confirm(receipt)
      }
    })
    await rm(pending)
    return { ...report, saved: true }
  })
}
