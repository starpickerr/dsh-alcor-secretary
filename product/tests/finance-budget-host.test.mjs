import test from 'node:test'
import assert from 'node:assert/strict'
import { financeAgent, financeGuard } from '../../packages/dsh-alcor-secretary/src/finance-tools.js'
import { classifyCapability } from '../../packages/dsh-alcor-secretary/src/security-policy.js'

test('budget detail is a bounded read and only returns the allocated business fields', async () => {
  const request = {domain:'bills',method:'budget_detail',arguments:{id:'budget-1',category:'饮品',limit:500,offset:80}}
  const item = {id:'row',name:'咖啡 6222999988887777',category:'饮品',amount_minor:'375',original_minor:'1800',
    currency:'CNY',date:'2026-03-05',note:'do not send',order_id:'raw reference',other:'unknown private data'}
  const ctx = {get:key=>key==='permissionPresets'?{current:()=> 'read-only'}:null,
    alcorOrganizer:{business:async({domain,method,arguments:args})=>{
      assert.equal(domain,'bills')
      assert.equal(method,'budget_detail')
      assert.deepEqual(args,{...request.arguments,limit:40})
      return {id:args.id,name:'Cafe',category:args.category,used_minor:'1300',category_minor:'700',available_minor:'1500',revision:2,amount_minor:'375',offset:80,limit:40,total:81,
        currency:'CNY',items:[item],private_notes:'secret'}
    }}}
  const execution = {agent:{session:{id:'owner'}},name:'alcor_business',arguments:request,callId:'detail'}
  assert.equal(classifyCapability(execution.name,request).kind,'read')
  assert.equal(financeGuard(ctx,execution),undefined)
  const {result}=await financeAgent(ctx,()=>true)(request.method,request.arguments,undefined,execution)
  assert.equal(result.items[0].amount_minor,'375')
  assert.equal(result.items[0].original_minor,'1800')
  assert.equal(result.items[0].id,'row')
  assert.equal(result.total,81)
  assert.deepEqual([result.revision,result.used_minor,result.category_minor,result.available_minor,result.amount_minor],[2,'1300','700','1500','375'])
  assert.doesNotMatch(JSON.stringify(result),/raw reference|62229999|do not send|unknown private|secret/)
})

test('Agent budget drill-down uses the registered worker, cutoff and split refund allocation', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { BusinessWorker } = await import('../../packages/dsh-alcor-organizer/src/business.js')
  const root=await mkdtemp(join(tmpdir(),'budget-agent-'))
  const worker=new BusinessWorker(root,{worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  t.after(async()=>{ await worker.close(); await rm(root,{recursive:true,force:true}) })
  const dispatch=({method,arguments:args,requestId})=>worker.call('invoke',{domain:'bills',method,arguments:args,request_id:requestId})
  const [detail]=await dispatch({method:'catalog',arguments:{method:'budget_detail'}})
  assert.equal(detail.effect,'query')
  assert.deepEqual(detail.permissions,['bills.read'])
  const plan=await dispatch({method:'save_budget',arguments:{payload:{name:'合成预算',currency:'CNY',amount_minor:150000,start:'2026-03-01',period:'monthly'}}})
  const seed={name:'午餐',kind:'expense',currency:'CNY',amount_minor:1000,occurred_at:'2026-03-03T10:00:00+08:00'}
  const original=await dispatch({method:'create_ledger',arguments:{...seed,note:'blocked private data',
    splits:[{category:'饮品',amount_minor:600},{category:'其他',amount_minor:400}]}})
  await dispatch({method:'create_ledger',arguments:{...seed,kind:'refund',amount_minor:200,original_id:original.id}})
  await dispatch({method:'create_ledger',arguments:{...seed,category:'饮品',exclude_budget:true}})
  await dispatch({method:'create_ledger',arguments:{...seed,category:'饮品',occurred_at:'2026-03-20T10:00:00+08:00'}})
  const invoke=financeAgent({get:()=>null,alcorOrganizer:{business:dispatch}},()=>true)
  // The trend and the full ledger must count a split payment only once.
  const overview=await dispatch({method:'budget_detail',arguments:{id:plan.id,as_of:'2026-03-10',limit:1}})
  assert.equal(overview.total,1)
  assert.equal(overview.items[0].amount_minor,'800')
  assert.deepEqual(overview.daily,[{date:'2026-03-03',amount_minor:'800'}])
  const request={domain:'bills',method:'budget_detail',arguments:{id:plan.id,category:'饮品',as_of:'2026-03-10',timezone:'Asia/Shanghai',expected_revision:plan.revision}}
  const exec={agent:{session:{id:'local'}},name:'alcor_business',arguments:request,callId:'drill'}
  const {result}=await invoke(request.method,request.arguments,undefined,exec)
  assert.equal(result.total,1)
  assert.equal(result.used_minor,'800')
  assert.equal(result.category_minor,'480')
  assert.equal(result.items[0].original_minor,'1000')
  assert.equal(result.items[0].amount_minor,'480')
  assert.equal(result.items[0].id,original.id)
  assert.doesNotMatch(JSON.stringify(result),/blocked private data/)
  const payments={year:2026,currency:'CNY',timezone:'Asia/Shanghai',as_of:'2026-03-10'}
  const [daily]=await dispatch({method:'ledger_periods',arguments:{...payments,basis:'consumption'}})
  const [cash]=await dispatch({method:'ledger_periods',arguments:{...payments,basis:'cash'}})
  const [index]=await dispatch({method:'ledger_periods',arguments:{}})
  assert.equal(daily.month,3)
  assert.deepEqual([daily.income_minor,daily.expense_minor],['0','1800'])
  assert.deepEqual([cash.income_minor,cash.expense_minor],['200','2000'])
  assert.equal(index.count,daily.count)
  assert.equal(Object.hasOwn(index,'expense_minor'),false)
  await assert.rejects(invoke(request.method,{...request.arguments,expected_revision:99},undefined,exec),/预算已修改/)
})
