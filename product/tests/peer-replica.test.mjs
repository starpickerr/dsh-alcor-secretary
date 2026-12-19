import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'
import { localNetwork, PeerReplica, peerCredentialKey } from '../../packages/dsh-alcor-organizer/src/peer-replica.js'
import { createDeletePageHost } from '../../packages/dsh-alcor-secretary/src/delete-page-host.js'
import { loadSourceModule } from './source-test-modules.mjs'
import { python } from './platform-python.mjs'

const domains=['tasks','calendar','bills']
const workerScript=new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)
const libraryScript=new URL('../../packages/dsh-alcor-secretary/business/knowledge_worker.py',import.meta.url)
test('sync credential keys survive DSH restart without renaming valid keys', () => {
  const observed = new Set()
  for (let i = 0; i < 20; i++) {
    const host = 'fixture-' + i, directory = '/isolated/alcor/business'
    const fingerprint = createHash('sha256').update(JSON.stringify([host, directory])).digest('hex')
    const key = peerCredentialKey(host, directory)
    const numeric = /^\d/.test(fingerprint)
    assert.match(key, /^alcor-peer\/[a-z][a-z0-9-]*$/)
    assert.equal(key, 'alcor-peer/' + (numeric ? 'd-' : '') + fingerprint)
    observed.add(numeric)
  }
  assert.equal(observed.size, 2)
})
async function freePort() {
  const socket=createServer()
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve))
  const {port}=socket.address()
  await new Promise(resolve=>socket.close(resolve))
  return port
}
async function device(t, name, withLibrary = false) {
  const dir=await mkdtemp(join(tmpdir(),'alcor-peer-'+name))
  const business=new BusinessWorker(dir,{python,worker:workerScript})
  const library=withLibrary ? new BusinessWorker(dir,{python,worker:libraryScript}) : null
  const seed=randomBytes(32)
  const node=new PeerReplica({file:join(dir,'devices.sqlite3'),credential:async()=>seed,
    worker:(req, authorize)=>{ authorize?.(); return (req.domain==='knowledge' ? library : business).call('peer_sync',req) },interval:3600000})
  t.after(async()=>{await node.close();await library?.close();await business.close();await rm(dir,{recursive:true,force:true})})
  await node.control({op:'start',mode:'network',host:'127.0.0.1',port:await freePort()})
  return {node,business,call:(domain,method,args)=>(domain==='knowledge' ? library : business)
    .call('invoke',{domain,method,arguments:args})}
}
async function pair(a,b,scope=domains,write=true) {
  const {invite}=await a.control({op:'invite',domains:scope,write})
  const {plan}=await b.control({op:'compare',invite,domains:scope,write})
  await b.control({op:'join',invite,plan,name:'Other device',domains:scope,write})
  assert.equal(a.state().requests[0].id,b.self)
  await a.control({op:'approve',id:b.self,domains:scope,write})
  await b.finishJoin()
  assert.equal(b.state().owner,a.self)
}

test('export waits for the proof of a just-received change', async t => {
  const source=await device(t,'proof-source'), receiver=await device(t,'proof-receiver')
  await pair(source.node,receiver.node,['tasks'])
  await receiver.node.sync(source.node.self)
  const item=await source.call('tasks','create_todo',{payload:{title:'Synthetic pending proof'}})
  const applied=Promise.withResolvers(), exported=Promise.withResolvers(), release=Promise.withResolvers()
  const worker=receiver.node.worker
  receiver.node.worker=async (request,authorize)=>{
    const result=await worker(request,authorize)
    if (request.op==='receive') {
      applied.resolve()
      await release.promise
    } else if (request.op==='export') exported.resolve()
    return result
  }
  const receive=receiver.node.sync(source.node.self)
  try {
    await Promise.race([applied.promise,receive])
    const forward=source.node.endpoint.request(receiver.node.endpoint.address(),
      {op:'pull',dataset:source.node.roster().dataset,domain:'tasks',after:0})
    const done=Promise.all([forward,receive])
    void done.catch(()=>{})
    await Promise.race([exported.promise,forward])
    // Let the export handler inspect the page while proof persistence is still blocked.
    await new Promise(setImmediate)
    release.resolve()
    const [{body}]=await done
    const event=body.events.find(row=>row.event.key===`item:${item.id}`)
    assert.equal(event?.event.origin,source.node.self)
    assert.match(event.sig,/^[0-9a-f]{128}$/)
  } finally {
    release.resolve()
    await receive.catch(()=>{})
  }
})

