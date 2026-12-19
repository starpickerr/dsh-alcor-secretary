import React, { useEffect, useId, useRef, useState } from 'react'
import { IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { conversations, messageText, searchRows, sender, shortName, smartGroups, title } from './smart-mail.js'

export function useDismiss(ref, close, active=true) {
  useEffect(()=>{
    if (!active) return
    const outside = event => { if (!ref.current?.contains(event.target)) close() }
    const escape = event => { if (event.key==='Escape') close() }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',escape)
    return ()=>{ document.removeEventListener('pointerdown',outside); document.removeEventListener('keydown',escape) }
  },[ref,active,close])
}

export function timeLabel(stamp) {
  const date = new Date(stamp)
  if (!Number.isFinite(date.getTime())) return ''
  const today = new Date()
  if (today.toDateString()===date.toDateString()) return date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
  today.setDate(today.getDate()-1)
  return today.toDateString()===date.toDateString() ? '昨天' : date.toLocaleDateString('zh-CN',{month:'short',day:'numeric'})
}

export function ModelPicker({ models, state, session }) {
  const index = models.findIndex(row=>row.provider===state.model?.provider && row.model===state.model?.model)
  return <select aria-label="邮件 AI 模型" title="选择 DSH 模型" value={index}
    onChange={e=>session.patch({ model:models[Number(e.target.value)] || null, summaries:{},summarize:false })}>
    <option value="-1">{models.length?'选择模型':'DSH 暂无模型'}</option>
    {models.map((row,i)=><option key={i} value={i}>{row.label || row.model} · {row.provider}</option>)}
  </select>
}

export function AccountPicker({ accounts, session, state, models, choose, compact }) {
  const [open,show]=useState(false)
  const [query,search]=useState('')
  const [index,highlight]=useState(0)
  const root=useRef(null), input=useRef(null), trigger=useRef(null)
  const id=useId()
  const account=session.account
  const matches=accounts.filter(row=>(row.user+' '+row.host+' '+row.folder).toLowerCase().includes(query.trim().toLowerCase()))
  useDismiss(root,()=>show(false),open)
  useEffect(()=>{ if (open) input.current?.focus() },[open])
  useEffect(()=>{ if (open) document.getElementById(id+'-'+index)?.scrollIntoView({block:'nearest'}) },[index,open])
  const begin=()=>{ search(''); highlight(Math.max(0,accounts.findIndex(row=>row.id===account.id))); show(true) }
  const pick=row=>{ show(false);if(row)choose(row);trigger.current?.focus() }
  function handle(event) {
    const key=event.key
    if (key==='Escape') { event.stopPropagation(); pick(null);return }
    if (!['ArrowDown','ArrowUp','Enter'].includes(key) || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!matches.length) return
    if (key==='Enter') pick(matches[index])
    else highlight((index + (key==='ArrowDown'?1:-1) + matches.length) % matches.length)
  }
  const render=row=><><span className="mail-initial">{row.user[0].toUpperCase()}</span><span>
    <b>{shortName(row.user)}</b><small>{row.user}</small>
  </span></>
  return <div className="mail-account" ref={root} data-compact={compact||undefined}>
    <button type="button" ref={trigger} aria-label={'切换邮箱，当前 '+account.user} title={account.user} aria-expanded={open}
      aria-haspopup="listbox" onClick={()=>open?show(false):begin()} onKeyDown={event=>{
        if (['ArrowDown','ArrowUp'].includes(event.key)) {event.preventDefault();begin()}
      }}>{render(account)}<IconChevronDownOutlineRegular size={15}/></button>
    {open&&<div className="mail-popover">
      <label className="mail-account-search"><IconSearchOutlineRegular size={15}/>
        <input ref={input} role="combobox" aria-expanded="true" aria-label="搜索邮箱" aria-controls={id}
          aria-activedescendant={matches.length?id+'-'+index:undefined} placeholder="搜索邮箱名称或地址" value={query}
          onKeyDown={handle} onChange={e=>{search(e.target.value);highlight(0)}}/>
      </label>
      <div role="listbox" aria-label="可用邮箱" id={id}>
        {matches.map((row,i)=><button type="button" role="option" tabIndex={-1} key={row.id} id={id+'-'+i}
          aria-selected={row.id===account.id} data-focus={i===index||undefined} onClick={()=>pick(row)}>
          {render(row)}{row.id===account.id&&<IconCheckOutlineRegular size={16}/>}
        </button>)}
        {!matches.length&&<p className="mail-placeholder">没有匹配的邮箱</p>}
      </div>
      <div className="mail-model-policy">
        <ModelPicker {...{models,session,state}}/>
        <label><input type="checkbox" checked={state.summarize} disabled={!state.model}
          onChange={e=>session.patch({summarize:e.target.checked,summaries:{}})}/>本次使用所选模型自动总结已打开的邮件</label>
      </div>
    </div>}
  </div>
}

export function Search({ state, session, models, openRow }) {
  const input=useRef(null), root=useRef(null)
  const [active,show]=useState(false)
  const [busy,working]=useState(false)
  const [failure,fail]=useState('')
  const query=state.query.trim()
  const rows=query?searchRows(state.rows,query).slice(0,6):[]
  useDismiss(root,()=>show(false),active)
  useEffect(()=>{
    const handle=event=>{
      if (event.metaKey && event.key.toLowerCase()==='k') {event.preventDefault();input.current?.focus();show(true)}
    }
    document.addEventListener('keydown',handle)
    return ()=>document.removeEventListener('keydown',handle)
  },[])
  const choose=row=>{
    session.patch({query:'',answer:null,tab:'all'})
    openRow(row)
    show(false)
  }
  async function ask() {
    if (!query || busy) return
    if (!state.model) {
      if (rows.length) choose(rows[0])
      else fail('请先选择模型，或缩短关键词。')
      return
    }
    working(true);fail('')
    const matched=searchRows(state.rows,query)
    const candidates=(matched.length?matched:state.rows).slice(0,50)
    const context=candidates.map((row,index)=>({index,subject:row.title.slice(0,120),sender:sender(row).slice(0,100),
      date:row.occurred_at,body:messageText(row).slice(0,850)}))
    try {
      const answer=await session.consult('search',query,context)
      if (session.read().query?.trim()!==query || session.read().rows!==state.rows) return
      session.patch({answer:{text:answer.text || answer.clarification,
        sources:[...new Set(answer.references || [])].map(i=>candidates[i]).filter(Boolean)}})
    } catch (e) { fail(e.message) } finally { working(false) }
  }
  return <div className="mail-search" ref={root}>
    <label><span aria-hidden="true">✧</span><input type="search" aria-label="搜索邮件或询问 Alcor" ref={input}
      value={state.query} maxLength={500} placeholder="搜索邮件，或问 Alcor…" onFocus={()=>show(true)}
      onChange={e=>{session.patch({query:e.target.value,answer:null});fail('');show(true)}}
      onKeyDown={event=>{
        if (event.key==='Escape') {event.preventDefault();show(false);input.current.blur()}
        if (event.key==='Enter'&&!event.nativeEvent.isComposing) {event.preventDefault();void ask()}
      }}/><kbd>⌘ K</kbd></label>
    {active&&query&&<div className="mail-popover">
      <div className="mail-search-actions"><ModelPicker {...{models,state,session}}/>
        <button type="button" className="mail-link" disabled={!state.model||busy} onClick={ask}>{busy?'思考中…':'询问 Alcor'}</button>
      </div>
      <small>{rows.length?'提问将提供当前邮箱的匹配邮件':'无精确匹配，提问将提供当前邮箱已加载的邮件'}，最多 50 封，每封取前 850 字。</small>
      {failure&&<p role="alert">{failure}</p>}
      {state.answer&&<p className="mail-answer" role="status">{state.answer.text}</p>}
      {(state.answer?.sources || rows).map(row=><button type="button" className="mail-result" key={row.source_id} onClick={()=>choose(row)}>
        <strong>{title(row)}</strong><small>{sender(row)} · {timeLabel(row.occurred_at)}</small>
      </button>)}
      {!state.answer&&!rows.length&&!busy&&<p>未找到匹配关键词的邮件</p>}
    </div>}
  </div>
}

export function List({ session, state, picker, openRow, close }) {
  const { tab, drafts, selected, editing, query, seen, answered }=state
  const rows=searchRows(state.rows,query)
  const list=tab==='smart'?smartGroups(conversations(rows),answered):[{name:'',rows}]
  const draftRows=drafts.filter(d=>(d.to+' '+d.subject+' '+d.body).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>b.updated-a.updated)
  const scroller=useRef(null)
  useEffect(()=>{ if (scroller.current) scroller.current.scrollTop=session.listTop || 0 },[session,tab,state.loading])
  return <aside className="mail-list" aria-label="邮件列表">
    {picker}
    <div className="mail-tabs" role="group" aria-label="邮件视图">
      {[['smart','智能收件箱'],['all','全部'],['drafts','草稿']].map(([key,label])=>
        <button type="button" key={key} aria-pressed={tab===key} onClick={()=>{session.listTop=0;session.patch({tab:key})}}>
          {label}{key==='drafts'&&drafts.length>0&&<small> · {drafts.length}</small>}
        </button>)}
    </div>
    <div className="mail-rows" ref={scroller} onScroll={event=>{ session.listTop=event.currentTarget.scrollTop }}>
      {tab==='drafts' ? <>
        {!draftRows.length&&<p className="mail-placeholder">暂无草稿</p>}
        {draftRows.map(draft=><button key={draft.id} type="button" className="mail-row" aria-current={editing===draft.id||undefined}
          onClick={()=>{session.patch({editing:draft.id});close()}}>
          <span><strong>{draft.to||'未填收件人'}</strong><time>{timeLabel(draft.updated)}</time></span>
          <b>{draft.subject||'未填写主题'}</b><small>{draft.locked?'请先核对发信结果':draft.body||'待编辑'}</small>
        </button>)}
      </> : <>
        {state.loading&&<p className="mail-placeholder" role="status">正在读取邮件…</p>}
        {!state.loading&&!rows.length&&<p className="mail-placeholder">{query?'没有匹配结果':'近 30 天没有可读邮件'}</p>}
        {list.map(group=><section key={group.name}>
          {group.name&&<h3>{group.name} <span>{group.rows.length}</span></h3>}
          {group.rows.map(row=><button key={row.source_id} type="button" className="mail-row"
            aria-current={selected===row.source_id||undefined} onClick={()=>openRow(row)}>
            <span>{row.payload.unread&&!seen.includes(row.source_id)&&<i aria-label="未读"/>}
              <strong>{sender(row)}</strong><time>{timeLabel(row.occurred_at)}</time></span>
            <b>{title(row)}</b><small>{row.snippet}</small>
          </button>)}
        </section>)}
      </>}
    </div>
  </aside>
}
