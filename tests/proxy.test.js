import test from 'node:test'
import assert from 'node:assert/strict'
import { route } from '../src/proxy.js'

const sys = { enabled: true, server: 'http=a:80;https=b:8080', bypass: '*.oshwhub.com;szlcsc.com' }
test('按协议选择 Windows 手动代理及例外', () => {
  assert.equal(route('lceda.cn', {}, sys).proxy, 'b:8080')
  assert.equal(route('a.oshwhub.com', {}, sys).source, 'ProxyOverride')
  assert.equal(route('szlcsc.com', {}, sys).proxy, undefined)
  assert.equal(route('lceda.cn', {}, { enabled: false, server: 'a' }).proxy, undefined)
})
test('环境变量优先并按域名边界处理 NO_PROXY', () => {
  const env = { https_proxy: 'p', HTTP_PROXY: 'h', ALL_PROXY: 'a', NO_PROXY: '.lceda.cn,example.com' }
  assert.equal(route('pro.lceda.cn', env, sys).proxy, undefined)
  assert.equal(route('lceda.cn', env, sys).proxy, undefined)
  assert.equal(route('xlceda.cn', env, sys).proxy, 'p')
  assert.equal(route('szlcsc.com', env, sys).proxy, 'p')
})
test('PAC 与读取失败不能假设直连', () => {
  for (const system of [{ pac: true }, { unavailable: true }])
    assert.equal(route('lceda.cn', {}, system).unknown, true)
})
