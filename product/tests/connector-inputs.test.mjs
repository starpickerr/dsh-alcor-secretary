import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { materialize } from '../../scripts/product/checkout-connectors.mjs'


test('Alcor is packaged before requesting the external eLearning plugin for compatibility tests', () => {
  const { jobs } = parse(readFileSync('.github/workflows/native-product.yml','utf8'))
  const steps = jobs['native-product'].steps
  const pack = steps.findIndex(step => step.run?.includes('npm run product:pack'))
  const checks = steps[pack].run.split('\n').map(line => line.trim()).filter(line => line.startsWith('lipo '))
  assert.equal(checks.length, 4)
  for (const command of checks) assert.match(command, /^lipo "\$check\/package\/.+" -verify_arch arm64$/)
  const verify = steps.findIndex(step => step.run === 'node scripts/product/checkout-connectors.mjs')
  const checkout = steps.findIndex(step => step.run?.includes('checkout-connectors.mjs --with-external'))
  assert.ok(verify >= 0 && verify < pack && pack < checkout, 'Only in-tree inputs may precede the build')
  assert.ok(checkout < steps.findIndex(step => step.run === 'npm test'))
  const external = jobs['native-source-connectors'].steps
  assert.ok(external.some(step => step.run?.includes('checkout-connectors.mjs --with-external')))
  assert.ok(external.some(step => step.run?.includes('product/tests/source-protocol-check.py')))
  assert.ok(jobs['release-bundle'].needs.includes('native-source-connectors'))
})

const {sources}=JSON.parse(readFileSync('product/source-releases.lock.json','utf8'))
const school = sources.find(row => row.repo === 'dsh-fudan-elearning')

test('unavailable external plugins fail without replaying a local copy or falling back to a different revision', t => {
  const parent = mkdtempSync(join(tmpdir(), 'alcor-external-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const requests = []
  assert.throws(() => materialize(school, parent, (_, repo, revision) => {
    requests.push([repo, revision])
    return false
  }), /unavailable/)
  assert.deepEqual(requests, [[school.repo, school.pluginRevision]])
  assert.deepEqual(readdirSync(parent), [])
})

test('unknown pins, access errors and invalid paths cannot select a different input or overwrite nearby repositories',t=>{
  const parent=mkdtempSync(join(tmpdir(),'external plugin '))
  t.after(()=>rmSync(parent,{force:true,recursive:true}))
  const source=school
  const calls=[]
  const missing=(_,repo,revision)=>{calls.push([repo,revision]);return false}
  assert.throws(()=>materialize({...source,repo:'../outside'},parent,missing),/repository/)
  assert.throws(()=>materialize({...source,pluginRevision:'develop'},parent,missing),/object ID/)
  assert.equal(calls.length,0)
  const future={...source,pluginRevision:'a'.repeat(40)}
  assert.throws(()=>materialize(future,parent,missing),/unavailable/)
  assert.deepEqual(calls,[[source.repo,future.pluginRevision]])
  assert.throws(()=>materialize(source,parent,()=>{throw Error('network blocked')}),/network blocked/)
  assert.throws(()=>materialize({...source,pluginTree:"bad"},parent,missing),/object ID/)
  assert.deepEqual(readdirSync(parent),[])
  const existing=join(parent,source.repo)
  mkdirSync(existing)
  const marker=join(existing,'keep')
  writeFileSync(marker,'untouched')
  assert.throws(()=>materialize(source,parent,missing),/overwrite/)
  assert.ok(existsSync(marker))
  assert.equal(readFileSync(marker,'utf8'),'untouched')
})

test('mail uses only in-tree sources and verifies the service digest',()=>{
  const mail=sources.find(row=>row.repo==='dsh-email')
  const noFetch=()=>assert.fail('never fetch an external mail repository')
  assert.equal(materialize(mail,undefined,noFetch).mode,'in-tree')
  assert.throws(()=>materialize({...mail,sourceSha256:'0'.repeat(64)},undefined,noFetch),/source lock/)
  const workflow=readFileSync('.github/workflows/native-product.yml','utf8')
  assert.doesNotMatch(workflow,/repository: .*dsh-(apple-sync|email)\b/)
  assert.ok(workflow.includes('native/mail/darwin-arm64'))
  assert.ok(!workflow.includes('native/mail/win32-x64'))
})