test('an invite refreshes the signed address if the owner transport became reachable after startup', async t => {
  const {node:owner}=await device(t,'late-relay-owner')
  const {node:member}=await device(t,'late-relay-member')
  const previous=owner.endpoint.address()
  const ticket=JSON.parse(Buffer.from(previous.slice('alcor-peer1.'.length),'base64url'))
  const reachable='alcor-peer1.'+Buffer.from(JSON.stringify({...ticket,relay:'https://127.0.0.1:1/'})).toString('base64url')
  owner.endpoint.address=()=>reachable
  await pair(owner,member,domains)
  assert.equal(member.peer(owner.self).address,reachable)
})

test('relay-only setup needs an explicit relay and cannot issue an unreachable invitation', async t => {
  const {node}=await device(t,'relay-config')
  await assert.rejects(node.control({op:'start',mode:'relay'}),/选择中继/)
  assert.equal(node.state().mode,'network')
  await node.control({op:'start',mode:'relay',relay:'https://127.0.0.1:1/'})
  assert.equal(node.state().mode,'relay')
  assert.equal(node.state().publicRelay,false)
  await assert.rejects(node.control({op:'invite',domains,write:true}),/中继尚未就绪/)
})
test('a relay that is still connecting cannot replace a usable peer address', async t => {
  const {node:owner}=await device(t,'reachable-owner')
  const {node:member}=await device(t,'connecting-member')
  await pair(owner,member)
  await member.sync(owner.self)
  const savedKey='address:'+member.self
  const saved=owner.read(savedKey)
  const previous=owner.addressOf(owner.peer(member.self))
  const unready='alcor-peer1.'+Buffer.from(JSON.stringify({
    id:member.self,host:null,port:null,direct:[],relay:null,
  })).toString('base64url')
  await assert.rejects(owner.control({op:'address',id:member.self,address:unready}),/没有可用路径/)
  await member.endpoint.request(owner.endpoint.address(),{
    op:'roster',dataset:member.roster().dataset,roster:member.membership,address:unready,
  })
  assert.equal(owner.read(savedKey),saved)
  assert.equal(owner.addressOf(owner.peer(member.self)),previous)
  owner.store(savedKey,unready)
  assert.equal(owner.addressOf(owner.peer(member.self)),previous)
})
test('paused devices save repaired addresses and only the owner can change signed grants', async t => {
  const {node:owner}=await device(t,'paused-owner')
  const {node:member}=await device(t,'paused-member')
  await pair(owner,member)
  await member.sync(owner.self)
  const address=member.endpoint.address()
  await owner.control({op:'pause'})
  await member.control({op:'pause'})
  await owner.control({op:'address',id:member.self,address})
  assert.equal(owner.read('address:'+member.self),address)
  await assert.rejects(member.control({op:'grant',id:owner.self,domains,write:true}),/未经授权/)
  await owner.control({op:'grant',id:member.self,domains:['tasks'],write:true})
  assert.deepEqual(owner.peer(member.self).domains,['tasks'])
  assert.equal(owner.state().enabled,false)
  assert.equal(owner.privateKey,null)
  await owner.control({op:'revoke',id:member.self})
  assert.equal(owner.peer(member.self),undefined)
  assert.equal(owner.state().enabled,false)
})

