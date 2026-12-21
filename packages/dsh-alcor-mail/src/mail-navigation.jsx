import React, { useId, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { HeaderAction } from '../../dsh-alcor-secretary/src/app-header.jsx'
import { MailIcon } from './mail-icon.jsx'
import { mailIndex } from './mail-session.js'
import { messageText, searchRows, sender, shortName, title, unread } from './smart-mail.js'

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

export function MailModelSettings({session, models}) {
  const state=useSyncExternalStore(session.subscribe,session.read)
  return <div className="mail-model-policy">
    <label>邮件 AI 模型<ModelPicker {...{models,session,state}}/></label>
    <p>用于当前邮箱的邮件问答、写作和总结。</p>
    <label><input type="checkbox" checked={state.summarize} disabled={!state.model}
      onChange={e=>session.patch({summarize:e.target.checked,summaries:{}})}/>本次自动总结打开的邮件</label>
    <p>开启后，打开邮件会将标题和正文发送给所选模型。关闭时仅显示本地原文提要。</p>
  </div>
}

export function Accounts({sessions, session, choose, combined, collapsed, toggle}) {
  const [query,search]=useState('')
  const [finding,find]=useState(false)
  const [highlight,move]=useState(0)
  const prefix=useId()
  const reset=()=>{move(0);search('');find(false)}
  useEffect(()=>{move(0);search('');find(false)},[collapsed,session,combined])
  const matches=sessions.filter(({account})=>
    [account.user,account.host,account.folder].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const current=Math.min(highlight,matches.length-1)
  useEffect(()=>{
    if (finding && current>=0) document.getElementById(prefix+current)?.scrollIntoView({block:'nearest'})
  },[finding,current,prefix,query])
  const counts=sessions.map(s=>{
    const {rows,seen}=s.read()
    return rows.filter(row=>unread(row,seen)).length
  })
  function entry(owner,index) {
    const all=!owner
    const account=owner?.account
    const active=all?combined:!combined&&owner===session
    const name=all?'所有邮箱':shortName(account.user)
    const count=all?counts.reduce((a,b)=>a+b,0):counts[sessions.indexOf(owner)]
    const status=owner?.read()
    const label=all?name:account.user
    const hint=status?.error?'读取失败':status?.loading?'正在读取…':`已加载邮件中 ${count} 封未读`
    return <button key={owner?.key||'all'} type="button" aria-pressed={active} aria-label={label}
      id={owner?prefix+index:undefined} data-highlight={finding&&owner&&index===current||undefined}
      className="mail-identity" title={label+' · '+hint} onClick={()=>{choose(owner||session,all);reset()}}>
      <span className="mail-initial">{all?<MailIcon size={18}/>:name[0]?.toUpperCase()}</span>
      {!collapsed&&<span className="mail-user"><b>{name}</b>{!all&&<small>{account.user}</small>}</span>}
      {(count>0||status?.error)&&<span className="mail-count" aria-label={hint}>{status?.error?'!':count}</span>}
    </button>
  }
  return <aside className="mail-identities" aria-label="邮箱账号" data-collapsed={collapsed||undefined}>
    <header>
      {!collapsed&&<h2>邮箱账号</h2>}
      {!collapsed&&<Button variant="ghost" size="sm" aria-label="搜索邮箱" title="搜索邮箱" aria-expanded={finding}
        onClick={()=>{move(0);search('');find(!finding)}}><IconSearchOutlineRegular size={16}/></Button>}
      <Button variant="ghost" size="sm" aria-label={collapsed?'展开账号栏':'收起账号栏'} aria-expanded={!collapsed}
        title={collapsed?'展开账号栏':'收起账号栏'} onClick={toggle}>
        {collapsed?<IconChevronRightOutlineRegular size={16}/>:<IconChevronLeftOutlineRegular size={16}/>}
      </Button>
    </header>
    {finding&&!collapsed&&<label className="mail-account-search"><input type="search" autoFocus aria-label="搜索邮箱"
      placeholder="搜索邮箱" value={query} aria-controls={prefix+'list'}
      aria-activedescendant={current>=0?prefix+current:undefined} onChange={e=>{move(0);search(e.target.value)}}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing)return
        if(e.key==='Escape'){e.preventDefault();reset()}
        if(!matches.length)return
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){
          e.preventDefault()
          move((current+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length)
        }
        if(e.key==='Enter'){e.preventDefault();choose(matches[current]);reset()}
      }}/></label>}
    <nav id={prefix+'list'} aria-label="切换邮箱">
      {!query&&entry(null)}
      {matches.map(entry)}
      {!matches.length&&<p className="mail-placeholder">没有匹配的邮箱</p>}
    </nav>
  </aside>
}

export function WriteButton({combined,session,sessions,compose}) {
  const root=useRef(null)
  const [open,show]=useState(false)
  useDismiss(root,()=>show(false),open)
  useEffect(()=>show(false),[combined,session])
  return <div className="mail-write" ref={root}>
    <HeaderAction primary label="写邮件" disabled={combined?!sessions.some(s=>s.read().ready):!session.read().ready}
      aria-expanded={combined?open:undefined}
      onClick={()=>combined?show(!open):compose(session)} />
    {open&&combined&&<div className="mail-popover" role="group" aria-label="选择发件邮箱">
      <small>选择发件邮箱</small>
      {sessions.map(s=><button key={s.key} className="mail-identity" type="button" disabled={!s.read().ready}
        onClick={()=>{show(false);compose(s)}}>{s.account.user}</button>)}
    </div>}
  </div>
}

