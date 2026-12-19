import React, { useState } from 'react'
import { Button, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { basisNames } from './bill-budget-view.js'
import { money, periodRange, periodTitle, shareText } from './bill-view.js'
import { Composition, Totals } from './bill-charts.jsx'

const abs = n=>n<0n?-n:n
const share = (value,max)=>max>0n?Number(abs(BigInt(value))*10000n/max)/100:0
const bps = (value,total)=>BigInt(total)>0n ? Number(BigInt(value)*10000n/BigInt(total)):0
const categoryRows=(rows,total)=>rows.filter(row=>BigInt(row.amount_minor)>0n).map(row=>({...row,share_basis_points:bps(row.amount_minor,total)}))
const monthRange=date=>periodRange(date.slice(0,4),date.slice(5,7))

function Trend({report,drill,names}) {
  const annual=!report.month
  const [measure,set]=useState('expense_minor')
  const [active,focus]=useState(null)
  const side=report.trend
  let cumulative=0n
  const points=side.map(r=>{
    cumulative+=BigInt(r.net_minor)
    const label=annual?Number(r.date.slice(5,7))+'月':Number(r.date.slice(8,10))+'日'
    const value=measure==='balance'?cumulative:BigInt(r[measure])
    return {...r,label,value}
  })
  const peak=points.reduce((max,r)=>abs(r.value)>max?abs(r.value):max,0n)
  const detail=active&&points.find(p=>p.date===active)
  const current=detail || points.find(p=>abs(p.value)===peak)
  const both=points.some(p=>p.value<0n)
  return <section className="alcor-bill-card">
    <div className="alcor-bill-ranking-header"><h2>{annual?'月度趋势':'每日趋势'}</h2>
      <SegmentedControl label="趋势指标" id="finance-trend" value={measure} onChange={set} options={[{value:'expense_minor',label:names.expense},{value:'income_minor',label:names.income},{value:'balance',label:'累计'+names.net}]}/>
    </div>
    {current && <div className="finance-caption">{detail?'':'峰值 · '}{current.label}　{money(current.value,report.currency)}</div>}
    <div className="finance-bars" data-diverging={both} onPointerLeave={()=>focus(null)}>{points.map((r,i)=>{
      const sign=r.value<0n
      const tooltip=r.label+' · '+money(r.value,report.currency)
      const range=annual?monthRange(r.date):{start:r.date,end:r.date}
      const start=measure==='balance'?periodRange(String(report.year),annual?'':String(report.month).padStart(2,'0')).start:range.start
      return <button type="button" key={r.date} title={tooltip} aria-label={tooltip} data-negative={sign} data-active={r===current}
        onPointerEnter={()=>focus(r.date)} onFocus={()=>focus(r.date)} onBlur={()=>focus(null)}
        onClick={()=>drill({...range,start,...(measure!=='balance'&&{entry_type:measure==='income_minor'?'income':'expense'})})}><i style={{height:(both?0.45:0.9)*share(r.value,peak)+'%'}}/>
        <span>{annual || !i || (i+1)%5===0?Number(r.label.slice(0,-1)):''}</span></button>
    })}</div>
    <small className="alcor-muted">{annual?'月份':'日期'} · {report.currency}</small>
  </section>
}

function Heatmap({report,drill,names}) {
  const [day,setDay]=useState(null)
  const peak=report.trend.reduce((v,r)=>BigInt(r.expense_minor)>v?BigInt(r.expense_minor):v,0n)
  const current=report.trend.find(r=>r.date===day) || report.trend.find(r=>BigInt(r.expense_minor)===peak)
  return <section className="alcor-bill-card">
    <div className="alcor-bill-ranking-header"><h2>{names.expense==='流出'?'流出日历':'消费日历'}</h2>
      {current&&<span className="finance-caption">{day?'':'峰值 · '}{Number(current.date.slice(8))}日　{money(current.expense_minor,report.currency)}</span>}
    </div>
    <div className="finance-heat">{[...'一二三四五六日'].map(x=><small key={x}>{x}</small>)}
      {report.trend.map((r,i)=><button key={r.date} type="button" title={r.date+' · '+money(r.expense_minor,report.currency)}
        aria-label={r.date+' · '+money(r.expense_minor,report.currency)}
        data-day={r===current} data-spent={BigInt(r.expense_minor)>0n}
        onPointerEnter={()=>setDay(r.date)} onFocus={()=>setDay(r.date)}
        onPointerLeave={()=>setDay(null)} onBlur={()=>setDay(null)}
        style={{gridColumn:i===0?(new Date(r.date+'T00:00:00Z').getUTCDay()||7):undefined,'--weight':share(r.expense_minor,peak)*0.28+'%'}}
        onClick={()=>drill({start:r.date,end:r.date,entry_type:'expense'})}>
        <b>{Number(r.date.slice(8))}</b><span>{BigInt(r.expense_minor)?money(r.expense_minor,report.currency):'—'}</span></button>)}
    </div></section>
}

function Rank({title,rows,currency,select}) {
  return <section className="alcor-bill-card"><h2>{title}</h2>
    {rows.length?<ol className="finance-rank">{rows.slice(0,10).map((r,index)=><li key={index}><button onClick={()=>select(r)}>
      <small>{index+1}</small><span>{r.label}</span><strong>{money(r.value,currency)}</strong>
    </button></li>)}</ol>:<p className="alcor-muted">暂无数据</p>}</section>
}

export function Analysis({report,basis,drill,edit,ask,subscriptions,budgets}) {
  const [direction,set]=useState('expense')
  const names=basisNames(basis)
  const annual=!report.month
  const {currency,totals,previous}=report
  const range={start:report.start,end:report.end}
  const rankings=report.rankings?.[direction]||[]
  const categories=report.categories||[]
  const delta=categories.map(r=>({...r,label:r.category,value:BigInt(r.amount_minor)-BigInt(r.previous_minor||0)}))
    .sort((a,b)=>abs(a.value)===abs(b.value)?0:abs(a.value)>abs(b.value)?-1:1)
  const merchants=report.merchants.map(r=>({...r,label:r.counterparty||'未填写商家',value:r.report_minor??r.amount_minor}))
  const large=report.largest.map(r=>({...r,label:r.name,value:r.report_minor??r.amount_minor}))
  const comparison=annual?'上年同期':'上月同期'
  const compare=key=>money(BigInt(totals[key])-BigInt(previous[key]),currency)
  const open=fields=>drill({...range,status:'posted',...fields})
  return <div className="alcor-bill-report">
    <section className="alcor-bill-card">
      <Totals total={totals} basis={basis}/><div className="alcor-bill-period-meta"><span>周期 · {range.start} – {range.end}</span><span>较{comparison} · {names.income} {compare('income_minor')}　{names.expense} {compare('expense_minor')}</span></div>
      <div className="finance-facts">
        {annual&&<span>月均{names.expense} <b>{money(report.month_average_minor,currency)}</b></span>}
        <span>日均{names.expense} <b>{money(report.day_average_minor,currency)}</b></span>
        <span>固定{names.expense} <b>{money(report.fixed_minor,currency)}</b></span>
        <span>可变{names.expense} <b>{money(report.variable_minor,currency)}</b></span>
        {annual&&subscriptions!=null&&<span>在订年化成本（预计） <b>{money(subscriptions,currency)}</b></span>}
      </div>
      <div className="alcor-actions"><Button variant="outline" size="sm" onClick={()=>open({})}>查看流水</Button>
        <Button size="sm" variant="ghost" onClick={()=>ask('请使用本地账单报表分析'+periodTitle(report)+'（'+currency+'，'+(basis==='cash'?'资金进出':'日常收支')+'），比较'+comparison+'，解释变化与可行动的建议。只用工具计算、按聚合值作答，附统计范围，不读取或发送完整流水。')}>AI {annual?'年度总结':'月度分析'}</Button></div>
    </section>
    <Trend report={report} names={names} drill={open}/>
    {!annual&&<Heatmap report={report} names={names} drill={open}/>}
    <section className="alcor-bill-card"><h2>分类构成</h2><div className="alcor-bill-compositions">{['expense','income'].map(type=>
      <Composition basis={basis} key={type} direction={type} rows={categoryRows(type==='expense'?categories:report.income_categories||[],totals[type+'_minor'])}
        total={totals[type+'_minor']} currency={currency} onSelect={category=>open({category,entry_type:type,...(basis==='consumption'&&{kind:type})})}/>)}</div></section>
    <div className="finance-pair">
      <Rank title={annual?'年度分类变化':'分类变化'} rows={delta} currency={currency} select={r=>open({category:r.category,entry_type:'expense',...(basis==='consumption'&&{kind:'expense'})})}/>
      <Rank title={'商家'+names.expense+'排行'} rows={merchants} currency={currency} select={r=>open({counterparty:r.counterparty,entry_type:'expense',...(basis==='consumption'&&{kind:'expense'})})}/>
    </div>
    <Rank title={'大额'+names.expense} rows={large} currency={currency} select={r=>edit(r.id)}/>
    {basis==='consumption'&&budgets?.length>0&&<section className="alcor-bill-card"><h2>预算执行</h2>{budgets.map(b=><p key={b.id}>{b.name} · {money(b.used_minor,currency)} / {money(b.available_minor,currency)}</p>)}</section>}
    <section className="alcor-bill-card"><div className="alcor-bill-ranking-header"><h2>明细排行</h2><SegmentedControl id="bill-ranking" label="排行收支" value={direction} onChange={set} options={[{value:'expense',label:names.expense},{value:'income',label:names.income}]}/></div>
      <ol className="alcor-bill-ranking">{rankings.slice(0,30).map((r,i)=><li key={i}><span>{i+1}</span><div><button className="finance-link" onClick={()=>open({q:r.name,category:r.category,entry_type:direction,...(basis==='consumption'&&{kind:direction})})}>{r.name}</button><p>{r.category} · {r.entry_count} 笔 · {shareText(r.share_basis_points)}</p></div><strong>{money(r.amount_minor,currency)}</strong></li>)}</ol>
    </section>
  </div>
}
