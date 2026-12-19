import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { python } from './platform-python.mjs'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'
import { financeAgent, financeGuard, financeApproval, financeView } from '../../packages/dsh-alcor-secretary/src/finance-tools.js'

test('finance ownership, replay digest, concurrency and accurate comparisons',()=>{
  execFileSync(python,['-B','product/tests/finance-host.py'])
})

test('Agent finance context: session reference, aggregate details and version checks',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'alcor-finance-agent-'))
  const worker=new BusinessWorker(dir,{worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  t.after(async()=>{await worker.close();await rm(dir,{recursive:true,force:true})})
  const ctx={get:()=>undefined,alcorOrganizer:{business:({domain,method,arguments:args,requestId})=>worker.call('invoke',{domain,method,arguments:args,request_id:requestId})}}
  const finance=financeAgent(ctx,()=>true)
  const session={id:'one'}
  let call=0
  const invoke=async(method,args,owner=session,id=String(++call))=>finance(method,args,undefined,{
    agent:{session:owner},name:'alcor_business',arguments:{domain:'bills',method,arguments:args},callId:id,
  })
  const {result:amount}=await invoke('finance_amount',{currency:'CNY',amount:'18'})
  const payload={name:'午餐',entry_type:'expense',amount_minor:Number(amount.amount_minor),channel:'微信',currency:'CNY',
    occurred_at:'2026-12-13T12:00:00+08:00',note:'dangerous raw private content',counterparty:'622212345678901234'}
  const created=await invoke('create_ledger',payload,session,'first')
  assert.equal(created.result.amount_minor,1800)
  assert.doesNotMatch(JSON.stringify(created),/dangerous|6222123/)
  const again=await invoke('create_ledger',payload,session,'first')
  assert.equal(again.result.id,created.result.id)
  const edit={id:'$last',patch:{amount_minor:2000}}
  await assert.rejects(invoke('update_ledger',edit,{id:'other'}),/最近流水/)
  const edited=await invoke('update_ledger',edit)
  assert.equal(edited.result.amount_minor,2000)
  await assert.rejects(invoke('update_ledger',{...edit,expectedRevision:created.result.revision}),/conflict|版本|变化/)
  const query=await invoke('query_ledger',{start:'2026-12-01',end:'2026-12-31',limit:500})
  assert.equal(query.result.total,1)
  assert.equal(query.result.limit,40)
  assert.equal(query.result.totals[0].expense_minor,'2000')
  const batch=await invoke('batch_update_ledger',{match:{keyword:'午餐'},patch:{project:'研究'}})
  assert.equal(batch.result.updated,1)
  const undo=await invoke('undo_ledger_batch',{batch_id:'$last'})
  assert.equal(undo.result.restored,1)
})

test('finance gates never relax host denial, inject raw files or write in read-only mode',async()=>{
  const ctx={get:name=>name==='permissionPresets'?{current:()=> 'read-only'}:undefined}
  const exec=method=>({agent:{session:{}},name:'alcor_business',arguments:{domain:'bills',method,arguments:{files:[{content:'raw'}]}}})
  assert.match(financeGuard(ctx,exec('import_files')),/alcor_import_bills/)
  assert.match(financeGuard(ctx,exec('export_ledger')),/alcor_export_bills/)
  assert.match(financeGuard(ctx,exec('create_ledger')),/查询/)
  assert.equal(financeGuard(ctx,exec('query_ledger')),undefined)
  assert.deepEqual(await financeApproval(ctx,exec('merge_category'),()=>({kind:'deny'})),{kind:'deny'})
  assert.deepEqual(await financeApproval({},exec('merge_category'),()=>({kind:'cancel'})),{kind:'cancel'})
  const view=financeView({items:Array.from({length:80},()=>({name:'a\n\u202eb',note:'secret',order_id:'private'}))})
  assert.equal(view.result.items.length,40)
  assert.equal(view.truncated,true)
  assert.doesNotMatch(JSON.stringify(view),/secret|private|\u202e/)
})

import { loadSourceModule } from './source-test-modules.mjs'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import {bindScopeParent,createScope,scopeTarget} from '@deepseek-ai/dsh-scope'
import { apply } from '../../packages/dsh-alcor-secretary/src/tools.js'

