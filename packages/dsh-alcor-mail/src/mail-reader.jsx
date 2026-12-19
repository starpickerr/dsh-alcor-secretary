import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { exportMailShape } from './replay.js'
import { messageText, sender, summarize, thread, title } from './smart-mail.js'
import { unwrap } from './mail-session.js'
import { MailRelations } from './mail-relations.jsx'

export function Original({ row }) {
  return <div className="mail-original">
    <strong>{sender(row)} · {title(row)}</strong>
    <div className="mail-body">{messageText(row) || '（无正文）'}</div>
  </div>
}

function Summary({ row, session, state }) {
  const [busy,setBusy]=useState(false)
  const automatic=state.summarize&&state.model
  const text=state.summaries[row.source_id]
  useEffect(()=>{
    if (!automatic||text) return
    let current=true
    const timer=setTimeout(async()=>{
      setBusy(true)
      try {
        const answer=await session.consult('summary','概括来意、变化和期限。',{title:row.title,body:messageText(row).slice(0,12000)})
        if (current&&answer.text) session.patch({summaries:{...session.read().summaries,[row.source_id]:answer.text}})
      } catch { /* The short local extract stays available offline. */ }
      finally { if(current)setBusy(false) }
    },400)
    return ()=>{current=false;clearTimeout(timer)}
  },[row,session,automatic,text])
  return <div className="mail-summary"><strong><span aria-hidden="true">✧</span> {text?'AI 总结':automatic&&busy?'正在总结':'原文提要'}</strong>
    <span>{text||summarize(row)}</span>
  </div>
}

function exportPreview(selection) {
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([exportMailShape(selection)],{type:'application/json'}))
  link.download='alcor-mail-snapshot.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}

export function Reader({ api, session, state, organizer, navigate }) {
  const row=state.rows.find(item=>item.source_id===state.selected)
  const area=useRef(null)
  useEffect(()=>{
    if (!row||!area.current) return
    const top=session.readerPosition
    area.current.scrollTop=top?.id===row.source_id?top.scroll:0
    if (row.payload.unread&&!session.read().seen.includes(row.source_id)) session.select(row.source_id)
  },[session,row])
  if (!row) return <div className="mail-placeholder">{state.loading?'正在读取邮件…':'选择一封邮件阅读，或开始写邮件。'}</div>
  const preview=globalThis.__ALCOR_DEV__&&row.source_id==='dev-mail-replay'
  const earlier=state.rows.filter(item=>thread(row)===thread(item)&&Date.parse(item.occurred_at)<Date.parse(row.occurred_at))
  async function download(file) {
    try {
      const saved=await unwrap(api.attachment({account_id:session.account.id,attachment_id:file.attachment_id}))
      session.patch({notice:'附件已保存：'+saved.path})
    } catch (error) { session.patch({error:error.message}) }
  }
  return <article className="mail-reading" aria-label="邮件正文" ref={area}
    onScroll={event=>{session.readerPosition={id:row.source_id,scroll:event.currentTarget.scrollTop}}}>
    <h2>{title(row)}</h2>
    <header>
      <span className="mail-initial" aria-hidden="true">{sender(row)[0].toUpperCase()}</span>
      <div><strong>{sender(row)}</strong> {row.sender_email&&row.sender_email!==row.sender&&<small>&lt;{row.sender_email}&gt;</small>}
        <small className="mail-recipient">发给 {row.payload.recipients||session.account.user}</small>
      </div>
      <time>{new Date(row.occurred_at).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
      {preview?<small>模拟回放</small>:<Button variant="outline" onClick={()=>session.compose(row)}>回复</Button>}
    </header>
    <Summary {...{row,state,session}}/>
    <div className="mail-body">{messageText(row)||'（无正文）'}</div>
    {row.payload.attachments?.length>0&&<div className="mail-files">
      {row.payload.attachments.map(file=><Button key={file.attachment_id} disabled={!!preview} size="sm" variant="outline"
        onClick={()=>download(file)}>下载 {file.filename}</Button>)}
    </div>}
    {earlier.length>0&&<details className="mail-thread"><summary>此前邮件 · {earlier.length} 封</summary>
      {earlier.map(item=><Original row={item} key={item.source_id}/>)}</details>}
    {!preview&&<MailRelations {...{row,session,organizer,navigate}} sourceAccount={state.sourceAccount}/>}
    {!globalThis.__ALCOR_DEV__&&<button type="button" className="mail-export" title="仅导出排版和附件数量，不含原文"
      onClick={()=>exportPreview(row)}>导出脱敏快照</button>}
  </article>
}