test('knowledge scopes replicate folders, notes, multi-part originals, edits and deletes in both directions', {timeout:90000}, async t => {
  const a=await device(t,'library-owner',true), b=await device(t,'library-member',true)
  const logs=[]
  a.node.diagnostic=(level,message)=>logs.push({level,message})
  assert.equal(a.node.state().local.domains.includes('knowledge'),false)
  const aLibrary=(method,args)=>a.call('knowledge',method,args)
  const bLibrary=(method,args)=>b.call('knowledge',method,args)
  await aLibrary('create_folder',{name:'实验资料'})
  const note=await aLibrary('create_note',{title:'同步笔记',text:'# 保留换行\n',collection:'实验资料'})
  const original=Buffer.from('检索标记\n'+ 'multipart-files-'.repeat(350000).slice(0,5*1024*1024-64)).toString('base64')
  const file=await bLibrary('store_file',{title:'资料原件',filename:'fixture.md',kind:'text',content:original,
    pages:['检索标记'],collection:'项目/原件'})
  await pair(a.node,b.node,['knowledge'])
  await b.node.sync(a.node.self)
  await a.node.sync(b.node.self)
  assert.deepEqual(a.node.state().peers[0].domains,['knowledge'])
  assert.deepEqual(await bLibrary('collections',{}),['实验资料','项目/原件'])
  assert.equal((await bLibrary('read',{id:note.id})).text,'# 保留换行\n')
  assert.ok((await aLibrary('original',{id:file.id})).content===original)
  assert.ok((await aLibrary('read',{id:file.id})).text.startsWith('检索标记\n'))
  const copy=await bLibrary('read',{id:note.id})
  await bLibrary('edit',{id:note.id,revision:copy.revision,title:copy.title,text:'已在第二台修改'})
  await bLibrary('move',{id:file.id,revision:file.revision,from:'项目/原件',collection:'项目'})
  await a.node.sync(b.node.self)
  assert.equal((await aLibrary('read',{id:note.id})).text,'已在第二台修改')
  const local=await aLibrary('read',{id:file.id})
  assert.equal(local.collection,'项目')
  // The receiving peer already has the necessary ancestry before deletion.
  await b.node.sync(a.node.self)
  await aLibrary('delete',{id:file.id,revision:local.revision})
  await assert.rejects(aLibrary('read',{id:file.id}),/找不到这份资料/)
  await assert.rejects(a.node.worker({op:'export',domain:'knowledge',localOrigin:a.node.self,after:0,limit:64}), /暂停相关续传/)
  await b.node.sync(a.node.self)
  assert.equal(b.node.state().peers[0].deferred,0)
  await assert.rejects(bLibrary('read',{id:file.id}),/找不到这份资料/)
  assert.equal(b.node.state().local.write,true)

  // A late join cannot fetch an old deleted body, but may still sync other domains.
  const late=await device(t,'library-late-member',true)
  const task=await a.call('tasks','create_todo',{payload:{title:'历史缺口不影响事务同步'}})
  await pair(a.node,late.node,['tasks','knowledge'])
  await late.node.sync(a.node.self)
  assert.match(late.node.state().peers.find(peer=>peer.id===a.node.self).error,/知识库.*暂停相关续传/)
  await assert.rejects(late.call('knowledge','read',{id:file.id}),/找不到这份资料/)
  assert.equal((await late.call('tasks','get_todo',{todo_id:task.id})).title,task.title)

  assert.ok(logs.some(({message})=>/路径：局域网 \/ 私网.*知识库：新增变更/.test(message)))
  assert.ok(logs.every(({message})=>!message.includes('资料原件') && !message.includes('检索标记')))
})

