import '../../scripts/product/require-macos.mjs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const repo = import.meta.dirname
const target = 'darwin-arm64'

// The legacy packaging fixture uses this exact service, not another copy.
export async function buildRuntime(server) {
  const source = JSON.parse(await readFile(join(repo, 'source-lock.json'), 'utf8'))
  const files = ['mcp_server.py', 'pyproject.toml', ...(await readdir(join(repo, source.module)))
    .filter(name => /\.(py|json|sql)$/.test(name)).map(name => source.module + '/' + name)].sort()
  const sha256 = data => createHash('sha256').update(data).digest('hex')
  const identity = (await Promise.all(files.map(async name => {
    const content = await readFile(join(repo, name), 'utf8')
    return name + '\0' + sha256(content.replace(/\r\n/g, '\n')) + '\n'
  }))).join('')
  if (sha256(identity) !== source.sourceSha256) throw new Error('The service sources differ from source-lock.json.')
  const venvPython = join(repo, '.venv', 'bin', 'python')
  const condaPython = process.env.CONDA_PREFIX && join(process.env.CONDA_PREFIX, 'bin', 'python')
  const python = process.env.DSH_SOURCE_PYTHON || (existsSync(venvPython) ? venvPython : condaPython || 'python3')
  const metadata = JSON.parse(execFileSync(python, ['-B', '-c', `
import importlib.metadata as metadata, json, sys, sysconfig
from pathlib import Path
locations = [Path(sysconfig.get_path('stdlib')), Path(sys.base_prefix), Path(sys.prefix)]
licenses = (p / name for p in locations for name in ('LICENSE.txt', 'LICENSE_PYTHON.txt'))
license_path = next((path for path in licenses if path.is_file()), None)
if license_path is None:
    raise SystemExit('Cannot find the Python runtime license.')
versions = {name: metadata.version(name) for name in ${JSON.stringify(Object.keys(source.dependencies))}}
print(json.dumps({'versions': versions, 'license': str(license_path)}))
  `], { encoding: 'utf8' }))
  for (const [name, version] of Object.entries(source.dependencies)) {
    if (metadata.versions[name] !== version) throw new Error(`Expected ${name} ${version}, found ${metadata.versions[name]}.`)
  }
  const stage = await mkdtemp(join(tmpdir(), 'dsh-source-package-'))
  try {
    execFileSync(python, ['-B', join(repo, 'build_mcp.py'), '--dist-dir', stage, '--build-dir', join(stage, 'build')], { stdio: 'inherit' })
    await rm(server, { recursive: true, force: true })
    // npm archives omit symlinks, including PyInstaller's linked runtime libraries.
    await cp(join(stage, source.binary), server, { recursive: true, dereference: true })
    await writeFile(join(server, 'source.json'), JSON.stringify(source, null, 2) + '\n')
    await writeFile(join(server, 'platform.json'), JSON.stringify({ target }) + '\n')
    await mkdir(join(server, 'licenses'), { recursive: true })
    await cp(metadata.license, join(server, 'licenses/Python-LICENSE.txt'))
    await cp(join(repo, 'THIRD_PARTY_NOTICES.md'), join(server, 'licenses/THIRD_PARTY_NOTICES.md'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const destination = join(repo, '../dsh-alcor-secretary/native/mail')
  await rm(destination, {recursive:true, force:true})
  await buildRuntime(join(destination, target))
}
