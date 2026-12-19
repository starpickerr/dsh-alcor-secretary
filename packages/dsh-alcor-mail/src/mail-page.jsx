import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, IconEditOutlineRegular, IconPanelLeftOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { AccountPicker, List, Search } from './mail-navigation.jsx'
import { mailboxKey } from './smart-mail.js'
import { unwrap } from './mail-session.js'
import { Reader } from './mail-reader.jsx'
import { Composer } from './mail-compose.jsx'

function UserMailbox({ api, session, accounts, desk, models, choose, refresh, organizer, navigate, refreshing }) {
  const state = useSyncExternalStore(session.subscribe,session.read)
  const root = useRef(null)
  const [width,setWidth] = useState(window.innerWidth)
  const [left,setLeft] = useState(desk.left)
  const [right,setRight] = useState(desk.right)
  const [drawer,open] = useState('')
  const draft = session.find(state.editing)
  const narrow = width < (draft ? 970 : 760)
  const showList = narrow ? drawer==='list' : left
  const showAssistant = draft && (narrow ? drawer==='assistant' : right)
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(entries=>setWidth(entries[0].contentRect.width))
    observer.observe(root.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    const escape=e=>{ if(e.key==='Escape') open('') }
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[])
  useEffect(()=>{ open('') },[narrow,state.editing])
  useEffect(()=>{
    if (!session.read().ready || session.needsRefresh) void session.load()
    const save=()=>{void session.flush().catch(()=>{})}
    window.addEventListener('pagehide',save)
    return ()=>{window.removeEventListener('pagehide',save);save()}
  },[session])
  const toggleList=()=>narrow?open(showList?'':'list'):setLeft(desk.left=!left)
  const toggleAssistant=()=>narrow?open(showAssistant?'':'assistant'):setRight(desk.right=!right)
  const openRow=row=>{ session.select(row.source_id);open('') }
  const picker=compact=><AccountPicker {...{accounts,session,state,models,choose,compact}}/>
  const message=state.saving || state.error || state.notice
  return <section className="mail-workspace" aria-label="邮件工作台" ref={root} data-compact={narrow||undefined}>
    <header className="mail-toolbar">
      <div className="mail-actions">
        <Button variant="ghost" aria-expanded={showList} aria-label={showList?'收起邮件列表':'展开邮件列表'} onClick={toggleList}>
          <IconPanelLeftOutlineRegular size={18}/>
        </Button>
        <h1>邮件</h1>
      </div>
      <Search {...{state,session,models,openRow}}/>
      <div className="mail-actions">
        {(!showList||narrow)&&picker(true)}
        <Button variant="ghost" size="sm" aria-label="刷新邮件" title="刷新邮件" disabled={state.loading||refreshing}
          icon={<IconRefreshOutlineRegular size={16}/>} onClick={refresh}/>
        <Button variant="primary" disabled={!state.ready} icon={<IconEditOutlineRegular size={16}/>}
          onClick={()=>{session.compose();open('')}}>写邮件</Button>
      </div>
    </header>
    {message&&<div className="mail-feedback"><Notice role={state.error||state.saving?'alert':'status'}
      tone={state.error||state.saving?'error':'info'} actions={<Button variant="ghost" size="sm"
        onClick={()=>state.saving?session.flush().catch(()=>{}):session.patch({error:'',notice:null})}>
        {state.saving?'重试保存':'关闭'}</Button>}>{message}</Notice></div>}
    <div className="mail-columns" data-compose={!!draft||undefined}>
      {narrow&&drawer&&<button type="button" className="mail-shade" aria-label="收起侧栏" onClick={()=>open('')}/>}
      {showList&&<List {...{state,session,openRow}} picker={narrow?null:picker(false)} close={()=>open('')}/>}
      {draft ? <Composer key={draft.id} {...{draft,session,state,models,showAssistant,toggleAssistant,organizer,narrow}}/> :
        <Reader key={state.selected} {...{api,session,state,organizer,navigate}}/>}
    </div>
  </section>
}

export function MailPage({ api, desk, organizer, navigate }) {
  const [accounts,setAccounts]=useState([])
  const [session,setSession]=useState(null)
  const [models,setModels]=useState([])
  const [error,fail]=useState('')
  const [refreshing,setRefreshing]=useState(false)
  const version=useRef(0)
  const revision=useRef(0)
  function choose(account) {
    const next=desk.session(account,revision.current)
    desk.active=next.key
    setSession(next)
  }
  async function reload(manual=false) {
    const current=++version.current
    setRefreshing(true)
    try {
      const result=await unwrap(api.state({}))
      if (current!==version.current) return
      const enabled=result.accounts.filter(row=>row.enabled)
      const jump=desk.jump
      const selected=jump ? enabled.find(row=>row.id===jump.mailbox) : enabled.find(row=>mailboxKey(row)===desk.active)||enabled[0]
      const changed=revision.current!==result.revision
      revision.current=result.revision
      desk.restrict(enabled)
      setAccounts(enabled)
      fail('')
      if (!selected) {
        if (jump) { desk.jump=null;fail('来源邮箱已停用或已移除，请核对邮箱设置。') }
        setSession(null)
        return
      }
      choose(selected)
      const next=desk.session(selected,result.revision)
      if (jump) {
        desk.jump=null
        next.jump=jump
        if (next.read().ready) await next.load()
      } else if (manual || (changed&&next.read().ready)) await next.load()
    } catch (e) { if (current===version.current) fail(e.message) }
    finally { if (current===version.current) setRefreshing(false) }
  }
  useEffect(()=>{
    let current=true
    const changed=()=>{ void reload(true) }
    void reload()
    void unwrap(api.models({})).then(list=>{if (current) setModels(list)}).catch(()=>{})
    window.addEventListener('alcor:mail-access',changed)
    return ()=>{ current=false;version.current++;window.removeEventListener('alcor:mail-access',changed) }
  },[api,desk])
  if (error) return <Notice tone="error" actions={<Button onClick={()=>reload(true)}>重试</Button>}>{error}</Notice>
  if (!session) return <p className="mail-placeholder">{refreshing?'正在读取邮箱…':'请在 Alcor 邮箱设置中开启账号。'}</p>
  return <UserMailbox key={session.key} {...{api,desk,session,accounts,choose,models,organizer,navigate,refreshing}}
    refresh={()=>reload(true)}/>
}