test('48 mixed records reconcile offline batch deletion and delete-edit conflicts', {timeout:90000}, async t => {
  const { default: Organizer } = await loadSourceModule(t, 'organizer', 'index.ts')
  const scopes = [...domains, 'knowledge']
  const a = await device(t, 'deletion-matrix-a', true), b = await device(t, 'deletion-matrix-b', true)
  const ports = [a.node.state().port, b.node.state().port]
  function deletionHost(device) {
    const owner = Object.assign(Object.create(Organizer.prototype), { active: true, queue: Promise.resolve(),
      businessWorker: device.business, ctx: { get: () => undefined }, deleteAuthorizers: new WeakMap() })
    const host = createDeletePageHost({ prepare: (input, stillAllowed) => owner.prepareApprovedDelete(input, stillAllowed),
      commit: (input, stillAllowed) => owner.commitApprovedDelete(input, stillAllowed), confirm: async () => true })
    const signal = new AbortController().signal
    const invocation = { signal, peer: { principal: { kind: 'owner' }, signal } }
    t.after(() => host.close())
    return async (domain, items) => {
      const request = { domain, kind: 'item', ...(items.length > 1 ? { ids:items.map(item => item.id) } : { id:items[0].id }),
        ...(domain === 'bills' ? { expectedRevision: items[0].revision } : {}) }
      const { ticket } = await host.preview(invocation, request)
      const result = await host.commit(invocation, { ticket })
      if (items.length > 1) assert.deepEqual(result.items.map(item => item.status), items.map(() => 'deleted'))
    }
  }
  const removeA = deletionHost(a), removeB = deletionHost(b)
  async function seed(device, tag) {
    const batch = Object.fromEntries(scopes.map(domain => [domain, []]))
    const generator = fileURLToPath(new URL('./seed_test_data.py', import.meta.url))
    const requests = JSON.parse(execFileSync(python, ['-B', generator, '--tag', tag, '--count', '6'], { encoding: 'utf8' }))
    for (const { domain, method, arguments: args } of requests) {
      const record = await device.call(domain, method, args)
      if (method === 'create_folder') continue
      batch[domain].push(domain === 'knowledge' ? { ...record, text: args.text, collection: args.collection } : record)
    }
    assert.deepEqual(Object.values(batch).map(records => records.length), [6, 6, 6, 6])
    return batch
  }
  const left = await seed(a, 'A'), right = await seed(b, 'B')
  await pair(a.node, b.node, scopes)
  const both = async () => { await a.node.sync(b.node.self); await b.node.sync(a.node.self) }
  await both()
  // Drain forwarded copies as well as the initial exchange before exercising offline deletion.
  await both()
  const getters = { tasks: ['get_todo', 'todo_id'], calendar: ['get_event', 'id'], bills: ['get_ledger', 'id'], knowledge: ['read', 'id'] }
  const get = (device, domain, id) => device.call(domain, getters[domain][0], { [getters[domain][1]]: id })
  async function verify(device, domain, expected) {
    const actual = await get(device, domain, expected.id)
    const fields = { tasks: ['id', 'title'], calendar: ['id', 'title', 'start_at', 'end_at'], bills: ['id', 'name', 'amount_minor', 'currency'],
      knowledge: ['id', 'title', 'text', 'collection'] }[domain]
    assert.deepEqual(fields.map(field => actual[field]), fields.map(field => expected[field]))
  }
  for (const domain of scopes) {
    for (const item of left[domain]) await verify(b, domain, item)
    for (const item of right[domain]) await verify(a, domain, item)
  }

  await a.node.control({ op:'pause' })
  await b.node.control({ op:'pause' })
  for (const [origin, batch, remove] of [[a, left, removeA], [b, right, removeB]]) {
    for (const domain of ['tasks', 'calendar']) await remove(domain, batch[domain].slice(0, 2))
    await remove('bills', batch.bills.slice(0, 1))
    await origin.call('knowledge', 'delete', { id:batch.knowledge[0].id, revision:batch.knowledge[0].revision })
  }
  await removeA('tasks', [left.tasks[2]])
  await removeB('tasks', [right.tasks[2]])
  const kept = await b.call('tasks', 'update_todo', { todo_id:left.tasks[2].id, payload: { title:'保留另一台的编辑' } })
  const discard = await a.call('tasks', 'update_todo', { todo_id:right.tasks[2].id, payload: { title:'核对后仍选择删除' } })
  await verify(b, 'tasks', left.tasks[0])
  await verify(a, 'calendar', right.calendar[0])
  await a.node.control({ op:'start', mode:'network', host:'127.0.0.1', port:ports[0] })
  await b.node.control({ op:'start', mode:'network', host:'127.0.0.1', port:ports[1] })
  await both()
  await both()
  for (const device of [a, b]) for (const domain of scopes) {
    const count = ['tasks', 'calendar'].includes(domain) ? 2 : 1
    for (const item of [...left[domain].slice(0, count), ...right[domain].slice(0, count)]) {
      if (domain === 'bills') assert.equal(await get(device, domain, item.id), null)
      else await assert.rejects(get(device, domain, item.id), /not found|找不到这份资料/,
        `expected ${domain} ${item.title} to be removed on ${device === a ? 'A' : 'B'}: ${device.node.state().peers[0].error}`)
    }
    const firstSurvivor = domain === 'tasks' ? 3 : count
    const survivors = [...left[domain].slice(firstSurvivor), ...right[domain].slice(firstSurvivor)]
    for (const item of survivors) await verify(device, domain, item)
  }
  for (const [device, item, retain] of [[b, kept, true], [a, discard, false]]) {
    const { conflicts } = await device.node.control({ op:'conflicts', domain:'tasks' })
    const conflict = conflicts.find(entry => entry.key === `item:${item.id}`)
    assert.ok(conflict, 'delete versus edit must surface as an explicit conflict')
    const removed = conflict.choices.find(choice => choice.value === null)
    const edit = conflict.choices.find(choice => choice.value?.title === item.title)
    assert.ok(removed && edit, 'both deliberate choices must remain available')
    await device.node.control({ op:'resolve', domain:'tasks', key:conflict.key, choice:(retain ? edit : removed).id,
      heads:conflict.choices.map(choice => choice.id) })
  }
  await both()
  for (const device of [a, b]) {
    await verify(device, 'tasks', kept)
    await assert.rejects(get(device, 'tasks', discard.id), /not found/)
    assert.equal((await device.node.control({ op:'conflicts', domain:'tasks' })).conflicts.length, 0)
  }
})

