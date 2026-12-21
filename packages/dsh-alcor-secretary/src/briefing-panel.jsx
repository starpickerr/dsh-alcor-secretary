import React,{useEffect,useId,useRef,useState} from 'react'
import {IconCloseOutlineRegular,IconChevronDownOutlineRegular,IconChevronRightOutlineRegular} from '@deepseek-ai/dsh-client-ui-primitives'
import {clock,localDay,originTarget,accountLabel} from './briefing-cards.js'
import {readingLinks} from './briefing-reading.js'
import {sourceName} from './briefing-source-selection.js'
import {openFinance} from './finance-links.js'
import {SourceIcon} from './briefing-evidence.jsx'

function SourceBody({row,preview,timeZone}) {
  const meta=row.metadata
  const course=row.source==='elearning'
  return <div className="br-document alcor-report">
    {row.source==='email'&&<b>{row.title}</b>}
    {course&&<dl>{[['课程',meta.course_name||meta.course],['截止时间',meta.due_at?.includes?.('T')&&Number.isFinite(Date.parse(meta.due_at))?localDay(meta.due_at,timeZone)+' '+clock(meta.due_at,timeZone):meta.due_at],['提交方式',meta.submission_type||meta.submission_types]].map(([key,value])=>
      value&&<div key={key}><dt>{key}</dt><dd>{Array.isArray(value)?value.join('、'):String(value)}</dd></div>)}</dl>}
    {preview(row.body)}
    {course&&Array.isArray(meta.attachments)&&meta.attachments.map((a,i)=>{
      const link=readingLinks([{url:a?.url}]).originals[0]
      const name=a?.filename||a?.name||a?.display_name||'附件 '+(i+1)
      return link?<a key={i} href={link.url} target="_blank" rel="noreferrer">{name}</a>:<p key={i}>{name}</p>
    })}
  </div>
}

function OriginalLink({row,sources,actions,timeZone,openCalendarDay}) {
  const target=originTarget(row,sources)
  const day=readingLinks([row],actions,timeZone).days[0]
  if(target?.url)return <a href={target.url} target="_blank" rel="noreferrer">{row.source==='email'?'打开原邮件':row.source==='elearning'?'打开课程页面':'打开原始来源'} ↗</a>
  if(target?.mailbox)return <button onClick={()=>window.dispatchEvent(new CustomEvent('alcor:mail-source',{detail:target}))}>打开原邮件 ↗</button>
  if(day&&openCalendarDay)return <button onClick={()=>openCalendarDay(day)}>查看日程 ↗</button>
  if(row.metadata.finance_link)return <button onClick={()=>openFinance(row.metadata.finance_link)}>查看关联账单 ↗</button>
  return null
}

