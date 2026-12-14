import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { doctor } from './doctor.js'

const delays = [2000, 3000, 5000]

function openError(report) {
  return Object.assign(new Error(report.message), { code: 'CIRCUIT_OPEN', report })
}

// 在工程锁内调用。先持久化 OPEN，再诊断，诊断失败也不能恢复写入。
export async function circuitStatus(projectPath) {
  try {
    const report = JSON.parse(await readFile(projectPath + '.turbo.circuit.json', 'utf8'))
    if (report.state !== 'OPEN' || report.projectPath !== projectPath) throw new Error('熔断记录异常')
    return report
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { state: 'CLOSED', projectPath }
  }
}

export async function guardWrites(projectPath, resetId) {
  const report = await circuitStatus(projectPath)
  if (resetId === undefined) {
    if (report.state === 'OPEN') throw openError(report)
    return
  }
  if (report.state !== 'OPEN' || !resetId || resetId !== report.snapshotId)
    throw new Error('请人工确认工程状态并提供对应熔断快照 ID')
  const dir = report.snapshotDir ?? join('.turbo', 'snapshots', resetId)
  if (!(await lstat(dir).catch(() => null))?.isDirectory())
    throw new Error('快照缺失，无法回滚，保留熔断状态')
  const pending = projectPath + '.turbo.pending'
  try {
    if (await readFile(pending, 'utf8') !== resetId) throw new Error('待核实标记与熔断快照不符')
    await rm(pending)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await rm(projectPath + '.turbo.circuit.json')
}

// 默认仅适用于只读操作。写操作必须提供 verify，首次失败后只调用它。
export async function withRetryAndBreaker(operation, options = {}) {
  const { sleep = setTimeout, verify, projectPath, snapshotId, doctorFn = doctor } = options
  if (verify) {
    if (typeof verify !== 'function' || !projectPath || !snapshotId) throw new Error('缺少写入核验参数')
    await guardWrites(projectPath)
  }
  const attempts = []
  let lastError
  for (const delay of [0, ...delays]) {
    if (delay) await sleep(delay)
    const check = delay > 0 && verify
    try {
      return await (check || operation)()
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      attempts.push({ delay, action: check ? 'verify' : verify ? 'write' : 'read', error: lastError.message })
      if (lastError.confirmedFailure) break
    }
  }
  if (!verify) throw Object.assign(lastError, { attempts })
  const report = {
    state: 'OPEN', projectPath, snapshotId, snapshotDir: options.snapshotDir, attempts, openedAt: new Date().toISOString(),
    message: attempts[0].error + '，结果待核实，禁止重放。快照 ' + snapshotId,
    recovery: '停止写入，检查诊断和差异。人工确认无在途任务并关闭工程后，用 circuit-reset ' + JSON.stringify(projectPath) + ' --confirm ' +
      snapshotId + ' 解除，必要时执行 rollback ' + snapshotId
  }
  const file = projectPath + '.turbo.circuit.json'
  await writeFile(file, JSON.stringify(report), { flag: 'wx' })
  try {
    report.doctor = await doctorFn()
  } catch (error) {
    report.doctor = { error: error.message }
  }
  await writeFile(file, JSON.stringify(report))
  throw openError(report)
}
