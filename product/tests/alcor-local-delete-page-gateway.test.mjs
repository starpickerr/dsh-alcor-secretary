import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { createDeletePageHost } from '../../packages/dsh-alcor-secretary/src/delete-page-host.js'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'

test('actual Gateway binds previews to owner peers, then requires separate local confirmation', async t => {
  const { Context } = await import('@deepseek-ai/cordis')
  const { TypertRemoteService } = await import('@deepseek-ai/dsh-typert-protocol')
  const { default: Typert } = await import('@deepseek-ai/dsh-typert-registry')
  const { default: Gateway } = await import('@deepseek-ai/dsh-api-gateway')
  const { default: RemoteAccess } = await import('@deepseek-ai/dsh-api-remote-access')
  const { HostConnectionService } = await import('@deepseek-ai/dsh-client-connection')
  const { remote } = await import('../../packages/dsh-alcor-organizer/src/remote.js')
  const output = await mkdtemp(join(process.cwd(), '.alcor-delete-gateway-')), data = await mkdtemp(join(tmpdir(), 'alcor-delete-gateway-'))
  const worker = new BusinessWorker(data, { worker: new URL('../../packages/dsh-alcor-secretary/business/worker.py', import.meta.url) }), ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose(); await worker.close(); await rm(output, { recursive: true, force: true }); await rm(data, { recursive: true, force: true }) })
  const file = join(output, 'organizer.mjs')
  await build({ entryPoints: ['packages/dsh-alcor-organizer/src/index.ts'], outfile: file, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24', logLevel: 'silent' })
  const Organizer = (await import(pathToFileURL(file).href)).default
  let confirmed = false, prompts = 0
  const stages = []
  class TestOrganizer extends TypertRemoteService { constructor(ctx) {
    super(ctx, 'alcorOrganizer'); this.active = true; this.queue = Promise.resolve(); this.businessWorker = worker; this.deleteAuthorizers = new WeakMap()
    this.pageDeletes = createDeletePageHost({ prepare: (request, authorize) => this.prepareApprovedDelete(request, authorize),
      commit: (plan, authorize) => this.commitApprovedDelete(plan, authorize), confirm: async () => { prompts++; return confirmed },
      trace: stage => stages.push(stage) })
  } }
  for (const name of ['assertActive','serialize','business','prepareLocalDelete','commitLocalDelete','prepareApprovedDelete','commitApprovedDelete','preparePageDelete','commitPageDelete','cancelPageDelete']) Object.defineProperty(TestOrganizer.prototype, name, Object.getOwnPropertyDescriptor(Organizer.prototype, name))
  await ctx.plugin(Typert); await ctx.plugin(RemoteAccess); await ctx.plugin(Gateway, {}); await ctx.plugin(TestOrganizer)
  ctx.typert.register({ package: '@alcor/organizer', face: 'host', schemas: [], invocations: remote.descriptors, model: { services: [], events: [], objects: [] } })
  const auth = { isAuthenticated: () => true, authenticateApi() {} }; await ctx.plugin(inner => { new HostConnectionService(inner, [], auth) })
  const owner = ctx.connection.admit({ headers: { host: 'localhost', origin: 'http://localhost' } }).peer
  const other = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
  const outsider = ctx.connection.createPeer({ principal: { kind: 'synthetic-delegate' }, interactions: 'none' })
  ctx.remoteAccess.registerPolicy('synthetic-delegate', { bindings: () => [{ resource: { kind: 'global' }, role: { name: 'test-delete', resource: 'global', actions: ['alcorOrganizer/preparePageDelete','alcorOrganizer/commitPageDelete'] } }] })
  const call = (method, request, peer = owner) => ctx.typertGateway.invoke({ namespace: 'alcorOrganizer', method, args: { request }, peer })
  const invoke = (domain, method, args) => worker.call('invoke', { domain, method, arguments: args })
  const row = await invoke('tasks', 'create_todo', { payload: { title: 'Synthetic' } })
  const event = await invoke('calendar', 'create_event', { title: 'Synthetic event', start_at: '2026-11-01T09:00:00Z', end_at: '2026-11-01T10:00:00Z' })
  const bill = await invoke('bills', 'create_ledger', { name: 'Synthetic bill', amount_minor: 123, currency: 'CNY', entry_type: 'expense', occurred_at: '2026-11-01T09:00:00Z' })
  for (const [domain, method, args] of [['tasks', 'delete_todo', { todo_id: row.id }], ['calendar', 'delete_event', { id: event.id }], ['bills', 'delete_ledger', { id: bill.id }]]) {
    for (const peer of [owner, other]) await assert.rejects(call('business', { domain, method, arguments: args }, peer), /人工确认/)
  }
  for (const peer of [owner, other]) {
    const preview = await call('preparePageDelete', { domain: 'tasks', kind: 'item', id: row.id }, peer)
    await assert.rejects(call('commitPageDelete', { ticket: preview.ticket }, peer === owner ? other : owner), /失效/)
    await assert.rejects(call('commitPageDelete', { ticket: preview.ticket }, peer), /取消|未获确认/)
  }
  assert.equal(prompts, 2)
  await assert.rejects(call('preparePageDelete', { domain: 'tasks', kind: 'item', id: row.id }, outsider), /所有者/)
  for (const peer of [owner, other, outsider]) await assert.rejects(call('commitPageDelete', { ticket: '00000000-0000-0000-0000-000000000000' }, peer), /失效|所有者|Invalid/)
  await assert.rejects(call('preparePageDelete', { domain: 'tasks', kind: 'item', id: row.id, principal: { kind: 'owner' } }, outsider))
  assert.equal(await call('cancelPageDelete', { ticket: '00000000-0000-0000-0000-000000000000' }), false)
  const current = await call('business', { domain: 'tasks', method: 'update_todo', arguments: { todo_id: row.id, payload: { title: 'Ordinary update' } } })
  assert.equal(current.title, 'Ordinary update')
  assert.equal((await invoke('bills', 'get_ledger', { id: bill.id })).id, bill.id)
  assert.equal((await invoke('calendar', 'get_event', { id: event.id })).id, event.id)
  const series = await invoke('calendar', 'create_event', { title: 'Synthetic repeat', start_at: '2026-11-01T09:00:00Z', end_at: '2026-11-01T10:00:00Z', repeat_frequency: 'daily', repeat_timezone: 'UTC' })
  confirmed = true
  const preview = await call('preparePageDelete', { domain: 'calendar', kind: 'item', id: series.id, scope: 'future', occurrenceOn: '2026-11-03' })
  await call('commitPageDelete', { ticket: preview.ticket })
  assert.equal((await invoke('calendar', 'get_event', { id: series.id })).repeat_until, '2026-11-02')
  await call('business', { domain: 'calendar', method: 'update_event', arguments: { id: series.id, patch: { repeat_until: null } } })
  const second = await invoke('tasks', 'create_todo', { payload: { title: 'Synthetic batch' } })
  const batch = { domain: 'tasks', kind: 'item', ids: [row.id, second.id] }
  await assert.rejects(call('preparePageDelete', { ...batch, ids: [row.id, row.id] }), /范围/)
  const batchPreview = await call('preparePageDelete', batch)
  assert.deepEqual(batchPreview.targets.map(item => item.id), [row.id, second.id])
  const previousPrompts = prompts
  const execution = await call('commitPageDelete', { ticket: batchPreview.ticket })
  assert.equal(prompts, previousPrompts + 1)
  assert.deepEqual(execution.items.map(item => item.status), ['deleted', 'deleted'])
  await assert.rejects(invoke('tasks', 'get_todo', { todo_id: row.id }), /not found/)
  await assert.rejects(invoke('tasks', 'get_todo', { todo_id: second.id }), /not found/)
  const [firstItem, changedItem, lastItem] = await Promise.all(['Batch first', 'Batch changed', 'Batch last']
    .map(title => invoke('tasks', 'create_todo', { payload: { title } })))
  const stale = await call('preparePageDelete', { ...batch, ids: [firstItem.id, changedItem.id, lastItem.id] })
  await invoke('tasks', 'update_todo', { todo_id: changedItem.id, payload: { title: 'Changed after preview' } })
  const partial = await call('commitPageDelete', { ticket: stale.ticket })
  assert.deepEqual(partial.items.map(item => item.status), ['deleted', 'needs_review', 'not_started'])
  const history = stages.slice(-4)
  assert.deepEqual(history.map(({ stage, count }) => [stage, count]),
    [['confirmed', 3], ['deleted', 1], ['needs_review', 1], ['not_started', 1]])
  assert.equal(new Set(history.map(row => row.id)).size, 1)
  assert.notEqual(history[0].id, stale.ticket)
  assert.deepEqual(Object.keys(history[0]).sort(), ['count', 'domain', 'id', 'stage'])
  assert.equal((await invoke('tasks', 'get_todo', { todo_id: lastItem.id })).title, 'Batch last')
  const nextEvent = await invoke('calendar', 'create_event', { title: 'Second synthetic event', start_at: '2026-11-04T09:00:00Z', end_at: '2026-11-04T10:00:00Z' })
  const calendarBatch = await call('preparePageDelete', { domain: 'calendar', kind: 'item', ids: [event.id, nextEvent.id] })
  const calendarResult = await call('commitPageDelete', { ticket: calendarBatch.ticket })
  assert.deepEqual(calendarResult.items.map(item => item.status), ['deleted', 'deleted'])
  for (const item of [event, nextEvent]) await assert.rejects(invoke('calendar', 'get_event', { id: item.id }), /not found/)
  assert.equal((await invoke('calendar', 'get_event', { id: series.id })).repeat_until, null)
})

