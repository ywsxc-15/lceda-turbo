import { execFileSync } from 'node:child_process'
import { realpath, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { createSnapshot, projectInfo, withProjectLock } from './snapshot.js'
import { withRetryAndBreaker } from './breaker.js'

export function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false }
}
export const nonempty = { type: 'string', pattern: '\\S' }
const number = { type: 'number' }
export const manifestSchema = object({
  projectPath: nonempty, module: nonempty, pageUuid: nonempty,
  operations: { type: 'array', minItems: 1, items: { oneOf: [
    object({ type: { const: 'place' }, libraryUuid: nonempty, uuid: nonempty, x: number, y: number }),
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
    throw new Error(failure.error?.code || 'CLI 异常退出')
  }
  const result = JSON.parse(output)
  if (result.ok !== true) throw new Error(result.error?.code || 'CLI 查询失败')
  return result.value
}

export async function sessionFor(projectPath, run) {
  const status = await run('doctor')
  if (status.connected !== true || status.versionMatch !== true) throw new Error('请检查编辑器连接与版本')
  const matches = []
  for (const s of await run('session', 'list')) {
    if (s.status === 'alive' && s.path && isAbsolute(s.path) && await realpath(s.path) === projectPath)
      matches.push(s)
  }
  if (matches.length !== 1 || matches[0].sessionId == null || !String(matches[0].sessionId).trim())
    throw new Error('目标工程没有唯一匹配的活动会话')
  return String(matches[0].sessionId)
}

export async function preflightCheck(path, options = {}) {
  const { projectPath } = await projectInfo(path)
  const sessionId = options.dryRun ? null : await withRetryAndBreaker(
    () => sessionFor(projectPath, options.run ?? query), { sleep: options.sleep })
  const snapshot = await createSnapshot(projectPath, options)
  return {
    projectPath, sessionId, connection: sessionId ? 'connected' : 'skipped', snapshot,
    manualChecks: ['动态铺铜实时重建', '实时 DRC'].map(setting => ({ setting, status: 'unknown',
      action: '请在编辑器中人工确认，当前原理图接口无法可靠读取' }))
  }
}

// 仅将受控函数体和 JSON 数据写入 invoke 载荷。
async function apply(eda, pageUuid, operations) {
  async function checkPage() {
    const page = await eda.dmt_SelectControl.getCurrentDocumentInfo()
    if (page?.documentType !== 1 || page.uuid !== pageUuid) throw new Error('当前原理图页不匹配')
  }
  for (const op of operations) {
    await checkPage()
    let result
    if (op.type === 'place')
      result = await eda.sch_PrimitiveComponent.create({ libraryUuid: op.libraryUuid, uuid: op.uuid }, op.x, op.y)
    if (op.type === 'modify')
      result = await eda.sch_PrimitiveComponent.modify(op.primitiveId, { designator: op.designator })
    if (op.type === 'wire') result = await eda.sch_PrimitiveWire.create(op.line, op.net)
    if (!result) throw new Error(op.type + ' 操作失败')
  }
  await checkPage()
  if (await eda.sch_Document.save() !== true) throw new Error('保存失败')
  if (eda.sch_Document.waitForAllDocsConsistent && !(await eda.sch_Document.waitForAllDocsConsistent()).ok)
    throw new Error('等待文档一致性失败')
  return { saved: true, count: operations.length }
}

export function compileModule(manifest) {
  if (!valid(manifestSchema, manifest)) throw new Error('模块清单格式错误')
  return 'return await (' + apply.toString() + ')(eda, ' + JSON.stringify(manifest.pageUuid) +
    ', ' + JSON.stringify(manifest.operations) + ')'
}

export async function batch_apply_module(manifest, options = {}) {
  const code = compileModule(manifest)
  const { projectPath } = await projectInfo(manifest.projectPath)
  return withProjectLock(projectPath, async () => {
    const checks = await preflightCheck(projectPath, options)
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
      projectPath, snapshotId, sleep: options.sleep, doctorFn: options.doctorFn,
      async verify() {
        const id = await sessionFor(projectPath, run)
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