test('owner-only finance links recheck permission and dispatch through a trusted Agent tool',async t=>{
  const {default:Organizer}=await loadSourceModule(t,'organizer','index.ts')
  const dir=await mkdtemp(join(tmpdir(),'alcor-finance-guard-'))
  const worker=new BusinessWorker(dir,{worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  const ctx=new Context()
  t.after(async()=>{await ctx.fiber.dispose();await worker.close();await rm(dir,{recursive:true,force:true})})
  let turn=0,mode='danger-full-access',denyTarget=false
  ctx.provide('agents',{turnBoundaryOf:()=>({openTurnStartSeq:turn,lastTurn:turn})})
  ctx.provide('permissionPresets',{current:()=>mode})
  await ctx.plugin(SystemPrompt,{})
  await ctx.plugin(Tools)
  await ctx.plugin(NativeExecutor)
  ctx.provide('alcorSecretary',{mcpAllowed:()=>false})
  const organizer=Object.assign(Object.create(Organizer.prototype),{ctx:{},active:true,queue:Promise.resolve(),businessWorker:worker})
  ctx.provide('alcorOrganizer',organizer)
  const preset={},agent={session:{header:{},id:'synthetic-finance'}}
  bindScopeParent(agent,preset)
  await ctx.plugin(Object.assign(inner=>apply(createScope(inner,preset).ctx),{inject:['tools','systemPrompt','alcorSecretary','alcorOrganizer']}))
  ctx.tools.guard(e=>denyTarget && e.arguments?.domain==='tasks'?'denied':undefined)
  const step=source=>{turn++;return ctx.waterfall(scopeTarget(agent,agent),'agent/pre-step',{agent,messages:[{source}]},async()=>{})}
  let seq=0
  const call=async(method,args)=>(await ctx.tools.execute({agent,signal:AbortSignal.timeout(5000),calls:[{type:'tool-call',id:'f-'+(++seq),name:'alcor_business',arguments:JSON.stringify({domain:'bills',method,arguments:args})}]})).results[0].result
  await step({kind:'user'})
  const made=await call('create_ledger',{name:'测试垫付',currency:'CNY',amount_minor:60000,entry_type:'expense',kind:'advance',occurred_at:'2026-12-13T13:00:00+08:00'})
  assert.equal(made.isError,false,JSON.stringify(made))
  const args={kind:'reimbursement',id:made.value.result.id,domain:'tasks'}
  const create=()=>call('link_finance_reminder',{...args,when:'2099-05-01T08:00:00+08:00'})
  mode='read-only'
  assert.equal((await create()).isError,true)
  mode='danger-full-access'
  denyTarget=true
  assert.equal((await create()).isError,true)
  denyTarget=false
  for (const source of [{kind:'user',principal:{kind:'guest'}},{kind:'schedule'}]) {
    await step(source)
    assert.equal((await create()).isError,true)
    assert.equal((await call('finance_links',args)).isError,true)
  }
  await step({kind:'user'})
  assert.equal((await call('finance_links',{})).isError,true)
  const result=await create()
  assert.equal(result.isError,false,JSON.stringify(result))
  assert.equal((await create()).isError,false)
  const links=await call('finance_links',args)
  assert.equal(links.value.result.items.length,1)
  assert.equal((await worker.call('records')).filter(r=>r.kind==='task').length,1)
  assert.equal((await call('get_obligation',{id:args.id})).value.result.state,'open')
  const request={method:'finance_links',arguments:args,requestId:'owner'}
  let active=true
  const promise=organizer.financeForAgent(request,()=>active)
  active=false
  await assert.rejects(promise,/撤销/)
  await assert.rejects(organizer.business({domain:'bills',...request}),/本机/)
  organizer.ctx={invocation:{peer:{principal:{kind:'guest'}}}}
  for (const rpc of [()=>organizer.read({}),()=>organizer.archive({}),()=>organizer.write({record:{kind:'bill'}}),()=>organizer.business({domain:'bills',method:'list_statements'})]) await assert.rejects(rpc(),/本机/)
})
