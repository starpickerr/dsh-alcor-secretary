import test from 'node:test'
import assert from 'node:assert/strict'
import {reminderAmount,reminderValues,budgetDraft,budgetPayload,categoryRows,budgetDetailArgs,budgetScope,basisNames}
  from '../../packages/dsh-alcor-secretary/src/bill-budget-view.js'

test('budget form is calendar anchored and does not discard inactive exclusions or old precision',()=>{
  const draft=budgetDraft({},'JPY','2028-02-29')
  assert.equal(draft.start,'2028-02-01')
  assert.equal(budgetPayload({...draft,amount:'1'}).name,'月度预算')
  Object.assign(draft,{name:' 生活费 ',amount:'3000',period:'custom',interval_days:'14',thresholds:'80、95、100',
    exclude_categories:['科研','科研'],exclude_projects:['研究，项目'],rollover:true})
  const saved=budgetPayload(draft)
  assert.equal(saved.name,'生活费')
  assert.equal(saved.amount_minor,3000)
  assert.deepEqual(saved.thresholds,[80,95,100])
  assert.deepEqual(saved.exclude_categories,['科研'])
  assert.deepEqual(saved.exclude_projects,['研究，项目'])
  assert.equal(saved.interval_days,14)
  assert.equal(saved.rollover,true)
  assert.throws(()=>budgetPayload({...draft,amount:'1.50'}))
  assert.throws(()=>budgetPayload({...draft,thresholds:'80、101'}))
  assert.throws(()=>budgetPayload({...draft,interval_days:'1.5'}))
  assert.throws(()=>budgetPayload({...draft,category:'科研/API'}))
  assert.throws(()=>budgetPayload({...draft,project:'研究，项目'}))
  const previous=budgetDraft({...saved,period:'yearly',thresholds:[],amount_minor:'9007199254740993'},'CNY')
  assert.equal(previous.amount,'9007199254740993')
  assert.deepEqual(budgetPayload(previous).thresholds,[])
  assert.equal(budgetPayload(previous).amount_minor,'9007199254740993')
  assert.equal(budgetPayload(previous).interval_days,undefined)
})

test('budget reasons preserve amounts, nested names, negatives, zero and common-scale bars',()=>{
  const rows=categoryRows([
    {category:'学习/文具',amount_minor:'26990'},
    {category:'购物/数码',amount_minor:'189900'},
    {category:'其他',amount_minor:'0'},
    {category:'调整',amount_minor:'-100'},
  ])
  assert.deepEqual(rows.map(r=>r.name),['数码','文具','其他','调整'])
  assert.equal(rows[0].parent,'购物')
  assert.equal(rows[0].width,100)
  assert(rows[1].width>14&&rows[1].width<15)
  assert.equal(rows[2].width,0)
  assert(rows[3].negative&&rows[3].width>0)
  assert.equal(categoryRows([{category:'零',amount_minor:'0'}])[0].width,0)
  assert.deepEqual(categoryRows([]),[])
  assert.equal(categoryRows([{category:'小',amount_minor:'9007199254740992'},{category:'大',amount_minor:'9007199254740993'}])[0].name,'大')
})

test('drilling into budget uses the exact owner, revision, date and category, never a generic cash filter',()=>{
  const row={id:'plan',revision:9,as_of:'2026-12-13',category:'购物',project:'会议',currency:'CNY',period:'monthly'}
  assert.deepEqual(budgetDetailArgs(row,'购物/数码',' 订单 ',50),{id:'plan',category:'购物/数码',expected_revision:9,as_of:'2026-12-13',q:'订单',offset:50,limit:50})
  assert.equal(budgetScope(row),'每月 · 购物 · 会议')
  assert.equal(basisNames('cash').income,'流入')
  assert.equal(basisNames('cash').expense,'流出')
  assert.equal(basisNames('consumption').expense,'支出')
})