test('device sync logs connection failures once per incident without exposing native error text', async t => {
  const {node:owner}=await device(t,'logging-owner')
  const {node:member}=await device(t,'logging-member')
  await pair(owner,member)
  await member.sync(owner.self)
  await owner.sync(member.self)
  const completed = owner.state().peers[0]
  assert.ok(completed.lastConnected && completed.lastSync)
  const logs=[]
  owner.diagnostic=(level,message)=>logs.push({level,message})
  const request=owner.endpoint.request
  owner.endpoint.request=async()=>{throw Object.assign(new Error('https://private-address.example/?token=secret'),{code:'ETIMEDOUT'})}
  const attempt = owner.sync(member.self)
  assert.equal(owner.state().peers[0].syncing,true)
  await assert.rejects(attempt)
  await assert.rejects(owner.sync(member.self))
  const offline = owner.state().peers[0]
  assert.equal(offline.syncing,false)
  assert.equal(offline.lastConnected,completed.lastConnected)
  assert.equal(offline.lastSync,completed.lastSync)
  assert.equal(logs.length,1)
  assert.equal(logs[0].level,'warn')
  assert.match(logs[0].message,/ETIMEDOUT.*\n原因：连接超时$/)
  assert.doesNotMatch(logs[0].message,/private-address|secret/)
  owner.endpoint.request=request
  await owner.sync(member.self)
  assert.equal(logs.at(-1).level,'info')
  await owner.sync(member.self)
  assert.equal(logs.length,2)
  owner.diagnostic=()=>{throw new Error('Simulated unavailable logger')}
  assert.equal((await owner.control({op:'pause'})).enabled,false)
})
test('paired native replicas exchange all three domains over pinned TLS; scoped relay survives the owner going offline', {timeout:60000}, async t=>{
  const a=await device(t,'a'), b=await device(t,'b'), c=await device(t,'c')
  await a.call('bills','create_ledger',{name:'Synthetic lunch',amount_minor:2500,currency:'CNY',entry_type:'expense',occurred_at:'2026-06-01T12:05:00+08:00'})
  await a.call('tasks','create_todo',{payload:{title:'Synthetic task'}})
  await a.call('calendar','create_event',{title:'Synthetic event',start_at:'2026-06-03T10:00:00+08:00',end_at:'2026-06-03T11:00:00+08:00'})
  await pair(a.node,b.node,domains,false)
  // Let the first join's automatic pull finish before changing the signed roster again.
  await b.node.sync(a.node.self)
  await pair(a.node,c.node,['tasks','calendar'])
  // The restricted receiver must not obtain billing data, even through a full replica.
  await c.node.sync(a.node.self)
  const records=async d=>(await d.business.call('records')).map(r=>r.title)
  await a.call('tasks','create_todo',{payload:{title:'Synthetic late'}})
  // A manual sync on the author wakes the read-only peer; C never talks to the author again.
  await a.node.control({op:'sync',id:b.node.self})
  assert.ok(!(await records(c)).includes('Synthetic late'))
  await a.node.control({op:'pause'})
  await c.node.sync(b.node.self)
  assert.deepEqual((await records(b)).filter(x=>x.startsWith('Synthetic')).sort(),['Synthetic event','Synthetic late','Synthetic lunch','Synthetic task'])
  assert.deepEqual((await records(c)).filter(x=>x.startsWith('Synthetic')).sort(),['Synthetic event','Synthetic late','Synthetic task'])
  await assert.rejects(c.node.control({op:'invite',domains,write:true}))
  await assert.rejects(c.node.control({op:'conflicts',domain:'bills'}))
  assert.equal(b.node.state().local.write,false)
})

