import React,{useEffect,useRef,useState} from 'react'
import {IconCheckOutlineRegular,IconClockOutlineRegular,IconChevronLeftOutlineRegular,IconChevronRightOutlineRegular,IconChevronDownOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {clock,dayName,cardsFor,choicesFor,saved} from './briefing-cards.js'

function Calendar({history,date,today,onSelect}) {
  const [month,setMonth]=useState(date.slice(0,7))
  const available=new Map(history.filter(saved).map(row=>[row.id.slice(4,14),row.id]))
  const first=new Date(month+'-01T12:00Z')
  const shift=n=>new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+n,1)).toISOString().slice(0,7)
  const count=new Date(Date.parse(shift(1)+'-01')-1).getUTCDate()
  return <div className="br-calendar">
    <header><strong>{first.toLocaleDateString('zh-CN',{year:'numeric',month:'long',timeZone:'UTC'})}</strong>
      <button aria-label="上个月" onClick={()=>setMonth(shift(-1))}><IconChevronLeftOutlineRegular size={16}/></button>
      <button aria-label="下个月" onClick={()=>setMonth(shift(1))}><IconChevronRightOutlineRegular size={16}/></button>
    </header>
    <div className="br-days">{[...'一二三四五六日'].map(day=><span key={day}>{day}</span>)}
      {Array.from({length:count},(_,i)=>{
        const value=month+'-'+String(i+1).padStart(2,'0')
        return <button key={value} aria-label={value} aria-pressed={date===value} disabled={!available.has(value)}
          style={i===0?{gridColumnStart:(first.getUTCDay()+6)%7+1}:undefined} onClick={()=>onSelect(available.get(value),0)}>{i+1}</button>
      })}
    </div>
    <button className="br-today" onClick={()=>{setMonth(today.slice(0,7));if(available.has(today))onSelect(available.get(today),0)}}>回到今天</button>
  </div>
}

function Times({latest,loadRevision,timeZone,revision,onSelect}) {
  // Retain only the picker summary, never an extra copy of every archived mailbox.
  function describe(detail) {
    const cards=cardsFor(detail,timeZone).map(({title,summary,originals,deadline})=>({title,summary,count:originals.length,deadline}))
    return {cards,stamp:detail.briefing.generated_at}
  }
  const [editions,setEditions]=useState(()=>({0:describe(latest)}))
  const rows=choicesFor(latest)
  useEffect(()=>{
    let cancelled=false
    async function read(){
      for(const row of rows){
        if(cancelled)return
        if(!row.number)continue
        let summary
        try { summary=describe(await loadRevision(row.number)) }
        catch { summary={failed:true} }
        if(!cancelled)setEditions(prev=>({...prev,[row.number]:summary}))
      }
    }
    void read()
    return ()=>{cancelled=true}
  },[latest])
  const lists=rows.map(row=>editions[row.number]?.cards)
  const times=rows.map(row=>clock(editions[row.number]?.stamp||row.created_at,timeZone))
  return <div className="br-times"><strong>生成时间</strong>
    {rows.map((row,i)=>{
      const cards=lists[i],previous=lists[i+1],selected=row.number===revision
      const changed=cards?.find(card=>!previous?.some(old=>old.title===card.title && old.summary===card.summary && old.count===card.count && old.deadline===card.deadline))
      const summary=!rows[i+1]?'今日首份简报':editions[rows[i+1].number]?.failed?'上一份暂不可用':!previous?'正在对比…':changed?'更新 '+changed.title:
        cards?.length<previous.length?'减少 '+(previous.length-cards.length)+' 件事项':'事项无变化'
      return <button key={row.number} aria-pressed={selected} onClick={()=>onSelect(latest.briefing.id,row.number)}>
        <span><b>{times.indexOf(times[i])===times.lastIndexOf(times[i])?times[i]:clock(editions[row.number]?.stamp||row.created_at,timeZone,true)}</b>
          {!row.number&&<em>最新</em>}<small>{cards?cards.length+' 件事项 · '+summary:editions[row.number]?.failed?'暂时无法读取':'正在读取…'}</small></span>
        {selected&&<IconCheckOutlineRegular size={16}/>}
      </button>
    })}
  </div>
}

export function BriefingPicker({history,latest,detail,today,timeZone,revision,onSelect,loadRevision}) {
  const date=detail.briefing.id.slice(4,14)
  const [popup,setPopup]=useState('')
  const root=useRef(),trigger=useRef()
  useEffect(()=>{
    if(!popup)return
    const outside=e=>{if(!root.current?.contains(e.target))setPopup('')}
    const escape=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setPopup('');trigger.current?.focus()}}
    document.addEventListener('pointerdown',outside)
    document.addEventListener('focusin',outside)
    document.addEventListener('keydown',escape,true)
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('focusin',outside);document.removeEventListener('keydown',escape,true)}
  },[popup])
  const choose=(id,number)=>{setPopup('');trigger.current?.focus();onSelect(id,number)}
  const button=(kind,label,content)=><button type="button" className="br-pill" aria-label={label} aria-expanded={popup===kind}
    onClick={e=>{trigger.current=e.currentTarget;setPopup(popup===kind?'':kind)}}>{content}<IconChevronDownOutlineRegular size={13}/></button>
  return <div className="br-pickers" ref={root}>
    {button('day','选择简报日期',<><svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="4" width="16" height="14" rx="3"/><path d="M6 2v5m8-5v5M2 9h16"/></svg>{dayName(date)}</>)}
    {button('time','选择生成时间',<><IconClockOutlineRegular size={16}/>{clock(detail.briefing.generated_at,timeZone)}{!revision&&<em>最新</em>}</>)}
    {popup&&<div className={'br-popup br-'+popup} role="group" aria-label={popup==='day'?'选择日期':'生成时间列表'}>
      {popup==='day'?<Calendar {...{history,date,today}} onSelect={choose}/>:<Times {...{latest,loadRevision,timeZone,revision}} onSelect={choose}/>}
    </div>}
  </div>
}
