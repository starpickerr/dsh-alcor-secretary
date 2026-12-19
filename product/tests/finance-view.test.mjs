import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as view from '../../packages/dsh-alcor-secretary/src/bill-view.js'

test('ledger queries keep currency bounds exact across years',()=>{
  assert.equal(view.stepMonth('2025-12',1),'2026-01')
  assert.equal(view.stepMonth('2026-01',-1),'2025-12')
  assert.deepEqual(view.ledgerParams({q:'  南门 ',min:'1.01',max:'42',kind:'',status:'posted'},'CNY'),{q:'南门',min_minor:101,max_minor:4200,status:'posted',currency:'CNY'})
  assert.throws(()=>view.ledgerParams({min:'11',max:'1'},'CNY'))
  assert.throws(()=>view.ledgerParams({start:'2024-02-29',end:'2024-01-01'},'JPY'))
  assert.throws(()=>view.amountMinor('0.11','JPY'))
  assert.throws(()=>view.amountMinor('1000000000000000','CNY'))
})
test('split allocation and edit preserve parent amount and original timezone',()=>{
  const r=view.billRecord({id:'1',currency:'CNY',name:'餐厅',amount_minor:15000,occurred_at:'2024-02-29T12:01:00+08:00',status:'posted',kind:'expense',entry_type:'expense',tags:['科研'],revision:5,projection_revision:2})
  assert.equal(r.revision,2)
  assert.equal(r.business.revision,5)
  const form=view.billValues(r)
  form.splits=[{category:'餐饮',amount:'80',project:'聚会'},{category:'生活',amount:'70'}]
  const payload=view.billPayload(form,r)
  assert.deepEqual(payload.splits.map(row=>row.amount_minor),[8000,7000])
  assert.equal(payload.occurred_at,r.business.occurred_at)
  assert.deepEqual(payload.tags,['科研'])
  form.splits.pop()
  assert.throws(()=>view.billPayload(form,r))
})
test('CSV escapes malicious cells and retains tag/project scopes and currency scale',()=>{
  const csv=view.exportRows([{name:'  =1+1',currency:'JPY',amount_minor:23,project:'研讨会',tags:['交通'],counterparty:'+5',note:'"\n文'}])
  assert.match(csv,/'  =1\+1/)
  assert.match(csv,/"'\+5"/)
  assert.match(csv,/"23"/)
  assert.match(csv,/研讨会/)
})
test('datetime-local input accepts timestamps without seconds and keeps original offsets',()=>{
  const record={title:'Minute precision',amount:'1',currency:'CNY',direction:'expense',business:{occurred_at:'2026-12-12T13:01+08:00'}}
  const value=view.billValues(record)
  assert.equal(value.occurred_at,'2026-12-12T13:01')
  assert.equal(view.billPayload(value,record).occurred_at,record.business.occurred_at)
  assert.equal(view.billPayload({...value,occurred_at:'2026-12-13T00:00'},record).occurred_at,'2026-12-13T00:00:00+08:00')
})
test('budget fill caps at the track, not the label; only actual overspending is marked',()=>{
  const budget={currency:'CNY',ratio_bp:13001,remaining_minor:'-90019',over_minor:'90019'}
  assert.deepEqual(view.budgetMeter(budget),{over:true,value:10000,label:'130% · 超支 ¥900.19'})
  assert.deepEqual(view.budgetMeter({...budget,ratio_bp:10000,remaining_minor:'0',over_minor:'0'}),{over:false,value:10000,label:'100% · 剩余 ¥0.00'})
  assert.deepEqual(view.budgetMeter({...budget,ratio_bp:10000,remaining_minor:'-1',over_minor:'1'}),{over:true,value:10000,label:'100% · 超支 ¥0.01'})
})

test('selection shows nominal amounts without currency mixing or stale/missing revisions',()=>{
  const rows=[
    {id:'a',revision:1,currency:'CNY',entry_type:'income',amount_minor:95},
    {id:'b',revision:2,currency:'CNY',entry_type:'expense',amount_minor:102},
    {id:'c',revision:1,currency:'JPY',amount_minor:75},
  ]
  assert.equal(view.selectedAmount(rows,{a:1,b:2},'CNY'),'¥1.97')
  assert.equal(view.selectedAmount(rows,{c:1},'JPY'),'JP¥75')
  for (const ids of [{},{a:1,c:1},{b:3},{a:1,missing:1}])assert.equal(view.selectedAmount(rows,ids,'CNY'),null)
  assert.equal(view.selectedAmount([{...rows[0],amount_minor:Number.MAX_SAFE_INTEGER+1}],{a:1},'CNY'),null)
})