test('a revoked device is refused, and a known device can switch transports without a new invitation', {timeout:60000}, async t=>{
  const a=await device(t,'owner'), b=await device(t,'member')
  await assert.rejects(a.node.control({op:'start',mode:'relay'}),/选择中继/)
  assert.equal(a.node.state().enabled,true)
  await pair(a.node,b.node)
  await b.node.sync(a.node.self)
  for (const d of [a,b]) {
    await d.node.control({op:'pause'})
    await d.node.control({op:'start',mode:'iroh',host:'127.0.0.1',port:await freePort(),relay:'https://127.0.0.1:1/'})
  }
  await assert.rejects(b.node.control({op:'address',id:a.node.self,address:b.node.state().address}))
  await b.node.control({op:'address',id:a.node.self,address:a.node.state().address})
  await b.call('tasks','create_todo',{payload:{title:'After switching paths'}})
  await b.node.control({op:'sync',id:a.node.self})
  assert.ok((await a.business.call('records')).some(r=>r.title==='After switching paths'))
  await a.node.control({op:'revoke',id:b.node.self})
  await assert.rejects(b.node.sync(a.node.self))
})

test('a cold member can replay witnessed revoked-author history through a peer with the owner offline', {timeout:60000}, async t => {
  const owner = await device(t, 'w-owner')
  const author = await device(t, 'w-author')
  const relay = await device(t, 'w-relay')
  const cold = await device(t, 'w-cold')
  for (const device of [owner, author, relay, cold]) device.node.tick = () => {} // control the offline order
  for (const device of [author, relay, cold]) await pair(owner.node, device.node, ['bills'])
  const config = { ...cold.node.config, op: 'start' }
  delete config.enabled
  await cold.node.control({ op:'pause' })
  const original = await author.call('bills', 'create_ledger', {
    name:'Witnessed expense', amount_minor:150, currency:'CNY', entry_type:'expense', occurred_at:'2026-06-01T12:00:00+08:00',
  })
  await owner.node.sync(author.node.self)
  await owner.call('bills', 'update_ledger', { id:original.id, patch:{note:'approved revision'} })
  await relay.node.sync(owner.node.self)
  await author.call('bills', 'create_ledger', {
    name:'Unwitnessed offline expense', amount_minor:42, currency:'CNY', entry_type:'expense', occurred_at:'2026-06-02T12:00:00+08:00',
  })
  await author.node.control({ op:'pause' })
  await owner.node.control({ op:'revoke', id:author.node.self })
  await relay.node.sync(owner.node.self)
  await owner.node.control({ op:'pause' })
  await cold.node.control(config)
  assert.equal((await cold.call('bills', 'list_ledger', {year:2026, month:6})).length, 0)
  const originalIncoming = relay.node.incoming.bind(relay.node)
  let corrupted = 0
  relay.node.incoming = async (...args) => {
    const result = await originalIncoming(...args)
    for (const row of result.events || []) {
      if (row.event.origin === author.node.self) { row.witness = '0'.repeat(128); corrupted++ }
    }
    return result
  }
  await assert.rejects(cold.node.sync(relay.node.self))
  assert.ok(corrupted)
  relay.node.incoming = originalIncoming
  await cold.node.sync(relay.node.self)
  const rows = await cold.call('bills', 'list_ledger', {year:2026, month:6})
  assert.deepEqual(rows.map(row => [row.id, row.name, row.note]), [[original.id, 'Witnessed expense', 'approved revision']])
  assert.equal(cold.node.peer(author.node.self), undefined)
})

test('an invitation cannot widen access, admit a second device, or survive expiry', async t => {
  const owner = await device(t,'issuer')
  const reader = await device(t,'reader')
  const stranger = await device(t,'stranger')
  await assert.rejects(reader.node.control({op:'preview',invite:'alcor1.not-an-invitation'}),/重新复制/)
  const scope = {domains:['tasks'],write:false}
  const {invite} = await owner.node.control({op:'invite',...scope})
  const {plan,counts}=await reader.node.control({op:'compare',invite,...scope})
  assert.ok(counts.tasks)
  const join = {op:'join',invite,plan,name:'Reader',...scope}
  await assert.rejects(reader.node.control({...join,domains:['tasks','bills']}))
  await reader.node.control(join)
  await assert.rejects(owner.node.control({op:'approve',id:reader.node.self,...scope,write:true}))
  await owner.node.control({op:'approve',id:reader.node.self,...scope})
  await reader.node.finishJoin()
  await assert.rejects(stranger.node.control(join))
  const expired = JSON.parse(Buffer.from(invite.slice(7),'base64url'))
  expired.expires = Date.now()-1
  await assert.rejects(stranger.node.control({op:'preview',invite:'alcor1.'+Buffer.from(JSON.stringify(expired)).toString('base64url')}))
  assert.equal(owner.node.state().peers.length,1)
})

