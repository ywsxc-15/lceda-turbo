import { createInterface } from 'node:readline'
import { doctor, maxTimeout } from './doctor.js'
import { createSnapshot, rollbackSnapshot } from './snapshot.js'
import { batch_apply_module, manifestSchema, nonempty, object, valid } from './batch.js'
import { diff_since_snapshot, query_designators, query_region } from './index.js'

const snapshot = object({ snapshotId: { type: 'string', pattern: '^[a-f0-9]{64}$' } })
const live = { type: 'boolean', default: false }
const number = { type: 'number' }
const region = object({ minX: number, minY: number, maxX: number, maxY: number, pageUuid: nonempty },
  ['minX', 'minY', 'maxX', 'maxY'])
const annotations = { readOnlyHint: true }

const tools = [
  {
    name: 'lceda_doctor', description: '诊断五个域名的代理路径与直连状态',
    inputSchema: object({ timeoutMs: { type: 'integer', minimum: 1, maximum: maxTimeout, default: 3600 } }, []),
    call: doctor
  },
  {
    name: 'lceda_snapshot', description: '为本地工程根目录或独立 .eprj3 创建并校验快照',
    inputSchema: object({ projectPath: nonempty }),
    call: args => createSnapshot(args.projectPath)
  },
  {
    name: 'lceda_rollback', description: '覆盖恢复本地工程，需先关闭工程并确认写入已停止',
    inputSchema: snapshot,
    call: args => rollbackSnapshot(args.snapshotId)
  },
  {
    name: 'lceda_batch_apply_module', description: '批量编辑指定原理图页。默认预演，明确传 dryRun=false 才写入',
    inputSchema: object({ manifest: manifestSchema, sessionId: nonempty, dryRun: { type: 'boolean', default: true } }, ['manifest']),
    call: args => batch_apply_module(args.manifest, { sessionId: args.sessionId, dryRun: args.dryRun ?? true })
  },
  {
    name: 'lceda_query_designators', description: '按位号查询器件与网络，live 刷新活动页', annotations,
    inputSchema: object({ projectPath: nonempty, designators: { type: 'array', minItems: 1, items: nonempty }, live, sessionId: nonempty, targetPageUuid: nonempty },
      ['projectPath', 'designators']),
    call: args => query_designators(args.projectPath, args.designators, { live: args.live, sessionId: args.sessionId, targetPageUuid: args.targetPageUuid })
  },
  {
    name: 'lceda_query_region', description: '查询矩形内器件与相交导线，live 刷新活动页', annotations,
    inputSchema: object({ projectPath: nonempty, region, live, sessionId: nonempty, targetPageUuid: nonempty }, ['projectPath', 'region']),
    call: args => query_region(args.projectPath, args.region, { live: args.live, sessionId: args.sessionId, targetPageUuid: args.targetPageUuid })
  },
  {
    name: 'lceda_diff_since_snapshot', description: '比较快照与本地工程的文件哈希和可解析图元', annotations,
    inputSchema: snapshot,
    call: args => diff_since_snapshot(args.snapshotId)
  }
]

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const failure = (code, message) => ({ error: { code, message } })

async function dispatch(method, params) {
  if (method === 'initialize') return { result: {
    protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
    capabilities: { tools: {} }, serverInfo: { name: 'lceda-turbo', version: '0.1.0' }
  } }
  if (method === 'ping') return { result: {} }
  if (method === 'tools/list') return { result: { tools: tools.map(({ call, ...schema }) => schema) } }
  if (method !== 'tools/call') return failure(-32601, '未知方法')
  const tool = tools.find(t => t.name === params.name)
  const args = params.arguments === undefined ? {} : params.arguments
  if (!tool || !valid(tool.inputSchema, args)) return failure(-32602, '未知工具或参数错误')
  try {
    const text = JSON.stringify(await tool.call(args))
    return { result: { content: [{ type: 'text', text }] } }
  } catch (error) {
    const text = error.report ? JSON.stringify({ code: error.code, ...error.report }) : error.message
    return { result: { isError: true, content: [{ type: 'text', text }] } }
  }
}

export async function serve() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  const send = (id, frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...frame }) + '\n')
  for await (const line of lines) {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      send(null, failure(-32700, 'JSON 解析失败'))
      continue
    }
    if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
        ('id' in request && !['number', 'string'].includes(typeof request.id))) {
      send(null, failure(-32600, '无效请求'))
      continue
    }
    // 通知（含 notifications/initialized）不回应，也不执行无 ID 的工具调用。
    if (!('id' in request)) continue
    const { id, method, params = {} } = request
    if (!params || typeof params !== 'object' || Array.isArray(params))
      send(id, failure(-32602, '参数必须是对象'))
    else send(id, await dispatch(method, params))
  }
}
