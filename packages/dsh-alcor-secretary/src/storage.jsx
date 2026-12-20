import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

const titles = {bills:'账单',briefing:'简报与历史',knowledge:'知识库',mail:'邮箱草稿与标记',
  projection:'关联与本机设置',tasks:'旧版本地事务',calendar:'旧版本地日程'}
const labels = {manual:'手动备份',before:'恢复前备份',upgrade:'升级前备份'}
const size = n => n<1024 ? n+' B' : n<1048576 ? (n/1024).toFixed(1)+' KiB' : (n/1048576).toFixed(1)+' MiB'
const sum = rows => rows.reduce((a,b)=>a+b,0)
const when = row => new Date(row.time).toLocaleString('zh-CN',{hour12:false})
const success = {backup:'备份已保存并校验。',clear:'已清理收件缓存、语义向量和本机文件索引。可在知识库重新启动索引。',limit:'已更新缓存上限。',export:'已导出备份副本。',cancel:'已取消恢复。'}

export function StorageSettings({api}) {
  const [data,setData]=useState(null)
  const [busy,setBusy]=useState('')
  const [confirm,setConfirm]=useState(null)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const generation=useRef(0)
  const feedback=useRef(null)
  async function run(action,args={}) {
    const current=++generation.current
    setError('');setBusy(action);setNotice('');setConfirm(null)
    try {
      const result=await api.storage({action,...args})
      if(!result.ok)throw Error(result.error?.message||'暂时无法访问本机数据。')
      if(action==='clear')window.dispatchEvent(new Event('alcor:clear-inbox'))
      if(current!==generation.current)return
      setData(result.value)
      if(!result.value.cancelled)setNotice(success[action]||'')
    } catch(e){if(current===generation.current)setError(e.message)}
    finally {if(current===generation.current)setBusy('')}
  }
  useEffect(()=>{void run('status');return ()=>{generation.current++}},[api])
  useEffect(()=>{
    if(error||notice||data?.pending)feedback.current?.scrollIntoView({block:'nearest'})
  },[notice,error,data?.pending])
  function button(label,fn,variant='outline'){
    return <Button size="sm" variant={variant} disabled={!!busy} onClick={fn}>{label}</Button>
  }
  function confirmation(action,description,args={}){
    return <div className="dev-confirm" role="group" aria-label="操作确认">
      <p>{description}</p><div className="dev-actions">
        {button('取消',()=>setConfirm(null),'ghost')}
        {button(action==='restore'?'确认重启时恢复':'确认清理',()=>run(action,args),'primary')}
      </div>
    </div>
  }
  const pending=data?.backups.find(row=>row.id===data.pending)
  return <section className="alcor-settings-content alcor-dev" aria-label="数据与存储">
    <div className="dev-line"><h2>数据与存储</h2>{button('刷新',()=>run('status'),'ghost')}</div>
    {busy && <p role="status">{busy==='status'?'正在统计本机数据…':'正在处理，请稍候…'}</p>}
    <div ref={feedback}>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {data && (data.pending ? <div className="dev-confirm"><p>下次启动插件时恢复{pending?' '+when(pending):'所选'} 的备份。请先保存编辑并退出 DSH。</p>
        {button('取消恢复',()=>run('cancel'))}</div> :
        data.outcome==='failed'?<p role="alert">上次恢复未完成，已保留原数据。请核对备份与可用空间。</p>:
        data.outcome==='done'&&<p role="status">上次恢复已完成，切换前的数据已备份。</p>)}
    </div>
    {data && <>
      <h3>本机业务数据 · {size(sum(Object.values(data.sizes)))}</h3>
      <p>按文件大小统计，含数据库日志。Apple 日历、提醒事项和 DSH 记忆由各自的应用管理。</p>
      {Object.entries(titles).map(([key,title])=>(data.sizes[key]>0||!['tasks','calendar'].includes(key))&&
        <div className="dev-line dev-entry" key={key}><span>{title}
          {key==='knowledge'&&<small>托管原件 {data.details.managed} 份 · 外部关联 {data.details.linked} 个 · 本机索引记录 {data.details.indexed??0} 份</small>}
        </span><span>{size(data.sizes[key])}</span></div>)}
      <h3 style={{marginTop:20}}>可重建缓存</h3>
      <label className="dev-line">语义向量上限
        <select disabled={!!busy} value={data.cache.mib} onChange={event=>run('limit',{mib:Number(event.target.value)})}>
          {[0,16,64,256].map(n=><option key={n} value={n}>{n?n+' MiB':'关闭'}</option>)}
        </select>
      </label>
      <p>向量占用 {size(data.cache.bytes)}，已计入知识库。保留 30 天，调低上限会移除超额向量。收件列表只在内存保留，7 天后过期。</p>
      {confirm==='clear'?confirmation('clear','清理语义向量、本窗口的收件列表并暂停本机文件索引。原件、笔记、简报历史和草稿会保留。数据库空间可复用，文件大小可能暂时不变。'):
        button('清理缓存',()=>setConfirm('clear'))}
      <div className="dev-line" style={{marginTop:20}}><h3>本机备份 · {size(sum(data.backups.map(row=>row.bytes)))}</h3>
        <div className="dev-actions">{button('打开备份文件夹',()=>run('folder'),'ghost')}
        {button('创建备份',()=>run('backup'),'primary')}</div></div>
      <p>手动备份含本机业务库、托管原件和已保存的邮箱草稿，不含账号凭据、Apple 原件、DSH 对话和外部文件正文。保留本机索引的路径与批注，恢复后需重新授权。请另行备份 Mac 原件。ZIP 未加密，请妥善保管。要恢复已导出的副本，请将原名 ZIP 放回备份文件夹后刷新。</p>
      {!data.backups.length&&<small>尚无备份。创建后可导出到其他位置。</small>}
      {data.backups.map(row=><React.Fragment key={row.id}>
        <div className="dev-line dev-entry">
          <span>{when(row)}<small>{labels[row.id.split('-')[0]]} · {size(row.bytes)}</small></span>
          <div className="dev-actions">
            {button('在访达中显示',()=>run('reveal',{id:row.id}),'ghost')}
            {button('导出',()=>run('export',{id:row.id}))}
            {!data.pending&&button('恢复',()=>setConfirm(row.id))}
          </div>
        </div>
        {confirm===row.id&&confirmation('restore','下次启动插件时，用 '+when(row)+' 的备份替换其中包含的业务库或草稿。恢复前会自动备份现有数据。不会修改 Apple 原件或发送邮件。',{id:row.id})}
      </React.Fragment>)}
    </>}
  </section>
}
