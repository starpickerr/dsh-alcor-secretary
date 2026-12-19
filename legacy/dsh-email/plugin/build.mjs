import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildRuntime } from '../../../packages/dsh-alcor-mail/build-runtime.mjs'

const directory = import.meta.dirname
const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
const mode = process.argv[2]
if (mode && mode !== 'platform') throw Error('Expected platform')
const destination = resolve(process.argv[3] ?? directory)
const target = `${process.platform}-${process.arch}`
const stage = await mkdtemp(join(tmpdir(), 'legacy-mail-'))
try {
  const output = mode ? join(stage, 'package') : directory
  await buildRuntime(join(output,'server'))
  if (!mode) await import('./build-client.mjs')
  if (mode === 'platform') {
    const packed = {
      name: `${manifest.name}-${target}`, version: manifest.version,
      os: [process.platform], cpu: [process.arch], license: manifest.license,
      repository: manifest.repository, publishConfig: { access: 'public' },
    }
    for (const entry of ['THIRD_PARTY_NOTICES.md', 'DSH-LICENSE.txt']) {
      await cp(join(directory, entry), join(output, entry))
    }
    await writeFile(join(output, 'package.json'), JSON.stringify(packed, null, 2) + '\n')
    await mkdir(destination, { recursive: true })
    execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', destination],
      { cwd: output, stdio: 'inherit' })
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
