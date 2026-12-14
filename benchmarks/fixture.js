// 仅供离线基准的 CLI 子进程。每次调用从磁盘重新加载图页。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [root, command, ...args] = process.argv.slice(2)
const file = id => join(root, 'sch', id + '.json')
const load = id => JSON.parse(readFileSync(file(id), 'utf8'))
async function dispatch() {
  if (command === 'doctor') return { connected: true, versionMatch: true }
  if (command === 'session') {
    assert.deepEqual(args, ['list'])
    return [{ status: 'alive', sessionId: '7', path: join(root, 'Demo60.eprj3') }]
  }
  assert.equal(command, 'invoke')
  const [flag, script, ...session] = args
  assert.deepEqual(session, ['--session', '7'])
  if (flag === '--full') return [load('P1'), load('P2')]
  assert.equal(flag, '--code-file')
  const page = load('P1')
  const ok = value => ({ ok: true, value })
  function address({ projectId, schematicName, pageName, ...fields }) {
    assert.deepEqual([projectId, schematicName, pageName], ['demo', 'Schematic1', 'P1'])
    return fields
  }
  function find(input) {
    const { primitiveId } = address(input)
    const item = page.components.find(c => c.primitiveId === primitiveId)
    assert.ok(item)
    return item
  }
  let saves = 0
  const eda = {
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'demo' }) },
    dmt_Schematic: {
      getAllSchematicPagesInfo: () => ['P1', 'P2'].map(name => ({ name, uuid: name, parentSchematicUuid: 'sch' })),
      getSchematicInfo(id) { assert.equal(id, 'sch'); return { name: 'Schematic1' } }
    },
    sch_SourcePrimitiveComponent: {
      add(input) {
        const fields = address(input)
        const primitiveId = 'cap-' + fields.designator
        page.components.push({ ...fields, primitiveId })
        return ok({ primitiveId })
      },
      update(input) { find(input).designator = input.designator; return ok(true) },
      get(input) { return ok(find(input)) }
    },
    sch_SourcePrimitiveWire: {
      add(input) {
        page.wires.push({ ...address(input), primitiveId: 'w' + page.wires.length })
        return ok(true)
      }
    },
    sch_Document: {
      save() {
        saves++
        writeFileSync(file('P1'), JSON.stringify(page))
        return true
      }
    }
  }
  const AsyncFunction = (async () => {}).constructor
  const result = await new AsyncFunction('eda', readFileSync(script, 'utf8'))(eda)
  assert.equal(saves, 1)
  return result
}
console.log(JSON.stringify({ ok: true, value: await dispatch() }))
