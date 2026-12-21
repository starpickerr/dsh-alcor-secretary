import test from 'node:test'
import assert from 'node:assert/strict'
import { summaryBudgets, budgetStatus, asOf, billDay, cumulativeTrend, trendExplanation, breakdown, priorPeriod } from '../../packages/dsh-alcor-secretary/src/bill-dashboard.js'

const total={id:'all',currency:'CNY',name:'日常',period:'monthly',amount_minor:100000,available_minor:'100000',used_minor:'20000',remaining_minor:'80000',ratio_bp:2000,over_minor:'0',thresholds:[80,100]}
const meals={...total,id:'food',category:'餐饮',ratio_bp:9200,remaining_minor:'9600'}
const food2={...meals,id:'backup',ratio_bp:7600,thresholds:[70,90,100]}
test('one pinned budget, one advisory, and no implicit summing of category limits',()=>{
  assert.equal(summaryBudgets([meals], 'CNY').pinned,undefined)
  assert.equal(summaryBudgets([meals], 'CNY').alert.id,'food')
  assert.equal(summaryBudgets([total,meals],'CNY').pinned.id,'all')
  assert.equal(summaryBudgets([total,meals],'CNY','food').pinned.id,'food')
  const pick=summaryBudgets([total,meals,food2],'CNY','all','food')
  assert.equal(pick.shown.id,'food')
  assert.equal(pick.pinned.id,'all')
  assert.equal(pick.alert.id,'backup')
  assert.equal(summaryBudgets([{...total,archived:true},meals],'CNY','all').shown,undefined)
  assert.equal(summaryBudgets([total,meals],'JPY','all').shown,undefined)
  assert.equal(summaryBudgets([{...total,exclude_categories:['餐饮']}],'CNY').shown,undefined)
  assert.equal(budgetStatus({...meals,over_minor:'1',ratio_bp:10000}),'over')
  assert.equal(budgetStatus({...total,ratio_bp:7999}),'normal')
})
test('daily statistics stay in the selected month and clamp short months',()=>{
  const today='2026-12-21'
  assert.equal(billDay('2026-12',undefined,today),today)
  assert.equal(billDay('2026-11',undefined,today),'2026-11-01')
  assert.equal(billDay('2026-12','07',today),'2026-12-07')
  assert.equal(billDay('2024-02','31',today),'2024-02-29')
  assert.equal(billDay('2025-02','29',today),'2025-02-28')
})
test('the current and previous date range handle leap years, partial years and January',()=>{
  assert.equal(asOf('2024-02','2024-03-01'),'2024-02-29')
  assert.equal(asOf('2026-12','2026-12-11'),'2026-12-11')
  assert.deepEqual(priorPeriod('2026-01',false),{year:2025,month:12})
  assert.deepEqual(priorPeriod('2026-09',true),{year:2025})
  const current=[{expense_minor:'100'},{expense_minor:'25'},{expense_minor:'200',future:true}]
  const previous=[{expense_minor:'5'},{expense_minor:'500'},{expense_minor:'9'}]
  const model=cumulativeTrend(current,previous,'expense')
  assert.deepEqual(model.current.map(p=>p.value),[100n,125n])
  assert.equal(model.comparison.at(-1).value,514n)
  assert.ok(model.current.at(-1).x<model.comparison.at(-1).x)
  const net=cumulativeTrend([{net_minor:'-95000000000000000'}],[{net_minor:'100'}],'net')
  assert.ok(net.current[0].y>net.comparison[0].y)
})
test('trend explanations and descending category shares use aligned previous amounts',()=>{
  const report={currency:'CNY',totals:{expense_minor:'57500'},previous:{expense_minor:'90000'},categories:[
    {category:'交通',amount_minor:'17500',previous_minor:'28200'},
    {category:'外卖',amount_minor:'40000',previous_minor:'61800'}]}
  const reason=trendExplanation(report,'expense',false)
  assert.equal(reason.category,'外卖')
  assert.match(reason.text,/外卖.*218.*67%/)
  const rows=breakdown(report,'expense')
  assert.equal(rows[0].category,'外卖')
  assert.equal(rows.reduce((n,row)=>n+row.share_basis_points,0),10000)
  assert.deepEqual(breakdown({...report,totals:{expense_minor:'0'}},'expense'),[])
})
