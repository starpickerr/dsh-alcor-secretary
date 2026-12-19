import publicNames from '../../packages/dsh-alcor-organizer/src/package-names.json' with { type: 'json' }
import { loadSourceModule, packageDirectory } from './source-test-modules.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { Service } from '@deepseek-ai/cordis'
import { briefingSourceCards, canonicalPackage, sourceOwner } from '../../packages/dsh-alcor-secretary/src/briefing-source-selection.js'
import { discoverBriefingSources, effectiveBriefingSources } from '../../packages/dsh-alcor-organizer/src/briefing-sources.js'

const root = resolve(import.meta.dirname, '../..')
const read = path => readFile(join(root, path), 'utf8')
const packages = ['secretary', 'organizer', 'apple-sync', 'elearning', 'mail', 'privacy', 'plugin-info', 'launcher', 'extension']
async function readyProfile(directory) {
  const home = join(directory, 'home'), dir = join(home, 'profiles', 'fixture')
  await mkdir(join(dir, 'alcor'), { recursive: true })
  await writeFile(join(dir, 'alcor', '.migration.json'), JSON.stringify({ schema: 1, status: 'complete', source: 'fresh', directories: { business: 'absent', appleSync: 'absent', email: 'absent', elearning: 'absent' }, domains: { organizer: 'absent', secretary: 'absent' }, credentials: { elearning: 'absent', email: 'absent' }, schedule: { mapped: 0 } }))
  return { home, dir }
}

test('workspace, lock, patches, remotes and loader identities agree', async () => {
  const lock = JSON.parse(await read('package-lock.json'))
  const rootPackage = JSON.parse(await read('package.json'))
  assert.equal(rootPackage.name, 'alcor-product')
  assert.equal(lock.name, rootPackage.name)
  for (const name of packages) {
    const directory = packageDirectory(name)
    const pkg = JSON.parse(await read(`${directory}/package.json`))
    const current = publicNames[name]
    if (directory.startsWith('../')) assert([current, `@alcor/${name}`].includes(pkg.name), 'Pinned or renamed connector only')
    else assert.equal(pkg.name, current)
    if (['apple-sync', 'mail', 'elearning'].includes(name)) {
      const appleLock = JSON.parse(await read(directory + '/package-lock.json'))
      assert.equal(appleLock.name, pkg.name)
      assert.equal(appleLock.version, pkg.version)
      assert.equal(lock.packages[`packages/alcor-${name}`], undefined)
    } else {
      assert.equal(lock.packages[directory].name, pkg.name)
      assert.equal(lock.packages[directory].version, pkg.version)
      assert.equal(lock.packages[`node_modules/${pkg.name}`].resolved, directory)
    }
    assert.equal(lock.packages[`node_modules/@stella/${name}`], undefined)
    if (name !== 'organizer') assert.match(await read(`${directory}/cordis.patch.yml`), new RegExp(pkg.name))
    if (!['privacy', 'extension'].includes(name)) assert.match(await read(`${directory}/src/remote.js`), new RegExp(`@alcor/${name}`))
    if (['secretary', 'apple-sync'].includes(name)) {
      if (name==='secretary') {
        const entry = await read('scripts/product/build-client.mjs')
        assert.match(entry,/import \{ bundleSecretary \} from '\.\/bundle-secretary\.mjs'/)
        assert.match(entry,/await bundleSecretary\(resolve\(directory, 'lib'\)\)/)
      }
      const builder = await read(name === 'apple-sync' ? 'legacy/dsh-apple-sync/scripts/build.mjs' : 'scripts/product/bundle-secretary.mjs')
      assert(builder.includes(`id:"${pkg.name}"`) || builder.includes('id:${JSON.stringify(manifest.name)}'))
    }
  }
  assert.match(await read('scripts/product/build-sources.mjs'), /source-lock\.json/)
})

