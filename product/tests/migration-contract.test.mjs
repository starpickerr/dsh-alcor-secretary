import publicNames from '../../packages/dsh-alcor-organizer/src/package-names.json' with { type: 'json' }
import { packageDirectory, loadSourceModule } from './source-test-modules.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { alcorTarget } from '../../packages/dsh-alcor-organizer/src/automation.js'
import { registerSecretaryPresets } from '../../packages/dsh-alcor-secretary/src/session-presets.js'
import { MIGRATION_BUNDLES, MIGRATION_PACKAGE_NAMES, MIGRATION_CREDENTIALS, MIGRATION_DOMAINS, MIGRATION_DIRECTORIES, MIGRATION_PRESETS, MIGRATION_BRIEFING_TOOLS, createMigrationMarker, isMigrationMarker } from '../../packages/dsh-alcor-organizer/src/migration-contract.js'

const root = resolve(import.meta.dirname, '../..')
const read = path => readFile(join(root, path), 'utf8')
const absent = keys => Object.fromEntries(Object.keys(keys).map(key => [key, 'absent']))
const fresh = () => ({ source: 'fresh', directories: absent(MIGRATION_DIRECTORIES), domains: absent(MIGRATION_DOMAINS), credentials: absent(MIGRATION_CREDENTIALS), schedule: { mapped: 0 } })

test('marker is exact, versioned, and fresh cannot declare migrated data', () => {
  const marker = createMigrationMarker(fresh())
  assert(isMigrationMarker(marker))
  assert(!isMigrationMarker({ ...marker, extra: true }))
  const noCredentials = structuredClone(marker); delete noCredentials.credentials
  assert(!isMigrationMarker(noCredentials))
  const falseFresh = structuredClone(marker); falseFresh.credentials.email = 'migrated'
  assert(!isMigrationMarker(falseFresh)); assert.throws(() => createMigrationMarker({ ...fresh(), schedule: { mapped: 1 } }))
  const migrated = structuredClone(marker); migrated.source = 'stella'; migrated.credentials.email = 'migrated'; migrated.schedule.mapped = 1
  assert(isMigrationMarker(migrated))
})

test('contract agrees with package manifests, stored names and active callers', async t => {
  const { accountKey } = await loadSourceModule(t, 'elearning', 'elearning.js')
  const { mailKey } = await loadSourceModule(t, 'mail', 'connection.js')
  // Retired identities still identify old Profiles; no current package is installed for them.
  assert(MIGRATION_PACKAGE_NAMES.includes('agent-hub'))
  for (const name of MIGRATION_PACKAGE_NAMES.filter(name => name !== 'agent-hub')) {
    const pkg = JSON.parse(await read(`${packageDirectory(name)}/package.json`))
    assert([`@alcor/${name}`, publicNames[name]].includes(pkg.name))
  }
  for (const pair of MIGRATION_BUNDLES.filter(pair => pair.name !== 'agent-hub')) {
    assert.equal(pair.old, `@stella/${pair.name}`); assert.equal(pair.current, `@alcor/${pair.name}`)
    const pkg = JSON.parse(await read(`${packageDirectory(pair.name)}/package.json`))
    assert((await read(`${packageDirectory(pair.name)}/cordis.patch.yml`)).includes(pkg.name))
  }
  assert.equal(accountKey, MIGRATION_CREDENTIALS.elearning.current)
  assert.equal(mailKey, MIGRATION_CREDENTIALS.email.current)
  assert.equal(alcorTarget(undefined, undefined).create.agentPreset, MIGRATION_PRESETS.current)
  const presets = new Set()
  await registerSecretaryPresets({
    agentPresets: { async register(preset) { presets.add(preset.id); return () => {} } },
    effect() {},
  })
  assert.deepEqual(presets, new Set([MIGRATION_PRESETS.current, MIGRATION_PRESETS.currentBriefing]))
  assert((await read('packages/dsh-alcor-secretary/src/tools.js')).includes(MIGRATION_BRIEFING_TOOLS.current))
  assert((await read('packages/dsh-alcor-organizer/src/index.ts')).includes(`name: '${MIGRATION_DOMAINS.organizer.current}'`))
  assert((await read('packages/dsh-alcor-secretary/src/index.ts')).includes(`name: '${MIGRATION_DOMAINS.secretary.current}'`))
  for (const [name, path] of Object.entries({ business: 'packages/dsh-alcor-organizer/src/index.ts', appleSync: 'legacy/dsh-apple-sync/src/alcor-sync.ts', email: 'legacy/dsh-email/plugin/src/index.ts', elearning: '../dsh-fudan-elearning/plugin/src/index.ts' })) {
    assert((await read(path)).includes(`'alcor', '${MIGRATION_DIRECTORIES[name]}'`), name)
  }
})

test('plugin bundles inline the shared contract instead of requiring a runtime workspace path', async () => {
  const { build } = await import('esbuild')
  for (const name of ['secretary', 'organizer', 'apple-sync', 'elearning', 'mail']) {
    const result = await build({ entryPoints: [join(root, name === 'apple-sync' ? 'legacy/dsh-apple-sync/src/alcor-sync.ts' : `${packageDirectory(name)}/src/index.ts`)], bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24', write: false })
    const output = result.outputFiles[0].text
    assert(!/from\s*["'][^"']*migration-contract(?:\.js)?["']/.test(output), name)
    assert(output.includes('stella-elearning/account'), `shared contract missing from ${name}`)
  }
})
