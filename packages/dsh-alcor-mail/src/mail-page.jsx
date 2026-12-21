import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, IconPanelLeftOutlineRegular, IconRefreshOutlineRegular, IconSettingsOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { AppHeader, HeaderAction } from '../../dsh-alcor-secretary/src/app-header.jsx'
import { MailIcon } from './mail-icon.jsx'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { Accounts, List, Search, Tabs, WriteButton } from './mail-navigation.jsx'
import { mailboxKey } from './smart-mail.js'
import { readMail } from './mail-session.js'
import { Reader } from './mail-reader.jsx'
import { Composer } from './mail-compose.jsx'

function Splitter({label, value, min, max, reset, change}) {
  const drag=useRef(null)
  const resize=next=>change(Math.min(max,Math.max(min,next)))
  return <div className="mail-splitter" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    onPointerDown={e=>{
      if (e.button!==0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current={x:e.clientX,value}
    }}
    onPointerMove={e=>{if(drag.current) resize(drag.current.value+e.clientX-drag.current.x)}}
    onLostPointerCapture={()=>{drag.current=null}} onDoubleClick={()=>resize(reset)}
    onKeyDown={e=>{
      const steps={ArrowLeft:value-12,ArrowRight:value+12,Home:min,End:max}
      if (!Object.hasOwn(steps,e.key)) return
      e.preventDefault()
      resize(steps[e.key])
    }}/>
}

// Subscribe to all enabled mailboxes without merging their persisted workspaces.
function useMailboxes(sessions) {
  const store=useMemo(()=>{
    let snapshot=[]
    return {
      subscribe(listener) {
        const stops=sessions.map(session=>session.subscribe(listener))
        return ()=>stops.forEach(stop=>stop())
      },
      read() {
        if (sessions.some((session,i)=>session.read()!==snapshot[i])) snapshot=sessions.map(s=>s.read())
        return snapshot
      },
    }
  },[sessions])
  return useSyncExternalStore(store.subscribe,store.read)
}

function UserMailbox({ api, session, sessions, desk, models, choose, refresh, organizer, navigate, refreshing, combined, gear, openSettings }) {
  const snapshots=useMailboxes(sessions)
  const state=session.read()
  const root=useRef(null)
  const [width,setWidth]=useState(window.innerWidth)
  const [left,setLeft]=useState(desk.left)
  const [right,setRight]=useState(desk.right)
  const [drawer,open]=useState('')
  const [compact,collapse]=useState(!!desk.compact)
  const [expanded,expand]=useState(false)
  const [sidebar,setSidebar]=useState(desk.sidebar??248)
  const [list,setList]=useState(desk.list??300)
  const [all,setAll]=useState({tab:'all',query:''})
  const view=combined?all:state
  const patch=fields=>combined?setAll(prev=>({...prev,...fields})):session.patch(fields)
  const draft=session.find(state.editing)
  const automatic=width<(draft?1230:1000)
  const collapsed=automatic?!expanded:compact
  const sidebarMax=Math.min(340,Math.max(196,width-790))
  const sideWidth=collapsed?64:Math.min(sidebar,sidebarMax)
  const space=width-sideWidth
  const narrow=space<(draft?950:695)
  const showList=narrow?drawer==='list':left
  const showAssistant=draft&&(narrow?drawer==='assistant':right)
  const listMax=Math.max(230,Math.min(480,space-(draft&&right?705:430)))
  const listWidth=Math.min(list,listMax)
  const scope=combined?sessions:[session]
  const busy=scope.some(s=>s.read().loading)
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(entries=>setWidth(Math.floor(entries[0].contentRect.width)))
    observer.observe(root.current)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    const escape=e=>{ if(e.key==='Escape') open('') }
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[])
  useEffect(()=>{open('')},[narrow,session,state.editing])
  useEffect(()=>{
    const save=()=>sessions.forEach(s=>{void s.flush().catch(()=>{})})
    window.addEventListener('pagehide',save)
    return ()=>{window.removeEventListener('pagehide',save);save()}
  },[sessions])
  const toggleList=()=>narrow?open(showList?'':'list'):setLeft(desk.left=!left)
  const toggleAssistant=()=>narrow?open(showAssistant?'':'assistant'):setRight(desk.right=!right)
  const openRow=({owner,row},draft=false)=>{
    if (owner.closed) return
    choose(owner,combined)
    if (draft) owner.patch({editing:row.id})
    else owner.select(row.source_id)
    open('')
  }
  const compose=owner=>{choose(owner,false);owner.compose();open('')}
  const message=state.saving || state.error || state.notice
  const partial=combined&&snapshots.some(s=>s.error||s.saving)
  const toggle=()=>{
    if (automatic) expand(!expanded)
    else collapse(desk.compact=!compact)
  }
  useEffect(()=>{expand(false)},[automatic])
  return <section className="mail-workspace" aria-label="邮件工作台" ref={root} data-compact={narrow||undefined}
    style={{'--mail-side-width':sideWidth+'px','--mail-list-width':listWidth+'px'}}>
    <AppHeader title="邮件" icon={MailIcon}>
      <HeaderAction label="刷新邮件" icon={IconRefreshOutlineRegular} disabled={busy||refreshing} onClick={refresh}/>
      <HeaderAction ref={gear} label="邮箱设置" icon={IconSettingsOutlineMedium} onClick={openSettings}/>
      <WriteButton {...{combined,session,sessions,compose}}/>
    </AppHeader>
    <div className="mail-panes">
      <Accounts {...{sessions,session,choose,combined,collapsed,toggle}}/>
      {!collapsed&&sidebarMax>196&&<Splitter label="账号栏宽度" min={196} max={sidebarMax} value={sideWidth} reset={248}
        change={v=>setSidebar(desk.sidebar=v)}/>}
      <div className="mail-main">
        <div className="mail-toolbar" role="group" aria-label="邮件筛选与搜索">
          <Button variant="ghost" size="sm" aria-expanded={showList} aria-label={showList?'收起邮件列表':'展开邮件列表'}
            title={showList?'收起邮件列表':'展开邮件列表'} onClick={toggleList}><IconPanelLeftOutlineRegular size={17}/></Button>
          <Tabs {...{view,patch,scope}} reveal={()=>narrow?open('list'):setLeft(desk.left=true)}/>
          <Search key={combined?'combined':session.key} {...{state,session,models,openRow,combined,scope,view,patch}}/>
        </div>
        {message&&<div className="mail-feedback"><Notice role={state.error||state.saving?'alert':'status'}
          tone={state.error||state.saving?'error':'info'} actions={<Button variant="ghost" size="sm"
            onClick={()=>state.saving?session.flush().catch(()=>{}):state.error&&session.needsRefresh?session.load():session.patch({error:'',notice:null})}>
            {state.saving?'重试保存':state.error&&session.needsRefresh?'重试收信':'关闭'}</Button>}>{message}</Notice></div>}
        {!message&&partial&&<div className="mail-feedback" role="status">部分邮箱有提示，请切换到对应账号查看。</div>}
        <div className="mail-columns" data-compose={!!draft||undefined}>
          {narrow&&drawer&&<button type="button" className="mail-shade" aria-label="收起侧栏" onClick={()=>open('')}/>}
          {showList&&<List {...{state,session,scope,combined,view,openRow,busy}}/>}
          {showList&&!narrow&&<Splitter label="邮件列表宽度" min={230} max={listMax} value={listWidth} reset={300}
            change={v=>setList(desk.list=v)}/>}
          {draft ? <Composer key={session.key+draft.id} {...{draft,session,state,models,showAssistant,toggleAssistant,organizer,narrow}}/> :
            <Reader key={session.key+state.selected} {...{api,session,state,organizer,navigate}}/>}
        </div>
      </div>
    </div>
  </section>
}

