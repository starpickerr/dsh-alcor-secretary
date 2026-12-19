import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { checkNativeFiles, followsStable, releaseIdentity } from '../../scripts/product/check-release.mjs'

const host = '0.2.2-rc.5'
const hosts = { compatibleReleases: [{ version: host }] }
const manifest = version => ({ name: '@starpickerr/dsh-alcor-secretary', version, os: ['darwin'], cpu: ['arm64'], engines: { dsh: `0.2.2-rc.3 || ${host}` } })
const notes = version => `# Alcor ${version} · 适配 DSH ${host}\n\n变更说明。`

test('classifies stable and preview versions independently of the DSH suffix', () => {
  for (const suffix of ['', '-alpha.1', '-beta.1', '-rc.2']) {
    const version = `0.1.194${suffix}`
    const pkg = manifest(version)
    const release = releaseIdentity(`secretary-v${version}`, pkg, pkg, pkg, notes(version), hosts)
    assert.equal(release.channel, suffix ? 'preview' : 'stable')
    assert.equal(release.host, host)
  }
})

test('rejects mismatched Tags, packages, lockfile, notes and hosts', () => {
  const version = '0.1.194'
  const tag = `secretary-v${version}`
  const pkg = manifest(version)
  const older = manifest('0.1.193')
  assert.throws(() => releaseIdentity('secretary-v00.1.194', pkg, pkg, pkg, notes(version), hosts), /Expected/)
  assert.throws(() => releaseIdentity(`${tag}-rc.01`, pkg, pkg, pkg, notes(version), hosts), /Expected/)
  assert.throws(() => releaseIdentity(tag, pkg, pkg, older, notes(version), hosts), /must agree/)
  assert.throws(() => releaseIdentity(tag, pkg, older, pkg, notes(version), hosts), /must agree/)
  assert.throws(() => releaseIdentity(tag, pkg, pkg, pkg, notes(older.version), hosts), /Release notes/)
  assert.throws(() => releaseIdentity(tag, pkg, pkg, { ...pkg, engines: { dsh: '*' } }, notes(version), hosts), /Release notes/)
  assert.throws(() => releaseIdentity(tag, pkg, pkg, pkg, notes(version), { windows: hosts }), /locked DSH host/)
})

test('a stable release must advance the existing Latest in SemVer order', () => {
  assert.equal(followsStable('secretary-v0.10.0', 'secretary-v0.9.99'), true)
  assert.equal(followsStable('secretary-v0.1.193', 'secretary-v0.1.194'), false)
  assert.equal(followsStable('secretary-v0.1.194', 'secretary-v0.1.194'), false)
  assert.throws(() => followsStable('secretary-v0.1.194-rc.1', 'secretary-v0.1.193'), /stable secretary tags/)
})

test('the release uses the tested Mac package without a cross-platform repack', () => {
  const {jobs} = parse(readFileSync('.github/workflows/native-product.yml', 'utf8'))
  assert.equal(jobs['native-product']['runs-on'], 'macos-15')
  assert.equal(jobs['native-source-connectors']['runs-on'], 'macos-15')
  assert(jobs['native-product'].steps.some(step => step.run === 'npm test'))
  assert(!jobs['windows-native-plugin'] && !jobs['linux-native-plugin'] && !jobs['secretary-universal'])
  const release = jobs['release-bundle']
  assert.deepEqual(release.needs, ['native-product', 'native-source-connectors'])
  const upload = jobs['native-product'].steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))
  const download = release.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))
  assert.equal(upload.with.name, 'secretary-macos')
  assert.equal(download.with.name, upload.with.name)
  assert.equal(jobs['desktop-acceptance'].environment, 'alcor-stable-release')
  assert(jobs['publish-release'].needs.includes('desktop-acceptance'))
})

test('only the Apple Silicon build can be installed and released', () => {
  const pkg = JSON.parse(readFileSync('packages/dsh-alcor-secretary/package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['packages/dsh-alcor-secretary']
  for (const item of [pkg, lock]) {
    assert.deepEqual(item.os, ['darwin'])
    assert.deepEqual(item.cpu, ['arm64'])
  }
  assert(pkg.files.includes('native/peer-iroh-darwin-arm64.node'))
  assert(!pkg.files.includes('native'))
  const sample = manifest('0.2.0')
  for (const bad of [{ os: undefined }, { os: ['darwin', 'win32'] }, { cpu: ['x64'] }]) {
    for (const index of [0, 1, 2]) {
      const inputs = [sample, sample, sample]
      inputs[index] = { ...sample, ...bad }
      assert.throws(() => releaseIdentity('secretary-v0.2.0', ...inputs, notes('0.2.0'), hosts), /darwin-arm64/)
    }
  }
})

test('builds reject other platforms and CPU architectures before running native tools', () => {
  const probe = `
    import assert from 'node:assert/strict'
    for (const [platform, arch] of [['win32', 'x64'], ['linux', 'arm64'], ['darwin', 'x64']]) {
      Object.defineProperty(process, 'platform', { value: platform })
      Object.defineProperty(process, 'arch', { value: arch })
      await assert.rejects(import('./scripts/product/require-macos.mjs?' + platform), /requires macOS on Apple Silicon/)
    }
  `
  execFileSync(process.execPath, ['--input-type=module', '-e', probe])
})

test('the archive requires Mac helpers and rejects stale native files', () => {
  const files = ['package/native/AlcorConfirm', 'package/native/knowledge-embedding.js', 'package/native/knowledge-text.js',
    'package/native/peer-iroh-darwin-arm64.node',
    'package/native/mail/darwin-arm64/email-mcp', 'package/native/mail/darwin-arm64/platform.json',
    'package/native/mail/darwin-arm64/source.json', 'package/business/eventkit/Alcor Apple Sync.app/Contents/MacOS/AlcorCalendarBridge']
  checkNativeFiles([...files, 'package/native/peer-iroh-LICENSE-MIT'])
  for (const file of files) assert.throws(() => checkNativeFiles(files.filter(f => f !== file)), /Missing/)
  for (const extra of ['peer-iroh-linux-x64.node', 'peer-iroh-win32-x64.node', 'mail/win32-x64/email-mcp.exe', 'knowledge-text-windows.ps1']) {
    assert.throws(() => checkNativeFiles([...files, 'package/native/' + extra]), /non-macOS/)
  }
})
