import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createMailVisibility } from '../../packages/dsh-alcor-mail/src/visibility.js'
import { appleOwnership } from '../../packages/dsh-alcor-apple/src/host.js'

test('Apple ownership is decided by the host, never by a client preference',()=>{
  const current=['@starpickerr/dsh-alcor-secretary']
  assert.equal(appleOwnership(current,'darwin'),'builtin')
  assert.equal(appleOwnership(current,'win32'),'local')
  assert.equal(appleOwnership(current,'darwin',true),'standalone')
  assert.throws(()=>appleOwnership(undefined,'darwin'))
  for (const id of ['@alcor/apple-sync','@stella/apple-sync','@starpickerr/dsh-apple-sync']) {
    assert.equal(appleOwnership([...current,id],'darwin'),'standalone')
  }
})

test('inbox is opt-in, handles revocation, and ignores stale completions',async()=>{
  let finish
  const store=createMailVisibility()
  const seen=[]
  const stop=store.subscribe(()=>seen.push(store.getSnapshot()))
  assert.equal(store.getSnapshot(),false)
  const pending=store.refresh(()=>new Promise(resolve=>{finish=resolve}))
  await store.refresh(async()=>({ok:true,value:true}))
  await store.refresh(async()=>({ok:true,value:false}))
  finish({ok:true,value:true})
  await pending
  assert.deepEqual(seen,[true,false])
  stop()
  await store.refresh(async()=>({ok:true,value:true}))
  assert.equal(store.getSnapshot(),true)
  await store.refresh(async()=>{throw Error('offline')})
  assert.equal(store.getSnapshot(),false)
  assert.deepEqual(seen,[true,false])
})

test('Apple and mail ship as private modules in the secretary, never as additional plugin dependencies',async()=>{
  const read=async n=>JSON.parse(await readFile(new URL('../../packages/dsh-alcor-'+n+'/package.json',import.meta.url)))
  const root=await read('secretary')
  for(const name of ['mail','apple']){
    const module=await read(name)
    assert.equal(module.private,true)
    assert.equal(module.dsh,undefined)
    assert.equal(root.dependencies?.[module.name],undefined)
  }
  assert.ok(root.exports['./mail'])
  assert.deepEqual(Object.keys({...root.dependencies,...root.optionalDependencies}).filter(n=>/dsh-(email|apple-sync)/.test(n)),[])
})

test('standalone ownership prevents direct reads, grants, selection and lab calls in the actual worker',async t=>{
  const {BusinessWorker}=await import('../../packages/dsh-alcor-organizer/src/business.js')
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const dir=await mkdtemp(join(tmpdir(),'alcor-apple-owner-'))
  const worker=new BusinessWorker(dir,{standaloneApple:true,worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  t.after(async()=>{ await worker.close();await rm(dir,{recursive:true,force:true}) })
  for (const action of ['catalog','authorize']) {
    await assert.rejects(worker.call('apple_source',{domain:'tasks',action}),/独立插件/)
  }
  await assert.rejects(worker.call('source_lab',{action:'trace'}),/独立插件/)
  assert.deepEqual(await worker.call('source_tasks'),[])
})