test('first merge compares two nonempty ledgers without transferring bill contents before approval', async t => {
  const a=await device(t,'preview-owner'), b=await device(t,'preview-member')
  const scope={domains:['bills'],write:true}
  for (const [node,ids,amount] of [[a,['common','changed','only-a'],100],[b,['common','changed','only-b'],200]]) {
    for (const id of ids) {
      await node.call('bills','create_ledger',{id,name:id,amount_minor:id==='changed'?amount:50,currency:'CNY',
        entry_type:'expense',occurred_at:'2026-06-01T12:00:00+08:00'})
    }
  }
  const {invite}=await a.node.control({op:'invite',...scope})
  const {counts,plan}=await b.node.control({op:'compare',invite,...scope})
  assert.deepEqual(counts.bills,{localOnly:1,remoteOnly:1,same:1,different:1})
  const join={op:'join',invite,plan,name:'preview member',...scope}
  await assert.rejects(b.node.control({...join,plan:'00000000-0000-4000-8000-000000000000'}))
  await b.node.control(join)
  assert.deepEqual(a.node.state().requests[0].counts,counts)
  assert.equal(a.node.state().peers.length,0)
  assert.equal((await b.call('bills','list_ledger',{year:2026,month:6})).length,3)
})

test('paired scope expansion needs both devices; replacement, restart, rejection and immediate narrowing', { timeout: 30000 }, async t => {
  let member
  // Close the reopened replica before the device fixture removes its database.
  t.after(() => member?.close())
  const a = await device(t, 'scope-owner'), b = await device(t, 'scope-member')
  a.node.tick = b.node.tick = () => {}
  await pair(a.node, b.node, ['tasks'], false)
  await a.call('bills', 'create_ledger', { name:'Restricted', amount_minor:7, currency:'CNY',
    entry_type:'expense', occurred_at:'2026-06-01T12:00:00+08:00' })
  const bMember = () => a.node.peer(b.node.self)
  const grant = (domains, write) => a.node.control({ op:'grant', id:b.node.self, domains, write })

  await grant(['tasks','calendar'],true)
  await b.node.sync(a.node.self)
  const stale = b.node.state().scopeOffer
  assert.deepEqual(bMember().domains, ['tasks'])
  assert.equal(bMember().write, false)
  await grant(['tasks','bills'],true)
  await b.node.control({ op:'acceptGrant', offer:stale.id })
  const valid = b.node.state().scopeOffer
  assert.notEqual(valid.id, stale.id)
  assert.deepEqual(b.node.state().local, { domains:['tasks'],write:false })
  assert.equal((await b.call('bills', 'list_ledger', {year:2026,month:6})).length, 0)

  // Persist the affirmative local decision while the owner is unavailable. Never pre-grant.
  const saved = { ...a.node.config, op:'start' }
  delete saved.enabled
  await a.node.control({op:'pause'})
  await b.node.control({op:'acceptGrant',offer:valid.id})
  assert.equal(b.node.state().grantDecision.id, valid.id)
  assert.deepEqual(bMember().domains, ['tasks'])
  const bConfig = { ...b.node.config, op:'start' }
  delete bConfig.enabled
  await b.node.control({op:'pause'})
  member = new PeerReplica({file:b.node.file,credential:b.node.credential,worker:b.node.worker,interval:3600000})
  member.tick = () => {}
  await member.control(bConfig)
  await a.node.control(saved)
  await member.sync(a.node.self)
  assert.equal(member.state().scopeOffer, null)
  assert.deepEqual(member.state().local, { domains:['tasks','bills'],write:true })
  assert.equal((await b.call('bills', 'list_ledger', {year:2026,month:6}))[0].name, 'Restricted')

  // Replace all scopes: the removed ones stop immediately; the new domain remains opt-in.
  await grant(['calendar'],false)
  assert.deepEqual(bMember().domains, [])
  assert.equal(bMember().write, false)
  await member.sync(a.node.self)
  const replacement = member.state().scopeOffer
  assert.deepEqual(member.state().local, { domains:[],write:false })
  await member.control({op:'rejectGrant',offer:replacement.id})
  assert.equal(member.state().scopeOffer, null)
  assert.deepEqual(bMember().domains, [])
  await assert.rejects(member.control({op:'acceptGrant',offer:replacement.id}))
})


