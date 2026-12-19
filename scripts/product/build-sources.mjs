import './require-macos.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const destination = fileURLToPath(new URL('../../.local/artifacts/', import.meta.url))
const alcor = fileURLToPath(new URL('../../', import.meta.url))
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run this command with npm run product:sources:pack.')
mkdirSync(destination, { recursive: true })
const { sources } = JSON.parse(readFileSync(new URL('../../product/source-releases.lock.json', import.meta.url), 'utf8'))
for (const { repo, version, sourceSha256 } of sources) {
  const directory = join(alcor, repo === 'dsh-email' ? 'legacy' : '..', repo, 'plugin')
  const source = JSON.parse(readFileSync(repo === 'dsh-email' ? join(alcor,'packages/dsh-alcor-mail/source-lock.json') : join(directory, 'source-lock.json'), 'utf8'))
  if (source.repo !== repo || source.version !== version || source.sourceSha256 !== sourceSha256) {
    throw new Error(`${repo} differs from Alcor's verified MCP source.`)
  }
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  const args = manifest.scripts?.['pack:local'] ? ['run', 'pack:local', '--', destination] : ['pack', '--pack-destination', destination]
  execFileSync(process.execPath, [npm, ...args], {
    cwd: directory, env: { ...process.env, ALCOR_SOURCE: alcor }, stdio: 'inherit',
  })
}