import {periodCards} from '../../packages/dsh-alcor-secretary/src/bill-budget-view.js'
test('period cards aggregate the selected currency once and never fill a missing report with zero',()=>{
  const month={year:2026,month:1,count:1,currency:'CNY',income_minor:'99999999999999999',expense_minor:'0'}
  const rows=[month,{...month,month:12,expense_minor:'105',count:4},{...month,currency:'JPY'},{...month,year:2025}]
  const [annual]=periodCards(rows,'2026','CNY',true,'2026-12-01')
  assert.equal(periodCards(rows,'2026','CNY',true,'2026-11-30')[0].count,1)
  assert.equal(periodCards(rows,'2026','CNY',true,'2026-11-30')[0].expense_minor,'0')
  assert.equal(annual.count,5)
  assert.equal(annual.income_minor,'199999999999999998')
  assert.equal(annual.expense_minor,'105')
  assert.equal(periodCards(rows,'2026','CNY',false).length,2)
  assert.equal(periodCards([{...month,income_minor:undefined}],'2026','CNY',true)[0].income_minor,null)
  assert.deepEqual(periodCards(rows,'2026','USD',true),[])
})

test('budget and report components: compact first paint, precise drill and cash wording',async()=>{
  const {build}=await import('esbuild')
  const {createRequire}=await import('node:module')
  const {resolve}=await import('node:path')
  const require=createRequire(import.meta.url)
  const out=await build({stdin:{contents:`
    export {BasisSwitch,Budgets} from './bill-budget.jsx'
    export {Totals} from './bill-charts.jsx'`,resolveDir:resolve('packages/dsh-alcor-secretary/src')},
    platform:'node',packages:'external',format:'cjs',loader:{'.svg':'dataurl'},bundle:true,write:false})
  const states=[]
  let cursor=0
  const effects=[]
  const React={createElement:(type,props,...children)=>({type,props:{...props,children}}),
    useState(init){const i=cursor++;if(!(i in states))states[i]=typeof init==='function'?init():init
      return [states[i],value=>states[i]=typeof value==='function'?value(states[i]):value]},
    useEffect:fn=>effects.push(fn),useLayoutEffect:()=>{},useRef:()=>({}),useId:()=> 'sample'}
  const primitives=new Proxy({},{get:(_,k)=>k})
  const module={exports:{}}
  new Function('module','exports','require',out.outputFiles[0].text)(module,module.exports,
    id=>id==='react'?React:id==='zod'?require(id):primitives)
  const {BasisSwitch,Budgets,Totals}=module.exports
  function nodes(tree,type){
    if(Array.isArray(tree))return tree.flatMap(t=>nodes(t,type))
    if(!tree?.props)return []
    return [...(tree.type===type?[tree]:[]),...nodes(tree.props.children,type)]
  }
  const total={currency:'CNY',income_minor:'150',expense_minor:'265',net_minor:'-115'}
  const heads=basis=>nodes(Totals({basis,total}),'dt').map(n=>n.props.children[0])
  assert.deepEqual(heads('cash'),['流出','流入','净流入'])
  assert.deepEqual(heads('consumption'),['支出','收入','结余'])
  const control=nodes(BasisSwitch({basis:'consumption'}),'SegmentedControl')[0]
  assert.equal(control.props.label,'统计方式')
  assert.deepEqual(control.props.options.map(o=>o.label),['日常收支','资金进出'])
  const row={...budgetDraft({},'CNY'),name:'通勤',id:'one',revision:2,archived:false,ratio_bp:9000,used_minor:'900',
    start:'2026-01-01',as_of:'2026-02-13',daily_minor:'10',forecast_minor:'1000',days_left:10,thresholds:[],available_minor:'1000',remaining_minor:'100',over_minor:'0',reasons:[{category:'交通/地铁',amount_minor:'900'}]}
  const api={business:async req=>{assert.equal(req.method,'list_budgets');return {ok:true,value:[row]}}}
  const pageRef={current:{scrollTop:75}},remembered={}
  const render=()=>{cursor=0;effects.length=0;return Budgets({api,currency:'CNY',period:'2026-02',preferences:{pinId:''},children:()=>null,pageRef,remembered})}
  states.length=0
  render();effects.forEach(fn=>fn());await new Promise(resolve=>setImmediate(resolve))
  function cards(tree) {
    if(Array.isArray(tree))return tree.map(cards)
    if(!tree?.props)return tree
    if(['BudgetList','BudgetCard'].includes(tree.type?.name))return cards(tree.type(tree.props))
    return {...tree,props:{...tree.props,children:cards(tree.props.children)}}
  }
  const initial=cards(render())
  const overview=nodes(initial,'button').find(r=>r.props.className==='bill-budget-summary')
  assert.match(nodes(initial,'article')[0].props.className,/\balcor-bill-card\b/)
  assert.equal(overview.props['aria-expanded'],undefined)
  assert.match(overview.props['aria-label'],/通勤预算详情/)
  assert.equal(nodes(initial,'article').length,1)
  overview.props.onClick()
  const opened=render()
  assert.equal(pageRef.current.scrollTop,0)
  assert.equal(nodes(opened,'button').some(n=>n.props.className?.split(' ').includes('bill-budget-summary')),false)
  const details=opened.props.children.find(node=>typeof node?.type==='function')
  const page=details.type(details.props)
  assert.equal(page.props.className,'budget-page')
  const reminder=nodes(page,'Button').find(b=>b.props['aria-label']==='预算提醒')
  reminder.props.onClick()
  const preferences=render().props.children.at(-1)
  assert.equal(preferences.props.dialog.action,'reminders')
  assert.equal(preferences.props.dialog.row.id,'one')
  preferences.props.close()
  const breakdown=nodes(page,'section').flatMap(section=>section.props.children).find(n=>n?.props?.inspect)
  const rank=nodes(breakdown.type(breakdown.props),'button')[0]
  assert.match(rank.props['aria-label'],/交通\/地铁/)
  rank.props.onClick()
  const dialog=render().props.children.at(-1)
  assert.equal(dialog.props.dialog.category,'交通/地铁')
  assert.equal(dialog.props.dialog.row.id,'one')
  assert.equal(dialog.props.dialog.action,'detail')
  dialog.props.close()
  nodes(page,'Button').find(b=>b.props['aria-label']==='返回预算列表').props.onClick()
  assert.equal(nodes(cards(render()),'article').length,1)
})

