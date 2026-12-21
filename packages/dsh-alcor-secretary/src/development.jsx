import React, { useEffect, useRef, useState } from 'react'
import { Button, Modal, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

import { SharedServices } from './service-sharing.jsx'

const services = {reminders:'Apple 提醒事项',calendar:'Apple 日历',email:'邮箱',qq:'QQ',wechat:'微信',school:'复旦 eLearning'}
const switches = {auto:'Apple 后台同步',schedules:'定时任务',notifications:'系统通知',sending:'外部消息发送'}
const modes = {mock:'模拟模式',real:'真实操作模式'}
const actions = {reminders:'读取',events:'读取',lookup:'查询',reminder_lookup:'查询',reminder_complete:'完成状态',upsert:'保存',reminder_upsert:'保存',delete:'删除',reminder_delete:'删除'}
const frequency = {none:'不重复',daily:'每天',weekly:'每周',monthly:'每月',yearly:'每年',unsupported:'其他规则'}
const failure = {not_applied:'写入前拒绝',quiesced:'执行失败，进程已退出',unknown:'结果未知'}
const detail = step => actions[step.op] + (step.result === 'error' ? ' · ' + (failure[step.failure] || '失败') : ' · 成功')
async function run(api, request) {
  const result = await api.laboratory(request)
  if (!result.ok) throw Error(result.error?.message || '操作失败，请检查插件状态。')
  return result.value
}

export function SnapshotExport({api}) {
  const [rows,setRows] = useState(null), [error,setError] = useState('')
  async function load() {
    setError(''); setRows([])
    try { setRows(await run(api,{action:'trace'})) } catch (e) { setError(e.message) }
  }
  async function save({token,worker}) {
    try {
      const data = await run(api,{action:'export',token,worker})
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([data],{type:'application/json'}))
      link.download = 'alcor-apple-snapshot.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href),1000)
      setRows(null)
    } catch (e) { setError(e.message) }
  }
  return <><Button variant="outline" onClick={load}>导出诊断快照</Button>
    <Modal open={!!rows} title="Apple 诊断快照" closeLabel="关闭快照" onClose={() => setRows(null)}>
      <div className="alcor-dev">
        <p>仅保留时间、重复规则、状态和操作顺序，不包含正文、真实标识或凭据。日期仍可能敏感。</p>
        {error ? <p role="alert">{error}</p> : !rows?.length && <p>本次运行还没有可导出的 Apple 记录。</p>}
        {rows?.map(row => <div key={row.token} className="dev-line">
          <div>{services[row.kind]} · {row.date || '未定日期'}<small>{row.worker === 'source' ? '内置来源' : row.worker === 'sync' ? '同步' : '工具'} · {detail(row)} · {row.count} 步</small></div>
          <Button variant="outline" onClick={() => save(row)}>导出</Button>
        </div>)}
      </div>
    </Modal></>
}

const channelModes = { read:'只读', write:'允许确认后发送' }

// Only present the v2 host lease. Never derive a session from saved IDs,
// a previous write preference, a browser cache or a raw error message.
export function channelView(channel,status,sending,now=Date.now()) {
  const valid = status?.role==='dev' && status.peer==='daily' && status.channel===channel
  const active = valid && status.state==='active' && status.active===true &&
    ['read','write'].includes(status.mode) && Number.isSafeInteger(status.expiresAt) &&
    status.expiresAt>now && status.expiresAt<=now+3600000
  if (!active) return {
    mode:'mock',available:valid && status.state==='off',scope:'',sending:false,expiresAt:0,
    reauth:valid && status.state==='off' && status.active===false && status.reason==='auth-required',
  }
  const scope = status.kind==='group' ? '指定群聊' : status.kind==='private' ? '指定联系人' : '指定会话'
  return {mode:status.mode,available:true,scope,expiresAt:status.expiresAt,
    sending:status.mode==='write' && status.sending===true && sending===true}
}

export function channelRequest(channel,mode,code,revision) {
  if (!['qq','wechat'].includes(channel)) throw Error('不支持的通道。')
  if (mode==='mock') return {action:'channelStop',channel}
  if (!['read','write'].includes(mode) || !/^[a-zA-Z0-9_-]{43}$/.test(code)) throw Error('请填写完整的一次性授权码。')
  return {action:'channelConnect',channel,mode,code,revision,confirm:true}
}

