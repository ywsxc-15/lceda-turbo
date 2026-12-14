import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const identifier = /^[A-Za-z0-9_.:-]{1,96}$/
const attribute = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/
const string = (v, limit = 256) => typeof v === 'string' && v.length > 0 && v.length <= limit && !/[\x00-\x1f\x7f]/.test(v)
const own = (v, k) => Object.hasOwn(v, k)
function check(v, keys, where) {
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
    keys.some(k => !own(v, k)) || Object.keys(v).some(k => !keys.includes(k))) {
    throw new Error(where + '：缺少字段或包含未知字段')
  }
}
function id(v) { return typeof v === 'string' && identifier.test(v) }

export function planBatch(input) {
  check(input, ['version', 'operations'], '清单')
  if (input.version !== 1 || !Array.isArray(input.operations) ||
      input.operations.length < 1 || input.operations.length > 200) throw new Error('需要版本 1 和 1 至 200 条操作')

  const placements = new Set(), pins = new Map(), properties = new Set(), refs = new Set(), nets = new Set()
  const operations = input.operations.map((o, i) => {
    const at = '操作 ' + (i + 1)
    if (!id(o?.ref)) throw new Error(at + '：无效位号')
    refs.add(o.ref)
    switch (o.op) {
      case 'place':
        check(o, ['op', 'ref', 'part', 'x', 'y'], at)
        if (!string(o.part) || !Number.isFinite(o.x) || !Number.isFinite(o.y) ||
          Math.abs(o.x) > 1e7 || Math.abs(o.y) > 1e7 || placements.has(o.ref)) {
          throw new Error(at + '：无效放置参数或重复位号')
        }
        placements.add(o.ref)
        return { op: o.op, ref: o.ref, part: o.part, x: o.x, y: o.y }
      case 'connect': {
        check(o, ['op', 'ref', 'pin', 'net'], at)
        if (!id(o.pin) || !string(o.net)) throw new Error(at + '：无效引脚或网络')
        const key = JSON.stringify([o.ref, o.pin])
        if (pins.has(key)) throw new Error(at + '：同一引脚重复指定网络')
        pins.set(key, o.net)
        nets.add(o.net)
        return { op: o.op, ref: o.ref, pin: o.pin, net: o.net }
      }
      case 'set_property': {
        check(o, ['op', 'ref', 'key', 'value'], at)
        const key = JSON.stringify([o.ref, o.key])
        if (typeof o.key !== 'string' || !attribute.test(o.key) ||
          ['constructor', 'prototype'].includes(o.key) || !string(o.value) || properties.has(key)) {
          throw new Error(at + '：无效属性或重复指定属性')
        }
        properties.add(key)
        return { op: o.op, ref: o.ref, key: o.key, value: o.value }
      }
      default: throw new Error(at + '：不支持的操作类型')
    }
  })
  const placed = new Set()
  for (const o of operations) {
    if (o.op === 'place') placed.add(o.ref)
    else if (placements.has(o.ref) && !placed.has(o.ref)) throw new Error('新器件必须先放置再修改：' + o.ref)
    Object.freeze(o)
  }
  const digest = createHash('sha256').update(JSON.stringify({ version: 1, operations })).digest('hex')
  return Object.freeze({ version: 1, id: digest, operations: Object.freeze(operations),
    affected: Object.freeze({ designators: Object.freeze([...refs].sort()), nets: Object.freeze([...nets].sort()) }) })
}

async function bounded(fn, timeoutMs) {
  const controller = new AbortController()
  let timer
  try {
    return await Promise.race([
      new Promise((_, reject) => { timer = setTimeout(() => {
        reject(new Error('适配器操作超时'))
        controller.abort()
      }, timeoutMs) }),
      Promise.resolve().then(() => fn(controller.signal))
    ])
  } finally { clearTimeout(timer) }
}

// 适配器必须绑定同一已确认的工作副本，并以只读方式核验结果。
// journal 必须位于该工作副本的固定事务目录，不能为重试生成新名字。
export async function executeBatch(input, { adapter, journal, target, timeoutMs = 15000,
  delays = [2000, 3000, 5000], wait = sleep }) {
  const plan = planBatch(input)
  if (!string(target, 4096) || !journal) throw new Error('必须提供已确认的目标和固定事务日志')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 ||
      !Array.isArray(delays) || delays.length > 3 ||
      delays.some(n => !Number.isSafeInteger(n) || n < 0 || n > 5000)) throw new Error('无效的超时或重试设置')
  for (const method of ['prepare', 'submit', 'inspect', 'save']) {
    if (typeof adapter?.[method] !== 'function') throw new Error('适配器缺少 ' + method)
  }
  const log = await open(journal, 'wx', 0o600)
  const record = async (state, details = {}) => {
    await log.appendFile(JSON.stringify({ state, id: plan.id, time: new Date().toISOString(), ...details }) + '\n')
    await log.sync()
  }
  const invoke = (method, details = {}) => bounded(signal => adapter[method]({
    target, plan, signal, ...details
  }), timeoutMs)
  const result = status => ({ status, id: plan.id, affected: plan.affected })
  async function verify(phase, snapshotId) {
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      if (attempt > 0) await wait(delays[attempt - 1])
      let current
      try { current = await invoke('inspect', { phase, snapshotId }) } catch {}
      const confirmed = current?.target === target && current?.id === plan.id &&
        current?.settled === true && current?.matches === true &&
        (phase !== 'save' || current?.persisted === true)
      await record(confirmed ? phase + '-verified' : phase + '-unverified', { attempt })
      if (confirmed) return true
    }
    return false
  }

  try {
    await record('claimed', { target })
    let prepared
    try { prepared = await invoke('prepare') } catch {
      await record('prepare-failed')
      return result('prepare-failed')
    }
    if (prepared?.target !== target || prepared?.ready !== true || !string(prepared.snapshotId)) {
      await record('prepare-refused')
      return result('prepare-refused')
    }
    const { snapshotId } = prepared
    await record('submit-started', { snapshotId })
    try { await invoke('submit', { snapshotId }) } catch { await record('submit-unknown') }
    if (!await verify('submit', snapshotId)) {
      await record('submit-unresolved')
      return result('submit-unresolved')
    }

    await record('save-started')
    try { await invoke('save', { snapshotId }) } catch { await record('save-unknown') }
    if (!await verify('save', snapshotId)) {
      await record('save-unresolved')
      return result('save-unresolved')
    }
    await record('complete')
    return result('complete')
  } finally { await log.close() }
}