import {budgetTrend} from '../../packages/dsh-alcor-secretary/src/bill-budget-view.js'
test('budget trend covers calendar days only through the cutoff and keeps large amounts exact',()=>{
  const plan={period_start:'2028-02-28',as_of:'2028-03-01',end:'2028-03-02',available_minor:'9007199254740993'}
  const {days,points,target}=budgetTrend(plan,[{date:'2028-02-29',amount_minor:'9007199254740994'}])
  assert.equal(days,4)
  assert.deepEqual(points.map(p=>p.total),[0n,9007199254740994n,9007199254740994n])
  assert.equal(points.at(-1).height,100)
  assert.ok(target<100)
  assert.deepEqual(budgetTrend({...plan,as_of:'2028-02-01'},[]).points,[])
})

import {budgetAnalysisPrompt} from '../../packages/dsh-alcor-secretary/src/bill-budget-view.js'
test('budget analysis only shares exact totals, never raw entries or user-controlled text',()=>{
  const text=budgetAnalysisPrompt({name:'secret note',project:'secret project',period_start:'2026-01-01',end:'2026-12-31',
    as_of:'2026-05-01',available_minor:'100000',used_minor:'150000',remaining_minor:'-50000',over_minor:'50000',
    currency:'CNY',days_left:245,daily_minor:'0',forecast_minor:'400000',ratio_bp:15000,
    reasons:[{category:'secret category',amount_minor:'150000',entry_ids:['secret id']}]})
  assert.match(text,/1,500\.00/)
  assert.match(text,/超支.*500\.00/)
  assert.match(text,/预测/)
  assert.doesNotMatch(text,/secret/)
})

test('budget reminders use the first whole minor unit at or above the configured percentage',()=>{
  assert.equal(reminderAmount('280000',80),224000n)
  assert.equal(reminderAmount('101',80),81n)
  assert.equal(reminderAmount('9007199254740993',100),9007199254740993n)
  assert.equal(reminderAmount('0',50),0n)
})

test('slider edits are sorted on save, can be removed and reject duplicates or invalid input',()=>{
  assert.deepEqual(reminderValues(['100','45','75']),[45,75,100])
  assert.deepEqual(reminderValues([]),[])
  for(const invalid of [['0'],['101'],[''],['20.5'],['80','80']]) {
    assert.throws(()=>reminderValues(invalid))
  }
  const draft=budgetDraft({},'CNY')
  assert.deepEqual(draft.thresholds,['80','100'])
  assert.deepEqual(budgetPayload({...draft,amount:'500',thresholds:['65','90']}).thresholds,[65,90])
})
