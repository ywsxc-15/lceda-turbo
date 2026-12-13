import { execFileSync } from 'node:child_process'

export function windowsProxy() {
  if (process.platform !== 'win32') return {}
  try {
    const data = execFileSync('reg.exe', ['query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    ], { encoding: 'utf8', windowsHide: true, timeout: 600 })
    const read = key => data.match(new RegExp('^\\s*' + key + '\\s+REG_\\w+\\s+(.+)$', 'im'))?.[1].trim()
    return {
      enabled: Number(read('ProxyEnable')) === 1,
      server: read('ProxyServer'), bypass: read('ProxyOverride'),
      pac: Boolean(read('AutoConfigURL'))
    }
  } catch {
    return { unavailable: true }
  }
}

function bypass(host, list = '', windows = false) {
  return list.toLowerCase().split(/[;,\s]+/).some(item => {
    const name = item.replace(/:443$/, '')
    if (!name || name.includes(':')) return false
    if (name === '*' || name === host) return true
    if (!windows && host.endsWith('.' + name.replace(/^\./, ''))) return true
    if (!windows && name === '.' + host) return true
    return name.startsWith('*.') && host.endsWith(name.slice(1))
  })
}

export function route(host, env, system) {
  const vars = Object.fromEntries(Object.entries(env).map(([key, v]) => [key.toLowerCase(), v]))
  const key = ['https_proxy', 'all_proxy', 'http_proxy'].find(k => vars[k]?.trim())
  if (bypass(host, vars.no_proxy)) return { source: 'NO_PROXY' }
  if (key) return { source: key.toUpperCase(), proxy: vars[key].trim() }
  if (system.enabled && bypass(host, system.bypass, true)) return { source: 'ProxyOverride' }
  if (system.pac || system.unavailable) return { source: system.pac ? 'PAC' : '注册表不可读', unknown: true }
  if (!system.enabled) return { source: '直连' }
  const server = system.server?.trim()
  if (!server) return { source: '系统代理配置缺失', unknown: true }
  const proxy = /^(https?|ftp|socks)=/i.test(server)
    ? server.split(';').find(s => /^https=/i.test(s.trim()))?.trim().slice(6)
    : server
  return proxy ? { source: 'Windows', proxy } : { source: '无 HTTPS 代理' }
}
