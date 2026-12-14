import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnose, rules, probe, doctor } from '../src/doctor.js'

test('共享超时预算必须是定时器可接受的正整数', async () => {
  for (const timeoutMs of [0, -1, 1.2, Infinity, 2147483647, '8000'])
    await assert.rejects(doctor({ timeoutMs }), RangeError)
})

const ok = { status: 302, ms: 100 }
const fail = { error: '超时', status: null }
const path = { proxy: 'p' }
test('仅直连成功且代理异常时建议绕过', () => {
  assert.match(diagnose(fail, ok, path), /拦截/)
  assert.match(diagnose({ status: 403 }, ok, path), /拦截/)
  assert.equal(diagnose(fail, fail, path), '双路径异常')
  assert.equal(diagnose(ok, fail, path), '直连异常')
  assert.equal(diagnose(null, ok, { unknown: true }), '当前路径未知')
})
test('绕路判定需要同时满足相对和绝对阈值', () => {
  assert.equal(diagnose({ ...ok, ms: 399 }, ok, path), '正常')
  assert.match(diagnose({ ...ok, ms: 400 }, ok, path), /绕路/)
  assert.equal(diagnose({ ...ok, ms: 900 }, { ...ok, ms: 600 }, path), '正常')
})
test('输出精确域名规则', () => {
  assert.deepEqual(rules(['lceda.cn','pro.lceda.cn']), {
    mihomo: '- DOMAIN,lceda.cn,DIRECT\n- DOMAIN,pro.lceda.cn,DIRECT',
    windows: 'lceda.cn;pro.lceda.cn', noProxy: 'lceda.cn,pro.lceda.cn'
  })
})
test('本机关闭端口产生真实失败且不输出代理认证信息', async () => {
  const r = await probe('lceda.cn', 'http://sample:example@127.0.0.1:1', 350)
  assert.match(r.error, /连接失败|超时/)
  assert.doesNotMatch(JSON.stringify(r), /sample|example/)
})
