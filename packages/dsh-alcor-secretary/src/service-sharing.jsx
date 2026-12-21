import { LiveActions } from './live-actions.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

const sources = {
  bills:['账单','查看最近 100 条流水。读写授权允许直接新增和修改账单，归档或恢复需另行确认。','读取正式账单'],
  briefing:['简报','查看已生成的简报，可能包含其他来源的摘要。生成和归档需另行确认。','读取正式简报'],
  model:['模型','仅发送你手动输入的测试文本，可能产生费用。不使用历史对话或工具。','发送测试文本'],
  email:['邮箱','读取所选邮箱近 7 天最多 20 封邮件的时间、发件人和主题。不转交正文或附件。发信需正式版逐封确认。','查看邮件列表'],
  school:['复旦 eLearning','只读取已允许的课程和作业状态。提交作业需正式版确认并选择文件。','查看课程'],
}

function SharedService({api,service,daily,sending,children}) {
  const [label,detail,runLabel]=sources[service]
  const [lease,setLease]=useState(null)
  const [options,setOptions]=useState(null)
  const [error,fail]=useState('')
  const [busy,setBusy]=useState(false)
  const [result,show]=useState(null)
  const rows=result?.id===lease?.id?result?.rows:null
  const [selected,select]=useState('')
  const [write,allow]=useState(false)
  const [extended,extend]=useState(false)
  const canWrite=options?.find(row=>row.id===selected)?.writable
  const input=useRef(null), epoch=useRef(0)
  const active=lease?.state==='active', waiting=lease?.state==='waiting'
  async function invoke(action,args={}) {
    const result=await api.laboratory({action,service,...args})
    if (!result.ok) throw Error()
    return result.value
  }
  useEffect(()=>{
    let live=true, checking=false
    async function refresh() {
      if (checking) return
      checking=true
      const id=epoch.current
      try {
        const next=await invoke('shareStatus')
        if (!live || id!==epoch.current) return
        if (next.id!==lease?.id) show(null)
        setLease(prev=>next.state==='waiting' && prev?.id===next.id ? prev : next)
      } catch {
        if (live && id===epoch.current) { setLease(null);show(null);fail('无法核对授权，请检查两端插件。') }
      }
      finally { checking=false }
    }
    refresh()
    const timer=setInterval(refresh,2000)
    return ()=>{live=false;clearInterval(timer)}
  },[api,service,lease?.id])
  async function perform(action,args={}) {
    const id=++epoch.current
    fail('');show(null);setBusy(true)
    try {
      const result=await invoke(action,args)
      if (id!==epoch.current) return
      if (action==='shareOptions') { setOptions(result.options);select('');allow(false);extend(false) }
      else if (action==='shareRun') {
        const current=await invoke('shareStatus')
        if (id===epoch.current && current.id===result.id && current.state==='active') show(result)
      } else {setLease(result);setOptions(null)}
    } catch {
      if (id===epoch.current) {setOptions(null);fail(args.command?'操作未确认。请先核对正式版结果，避免重复提交。':'操作未完成，请检查服务状态、账号范围或重新配对。')}
    } finally { if (id===epoch.current) {epoch.current++;setBusy(false)} }
  }
  if(children && !active) return children
  return <div className={children?"alcor-dev dev-live-page":"dev-entry"} data-service-share={service}>
    <div className="dev-line">
      <strong>{label}</strong>
      {!daily && <small data-live={active}>{active?'真实操作模式':'模拟模式'}</small>}
      {(active || waiting) ? <>
        <span>{waiting?'等待连接':service==='model'?'允许调用':lease.write?'允许读写':'只读'} · {new Date(lease.expiresAt).toLocaleTimeString()} 到期</span>
        <Button variant="outline" onClick={()=>perform('shareStop')}>{daily?'撤销':'切回模拟模式'}</Button>
      </> : options===null && <Button variant="outline" disabled={busy || !lease}
        onClick={()=>daily?perform('shareOptions'):setOptions([])}>{daily?'授权':'真实操作模式'}</Button>}
    </div>
    {lease?.label && <small>{lease.label}</small>}
    {(active || waiting || options!==null) && <p>{detail}</p>}
    {daily && lease?.review && <div className="dev-confirm" key={lease.review.id}>
      <strong>开发版请求真实操作</strong>
      <pre className="dev-results">{lease.review.detail}</pre>
      <div className="dev-actions">
        {[false,true].map(allow=><Button key={String(allow)} disabled={busy} variant={allow?'primary':'outline'}
          onClick={()=>perform('shareDecide',{ticket:lease.review.id,allow})}>
          {allow?lease.review.upload?'选择文件并正式提交':'确认执行':'拒绝'}</Button>)}
      </div>
    </div>}
    {waiting && daily && (lease.code
      ? <input aria-label={label+'一次性授权码'} readOnly spellCheck={false} value={lease.code} onFocus={e=>e.target.select()}/>
      : <small>授权码仅显示一次。需要新码时请撤销后重新生成。</small>)}
    {options!==null && !active && !waiting && <div className="dev-confirm">
      {daily ? options.length ? <select aria-label={label+'授权范围'} ref={input} value={selected} onChange={e=>{select(e.target.value);allow(false)}}>
        <option value="" disabled>请选择授权范围</option>
        {options.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
      </select> : <p>没有可用配置，请检查对应服务是否已启用并连接。</p>
        : <input ref={input} type="password" autoComplete="off" placeholder="粘贴正式端一次性授权码" aria-label={label+'授权码'}/>}
      {daily && !!options.length && <>
        {canWrite && <label><input type="checkbox" checked={write} onChange={e=>allow(e.target.checked)}/>
          {service==='email'?'允许申请发信':service==='school'?'允许申请提交作业':'允许正式数据写入'}</label>}
        <label><input type="checkbox" checked={extended} onChange={e=>extend(e.target.checked)}/>连接后允许使用 8 小时（最多 200 次）</label>
      </>}
      <div className="dev-actions">
        <Button variant="ghost" disabled={busy} onClick={()=>setOptions(null)}>取消</Button>
        {(!daily || !!options.length) && <Button variant="outline" disabled={busy} onClick={()=>{
          const value=input.current.value.trim()
          if (!value) return fail(daily?'请选择授权范围。':'请输入一次性授权码。')
          if (!daily) input.current.value=''
          perform(daily?'shareStart':'shareConnect',{[daily?'option':'code']:value,confirm:true,...(daily?{write:!!canWrite&&write,session:extended}:{})})
        }}>{daily?'生成一次性授权码':'连接'}</Button>}
      </div>
    </div>}
    {active && !daily && <>
      {service==='model' && <input ref={input} maxLength={4000} aria-label="模型测试文本" placeholder="请输入合成测试文本，不要填写隐私信息" autoComplete="off"/>}
      <div className="dev-actions">
        <Button variant="outline" disabled={busy} onClick={()=>{
          const prompt=input.current?.value?.trim()
          if (service==='model' && !prompt) return fail('请输入测试文本。')
          perform('shareRun',service==='model'?{id:lease.id,prompt}:{id:lease.id})
        }}>{busy?'正在请求…':runLabel}</Button>
        {rows && <Button variant="ghost" onClick={()=>show(null)}>清除结果</Button>}
      </div>
      {busy && lease.write && <p role="status">若需确认，请在 90 秒内前往正式版「设置 → 开发授权」。</p>}
      <LiveActions key={lease.id} {...{service,busy,sending}} write={lease.write} items={rows && result.items}
        run={command=>perform('shareRun',{id:lease.id,command})}/>
      {rows && !result.items?.length && <div className="dev-results"  role="status">{rows.length
        ? rows.map((row,i)=><p key={i}>{row}</p>) : <p>范围内暂无记录。</p>}</div>}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}

export function LivePage({api,service,children}) {
  const [sending,setSending]=useState(false)
  useEffect(()=>{
    if (!globalThis.__ALCOR_DEV__ || !api || service!=='email') return
    let live=true
    const update=()=>api.laboratory({action:'state'}).then(r=>live && setSending(r.ok && r.value.config.sending)).catch(()=>live && setSending(false))
    update()
    window.addEventListener('alcor:mail-access',update)
    return ()=>{live=false;window.removeEventListener('alcor:mail-access',update)}
  },[api,service])
  if(!globalThis.__ALCOR_DEV__||!service||!api) return children
  return <SharedService {...{api,service,sending}}>{children}</SharedService>
}

export function SharedServices({api,daily=false,sending=false}) {
  return <>
    {!daily && <h3>使用正式版授权</h3>}
    <p>{daily?'在本机开发版的「设置 → 开发环境」输入下方生成的一次性授权码。':'在正式版「设置 → 开发授权」选择服务并取得一次性授权码。'}
      默认 15 分钟内最多使用 20 次。两端均可断开。凭证保留在正式版，真实操作直接生效。</p>
    {Object.keys(sources).map(service=><SharedService key={service} {...{service,api,daily,sending}}/>)}
  </>
}

export function DailyAccess({api}) {
  return <section className="alcor-settings-content alcor-dev" aria-label="开发授权">
    <h2>开发授权</h2>
    <SharedServices api={api} daily/>
    <h3>微信与 QQ</h3>
    <p>在「信息通道 → 通道设置 → 借给本机 Dev」选择已授权的会话，使用只读模式。开发版无需重新登录。</p>
  </section>
}