export function Search({ state, session, models, openRow, combined, scope, view, patch }) {
  const input=useRef(null), root=useRef(null)
  const [active,show]=useState(false)
  const [busy,working]=useState(false)
  const [failure,fail]=useState('')
  const query=view.query.trim()
  const rows=query?mailIndex(scope,{tab:'all',query}).slice(0,6):[]
  useDismiss(root,()=>show(false),active)
  useEffect(()=>{
    const handle=event=>{
      if (event.metaKey && event.key.toLowerCase()==='k') {event.preventDefault();input.current?.focus();show(true)}
    }
    document.addEventListener('keydown',handle)
    return ()=>document.removeEventListener('keydown',handle)
  },[])
  const choose=row=>{
    patch({query:'',answer:null,tab:'all'})
    openRow(row)
    show(false)
  }
  async function ask() {
    if (!query || busy) return
    if (combined || !state.model) {
      if (rows.length) choose(rows[0])
      else if (!combined) fail('请先选择模型，或缩短关键词。')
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
    <label><IconSearchOutlineRegular size={16}/><input type="search" aria-label="搜索邮件或询问 Alcor" ref={input}
      value={view.query} maxLength={500} placeholder={combined?"搜索所有邮箱":"搜索邮件"} onFocus={()=>show(true)}
      onChange={e=>{session.listTop=0;patch({query:e.target.value,answer:null});fail('');show(true)}}
      onKeyDown={event=>{
        if (event.key==='Escape') {event.preventDefault();show(false);input.current.blur()}
        if (event.key==='Enter'&&!event.nativeEvent.isComposing) {event.preventDefault();void ask()}
      }}/><kbd>⌘ K</kbd></label>
    {active&&query&&<div className="mail-popover">
      {!combined&&<><div className="mail-search-actions"><ModelPicker {...{models,state,session}}/>
        <button type="button" className="mail-link" disabled={!state.model||busy} onClick={ask}>{busy?'思考中…':'询问 Alcor'}</button>
      </div>
      <small>{rows.length?'提问将提供当前邮箱的匹配邮件':'无精确匹配，提问将提供当前邮箱已加载的邮件'}，最多 50 封，每封取前 850 字。</small>
      {failure&&<p role="alert">{failure}</p>}
      {state.answer&&<p className="mail-answer" role="status">{state.answer.text}</p>}</>}
      {(!combined&&state.answer?.sources?.map(row=>({row,owner:session,key:row.source_id}))||rows)
        .map(({key,row,owner})=><button type="button" className="mail-result" key={key} onClick={()=>choose({row,owner})}>
          <strong>{title(row)}</strong><small>{combined?owner.account.user:sender(row)} · {timeLabel(row.occurred_at)}</small>
        </button>)}
      {(combined||!state.answer)&&!rows.length&&!busy&&<p>未找到匹配关键词的邮件</p>}
    </div>}
  </div>
}

const mailViews = {all:'全部', unread:'未读', attachments:'附件', answered:'已回复', drafts:'草稿'}
const emptyView = {all:'近 30 天没有可读邮件', unread:'没有未读邮件', attachments:'没有带附件的邮件', answered:'没有已回复的邮件', drafts:'暂无草稿'}

export function Tabs({view,patch,scope,reveal}) {
  const count=scope.reduce((n,s)=>n+s.read().drafts.length,0)
  return <div className="mail-tabs" role="group" aria-label="邮件视图">
    {Object.entries(mailViews).map(([key,label])=>
      <button type="button" key={key} aria-pressed={view.tab===key}
        title={key==='drafts' ? `草稿 · ${count}` : undefined} onClick={()=>{scope.forEach(s=>{s.listTop=0});patch({tab:key});reveal()}}>
        <span>{label}</span>
      </button>)}
  </div>
}

export function List({session, state, scope, combined, view, openRow, busy}) {
  const {tab,query}=view
  const entries=mailIndex(scope,view)
  const drafts=tab==='drafts'
  const scroller=useRef(null)
  const account=combined?null:session
  useEffect(()=>{
    if (scroller.current) scroller.current.scrollTop=account?.listTop||0
  },[account,tab,query])
  return <aside className="mail-list" aria-label="邮件列表">
    <div className="mail-rows" ref={scroller} onScroll={e=>{if(account) account.listTop=e.currentTarget.scrollTop}}>
      {busy&&<p className="mail-placeholder" role="status">正在读取邮件…</p>}
      {!busy&&!entries.length&&<p className="mail-placeholder">{query.trim()?'没有匹配结果':emptyView[tab]}</p>}
      {entries.map(({key,row,owner})=>{
        const current=owner===session&&(drafts?state.editing===row.id:state.selected===row.source_id)
        const fresh=!drafts&&unread(row,owner.read().seen)
        return <button key={key} type="button" className="mail-row" aria-current={current||undefined}
          onClick={()=>openRow({owner,row},drafts)}>
          <span>{fresh&&<i aria-label="未读"/>}
            <strong>{drafts?(row.to||'未填收件人'):sender(row)}</strong>
            <time>{timeLabel(drafts?row.updated:row.occurred_at)}</time>
          </span>
          <b>{drafts?(row.subject||'未填写主题'):title(row)}</b>
          <small>{drafts?(row.locked?'请先核对发信结果':row.body||'待编辑'):row.snippet}</small>
          {combined&&<small className="mail-origin">{owner.account.user}</small>}
        </button>
      })}
    </div>
  </aside>
}
