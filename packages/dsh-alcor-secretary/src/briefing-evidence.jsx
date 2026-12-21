import React,{useState} from 'react'
import {IconCheckOutlineRegular,IconChevronDownOutlineRegular,IconClockOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {clock,evidenceFor,localDay} from './briefing-cards.js'
import {readingLinks} from './briefing-reading.js'

export function SourceIcon({source}) {
  return <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
    <path d={source==='email'?'M2 4h16v12H2z M2 5l8 6 8-6':source==='elearning'?'M1 7l9-4 9 4-9 4z M5 9v5q5 4 10 0V9 M18 7v7':'M10 2l9 5-9 5-9-5z M1 11l9 5 9-5'}/>
  </svg>
}
const counts={candidate:'候选',selected:'精选',filtered:'已过滤'}
export function Evidence({detail,sources,count,timeZone,preview}) {
  const [open,setOpen]=useState(false),[expanded,setExpanded]=useState(false),[filter,setFilter]=useState(null)
  const {shared,groups,incomplete}=evidenceFor(detail,sources)
  const report=detail.briefing
  function range(w){
    if(!Number.isFinite(Date.parse(w.start))||!Number.isFinite(Date.parse(w.end)))return '时段未知'
    const start=localDay(w.start,timeZone),end=localDay(w.end,timeZone)
    return start+' '+clock(w.start,timeZone,true)+' – '+(start===end?'':end+' ')+clock(w.end,timeZone,true)
  }
  const rows=filter && groups.find(g=>g.source===filter.source)?.rows.filter(r=>filter.key==='candidate'||r.category===filter.key)
  return <div className="br-evidence">
    <button type="button" className="br-summary" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <span>{incomplete?<strong>部分生成</strong>:<i><IconCheckOutlineRegular size={13}/></i>}
        {clock(report.generated_at,timeZone)} 生成 · {groups.length} 类来源 · {count} 件事项</span>
      <b>来源详情<IconChevronDownOutlineRegular size={14}/></b>
    </button>
    {open&&<div className="br-stats">
      <div className="br-grid br-legend"><span>信息来源</span>{Object.values(counts).map(s=><span key={s}>{s}</span>)}</div>
      {groups.map(g=><div className="br-stat-row" key={g.source}>
        <div className="br-grid">
          <div><SourceIcon source={g.source}/><b>{g.name}</b>
            {!!g.accounts.length&&<button className="br-accounts-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{g.accounts.length} 个账号<IconChevronDownOutlineRegular size={13}/></button>}
            {g.periods.some(w=>w.uncovered||w.error)&&<strong>未覆盖</strong>}
          </div>
          {Object.entries(counts).map(([key,label])=>{
            const active=filter?.key===key&&filter.source===g.source
            return <button key={key} disabled={!report.mail_snapshot_available} aria-pressed={active} aria-label={g.name+' · '+label} onClick={()=>setFilter(active?null:{source:g.source,key})}>
              {report.mail_snapshot_available?g[key]:'—'}</button>
          })}
        </div>
        {!!g.accounts.length&&expanded&&<div className="br-accounts">{g.accounts.map(a=><span key={a.account_id||a.label}>{a.label}
          {a.uncovered&&' · 未覆盖'}{!shared&&<small>{range(a)}</small>}</span>)}</div>}
        {!shared&&g.accounts.length>0&&!expanded&&<small>{new Set(g.periods.map(range)).size===1?range(g.periods[0]):'各账号采集时段不同'}</small>}
        {!shared&&g.periods.length>0&&!g.accounts.length&&
          [...new Set(g.periods.map(range))].map(text=><small key={text}>{text}</small>)}
        {filter?.source===g.source&&rows&&<div className="br-snapshots">
          {!rows.length?'没有符合条件的记录':rows.map(row=><details key={row.id}><summary>{row.title}</summary>
            <p>{row.filter_reason||row.decision?.reason}</p>{preview(row.body||row.snippet)}
            {readingLinks([row]).originals.map(link=><a key={link.url} href={link.url} target="_blank" rel="noreferrer">查看原文</a>)}
          </details>)}</div>}
      </div>)}
      {shared&&<div className="br-period"><IconClockOutlineRegular size={14}/>采集时段 {range(shared)}</div>}
    </div>}
  </div>
}