export function MailPage({ api, desk, organizer, navigate, gear, openSettings }) {
  const [sessions,setSessions]=useState([])
  const [combined,combine]=useState(!!desk.combined)
  const [session,setSession]=useState(null)
  const [models,setModels]=useState([])
  const [error,fail]=useState('')
  const [refreshing,setRefreshing]=useState(false)
  const version=useRef(0)
  function choose(next,all=false) {
    desk.active=next.key
    desk.combined=all
    combine(all)
    setSession(next)
  }
  async function reload(manual=false) {
    const current=++version.current
    setRefreshing(true)
    try {
      const result=await readMail(api.state({}), '读取邮箱账号')
      if (current!==version.current) return
      const enabled=result.accounts.filter(row=>row.enabled)
      const jump=desk.jump
      const selected=jump ? enabled.find(row=>row.id===jump.mailbox) : enabled.find(row=>mailboxKey(row)===desk.active)||enabled[0]
      desk.restrict(enabled)
      const available=enabled.map(row=>desk.session(row,result.revision))
      setSessions(available)
      fail('')
      if (!selected) {
        if (jump) { desk.jump=null;fail('来源邮箱已停用或已移除，请核对邮箱设置。') }
        setSession(null)
        return
      }
      const next=available[enabled.indexOf(selected)]
      choose(next,!jump&&!!desk.combined)
      if (jump) {desk.jump=null;next.jump=jump}
      // Prioritize the active inbox. Keep at most two concurrent account reads.
      const pending=[next,...available.filter(s=>s!==next)].filter(s=>
        manual || !s.read().ready || s.needsRefresh || s.jump)
      const load=async()=>{
        while(current===version.current && pending.length) {
          const owner=pending.shift()
          if (!owner.closed) await owner.load()
        }
      }
      await Promise.all([load(),load()])
    } catch (e) { if (current===version.current) fail(e.message) }
    finally { if (current===version.current) setRefreshing(false) }
  }
  useEffect(()=>{
    let current=true
    const changed=()=>{ void reload(true) }
    void reload()
    void readMail(api.models({}), '列出模型').then(list=>{if (current) setModels(list)}).catch(()=>{})
    window.addEventListener('alcor:mail-access',changed)
    return ()=>{ current=false;version.current++;window.removeEventListener('alcor:mail-access',changed) }
  },[api,desk])
  if (error) return <Notice tone="error" actions={<><Button onClick={()=>reload(true)}>重试</Button><Button onClick={openSettings}>邮箱设置</Button></>}>{error}</Notice>
  if (!session) return <div className="mail-placeholder">{refreshing?'正在读取邮箱…':
    <Button onClick={openSettings}>打开邮箱设置</Button>}</div>
  return <UserMailbox {...{api,desk,session,sessions,combined,gear,openSettings,choose,models,organizer,navigate,refreshing}}
    refresh={()=>reload(true)}/>
}