function ChannelAccess({api,channel,config,status,busy,apply}) {
  const label=services[channel]
  const [target,select]=useState(null)
  const [invalid,fail]=useState(false)
  const [lease,show]=useState(status)
  const [lost,disconnect]=useState(false)
  const input=useRef(null)
  const generation=useRef(0)
  const view=channelView(channel,lease,config.sending)
  const active=view.mode!=='mock'
  function close() {
    if (input.current) input.current.value=''
    fail(false)
    select(null)
  }
  useEffect(()=>{
    show(status)
    disconnect(false)
    close()
  },[status,config.revision])
  useEffect(()=>{
    const epoch=++generation.current
    let checking=false
    const reset=next=>{
      if (epoch!==generation.current) return
      generation.current++
      disconnect(true)
      show(next??null)
      close()
    }
    const poll=async()=>{
      if (checking || epoch!==generation.current || document.hidden) return
      checking=true
      try {
        const next=await run(api,{action:'channelStatus',channel})
        if (epoch!==generation.current) return
        if (channelView(channel,next,config.sending).mode==='mock') reset(next)
        else show(next)
      } catch { reset() }
      finally { checking=false }
    }
    const visibility=()=>{
      if (document.hidden) close()
      else if (active) void poll()
    }
    document.addEventListener('visibilitychange',visibility)
    const timer=active && setInterval(poll,1000)
    const expiry=active && setTimeout(reset,Math.max(0,view.expiresAt-Date.now()))
    return ()=>{
      generation.current++
      clearInterval(timer); clearTimeout(expiry)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[api,channel,active,view.expiresAt,config.sending,status])
  function stop() {
    generation.current++
    close()
    disconnect(false)
    show(null)
    apply(channelRequest(channel,'mock'))
  }
  function connect(event) {
    event.preventDefault()
    if (!target || busy || active || !view.available) return
    const code=input.current.value.trim()
    input.current.value=''
    if (!/^[a-zA-Z0-9_-]{43}$/.test(code)) {
      fail(true)
      input.current.focus()
      return
    }
    const request=channelRequest(channel,target,code,config.revision)
    close()
    apply(request)
  }
  return <div className="dev-entry dev-channel" data-dev-channel={channel}>
    <div className="dev-line">
      <div>{label}
        <small data-live={active}>{active ? <>{view.scope} · <time dateTime={new Date(view.expiresAt).toISOString()}>
          {new Date(view.expiresAt).toLocaleTimeString('zh-CN',{hour12:false})}</time> 到期</> :
          view.reauth ? '请到正式版重新扫码，完成后重新授权' :
          lost ? '已切回模拟，请检查正式版连接与授权' : !view.available ? '临时授权不可用，请升级正式版和开发版的通道组件' : '本地模拟'}</small>
      </div>
      {(view.available || lost || active) && <div role="group" aria-label={label+' 访问模式'} className="dev-channel-modes">
        {Object.entries(modes).map(([mode,text])=><button type="button" key={mode}
          aria-pressed={(active?'real':'mock')===mode} disabled={busy || (mode!=='mock' && (!view.available || active))}
          onClick={()=>{
            close()
            if (mode==='mock') { if (active) stop() }
            else select('read')
          }}>{text}</button>)}
      </div>}
    </div>
    {active && <div className="dev-line dev-channel-live">
      <small>{view.mode==='read' ? '仅接收授权后的新消息' : view.sending ? '仅逐条确认后发送，不自动回复' :
        config.sending ? '当前授权不允许发送' : '外部消息发送已关闭'}</small>
      <Button variant="outline" type="button" size="sm" disabled={busy} onClick={stop}>撤销授权</Button>
    </div>}
    {lost && !busy && !view.available && <Button variant="ghost" type="button" size="sm" onClick={stop}>重置为模拟模式</Button>}
    {target && !active && view.available && <form className="dev-confirm" onSubmit={connect}>
      <label>权限<select aria-label={label+'权限'} value={target} onChange={e=>select(e.target.value)}>
        {Object.entries(channelModes).map(([value,title])=><option key={value} value={value}>{title}</option>)}
      </select></label>
      <p>在正式版 {label} 选择一个已授权联系人或群聊，生成{channelModes[target]}授权码。</p>
      {target==='write' && <p>发送需正式版允许、开启外部消息发送，并逐条确认。</p>}
      <input ref={input} key={target} type="password" autoComplete="off" spellCheck={false} autoFocus
        aria-label={label+' 一次性授权码'} placeholder="输入一次性授权码" aria-invalid={invalid} disabled={busy}
        onChange={()=>fail(false)}/>
      {invalid && <p role="alert">请填写完整的一次性授权码。</p>}
      <div className="dev-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button type="submit" variant="primary" disabled={busy}>连接 · {channelModes[target]}</Button>
      </div>
    </form>}
  </div>
}

function Access({service,config,busy,apply,available,api}) {
  const current=config[service]
  const [editing,edit]=useState(false)
  const [targets,setTargets]=useState(null)
  const [choice,choose]=useState('')
  const [error,fail]=useState('')
  const real=current!=='mock', scoped=current==='scope'
  const label=services[service]
  async function pick() {
    fail('');choose('')
    try { setTargets(await run(api,{action:'targets',kind:service})) }
    catch { fail('无法列出来源，请先在事务或日程设置中允许访问。') }
  }
  return <div className="dev-entry">
    <div className="dev-line">
      <div>{label}<small data-live={real}>{!available?'内置服务暂不可用':scoped?
        '读写 · '+(config[service+'Title']||'🧪 Alcor Dev'):real?'只读':'本机模拟'}</small></div>
      <span className="dev-mode-picker"><select aria-label={label} disabled={busy || !available && !real}
        value={real||editing?'real':'mock'} onChange={e=>{
          if (e.target.value==='real') edit(true)
          else if (real) apply({service,mode:'mock'})
          else edit(false)
        }}>
        {Object.entries(modes).map(([value,text])=><option key={value} value={value}>{text}</option>)}
      </select><IconChevronDownOutlineRegular size={14}/></span>
    </div>
    {editing && <div className="dev-confirm">
      <p>读取系统{label}。先授予只读权限，可另选一个来源开启读写。</p>
      <div className="dev-actions"><Button variant="ghost" onClick={()=>edit(false)}>取消</Button>
      <Button disabled={busy} onClick={()=>apply({service,mode:'read',confirm:true})}>允许读取</Button></div>
    </div>}
    {real && <div className="dev-actions">
      {scoped?<Button variant="outline" disabled={busy} onClick={()=>apply({service,mode:'read'})}>改为只读</Button>:
        <Button disabled={busy} variant="outline" onClick={pick}>选择读写来源</Button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {targets && <div className="dev-confirm">
      {targets.length?<><select aria-label={label+'读写来源'} value={choice} onChange={e=>choose(e.target.value)}>
        <option value="">选择一个来源</option>
        {targets.map((row,i)=><option key={i} value={i}>{row.account} · {row.title}</option>)}
      </select><p>修改将直接写入所选来源。iCloud 会同步到其他设备。还需在事务或日程设置中允许该来源读写。</p></>:
      <p>没有可写来源，请检查系统权限。</p>}
      <div className="dev-actions"><Button variant="ghost" onClick={()=>setTargets(null)}>取消</Button>
        <Button disabled={busy||!choice} onClick={()=>apply({service,mode:'scope',target:targets[choice],confirm:true})}>允许真实读写</Button></div>
    </div>}
  </div>
}

export function DevelopmentSection({api}) {
  const [state,setState] = useState(null), [busy,setBusy] = useState(false)
  const [notice,setNotice] = useState(''), [error,setError] = useState('')
  const [rows,setRows] = useState([]), [reset,setReset] = useState(false), [snapshot,setSnapshot] = useState(null)
  const input = useRef(null)
  const mailInput = useRef(null)
  const config = state?.config
  async function execute(request, message = '') {
    setBusy(true); setError(''); setNotice(''); setReset(false)
    try {
      const result = await run(api,request)
      if (result?.config) setState(result)
      if (request.service==='email' || request.key==='sending') window.dispatchEvent(new Event('alcor:mail-access'))
      if (request.action === 'replay') setSnapshot(result)
      if (request.action === 'reset') setSnapshot(null)
      if (request.action === 'complete') message = '已完成本次模拟提醒，下次到期：' + result.next
      if (request.action === 'schoolExercise') message = result.course + ' · 模拟提交第 ' + result.attempt + ' 次，未上传任何文件。'
      if (request.action === 'inspect') message = '已读取 ' + result + ' 条模拟记录，可导出快照。'
      if (!request.channel && (result?.apple || !result?.config && state?.apple)) setRows(await run(api,{action:'summary'}))
      setNotice(message)
    } catch (e) {
      setError(request.action==='channelConnect' ? '授权未生效，请核对授权码和访问模式。旧正式版不支持临时授权。' :
        request.action==='channelStop' ? '未能确认断开，请在正式版撤销授权。' : e.message)
      if (config) try { setState(await run(api,{action:'state'})) } catch {}
    } finally { setBusy(false) }
  }
  useEffect(() => { void execute({action:'state'}) },[api])
  async function load(file) {
    if (!file) return
    if (file.size > 65536) return setError('快照不能超过 64 KiB。')
    try { await execute({action:'replay',data:await file.text()},'已在模拟库中回放。') }
    catch { setError('无法读取快照。') }
  }
  const disabled = busy || !state?.apple || config?.calendar !== 'mock' || config?.reminders !== 'mock'
  return <section className="alcor-settings-content alcor-dev" aria-label="开发环境">
    <header className="dev-line"><h2>开发环境 <b>DEV</b></h2>
      <Button variant="ghost" disabled={busy} onClick={()=>execute({action:'state'})}>刷新</Button></header>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {config && <>
      <h3>数据管理</h3>
      <div className="dev-entry">
        <div className="dev-line"><div>独立测试数据库<small>Apple 模拟记录 · {rows.length === 32 ? '32+' : rows.length} 条</small></div>
          <div className="dev-actions">
            <Button disabled={disabled} variant="outline" onClick={()=>execute({action:'seed'},'已生成每周提醒和日程。')}>生成测试数据</Button>
            <Button disabled={disabled} variant="outline" onClick={()=>input.current.click()}>导入诊断快照</Button>
            <input ref={input} hidden type="file" accept=".json,application/json" onChange={e=>{void load(e.target.files[0]);e.target.value=''}}/>
            <Button disabled={disabled} variant="ghost" onClick={()=>setReset(!reset)}>重置</Button>
          </div>
        </div>
        {reset && <div className="dev-confirm">清空模拟提醒和日程？不影响其他数据。
          <div className="dev-actions"><Button variant="ghost" onClick={()=>setReset(false)}>取消</Button><Button onClick={()=>execute({action:'reset'},'已清空模拟库。')}>确认清空</Button></div></div>}
        {disabled && !busy && <small>{state.apple ? '数据操作需要两个 Apple 服务均为模拟模式。' : 'Alcor 内置 Apple 服务暂不可用。'}</small>}
        {rows.filter(row=>row.sample).map(row=><small key={row.kind}>{services[row.kind]} · {row.due_on || row.start_at?.slice(0,10)} · {frequency[row.recurrence.frequency]}</small>)}
        {rows.length > 0 && <div className="dev-actions">
          {['reminders','calendar'].map(kind=><Button key={kind} variant="ghost" disabled={disabled} onClick={()=>execute({action:'inspect',kind})}>读取模拟{kind==='calendar'?'日程':'提醒'}</Button>)}
          <Button variant="ghost" disabled={disabled || !rows.some(row=>row.sample && row.kind==='reminders')} onClick={()=>execute({action:'complete'})}>完成每周提醒</Button>
          <SnapshotExport api={api}/>
        </div>}
        {snapshot && <ol>{snapshot.steps.map((step,i)=><li key={i}>{detail(step)} · {step.fields.due_on || step.fields.start_at || '未定日期'} · {frequency[step.fields.recurrence.frequency]} · {snapshot.mapping?.conflict ? '映射冲突' : snapshot.mapping || step.linked ? '已映射' : '无映射信息'}</li>)}</ol>}
      </div>
      {state.email && config.email==='mock' && <div className="dev-line">
        <div>模拟邮箱<small>{state.mailReplay ? '正在回放 · 重启或切换模式后清除' : '仅回放邮件排版与附件数量'}</small></div>
        <div className="dev-actions">
          <input ref={mailInput} type="file" hidden accept=".json,application/json" onChange={async event=>{
            const file=event.target.files[0]
            event.target.value=''
            if (!file) return
            if (file.size>2048) return setError('邮件快照不能超过 2 KiB。')
            try { await execute({action:'mailReplay',revision:config.revision,data:await file.text()},'打开邮件并刷新即可回放。') }
            catch { setError('无法读取邮件快照。') }
          }}/>
          <Button variant="outline" disabled={busy} onClick={()=>mailInput.current.click()}>导入邮件快照</Button>
          {state.mailReplay && <Button variant="ghost" disabled={busy} onClick={()=>execute({action:'mailReplay',revision:config.revision,data:null},'已清除邮件快照。')}>清除</Button>}
        </div>
      </div>}
      <SharedServices api={api} sending={config.sending} />
      <h3>Apple 数据来源</h3>
      {['reminders','calendar'].map(service=><Access key={service+config.revision} service={service} config={config} busy={busy}
        available={state.apple} api={api}
        apply={change=>execute({action:'configure',revision:config.revision,...change})}/>)}
      {state.school && <Button variant="ghost" disabled={busy} onClick={()=>execute({action:'schoolExercise'})}>模拟提交测试作业</Button>}
      <h3>消息通道</h3>
      {['qq','wechat'].map(channel=><ChannelAccess key={channel} api={api} channel={channel} config={config}
        status={state.channelSharing?.[channel]} busy={busy} apply={execute}/>)}
      <h3>后台行为</h3>
      {Object.entries(switches).map(([key,title])=><div key={key} className="dev-line dev-entry">{title}
        <button className="dev-switch" type="button" role="switch" aria-label={title} aria-checked={config[key]} disabled={busy}
          onClick={()=>execute({action:'switch',revision:config.revision,key,enabled:!config[key]})}/></div>)}
      <p>外发开关不授予账号或会话权限。</p>
    </>}
  </section>
}