test('one-click setup prefers an existing private peer network, never an external or container address', () => {
  const nic = address => [{ address, internal:false }]
  const interfaces = {en0:nic('203.0.113.9'), docker0:nic('172.17.0.1'), 'vEthernet (WSL)':nic('172.20.0.1')}
  assert.equal(localNetwork(interfaces).suggestedHost,'127.0.0.1')
  interfaces.WiFi=nic('192.168.1.30')
  assert.equal(localNetwork(interfaces).suggestedHost,'192.168.1.30')
  interfaces.utun4=nic('100.90.80.70')
  const result=localNetwork(interfaces)
  assert.equal(result.suggestedHost,'100.90.80.70')
  assert.ok(result.addresses.includes('203.0.113.9'))
})

test('Mac excludes organizer data even on a previously paired full replica, without blocking bills', async t=>{
  const mac=await device(t,'mac'), other=await device(t,'other')
  await pair(mac.node,other.node)
  await other.node.sync(mac.node.self)
  mac.node.appleNative=true
  const calls=[],worker=mac.node.worker
  mac.node.worker=(req,authorize)=>{calls.push(req.domain);return worker(req,authorize)}
  assert.deepEqual(mac.node.state().local.domains,['bills'])
  await assert.rejects(mac.node.control({op:'invite',domains,write:true}))
  await mac.call('tasks','create_todo',{payload:{title:'Old local reminder'}})
  await other.call('calendar','create_event',{title:'Other event',start_at:'2026-06-03T10:00:00+08:00',end_at:'2026-06-03T11:00:00+08:00'})
  await other.call('bills','create_ledger',{name:'Lunch',amount_minor:2500,currency:'CNY',entry_type:'expense',occurred_at:'2026-06-01T12:05:00+08:00'})
  await mac.node.sync(other.node.self)
  await other.node.sync(mac.node.self)
  assert.deepEqual([...new Set(calls)],['bills'])
  const titles=async d=>(await d.business.call('records')).map(r=>r.title)
  assert.ok((await titles(mac)).includes('Lunch'))
  assert.ok(!(await titles(mac)).includes('Other event'))
  assert.ok(!(await titles(other)).includes('Old local reminder'))
})

test('Dev does not resume a legacy daily roster or reuse its credential', async t=>{
  const {peerStorage}=await import('../../packages/dsh-alcor-organizer/src/peer-replica.js')
  const dir=await mkdtemp(join(tmpdir(),'alcor-dev-peer-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const daily=peerStorage('machine',dir,false), dev=peerStorage('machine',dir,true)
  assert.equal(daily.file,join(dir,'peer-devices.sqlite3'))
  assert.equal(daily.key,peerCredentialKey('machine',dir))
  assert.notEqual(dev.key,daily.key)
  assert.notEqual(dev.file,daily.file)
  const node=new PeerReplica({file:dev.file,appleNative:true,network:()=>assert.fail('automatic pairing')})
  t.after(()=>node.close())
  await node.resume()
  assert.equal(node.state().enabled,false)
  assert.deepEqual(node.state().availableDomains.sort(),['bills','knowledge'])
})

test('ledger capability handshake keeps v1 peer ordinary traffic and replays extensions after upgrade', async t => {
  const owner=await device(t,'finance-new'), client=await device(t,'finance-old')
  await pair(owner.node,client.node,['bills'])
  // finishJoin starts a pull. Finish it before creating the two entries under test.
  await client.node.sync(owner.node.self)
  const add=(name,extra={})=>owner.call('bills','create_ledger',{name,amount_minor:5100,currency:'CNY',entry_type:'expense',occurred_at:'2026-12-31T11:15:00Z',...extra})
  await add('Transfer',{kind:'transfer'})
  await add('Coffee')
  const request={op:'pull',dataset:owner.node.roster().dataset,domain:'bills',after:0}
  const incoming=payload=>owner.node.incoming(owner.node.generation,client.node.self,payload)
  const legacy=await incoming(request)
  assert.ok(legacy.events.some(({event})=>event.value?.name==='Coffee'))
  assert.ok(!legacy.events.some(({event})=>event.value?.name==='Transfer'))
  assert.match(owner.node.state().peers[0].error,/旧版/)
  const extended=await incoming({...request,finance:2})
  assert.ok(extended.events.some(({event})=>event.value?.finance_v2?.kind==='transfer'))
  await client.node.sync(owner.node.self)
  const page=await client.call('bills','query_ledger',{})
  assert.equal(page.total,2)
  assert.equal(page.totals[0].expense_minor,'5100')
})
