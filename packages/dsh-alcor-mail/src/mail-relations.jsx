import React, { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice } from '../../dsh-alcor-plugin-information/src/notice.jsx'
import { BillEditor } from '../../dsh-alcor-secretary/src/bill-editor.jsx'
import { money } from '../../dsh-alcor-secretary/src/bill-view.js'
import { localDate } from '../../dsh-alcor-secretary/src/presentation.js'
import { invoiceAmount, invoiceQuery } from './mail-invoice.js'
import { unwrap } from './mail-session.js'
import { messageText, title } from './smart-mail.js'

function localTime(value) {
  if (!value) return ''
  const date=new Date(value)
  return localDate(date)+'T'+date.toTimeString().slice(0,5)
}
function invoiceFields(row) {
  const text=messageText(row)
  const date=localTime(row.occurred_at)
  return { name:title(row),...invoiceAmount(text),occurred_at:date,counterparty:row.sender||'' }
}
const financial=/(?:电子)?发票|收据|报销|invoice|receipt/i
const dateMessage=/开会|日程|会议|邀请|改期|复盘|时间|讨论|[周星期][一二三四五六日]|meeting|schedule/i

export function MailRelations({ row, session, organizer, navigate }) {
  const [links,setLinks]=useState(null)
  const [form,show]=useState(null)
  const [error,fail]=useState('')
  const [busy,lock]=useState(false)
  const [targets,setTargets]=useState([])
  const [page,setPage]=useState(null)
  const [notice,warn]=useState('')
  const identity={...session.owner(),source_id:row.source_id}
  const relation=command=>unwrap(organizer.business({
    domain:'briefing',method:'mail_relation',arguments:{...identity,command},
    ...(command.kind&&{requestId:crypto.randomUUID()}),
  }))
  useEffect(()=>{
    if (!organizer) return
    let current=true
    relation({}).then(value=>{if(current){setLinks(value);fail('')}}).catch(e=>{if(current)fail(e.message)})
    return ()=>{current=false}
  },[row,session,organizer])
  if (!organizer) return null
  const text=title(row)+' '+messageText(row).slice(0,2000)
  const invoice=links?.invoice || financial.test(text)
  const meeting=links?.calendar || dateMessage.test(text)
  const task=links?.todo
  const completed=task?.business?.completed || task?.business?.completed_at || ['completed','done'].includes(task?.business?.status)
  const kind=form?.kind
  const selected=form?.prior
  const label=kind==='calendar'?'日程':kind==='todo'?'事务':'账单'
  const openBill=id=>window.dispatchEvent(new CustomEvent('alcor:finance-open',{detail:{kind:'entry',id}}))
  async function openTask() {
    if (busy) return
    lock(true);fail('')
    try {
      const current=await relation({open:'todo'})
      setLinks(current)
      if (!current.todo?.view_id) throw Error('关联事务已移除或暂不可用，请核对清单权限。')
      navigate('alcor-tasks',current.todo.view_id)
    } catch (e) { fail(e.message) }
    finally { lock(false) }
  }
  useEffect(()=>{
    if (kind!=='invoice' || !page) return
    let current=true
    const params=invoiceQuery(page.filter,page.offset)
    unwrap(organizer.business({domain:'bills',method:'query_ledger',arguments:params})).then(result=>{
      if(!current)return
      setTargets(result.items)
      show(old=>old && {...old,total:result.total,pending:false})
    }).catch(()=>{
      if(!current)return
      warn('暂时无法列出已有记录，保存前请先核对。')
      show(old=>old && {...old,pending:false})
    })
    return ()=>{current=false}
  },[page,kind,organizer])
  function lookup(filter,offset=0) {
    setTargets([]);warn('')
    show(old=>({...old,target_id:'',pending:true}))
    setPage({filter,offset})
  }
  async function begin(kind) {
    fail('');warn('');setTargets([])
    const linked=links?.[kind]
    if (kind==='invoice'&&linked) {openBill(linked);return}
    const seed=invoiceFields(row)
    show({kind,title:title(row),seed,target_id:'',confirmed:false,
      prior:linked,start:localTime(linked?.business?.start_at),end:localTime(linked?.business?.end_at)})
    if (linked?.target_id) return
    if (kind==='invoice') {lookup(seed);return}
    try {
      const result=await unwrap(organizer.business({domain:'briefing',method:'get_action_targets',arguments:{kind}}))
      setTargets(result)
    } catch { warn('暂时无法列出已有记录，保存前请先核对。') }
  }
  async function apply(command) {
    if (busy) return
    lock(true);fail('')
    try {
      const result=await relation(command)
      setLinks(result);show(null)
      session.patch({notice:command.operation==='link'?'已关联现有记录':kind==='invoice'?'已保存账单':'已保存'+label})
    } catch(e) { fail(e.message) }
    finally { lock(false) }
  }
  const close=()=>{if(!busy){show(null);fail('')}}
  const change=(field,value)=>show(old=>({...old,[field]:value}))
  const update=kind==='calendar'&&selected?.target_id
  const allowed=form?.title.trim() && (kind!=='calendar' || (form.start&&form.end&&form.start<form.end&&(!update||form.confirmed)))
  return <section className="mail-relations" aria-label="关联记录">
    <span>关联</span>
    {links?.briefing&&<button type="button" onClick={()=>navigate('alcor-briefing',links.briefing)}>查看简报</button>}
    {task?.target_id ? <button type="button" disabled={busy} onClick={openTask}>
      {task.state==='deleted'?'事务已移除':completed?'事务已完成':'查看事务'} · {task.business.title||title(row)}</button> :
      <button type="button" disabled={!links} onClick={()=>begin('todo')}>关联事务</button>}
    {meeting&&<button type="button" disabled={!links} onClick={()=>begin('calendar')}>
      {links?.calendar?'原日程 · '+localTime(links.calendar.business.start_at).replace('T',' '):'关联日程'}</button>}
    {invoice&&<button type="button" disabled={!links} onClick={()=>begin('invoice')}>{links?.invoice?'查看账单':'记一笔'}</button>}
    {error&&!form&&<small role="alert">{error}</small>}
    {form&&<Modal open title={kind==='invoice'?'记一笔':update?'确认日程改期':'关联'+label} closeLabel="关闭" headless={kind==='invoice'}
      className={kind==='invoice'?'alcor-editor-dialog':'mail-review'} onClose={close}>
      {notice&&<Notice tone="warning">{notice}</Notice>}
      {error&&<Notice role="alert" tone="error">{error}</Notice>}
      {kind==='invoice'&&page&&<div className="mail-bill-lookup">
        <span>{form.pending?'正在查找已有账单…':notice?'查找失败':'已有账单 · '+form.total+' 笔'}</span>
        <button type="button" className="mail-link" disabled={busy||form.pending}
          onClick={()=>lookup(page.filter===form.seed?{}:form.seed)}>{page.filter===form.seed?'查看全部币种和记录':'仅看匹配记录'}</button>
        {page.offset>0&&<button type="button" className="mail-link" disabled={busy||form.pending} onClick={()=>lookup(page.filter,page.offset-25)}>上一页</button>}
        {page.offset+targets.length<form.total&&!!targets.length&&<button type="button" className="mail-link" disabled={busy||form.pending} onClick={()=>lookup(page.filter,page.offset+25)}>下一页</button>}
      </div>}
      {!!targets.length&&<div className="mail-existing">
        <label>已有{label}<select value={form.target_id} onChange={e=>change('target_id',e.target.value)}>
          <option value="">选择已有记录，避免重复创建</option>
          {targets.map(item=><option key={item.id} value={item.id}>{item.title||item.name}　{kind==='invoice'&&money(item.amount_minor,item.currency)}　{item.occurred_at?.slice(0,10)||localTime(item.start_at).replace('T',' ')}</option>)}
        </select></label>
        {kind==='invoice'&&form.target_id&&<Button variant="ghost" disabled={busy} onClick={close}>取消</Button>}
        <Button variant="outline" disabled={!form.target_id||busy} onClick={()=>apply({kind,operation:'link',target_id:form.target_id})}>关联已有{label}</Button>
      </div>}
      {!form.target_id&&kind==='invoice'&&<BillEditor api={organizer} seed={form.seed} busy={busy||form.pending} cancel={close}
        save={payload=>apply({kind,operation:'create',payload})}/>}
      {!form.target_id&&kind!=='invoice'&&<div className="mail-link-form">
        {update?<p>原日程　{selected.business.title} · {localTime(selected.business.start_at).replace('T',' ')}</p>:
          <label>标题<input value={form.title} onChange={e=>change('title',e.target.value)}/></label>}
        {kind==='calendar'&&<>
          <label>开始<input type="datetime-local" value={form.start} onChange={e=>change('start',e.target.value)}/></label>
          <label>结束<input type="datetime-local" value={form.end} onChange={e=>change('end',e.target.value)}/></label>
          {update&&<label><input type="checkbox" checked={form.confirmed} onChange={e=>change('confirmed',e.target.checked)}/> 对方已确认，我同意更新原日程</label>}
        </>}
        <div className="mail-actions">
          {update&&<Button variant="outline" onClick={()=>navigate('alcor-calendar',localDate(new Date(selected.business.start_at)))}>打开原日程</Button>}
          <Button variant="ghost" onClick={close}>取消</Button>
          <Button variant="primary" disabled={busy||!allowed} onClick={()=>apply({kind,
            ...(update?{operation:'confirm_update',confirmed:true,target_id:selected.target_id,
              expected_start_at:selected.business.start_at,expected_end_at:selected.business.end_at}:{operation:'create',title:form.title}),
            ...(kind==='calendar'&&{start_at:new Date(form.start).toISOString(),end_at:new Date(form.end).toISOString()})})}>
            {update?'确认更新':'新建并关联'+label}</Button>
        </div>
      </div>}
    </Modal>}
  </section>
}