test('new services reject a selected old secretary before accessing storage', async t => {
  const directory = await mkdtemp(join(root, '.alcor-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const profile = await readyProfile(directory)
  for (const name of ['secretary', 'organizer']) {
    const output = join(directory, `${name}.mjs`)
    await build({ entryPoints: [join(root, `${packageDirectory(name)}/src/index.ts`)], outfile: output, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24' })
    const { default: Plugin } = await import(pathToFileURL(output))
    let touched = false
    const logger = Object.assign(() => ({ info() {} }), { exporter() {} })
    const ctx = { on() {}, effect() {}, logger, get: () => ({ startedBundles: ['@stella/secretary', '@starpickerr/dsh-alcor-secretary'] }), storageDomain: { open: () => { touched = true; throw Error('storage touched') } } }
    await assert.rejects(Plugin.prototype[Service.init].call({ ctx }), /不能同时启用/)
    assert.equal(touched, false)
    ctx.get = () => ({ startedBundles: ['@stella/secretary'] })
    await assert.rejects(Plugin.prototype[Service.init].call({ ctx }), /不能同时启用/)
    assert.equal(touched, false)
    ctx.get = () => undefined
    await assert.rejects(Plugin.prototype[Service.init].call({ ctx }), /无法确认当前 Profile/)
    assert.equal(touched, false)
    ctx.get = () => ({ ...profile, startedBundles: ['@starpickerr/dsh-alcor-secretary'] })
    await assert.rejects(Plugin.prototype[Service.init].call({ ctx }), /storage touched/)
    assert.equal(touched, true)
    touched = false
    ctx.get = () => ({ ...profile, startedBundles: [] })
    await assert.rejects(Plugin.prototype[Service.init].call({ ctx }), /storage touched/)
    assert.equal(touched, true)
  }
})

test('old package references and saved source selections remain usable', async () => {
  const saved = { source: 'elearning', accountId: 'student', tool: 'school', arguments: { course_ids: ['a'] } }
  const current = { ...saved, arguments: {} }
  for (const [old, current] of [
    ['@alcor/elearning', '@starpickerr/dsh-fudan-elearning'],
    ['@alcor/mail', '@starpickerr/dsh-email'],
    ['@alcor/apple-sync', '@starpickerr/dsh-apple-sync'],
    ['@alcor/plugin-info', '@starpickerr/dsh-alcor-plugin-information'],
    ['dsh-message-channel', '@starpickerr/dsh-message-channels'],
  ]) {
    assert.equal(canonicalPackage(old), current)
    assert.equal(canonicalPackage(current), current)
  }
  assert.equal(canonicalPackage('@another/email'), '@another/email')
  assert.equal(canonicalPackage('@stella/elearning'), '@starpickerr/dsh-fudan-elearning')
  assert.equal(sourceOwner(saved), '@starpickerr/dsh-fudan-elearning')
  assert.deepEqual(effectiveBriefingSources([saved], [current])[0].arguments, saved.arguments)
  const cards = briefingSourceCards([saved], { sources: [current], connections: [{ package: '@stella/elearning', status: 'ready' }] })
  assert.equal(cards[0].package, '@stella/elearning')
  assert.equal(cards[0].connection, 'ready')
  const ctx = { tools: { definitions: () => [] }, get: name => name === 'profileContext' ? { startedBundles: ['@stella/mail'] } : name === 'alcorMailConnection' ? { state: async () => ({ configured: false }) } : undefined }
  const result = await discoverBriefingSources(ctx)
  assert.equal(result.connections[0].package, '@stella/mail')
})

test('each new plugin rejects an old selected peer before registration', async t => {
  const directory = await mkdtemp(join(root, '.alcor-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const profile = await readyProfile(directory)
  for (const name of ['secretary', 'organizer', 'apple-sync', 'elearning', 'mail', 'privacy']) {
    const entry = name === 'apple-sync' ? 'alcor-sync.ts' : name === 'privacy' ? 'index.js' : 'index.ts'
    const plugin = await loadSourceModule(t, name, entry)
    const oldName = name === 'organizer' ? 'secretary' : name
    let sideEffect = false
    const touched = () => { sideEffect = true; throw Error('registration touched') }
    const ctx = { get: () => ({ startedBundles: [`@stella/${oldName}`, `@alcor/${oldName}`] }), reflect: { provide: touched }, inject: touched }
    const invoke = () => plugin.apply ? plugin.apply(ctx) : new plugin.default(ctx, {})
    await assert.rejects(async () => invoke(), /不能同时启用/, name)
    assert.equal(sideEffect, false, name)
    ctx.get = () => undefined
    await assert.rejects(async () => invoke(), /无法确认当前 Profile/, name)
    assert.equal(sideEffect, false, name)
    if (name !== 'privacy') {
      ctx.get = () => ({ home: directory, dir: join(directory, 'uninitialized'), startedBundles: [publicNames[oldName]] })
      const initialize = () => plugin.apply ? plugin.apply(ctx) : plugin.default.prototype[Service.init].call({ ctx })
      await assert.rejects(async () => initialize(), /迁移尚未完成/, name)
      assert.equal(sideEffect, false, name)
    }
    ctx.get = () => ({ ...profile, startedBundles: [publicNames[oldName]] })
    await assert.rejects(async () => invoke(), /registration touched/, name)
    assert.equal(sideEffect, true, name)
  }
})
