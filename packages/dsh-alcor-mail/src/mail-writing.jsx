import React, { useEffect, useState } from 'react'
import { Button, IconPanelLeftOutlineRegular, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { macOrganizer } from '../../dsh-alcor-apple/src/client.js'
import { calendarRecord } from '../../dsh-alcor-secretary/src/organizer-forms.js'
import { ModelPicker } from './mail-navigation.jsx'
import { unwrap } from './mail-session.js'
import { ReferencePicker } from './mail-references.jsx'
import { excerpts } from './mail-context.js'
import { adopt, agendaWindow, calendarContext, messageText, recipient, sender, suggestionFor } from './smart-mail.js'

export async function availability(organizer, text) {
  const day=agendaWindow(text)
  if (!day||!organizer) return null
  const from=new Date(day+'T00:00:00')
  const to=new Date(from)
  to.setDate(to.getDate()+1)
  const range={start:from.toISOString(),end:to.toISOString()}
  let rows
  if (macOrganizer(organizer)) {
    const result=await unwrap(organizer.appleSource({action:'range',domain:'calendar',...range}))
    if (result.warning || result.authorization!=='full_access') throw Error('日历读取不完整，无法确认空闲时段。')
    rows=result.rows
  } else rows=await unwrap(organizer.readCalendarRange(range))
  if (!Array.isArray(rows)) throw Error('日历未就绪，无法核对时间。')
  return calendarContext(day, rows.filter(row=>row.status!=='cancelled').map(calendarRecord))
}

const strip=(text,max=12000)=>text?.slice(0,max)

export function Writer({ session, state, draft, original, models, toggleAssistant, organizer }) {
  const [error,fail]=useState('')
  const [schedule,allow]=useState(false)
  const { id, selection, suggestion, instruction, pending, locked }=draft
  const update=(patch,save=false)=>session.change(id,d=>({...d,...patch}),save)
  const selected=selection ? draft.body.slice(selection.start,selection.end) : ''
  const scope=selected?'仅修改选区':draft.body.trim()?'修改全文':'起草邮件'
  useEffect(()=>{ fail('') },[state.model,draft.generation])
  async function run(again=false) {
    if (pending||locked) return
    const request=again?draft.lastInstruction:instruction.trim()
    if (!request) return
    if ((selected||draft.body).length>24000) {fail('改写内容过长，请每次选择不超过 24000 字。');return}
    const contact=recipient(request,state.rows)
    const to=draft.to.trim()||contact.address||suggestion?.headers?.to
    if (!to&&!draft.body.trim()) {
      update({clarification:contact.ambiguous?'有多位同名联系人，请在收件人栏确认地址。':'请先填写收件地址，或说出当前邮箱中可唯一识别的联系人。'})
      return
    }
    const token=crypto.randomUUID()
    const store=patch=>session.change(id,d=>d.pending===token ? {...d,...patch,pending:null} : d)
    update({ pending:token, clarification:'' })
    fail('')
    try {
      const references=await excerpts(draft.references || [],session.read(),organizer,session.owner())
      const free=schedule?await availability(organizer,request+'\n'+draft.body+'\n'+messageText(original)):null
      if (schedule&&!free) throw Error('请补充要核对的日期，例如「周二」。')
      if (session.closed || session.find(id)?.pending!==token) return
      if (session.read().model!==state.model) throw Error('选用的模型已变化，请重新生成。')
      const answer=await session.consult(draft.body.trim()?'revise':'draft',request,{
        ...(references.length?{references}:{}),
        recipient:state.rows.find(row=>row.sender_email===to)?.sender,
        subject:draft.subject,
        original:original&&{from:sender(original),subject:original.title,body:strip(messageText(original))},
        ...(selected?{selection:selected}:{body:draft.body}),
        previous:strip(suggestion?.text,8000),
        previousRequest:draft.lastInstruction, anotherVersion:again, available:free||undefined,
      })
      if (answer.clarification) {
        store({clarification:answer.clarification})
        return
      }
      const next=suggestionFor(draft,selection,answer.text,{ to,subject:answer.subject||'' })
      session.change(id,d=>d.pending===token?{...d,pending:null,lastInstruction:request,
        instruction:d.instruction===instruction?'':d.instruction,suggestion:next}:d,true)
    } catch(e) {
      if(!session.closed&&session.find(id)?.pending===token) { store({});fail(e.message) }
    }
  }
  function apply() {
    try { session.change(id,d=>adopt(d,suggestion),true) }
    catch(e) {fail(e.message)}
  }
  return <aside className="mail-writer" aria-label="AI 写作">
    <header><h2><span aria-hidden="true">✧</span> AI 写作</h2>
      <Button variant="ghost" aria-label="收起 AI 写作" onClick={toggleAssistant}><IconPanelLeftOutlineRegular size={16}/></Button>
    </header>
    <div className="mail-assist-log">
      {draft.lastInstruction&&<p className="mail-request">{draft.lastInstruction}</p>}
      {draft.clarification&&<p role="status">{draft.clarification}</p>}
      {suggestion&&<>
        <h3>{suggestion.headers?'初稿预览':'改写建议'}</h3>
        {suggestion.headers?.to&&!draft.to&&<p>收件人　{suggestion.headers.to}</p>}
        {suggestion.headers?.subject&&!draft.subject&&<p>主题　{suggestion.headers.subject}</p>}
        <p className="mail-proposal">{suggestion.text}</p>
        <div className="mail-actions">
          <Button size="sm" variant="outline" disabled={!!pending||locked} onClick={apply}>{suggestion.selection?'替换选区':'采用建议'}</Button>
          <Button variant="ghost" size="sm" disabled={!!pending||locked} onClick={()=>run(true)}><IconRefreshOutlineRegular size={13}/>换一版</Button>
          <Button variant="ghost" size="sm" disabled={!!pending||locked} onClick={()=>update({suggestion:null})}>保留原文</Button>
        </div>
      </>}
      {!suggestion&&!draft.clarification&&!pending&&<p className="mail-hint">告诉 Alcor 想怎么写，或选中正文中的一句话，再提出修改要求。生成时将向所选模型提供写作要求、草稿或选区、回复原信及选定资料。</p>}
      {pending&&<p role="status">正在生成建议…</p>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <div className="mail-writer-settings">
      <ModelPicker {...{state,session,models}}/>
      <ReferencePicker {...{state,session,organizer,draft,original,update}}/>
      <label title="仅提供当天可用时段，不提供日程标题或详情"><input type="checkbox" checked={schedule} onChange={e=>allow(e.target.checked)}/>参考空闲时段</label>
    </div>
    <div className="mail-ask">
      <textarea aria-label="写作要求" placeholder={suggestion?'继续调整':'希望怎么写？'} rows={3} maxLength={2000}
        value={instruction} disabled={locked} onChange={e=>update({instruction:e.target.value},true)}
        onKeyDown={e=>{if (e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing) {e.preventDefault();void run()}}}/>
      <div><small>{scope}</small>
        <button type="button" aria-label="生成建议" title="生成建议" disabled={!instruction.trim()||!!pending||locked}
          onClick={()=>run()}>↑</button>
      </div>
    </div>
  </aside>
}
