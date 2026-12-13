import { execFileSync } from 'node:child_process'

const cli = process.env.LCEDA_CLI || 'lceda-pro'
function run(...args) {
  return execFileSync(cli, args, {
    encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
  }).trim()
}
function query(...args) {
  const result = JSON.parse(run(...args))
  if (!result.ok) throw new Error(result.error?.code || 'CLI 查询失败')
  return result.value
}

try {
  const version = run('--help').split(/\r?\n/)[0]
  const { connected, bridgeVersion, versionMatch } = query('doctor')
  console.log({ version, connected, bridgeVersion, versionMatch })
  if (!connected || !versionMatch) throw new Error('请检查编辑器连接与版本')
  const sessions = query('session', 'list').filter(s => s.status === 'alive')
  console.log('活动会话数', sessions.length)
  if (sessions.length === 1) {
    const index = query('functions', '--session', String(sessions[0].sessionId))
    console.log('扩展索引', Array.isArray(index) ? index.length : Object.keys(index))
  }
  for (const term of ['SCH_Source', 'PCB_Source', 'getCurrentProjectInfo']) {
    console.log(term, query('doc', 'api', '--search', term).total)
  }
} catch (error) {
  console.error('探测失败', error.code ?? error.message)
  process.exitCode = 1
}