export function OriginalPanel({card,index,total,move,close,full,toggleFull,narrow,sources,detail,revision,renderActions,timeZone,openCalendarDay,preview}) {
  const [source,setSource]=useState(card.originals[0]?.source)
  const [selected,setSelected]=useState(0)
  const [opened,setOpened]=useState([0])
  const label=useId(),heading=useRef(),scroll=useRef()
  useEffect(()=>{heading.current?.focus({preventScroll:true})},[])
  const groups=Object.groupBy(card.originals,row=>row.source)
  const types=Object.keys(groups)
  const docs=groups[source]||[]
  const current=docs[selected]
  const name=key=>['email','elearning'].includes(key)?sourceName({source:key}):sourceName(sources.find(s=>s.source===key)||{source:key})
  const activate=key=>{setSource(key);setSelected(0);setOpened([0]);scroll.current.scrollTop=0}
  const account=Object.values(detail.briefing.source_windows||{}).find(w=>w.source==='email'&&w.account_id===current?.account_id)
  const recipient=current?.metadata.recipients||current?.recipients
  const invoice=current?.source==='email' && /发票|收据|报销|invoice|receipt/i.test(current.title+' '+current.body)
  const target=card.target
  return <aside className="br-panel" role={full?'dialog':'region'} aria-modal={full||undefined} aria-label="原文详情">
    <header><b tabIndex={-1} ref={heading}>原文详情</b>
      {current&&<OriginalLink row={current} actions={detail.actions} {...{timeZone,openCalendarDay,sources}}/>}
      {!narrow&&<button aria-label={full?'恢复分栏':'全屏'} onClick={toggleFull}>
        <svg width="17" height="17" viewBox="0 0 20 20" stroke="currentColor" fill="none" strokeWidth="1.6" aria-hidden="true"><path d={full?'M2 7h5V2m6 0v5h5M2 13h5v5m6 0v-5h5':'M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5'}/></svg></button>}
      <button onClick={close} aria-label="关闭原文详情"><IconCloseOutlineRegular size={18}/></button>
    </header>
    {types.length>1&&<div className="br-tabs" role="tablist" aria-label="原文来源">{types.map((key,i)=>
      <button key={key} role="tab" aria-selected={source===key} tabIndex={source===key?0:-1} aria-controls={label} onClick={()=>activate(key)}
        onKeyDown={e=>{
          if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return
          e.preventDefault()
          const next=e.key==='Home'?0:e.key==='End'?types.length-1:(i+(e.key==='ArrowRight'?1:-1)+types.length)%types.length
          activate(types[next]);e.currentTarget.parentElement.children[next].focus()
        }}><SourceIcon source={key}/>{name(key)} {groups[key].length}</button>)}</div>}
    <div className="br-doc-scroll" ref={scroll} id={label} role={types.length>1?'tabpanel':undefined} aria-label={source&&name(source)} tabIndex={0}>
      {current&&<div className="br-meta"><SourceIcon source={source}/>{name(source)} · {docs.length} {source==='email'?'封':'条'}原文</div>}
      <h3>{card.title}</h3>
      {source==='email'&&<div className="br-address" aria-live="polite">
        <div>发件人　{current.sender} {current.sender_email!==current.sender&&current.sender_email}</div>
        <div>{recipient?'收件人':'收件账号'}　{recipient||accountLabel(sources,account||current)}</div>
      </div>}
      {!current&&preview(card.summary)}
      {docs.map((row,i)=>{
        const open=opened.includes(i)
        const time=clock(row.occurred_at,timeZone)
        const event=(row.event||row.title||'').split(/[，。；\n]/)[0].replace(/^\S+@\S+\s+/,'').slice(0,70)
        return <section key={row.id} className="br-original">
          {docs.length>1?<button aria-expanded={open} aria-current={i===selected} onClick={()=>{
            if(open&&i!==selected){setSelected(i);return}
            const next=open?opened.filter(n=>n!==i):[...opened,i]
            setSelected(open?(next.at(-1)??i):i);setOpened(next)
          }}><b>{event||row.title}</b><time>{time!=='—'&&localDay(row.occurred_at,timeZone).slice(5)+' '}{time}</time><IconChevronRightOutlineRegular size={14}/></button>:
            time!=='—'&&<time>{localDay(row.occurred_at,timeZone)} {time}</time>}
          {open&&<SourceBody row={row} preview={preview} timeZone={timeZone}/>}
        </section>
      })}
      {target?.payload?._briefing_report && !docs.some(d=>d.body===target.payload._briefing_report)&&<details><summary>AI 解读</summary><div className="alcor-report">{preview(target.payload._briefing_report)}</div></details>}
      {card.legacyBody&&<details><summary>简报原文</summary>{preview(card.legacyBody)}</details>}
      {target?.payload?._briefing_reason&&<details><summary>判断依据</summary>{target.payload._briefing_reason}</details>}
    </div>
    <footer>
      <button aria-label="上一件" disabled={!index} onClick={()=>move(index-1)}><IconChevronDownOutlineRegular size={15}/></button>
      <button aria-label="下一件" disabled={index+1===total} onClick={()=>move(index+1)}><IconChevronDownOutlineRegular size={15}/></button>
      <span aria-live="polite">{index+1} / {total}</span>
      {revision?<small>历史版本只供查阅</small>:target&&<>
        {invoice&&<button onClick={()=>openFinance({kind:'new',id:'briefing'})}>记一笔</button>}
        {renderActions(target,card)}
      </>}
    </footer>
  </aside>
}
