import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, IconChevronLeftOutlineRegular, IconTrashOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { Original } from './mail-reader.jsx'
import { availability, Writer } from './mail-writing.jsx'
import { agendaWindow, contacts, messageText, review, sender, undo } from './smart-mail.js'

function encodedFile(file) {
  if (!file.name.trim() || file.name.length>240 || /[/\\\x00-\x1f\x7f]/.test(file.name)) throw Error('附件名称无效。')
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(Error('无法读取所选文件。'))
    reader.onload=()=>resolve({filename:file.name,content:String(reader.result).split(',')[1]})
    reader.readAsDataURL(file)
  })
}

function Review({ session, state, draft, original, organizer, close }) {
  const [checks,setChecks]=useState(null)
  const [ai,setAi]=useState('')
  const [busy,working]=useState(false)
  useEffect(()=>{
    let active=true
    async function run() {
      const day=agendaWindow(draft.body)
      let times,failed=false
      if (day) {
        try { times=await availability(organizer,draft.body) }
        catch { failed=true }
      }
      const list=review(session.account,draft,original,times)
      if (failed) list.push({field:'body',text:'未能读取日历，请自行核对邮件中的日期和时间。'})
      if (active) setChecks(list)
    }
    void run()
    return ()=>{ active=false }
  },[draft,session,original,organizer])
  async function inspect() {
    working(true)
    try {
      if (draft.body.length>30000) throw Error('正文超过 30000 字，请分段检查，或自行核对全文。')
      const answer=await session.consult('review','检查这封邮件是否覆盖原信中的问题，并核对称呼和隐私。',{
        original:messageText(original).slice(0,10000),subject:draft.subject,recipient:original?.sender,
        body:draft.body,attachments:draft.attachments.map(f=>f.filename),
      })
      setAi(answer.text||'未发现其他疑点，仍请核对下方邮件。')
    } catch(e) { setAi(e.message) }
    finally { working(false) }
  }
  return <Modal open title="发送前检查" closeLabel="关闭" onClose={()=>close()} className="mail-review">
    <div className="mail-review-fields">
      <p>发件邮箱　<strong>{session.account.user}</strong></p>
      <p>收件人　{draft.to||'未填写'}</p>
      <p>主题　{draft.subject||'未填写'}</p>
      <p>附件　{draft.attachments.map(f=>f.filename).join('、')||'无'}</p>
    </div>
    {!checks?<p role="status">核对中…</p>:checks.map((item,i)=><div key={i} className="mail-issue">
      <span>{item.text}</span>
      <button type="button" className="mail-link" onClick={()=>close(item.field)}>{item.field==='account'?'返回':'修改'}</button>
    </div>)}
    {state.model&&<Button variant="ghost" disabled={busy} onClick={inspect}>{busy?'正在检查…':'让 AI 复核'}</Button>}
    {ai&&<div className="mail-issue">{ai}</div>}
    <div className="mail-review-body">{draft.body}</div>
    <div className="mail-actions">
      <Button variant="outline" onClick={()=>close()}>返回编辑</Button>
      <Button variant="primary" disabled={!checks||checks.some(check=>check.blocking)||busy||draft.locked||!!state.saving}
        onClick={()=>{close();void session.send(draft)}}>确认发送</Button>
    </div>
  </Modal>
}