test('batch retry selects only untouched records and preserves unresolved results', async () => {
  const { deletionGroups, mergeDeletionReceipt, retryableDeletionItems } =
    await import('../../packages/dsh-alcor-secretary/src/batch-delete-receipt.js')
  const before = [
    { id: 'a', title: '本机已删除', status: 'deleted' },
    { id: 'b', title: 'Apple 等待中', status: 'pending' },
    { id: 'c', title: '尚不确定', status: 'needs_review' },
    { id: 'd', title: '未执行', status: 'not_started' },
  ]
  const retry = retryableDeletionItems(before)
  assert.deepEqual(retry.map(item => item.id), ['d'])
  assert.deepEqual(mergeDeletionReceipt(before, { status: 'deleted' }, retry),
    [...before.slice(0, 3), { id: 'd', title: '未执行', status: 'deleted' }])
  const uncertain = mergeDeletionReceipt(before, { status: 'needs_review' }, retry)
  assert.deepEqual(retryableDeletionItems(uncertain), [])
  assert.deepEqual(deletionGroups(uncertain).map(group => [group.status, group.items.map(item => item.id)]),
    [['deleted', ['a']], ['pending', ['b']], ['needs_review', ['c', 'd']]])
})

test('direct Apple delete uses live owner confirmation and rejects stale or consumed tickets', async t => {
  const output = await mkdtemp(join(process.cwd(), '.alcor-delete-source-'))
  const data = await mkdtemp(join(tmpdir(),'alcor-source-'))
  const previous = { ...process.env }
  let worker
  try {
    process.env.ALCOR_DEV='1'
    process.env.DSH_HOME=data
    worker = new BusinessWorker(join(data,'business'), {worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  } finally {
    for (const key of ['ALCOR_DEV','DSH_HOME']) {
      if (previous[key]===undefined) delete process.env[key]
      else process.env[key]=previous[key]
    }
  }
  t.after(async () => {
    await worker.close()
    await rm(output,{recursive:true,force:true})
    await rm(data,{recursive:true,force:true})
  })
  const file = join(output,'organizer.mjs')
  await build({entryPoints:['packages/dsh-alcor-organizer/src/index.ts'],outfile:file,bundle:true,packages:'external',format:'esm',platform:'node',target:'node24'})
  const Organizer = (await import(pathToFileURL(file).href)).default
  const owner = Object.assign(Object.create(Organizer.prototype),{ctx:{},active:true,queue:Promise.resolve(),businessWorker:worker})
  const signal = new AbortController().signal
  const invocation = {signal,peer:{signal,principal:{kind:'owner'}}}
  let confirmed = false
  const gate = createDeletePageHost({
    prepare:(request,authorize)=>owner.prepareApprovedDelete(request,authorize),
    commit:(prepared,authorize)=>owner.commitApprovedDelete(prepared,authorize),
    confirm:async request=>{ assert.match(request.displayDetail,/Apple/); return confirmed },
  })
  t.after(()=>gate.close())
  for (const domain of ['tasks','calendar']) {
    const {groups:[group]} = await worker.call('apple_source',{domain,action:'catalog'})
    assert.match(group.source,/Dev/)
    await worker.call('apple_source',{domain,action:'select',group:group.id,access:'write'})
    const task = domain==='tasks'
    const payload = {category_id:group.id,title:'Synthetic'}
    const {id} = await worker.call('invoke',{domain,method:task?'create_todo':'create_event',request_id:crypto.randomUUID(),
      arguments:task?{payload}:{...payload,start_at:'2026-12-01T10:00:00Z',end_at:'2026-12-01T11:00:00Z'}})
    const preview = ()=>gate.preview(invocation,{kind:'item',domain,id})
    const cancelled = await preview()
    confirmed=false
    await assert.rejects(gate.commit(invocation,cancelled),/取消/)
    const stale = await preview()
    confirmed=true
    await worker.call('apple_source',{domain,action:'select',group:group.id,access:'read'})
    await assert.rejects(gate.commit(invocation,stale),/权限|只读/)
    await worker.call('apple_source',{domain,action:'select',group:group.id,access:'write'})
    const args = {domain,method:task?'list_todos':'list_events',arguments:task?{}:{start:'2026-12-01T00:00:00Z',end:'2026-12-02T00:00:00Z'}}
    assert.equal((await worker.call('invoke',args))[0].id,id)
    const ticket = await preview()
    assert.equal((await gate.commit(invocation,ticket)).deleted,true)
    assert.deepEqual(await worker.call('invoke',args),[])
    await assert.rejects(gate.commit(invocation,ticket),/失效/)
  }
})
