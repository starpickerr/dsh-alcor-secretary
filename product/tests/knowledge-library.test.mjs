import test from 'node:test'
import {execFileSync} from 'node:child_process'
import {python} from './platform-python.mjs'

test('knowledge library: workspace isolation, selective archiving, citations, revision history and batch safety',()=>{
  execFileSync(python,['-B','product/tests/knowledge-library.py'])
  execFileSync(python,['-B','product/tests/knowledge-finder.py'])
  execFileSync(python,['-B','product/tests/knowledge-benchmark.py'])
  execFileSync(python,['-B','product/tests/peer-private-knowledge.py'])
})

import assert from 'node:assert/strict'
import {fixture,scope} from './knowledge-fixture.mjs'

test('owner citation metadata resolves only exact visible versions and extant pages, never content',async t=>{
  const f=await fixture()
  t.after(f.close)
  const owner=scope('first','work-a','owner')
  const a=await f.library('save',{title:'First',text:'private content'},owner)
  const b=await f.library('save',{title:'Other',text:'other private content'},scope('other','work-b','owner'))
  const file=await f.library('store_file',{title:'PDF',kind:'pdf',filename:'a.pdf',content:Buffer.from('%PDF-1.7 demo').toString('base64'),pages:['page-one','page-two']},owner)
  await f.library('edit',{id:a.id,revision:1,title:'Second',text:'changed'},owner)
  const ref=(id,revision=1,page=1)=>({id,revision,page})
  const resolve=(items,who=owner)=>f.library('resolve_references',{items},who)
  const exact=await resolve([ref(a.id),ref(b.id),ref(a.id,2),ref(a.id,3),ref(a.id,1,2),ref(file.id,1,2),ref(file.id,1,3)])
  assert.deepEqual(exact,{items:[
    {...ref(a.id),title:'First',kind:'note'},
    {...ref(a.id,2),title:'Second',kind:'note'},
    {...ref(file.id,1,2),title:'PDF',kind:'pdf'},
  ]})
  await f.library('archive',{id:a.id,revision:2},owner)
  assert.deepEqual(await resolve([ref(a.id),ref(a.id,2),ref(a.id,3)]),{items:[]})
  await f.library('restore',{id:a.id,revision:3},owner)
  assert.deepEqual(await resolve([ref(a.id,3)]),{items:[]})
  await f.library('delete',{id:a.id,revision:4},owner)
  assert.deepEqual(await resolve([ref(a.id)]),{items:[]})
  await assert.rejects(resolve(Array(26).fill(ref(file.id))))
  for(const who of [{actor:'owner'},scope(),scope('first','work-a','agent'),{...owner,temporary:true},{...owner,sessionId:''}]) {
    await assert.rejects(resolve([ref(file.id)],who))
  }
})

test('legacy records stay out of agent results until owner copies to a workspace',async t=>{
  const f=await fixture()
  t.after(f.close)
  const agent=scope('first','work-a','agent')
  const owner=scope('first','work-a','owner')
  const old=await f.library('save',{title:'LegacyIndex721',text:'private legacy',collection:'LegacyFolder',tags:['LegacyTag']},{actor:'owner'})
  const other=await f.library('save',{title:'LegacyIndex721',text:'foreign scope'},scope('other','work-b','agent'))
  const local=await f.library('save',{title:'A',text:'local',source_ids:[old.id]},owner)
  const query={query:'LegacyIndex721',allowLegacyRead:true}
  assert.deepEqual((await f.library('search',query,agent)).items,[])
  assert.deepEqual(await f.library('collections',{},agent),[])
  assert.deepEqual(await f.library('tags',{},agent),[])
  assert.deepEqual((await f.library('links',{id:local.id},agent)).outgoing,[])
  assert.doesNotMatch(JSON.stringify(await f.library('document_info',{id:local.id},agent)),/LegacyIndex721|LegacyFolder|private legacy/)
  const granted={...agent,allowLegacyRead:true}
  await assert.rejects(f.library('read',{id:old.id},granted))
  assert.deepEqual(await f.library('collections',{},granted),[])
  assert.deepEqual(await f.library('tags',{},granted),[])
  assert.deepEqual((await f.library('document_info',{id:local.id},agent)).references,{})
  assert.equal((await f.library('read',{id:old.id},owner)).title,'LegacyIndex721')
  await assert.rejects(f.library('read',{id:other.id},granted))
  await assert.rejects(f.library('read',{id:old.id},agent))
  await assert.rejects(f.library('read',{id:old.id},{...granted,temporary:true}))
  await assert.rejects(f.library('edit',{id:old.id,revision:1,title:'not allowed',text:'no'},granted))
  assert.deepEqual((await f.library('recall',query,{...scope(),allowLegacyRead:true})).items,[])
})

test('copy_to_workspace: verified owner only, separate stable editable identity, no original mutation',async t=>{
  const f=await fixture()
  t.after(f.close)
  const agent=scope('first','work-a','agent')
  const owner=scope('first','work-a','owner')
  const old=await f.library('save',{title:'Manual copy',text:'Original body',tags:['demo']},{actor:'owner'})
  const args={id:old.id,revision:old.revision}
  const copy=(who,details=args)=>f.library('copy_to_workspace',details,who)
  for (const who of [agent,scope(),{actor:'owner'},{...owner,temporary:true}]) await assert.rejects(copy(who))
  await assert.rejects(copy(owner,{...args,revision:2}))
  const current=await copy(owner)
  assert.equal(current.copied,true)
  assert.notEqual(current.id,old.id)
  assert.doesNotMatch(JSON.stringify(current),/Original body/)
  const read=(id,who)=>f.library('read',{id},who)
  assert.equal((await read(current.id,agent)).text,'Original body')
  await assert.rejects(read(current.id,scope('other','work-b','agent')))
  await assert.rejects(copy(scope('other','work-b','owner'),{id:current.id,revision:1}))
  await f.library('edit',{id:current.id,revision:1,title:'Edited copy',text:'new'},owner)
  const duplicate=await copy(owner)
  assert.equal(duplicate.copied,false)
  assert.equal(duplicate.id,current.id)
  assert.equal((await read(current.id,agent)).text,'new')
  assert.equal((await read(old.id,owner)).text,'Original body')
  const file=await f.library('store_file',{title:'Legacy PDF',kind:'pdf',filename:'old.pdf',content:Buffer.from('%PDF-1.7 demo').toString('base64'),pages:['page-one','page-two']},{actor:'owner'})
  const assetCopy=await copy(owner,{id:file.id,revision:file.revision})
  assert.equal((await f.library('read',{id:assetCopy.id,page:2},agent)).text,'page-two')
  assert.equal((await copy(owner,{id:file.id,revision:file.revision})).id,assetCopy.id)
})
