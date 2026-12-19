import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parse } from 'yaml'
import { bundleSecretary } from '../../scripts/product/bundle-secretary.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const workspace = 'packages/dsh-alcor-secretary'

test('fresh JS bundle and npm archive resolve every secretary export and embedded service', async t => {
  const stage = await mkdtemp(join(tmpdir(), 'alcor-pack-contract-'))
  t.after(() => rm(stage,{recursive:true,force:true}))
  const manifest = JSON.parse(await readFile(join(root,workspace,'package.json'),'utf8'))
  const lock = JSON.parse(await readFile(join(root,'package-lock.json'),'utf8'))
  const locked = lock.packages[workspace]
  assert.deepEqual(manifest.optionalDependencies,locked.optionalDependencies)
  for (const module of ['packages/dsh-alcor-apple','packages/dsh-alcor-mail']) {
    const source = JSON.parse(await readFile(join(root,module,'package.json'),'utf8'))
    for (const item of [source,lock.packages[module]]) {
      assert.deepEqual(item.os,['darwin'])
      assert.deepEqual(item.cpu,['arm64'])
    }
  }
  for (const platform of ['darwin-arm64','win32-x64']) {
    const name='@starpickerr/dsh-email-'+platform
    assert.ok(!manifest.optionalDependencies?.[name] && !manifest.dependencies?.[name])
    assert.ok(!lock.packages['node_modules/'+name])
  }
  const runtime = join(root,workspace,'native/mail/darwin-arm64')
  if (existsSync(runtime)) {
    const metadata = JSON.parse(await readFile(join(runtime,'platform.json')))
    assert.equal(metadata.target,'darwin-arm64')
    const source = JSON.parse(await readFile(join(runtime,'source.json')))
    assert.deepEqual(source,JSON.parse(await readFile(join(root,'packages/dsh-alcor-mail/source-lock.json'))))
  }
  // A reused checkout can still contain native outputs from previous platforms.
  const macFiles = ['AlcorConfirm','peer-iroh-darwin-arm64.node','mail/darwin-arm64/email-mcp']
  const staleFiles = ['knowledge-text-windows.ps1','peer-iroh-linux-x64.node',
    'peer-iroh-win32-x64.node','mail/win32-x64/email-mcp.exe']
  for (const name of [...macFiles,...staleFiles]) {
    const file = join(stage,'native',name)
    await mkdir(dirname(file),{recursive:true})
    await writeFile(file,'fixture')
  }
  for(const part of ['package.json','README.md','cordis.patch.yml','business','skills','locale']) {
    await cp(join(root,workspace,part),join(stage,part),{
      recursive:true,filter:path=>!basename(path).endsWith('.app')&&basename(path)!=='__pycache__',
    })
  }
  // Older builds may have left a plugin, its skills or standalone service in the output.
  const schoolFiles = ['lib/elearning.js', 'lib/elearning-skills/alcor-elearning/SKILL.md',
    'native/elearning/darwin-arm64/elearning-mcp', 'skills/alcor-elearning/SKILL.md']
  for (const file of schoolFiles) {
    await mkdir(dirname(join(stage, file)), { recursive: true })
    await writeFile(join(stage, file), 'external fixture')
  }
  await bundleSecretary(join(stage,'lib'))
  const args=['pack','--json','--ignore-scripts','--offline']
  const result=process.env.npm_execpath
    ? execFileSync(process.execPath,[process.env.npm_execpath,...args],{cwd:stage,encoding:'utf8'})
    : execFileSync('npm',args,{cwd:stage,encoding:'utf8'})
  const [packed]=JSON.parse(result)
  const paths=new Set(packed.files.map(f=>f.path))
  for (const name of macFiles) assert.ok(paths.has('native/'+name),'Missing Mac runtime '+name)
  for (const name of staleFiles) assert.ok(!paths.has('native/'+name),'Unexpected runtime '+name)
  for (const [key,path] of Object.entries(manifest.exports)) {
    if (path.includes('*')) continue
    assert.ok(paths.has(path.slice(2)), 'Dangling export '+key+': '+path)
  }
  const patch=parse(await readFile(join(stage,manifest.dsh.bundle.patch),'utf8'))
  for (const {name} of patch.flatMap(section=>section.insert??[])) {
    assert.ok(name===manifest.name || name.startsWith(manifest.name+'/'))
    assert.ok(manifest.exports['.'+name.slice(manifest.name.length)], 'Missing bundle entry '+name)
  }
  for (const path of ['business/worker.py','business/eventkit/bridge.py','business/bills/finance-api.json',
    'business/knowledge_schema.sql','lib/mail-skills/alcor-mail/SKILL.md',
    'business/bills/domain/schema.sql','business/bills/domain/planning.sql','business/bills/domain/imports.sql']) {
    assert.ok(paths.has(path),'Missing runtime file '+path)
  }
  for (const file of ['memory.py','memory_schema.sql','memory_text.py','peer_memory.py']) {
    assert.ok(!paths.has('business/' + file), 'Unexpected private memory runtime ' + file)
  }
  for (const file of schoolFiles) assert.ok(!paths.has(file), 'Unexpected embedded school plugin file ' + file)
  assert.ok(!manifest.exports['./elearning'])
  for (const deps of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
    assert.ok(!Object.keys(deps ?? {}).some(name => name.includes('elearning')))
  }
  assert.ok(!patch.flatMap(section => section.insert ?? []).some(entry => /elearning/i.test(entry.name + entry.id)))
})
