import { execFile } from 'node:child_process'
import { route, windowsProxy } from './proxy.js'

export const hosts = ['lceda.cn', 'pro.lceda.cn', 'oshwhub.com', 'szlcsc.com', 'passport.jlc.com']
const reasons = {
  5: '代理解析失败', 6: '域名解析失败', 7: '连接失败', 28: '超时',
  35: 'TLS 握手失败', 56: '接收或隧道失败', 60: '证书验证失败', ENOENT: '未找到 curl'
}

export function probe(host, proxy, timeout = 3200) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$/i.test(k)))
  if (proxy) env.https_proxy = proxy
  const args = ['-q', '-s', '--head', '--max-time', String(timeout / 1000),
    '--output', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '--write-out', '%{http_code} %{http_connect} %{time_total}', 'https://' + host + '/']
  if (!proxy) args.splice(1, 0, '--noproxy', '*')
  return new Promise(resolve => {
    execFile(process.platform === 'win32' ? 'curl.exe' : 'curl', args,
      { env, windowsHide: true, timeout: timeout + 150 }, (err, stdout) => {
        const [status, tunnel, elapsed] = stdout.trim().split(' ').map(Number)
        const code = err?.killed ? 28 : err?.code
        resolve({
          status: status || null, tunnel: tunnel || null,
          ms: Number.isFinite(elapsed) ? Math.round(elapsed * 1000) : null,
          error: err ? reasons[code] || 'curl ' + code : null
        })
      })
  })
}

export function diagnose(current, direct, path) {
  const ok = r => !r.error && r.status >= 200 && r.status < 400
  if (path.unknown) return '当前路径未知'
  if (!path.proxy) return ok(current) ? '当前已直连' : '直连异常'
  if (!ok(direct)) return ok(current) ? '直连异常' : '双路径异常'
  if (!ok(current)) return '疑似代理拦截或故障'
  if (current.ms >= direct.ms * 2 && current.ms - direct.ms >= 300) return '疑似代理绕路'
  return '正常'
}

export function rules(domains) {
  return {
    mihomo: domains.map(host => '- DOMAIN,' + host + ',DIRECT').join('\n'),
    windows: domains.join(';'),
    noProxy: domains.join(',')
  }
}

export const maxTimeout = 2147483647 - 150
export async function doctor({ timeoutMs = 3600, probeFn = probe, env = process.env, system } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeout)
    throw new RangeError('timeoutMs 必须是有效的正整数')
  const start = performance.now()
  system ??= windowsProxy()
  const remaining = () => Math.max(1, Math.floor(timeoutMs - (performance.now() - start)))
  const results = await Promise.all(hosts.map(async host => {
    const path = route(host, env, system)
    const [direct, current] = await Promise.all([
      probeFn(host, undefined, remaining()),
      path.unknown ? null : probeFn(host, path.proxy, remaining())
    ])
    return { host, source: path.source, current, direct, diagnosis: diagnose(current, direct, path) }
  }))
  const affected = results.filter(r => r.diagnosis.startsWith('疑似')).map(r => r.host)
  return {
    timeoutMs, elapsedMs: Math.round(performance.now() - start),
    system: { enabled: system.enabled, pac: system.pac, unavailable: Boolean(system.unavailable) },
    results, affected, rules: affected.length ? rules(affected) : null
  }
}
