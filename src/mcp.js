import { createInterface } from 'node:readline'
import { doctor, maxTimeout } from './doctor.js'
import { createSnapshot, rollbackSnapshot } from './snapshot.js'
import { batch_apply_module, manifestSchema, nonempty, object, valid } from './batch.js'

const tools = [
  {
    name: 'lceda_doctor', description: '诊断五个域名的代理路径与直连状态',
    inputSchema: object({ timeoutMs: { type: 'integer', minimum: 1, maximum: maxTimeout, default: 4250 } }, []),
    call: doctor
  },
  {
    name: 'lceda_snapshot', description: '为本地 .eprj3 文件或目录创建并校验快照',
    inputSchema: object({ projectPath: nonempty }),
    call: args => createSnapshot(args.projectPath)
  },
  {
    name: 'lceda_rollback', description: '覆盖恢复本地工程，需先关闭工程并确认写入已停止',
    inputSchema: object({ snapshotId: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
    call: args => rollbackSnapshot(args.snapshotId)
  },
  {
    name: 'lceda_batch_apply_module', description: '批量编辑当前原理图页。默认预演，明确传 dryRun=false 才写入',
    inputSchema: object({ manifest: manifestSchema, dryRun: { type: 'boolean', default: true } }, ['manifest']),
    call: args => batch_apply_module(args.manifest, { dryRun: args.dryRun ?? true })
  }
]

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const failure = (code, message) => ({ error: { code, message } })

async function dispatch(method, params) {
  if (method === 'initialize') return { result: {
    protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
    capabilities: { tools: {} }, serverInfo: { name: 'lceda-turbo', version: '0.0.0' }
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
    return { result: { isError: true, content: [{ type: 'text', text: error.message }] } }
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
