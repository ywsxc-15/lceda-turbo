import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function sample(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'turbo-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const projectPath = join(cwd, '样本 A.eprj3')
  await writeFile(projectPath, 'abc')
  const manifest = {
    projectPath, module: '电源', pageUuid: 'page',
    operations: [
      { type: 'place', libraryUuid: 'lib', name: 'Cap', uuid: 'device', x: 10, y: 20 },
      { type: 'modify', primitiveId: 'id', designator: 'C1' },
      { type: 'wire', line: [0, 0, 10, 0], net: 'GND' }
    ]
  }
  return { cwd, projectPath, manifest, options: { snapshotRoot: join(cwd, 'snapshots'),
    sessionRoot: join(cwd, 'sessions'), indexRoot: join(cwd, 'index'), sleep: () => {}, doctorFn: () => ({ results: [] }) } }
}
