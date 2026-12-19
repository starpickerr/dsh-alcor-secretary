import {formatMinor,minorUnits} from '../../dsh-alcor-organizer/src/records.js'
import {labels,money} from './bill-view.js'
import {localDate} from './presentation.js'

export const periods={monthly:'每月',yearly:'每年',custom:'自定义周期'}

export function basisNames(basis) {
  return basis==='cash' ? {income:'流入',expense:'流出',net:'净流入'} :
    {income:'收入',expense:'支出',net:'结余'}
}

export function budgetScope(row) {
  const period=row.period==='custom'?'每 '+row.interval_days+' 天':periods[row.period]
  return [period,row.category,row.project].filter(Boolean).join(' · ')
}

// Alerts trigger at used * 100 >= limit * percent, including indivisible currencies.
export const reminderAmount=(amount,percent)=>(BigInt(amount)*BigInt(percent)+99n)/100n
export const validReminder=value=>/^([1-9]\d?|100)$/.test(value)

export function reminderValues(values){
  if(values.some(v=>!validReminder(v)))throw Error('提醒比例应为 1 至 100 的整数。')
  if(new Set(values).size!==values.length)throw Error('提醒比例不能重复。')
  return values.map(Number).sort((a,b)=>a-b)
}

export function budgetDraft(row,currency,today=localDate()) {
  const code=row.currency||currency
  return {
    name:row.name||'',amount:row.amount_minor?formatMinor(BigInt(row.amount_minor),code):'',
    currency:code,start:row.start||today.slice(0,7)+'-01',period:row.period||'monthly',
    interval_days:row.interval_days??30,category:row.category||'',project:row.project||'',
    thresholds:(row.thresholds??[80,100]).map(String),exclude_categories:row.exclude_categories||[],
    exclude_projects:row.exclude_projects||[],rollover:!!row.rollover,
  }
}

export function budgetPayload(draft) {
  const name=draft.name.trim()||draft.category.trim()||draft.project.trim()||({monthly:'月度预算',yearly:'年度预算',custom:'周期预算'})[draft.period]
  const amount=minorUnits(draft.amount.trim(),draft.currency)
  if (amount>9223372036854775807n) throw Error('预算金额超出支持范围。')
  const days=Number(draft.interval_days)
  if (draft.period==='custom'&&(!Number.isInteger(days)||days<1||days>3660)) throw Error('周期天数应为 1 至 3660 的整数。')
  const thresholds=reminderValues(Array.isArray(draft.thresholds)?draft.thresholds:labels(draft.thresholds))
  const category=draft.category.trim(),project=draft.project.trim()
  if (category&&draft.exclude_categories.some(x=>x===category||category.startsWith(x+'/'))) throw Error('限定分类位于排除范围中。')
  if (project&&draft.exclude_projects.includes(project)) throw Error('限定项目位于排除范围中。')
  return {
    name,currency:draft.currency,period:draft.period,start:draft.start,
    amount_minor:amount>BigInt(Number.MAX_SAFE_INTEGER)?String(amount):Number(amount),
    ...(draft.period==='custom'&&{interval_days:days}),category,project,rollover:draft.rollover,
    exclude_projects:[...new Set(draft.exclude_projects)],exclude_categories:[...new Set(draft.exclude_categories)],
    thresholds,
  }
}

const abs=n=>n<0n?-n:n

export function categoryRows(reasons) {
  const rows=reasons.map(r=>({...r,value:BigInt(r.amount_minor)}))
    .sort((a,b)=>a.value===b.value?0:a.value>b.value?-1:1)
  const max=rows.reduce((m,row)=>abs(row.value)>m?abs(row.value):m,0n)
  return rows.map(({category,value,entry_ids})=>{
    const parts=category.split('/'), name=parts.pop()||'未分类'
    return {category,name,parent:parts.join('/'),value,negative:value<0n,count:entry_ids?.length,
      width:max?Number(abs(value)*10000n/max)/100:0}
  })
}

export function budgetDetailArgs(budget,category,query,offset) {
  return {id:budget.id,category,expected_revision:budget.revision,as_of:budget.as_of,
    q:query.trim(),offset,limit:50}
}

// All monthly rows come from the same owner snapshot. Never mix units or
// invent a zero when an older Host doesn't report a monetary aggregate.
export function periodCards(months,year,currency,annual,today=localDate()) {
  const rows=months.filter(row=>row.currency===currency&&Number(row.year)===Number(year) &&
    (!annual||String(year)!==today.slice(0,4)||Number(row.month)<=Number(today.slice(5,7))))
  if (!annual) return rows.map(row=>({...row,id:year+'-'+row.month}))
  if (!rows.length) return []
  const sum=key=>rows.some(row=>row[key]==null)?null:String(rows.reduce((total,row)=>total+BigInt(row[key]),0n))
  return [{year:Number(year),id:String(year),currency,count:rows.reduce((n,r)=>n+r.count,0),
    income_minor:sum('income_minor'),expense_minor:sum('expense_minor')}]
}

// Work in calendar days (not local 24-hour intervals across DST boundaries).
export function budgetTrend(budget,daily) {
  const start=Date.parse(budget.period_start), day=86400000
  const days=(Date.parse(budget.end)-start)/day+1
  const elapsed=Math.max(0,Math.min(days,1+(Date.parse(budget.as_of)-start)/day))
  const byDay=new Map(daily.map(r=>[r.date,BigInt(r.amount_minor)]))
  let total=0n
  const points=Array.from({length:elapsed},(_,index)=>{
    const date=new Date(start+index*day).toISOString().slice(0,10)
    total+=byDay.get(date)??0n
    return {date,total}
  })
  const limit=BigInt(budget.available_minor)
  const max=total>limit?total:limit
  const height=n=>max>0n?Number(n*10000n/max)/100:0
  return {days,points:points.map(p=>({...p,height:height(p.total)})),target:height(limit)}
}

// Use only computed aggregates; names, free text and transaction IDs stay local.
export function budgetAnalysisPrompt(b){
  const amount=value=>money(value,b.currency)
  const over=BigInt(b.over_minor)>0n
  return [
    '请仅根据以下预算汇总分析消费节奏，给出两条建议。无需读取流水或修改数据。',
    b.period_start+' 至 '+b.end+'，截至 '+b.as_of+'（'+b.currency+'）',
    '预算 '+amount(b.available_minor)+'，已用 '+amount(b.used_minor)+'，'+(over?'超支 '+amount(b.over_minor):'剩余 '+amount(b.remaining_minor)),
    '剩余 '+b.days_left+' 天，日均可用 '+amount(b.daily_minor)+'，期末预测（非实际）'+amount(b.forecast_minor),
  ].join('\n')
}