export function Composer({ session, state, draft, models, showAssistant, toggleAssistant, organizer }) {
  const { id, selection, locked, attachments }=draft
  const original=state.rows.find(row=>row.source_id===draft.replyId)
  const [showOriginal,show]=useState(false)
  const [checking,check]=useState(false)
  const [discard,confirmDiscard]=useState(false)
  const [reading,read]=useState(false)
  const body=useRef(null), mirror=useRef(null), fileInput=useRef(null), main=useRef(null)
  const edit=patch=>session.edit(id,patch)
  const collapse=()=>{ session.patch({editing:''});void session.flush().catch(()=>{}) }
  const fields=key=>({ value:draft[key], disabled:locked, onChange:e=>edit({[key]:e.target.value}) })
  function select(e) {
    const { selectionStart:start,selectionEnd:end }=e.currentTarget
    if (!selection && start===end || selection?.start===start && selection?.end===end) return
    session.change(id,d=>({...d,selection:start===end?null:{start,end}}))
  }
  useLayoutEffect(()=>{
    if (body.current) {
      body.current.scrollTop=draft.scroll||0
      if (selection) body.current.setSelectionRange(selection.start,selection.end)
    }
  },[id])
  useLayoutEffect(()=>{ if (mirror.current && body.current) mirror.current.scrollTop=body.current.scrollTop },[selection])
  function back(field) {
    check(false)
    if (!field||field==='account') return
    requestAnimationFrame(()=>{
      const node=main.current?.querySelector('[data-mail-field="'+field+'"]')
      node?.focus()
      node?.scrollIntoView({block:'nearest'})
    })
  }
  async function addFiles(e) {
    const files=[...e.target.files]
    e.target.value=''
    if (!files.length||locked) return
    const size=attachments.reduce((n,file)=>n+file.content.length,0)+files.reduce((n,file)=>n+Math.ceil(file.size/3)*4,0)
    if (files.length+attachments.length>10 || size>8*1024*1024) {
      session.patch({error:'每封邮件最多添加 10 个附件，合计不超过 6 MiB。'})
      return
    }
    read(true)
    try {
      const newFiles=await Promise.all(files.map(encodedFile))
      const current=session.find(id)
      if (current && !current.locked) edit({attachments:[...current.attachments,...newFiles]})
    } catch(error) { session.patch({error:error.message}) }
    finally { read(false) }
  }
  return <>
    <section className="mail-composer" aria-label="草稿编辑区" ref={main}>
      <header className="mail-compose-heading">
        <Button variant="ghost" aria-label="返回邮件" onClick={collapse}><IconChevronLeftOutlineRegular size={17}/></Button>
        <h2>{original?'回复'+sender(original):draft.replyId?'回复邮件':'写邮件'}</h2>
        {original&&<button type="button" className="mail-link" aria-expanded={showOriginal} onClick={()=>show(!showOriginal)}>
          {showOriginal?'收起原文':'查看原文'}</button>}
        <button type="button" className="mail-link" onClick={collapse}>收起草稿</button>
        {!showAssistant&&<button type="button" className="mail-link" onClick={toggleAssistant}>AI 写作</button>}
      </header>
      <small className="mail-from">发件邮箱　{session.account.user}</small>
      {locked&&<p role="status">{draft.sending?'正在提交…':'请到原邮箱核对发信结果。本草稿已锁定，不能重复提交。'}</p>}
      <label className="mail-head-field">收件人<input data-mail-field="to" list="mail-current-contacts" placeholder="地址，用逗号分隔" maxLength={32000} {...fields('to')}/></label>
      <datalist id="mail-current-contacts">{contacts(state.rows).map(([address,name])=>
        <option key={address} value={address}>{name}</option>)}</datalist>
      <label className="mail-head-field">主题<input data-mail-field="subject" maxLength={998} placeholder="邮件主题" {...fields('subject')}/></label>
      {showOriginal&&original&&<Original row={original}/>}
      <div className="mail-editor-text">
        {selection&&<div className="mail-mirror" ref={mirror} aria-hidden="true">
          {draft.body.slice(0,selection.start)}<mark>{draft.body.slice(selection.start,selection.end)}</mark>{draft.body.slice(selection.end)}{'\n'}
        </div>}
        <textarea ref={body} aria-label="正文" data-mail-field="body" maxLength={100000} placeholder="开始写正文…"
          {...fields('body')} onSelect={select} onMouseUp={select} onKeyUp={select} onBlur={event=>{ if(event.currentTarget.selectionStart!==event.currentTarget.selectionEnd) select(event) }}
          onScroll={event=>{
            const scroll=event.currentTarget.scrollTop
            if (mirror.current) mirror.current.scrollTop=scroll
            session.change(id,d=>({...d,scroll}))
          }}/>
      </div>
      {attachments.length>0&&<div className="mail-files">{attachments.map((file,index)=>
        <button type="button" disabled={locked||reading} key={index} aria-label={'移除附件 '+file.filename}
          onClick={()=>edit({attachments:attachments.filter((_,i)=>i!==index)})}>{file.filename} ×</button>)}</div>}
      <footer className="mail-actions">
        <input type="file" ref={fileInput} aria-label="选择附件" multiple hidden onChange={addFiles}/>
        <button type="button" data-mail-field="attachments" className="mail-link" disabled={locked||reading}
          onClick={()=>fileInput.current.click()}>{reading?'读取中…':'添加附件'}</button>
        {draft.undo&&<button type="button" className="mail-link" disabled={locked} onClick={()=>session.change(id,undo,true)}>撤销改写</button>}
        <Button variant="ghost" aria-label="删除草稿" title="删除草稿" disabled={!!draft.sending} onClick={()=>confirmDiscard(true)}><IconTrashOutlineRegular size={16}/></Button>
        <Button variant="primary" disabled={locked||reading||!!draft.pending} onClick={()=>check(true)}>发送前检查</Button>
      </footer>
    </section>
    {showAssistant&&<Writer {...{session,state,draft,original,models,toggleAssistant,organizer}}/>}
    {checking&&<Review {...{session,state,draft,original,organizer}} close={back}/>}
    <Modal open={discard} title="删除草稿" onClose={()=>confirmDiscard(false)}>
      <p>将删除此邮箱中的当前草稿和随稿保存的附件。</p>
      <div className="mail-actions"><Button variant="outline" onClick={()=>confirmDiscard(false)}>取消</Button>
        <Button variant="primary" onClick={()=>session.discard(id)}>确认删除草稿</Button></div>
    </Modal>
  </>
}
