import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

const sources = {
  model:['模型','仅发送你手动输入的测试文本，可能产生费用。不使用历史对话或工具。','发送测试文本'],
  email:['邮箱','读取所选邮箱近 7 天最多 20 封邮件的时间、发件人和主题。不转交正文或附件。','查看邮件列表'],
  school:['复旦 eLearning','只读取已允许的课程名称，不提交作业或下载资料。','查看课程'],
}

function SharedService({api,service,daily}) {
  const [label,detail,runLabel]=sources[service]
  const [lease,setLease]=useState(null)
  const [options,setOptions]=useState(null)
  const [error,fail]=useState('')
  const [busy,setBusy]=useState(false)
  const [rows,show]=useState(null)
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
      if (action==='shareOptions') setOptions(result.options)
      else if (action==='shareRun') {
        const current=await invoke('shareStatus')
        if (id===epoch.current && current.id===result.id && current.state==='active') show(result.rows)
      } else {setLease(result);setOptions(null)}
    } catch {
      if (id===epoch.current) {setOptions(null);fail('操作未完成，请检查服务状态、账号范围或重新配对。')}
    } finally { if (id===epoch.current) {epoch.current++;setBusy(false)} }
  }
  return <div className="dev-entry" data-service-share={service}>
    <div className="dev-line">
      <strong>{label}</strong>
      {(active || waiting) ? <>
        <span>{waiting?'等待连接':'已连接'} · {new Date(lease.expiresAt).toLocaleTimeString()} 到期</span>
        <Button variant="outline" onClick={()=>perform('shareStop')}>{daily?'撤销':'断开'}</Button>
      </> : options===null && <Button variant="outline" disabled={busy || !lease}
        onClick={()=>daily?perform('shareOptions'):setOptions([])}>{daily?'临时授权':'输入授权码'}</Button>}
    </div>
    {lease?.label && <small>{lease.label}</small>}
    {(active || waiting || options!==null) && <p>{detail}</p>}
    {waiting && daily && (lease.code
      ? <input aria-label={label+'一次性授权码'} readOnly spellCheck={false} value={lease.code} onFocus={e=>e.target.select()}/>
      : <small>授权码仅显示一次。需要新码时请撤销后重新生成。</small>)}
    {options!==null && !active && !waiting && <div className="dev-confirm">
      {daily ? options.length ? <select aria-label={label+'授权范围'} ref={input} defaultValue="">
        <option value="" disabled>请选择授权范围</option>
        {options.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}
      </select> : <p>没有可用配置，请检查对应服务是否已启用并连接。</p>
        : <input ref={input} type="password" autoComplete="off" placeholder="粘贴正式端一次性授权码" aria-label={label+'授权码'}/>}
      <div className="dev-actions">
        <Button variant="ghost" disabled={busy} onClick={()=>setOptions(null)}>取消</Button>
        {(!daily || !!options.length) && <Button variant="outline" disabled={busy} onClick={()=>{
          const value=input.current.value.trim()
          if (!value) return fail(daily?'请选择授权范围。':'请输入一次性授权码。')
          if (!daily) input.current.value=''
          perform(daily?'shareStart':'shareConnect',{[daily?'option':'code']:value,confirm:true})
        }}>{daily?'授权 15 分钟':'连接'}</Button>}
      </div>
    </div>}
    {active && !daily && <>
      {service==='model' && <input ref={input} maxLength={4000} aria-label="模型测试文本" placeholder="请输入合成测试文本，不要填写隐私信息" autoComplete="off"/>}
      <div className="dev-actions">
        <Button variant="outline" disabled={busy} onClick={()=>{
          const prompt=input.current?.value?.trim()
          if (service==='model' && !prompt) return fail('请输入测试文本。')
          perform('shareRun',service==='model'?{prompt}:{})
        }}>{busy?'正在请求…':runLabel}</Button>
        {rows && <Button variant="ghost" onClick={()=>show(null)}>清除结果</Button>}
      </div>
      {rows && <div className="dev-results" role="status">{rows.length
        ? rows.map((row,i)=><p key={i}>{row}</p>) : <p>范围内暂无记录。</p>}</div>}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}

export function SharedServices({api,daily=false}) {
  return <>
    {!daily && <h3>使用正式版授权</h3>}
    <p>{daily?'在本机开发版的「设置 → 开发环境」输入下方生成的一次性授权码。':'在正式版「设置 → 开发授权」选择服务并取得一次性授权码。'}
      每项授权 15 分钟内最多使用 20 次。仅在本页手动调用，断开即清除显示结果。不会提供账号密码或修改独立配置。</p>
    {Object.keys(sources).map(service=><SharedService key={service} {...{service,api,daily}}/>)}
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
