import test from 'node:test'
import assert from 'node:assert/strict'
import { createMailDesk, mailIndex } from '../src/mail-session.js'

const sender={id:'a',host:'imap.example.test',port:993,folder:'INBOX',user:'one@example.test',smtp_host:'smtp.example.test'}
const message={source_id:'<reply@example.test>',title:'周二讨论',sender:'小林',sender_email:'lin@example.test',payload:{body:'能参加吗？'}}
const ok=value=>({ok:true,value})
const accepted=to=>ok({status:'submitted',accepted:to,refused:[]})
async function setup(t, overrides={}) {
  const calls=[],writes=[]
  const api={
    readWorkspace:async()=>ok({version:'',data:{drafts:[],seen:[],answered:[]}}),
    inbox:async()=>ok({items:[message]}),
    saveWorkspace:async request=>{writes.push(structuredClone(request));return ok({version:String(writes.length)})},
    send:async request=>{calls.push(request);return accepted(request.to)},
    ...overrides,
  }
  const desk=createMailDesk(api)
  const session=desk.session(sender,4)
  t.after(()=>desk.restrict([]))
  await session.load()
  session.compose(message)
  const id=session.read().editing
  session.edit(id,{body:'明天见。',instruction:'不要写私人原因',attachments:[{filename:'笔记.txt',content:'YQ=='}]})
  return {api,desk,session,id,calls,writes}
}

test('changing mailboxes, selecting messages and saving assistant instructions do not send',async t=>{
  const {session,id,desk,calls,writes}=await setup(t)
  const other=desk.session({...sender,user:'dev@example.test'},5)
  await other.load()
  assert.equal(other.find(id),undefined)
  session.select(message.source_id)
  await session.flush()
  assert.equal(calls.length,0)
  assert.equal(writes.at(-1).data.drafts[0].instruction,'不要写私人原因')
  assert.equal(writes.at(-1).data.drafts[0].attachments[0].content,'YQ==')
  desk.restrict([sender])
  assert.equal(other.closed,true)
  assert.equal(session.closed,false)
})
test('one reviewed draft produces one SMTP submission, after saving its lock and without writing instructions',async t=>{
  const {session,id,api,writes,calls}=await setup(t)
  const reviewed=session.find(id)
  session.edit(id,{body:'后天见。'})
  await session.send(reviewed)
  assert.equal(calls.length,0)
  api.send=async request=>{
    assert.equal(writes.at(-1).data.drafts[0].locked,true)
    calls.push(request)
    return accepted(request.to)
  }
  const next=session.find(id)
  await Promise.all([session.send(next),session.send(next)])
  assert.deepEqual(calls,[{account_id:'a',revision:4,to:['lin@example.test'],subject:'Re: 周二讨论',body:'后天见。',
    in_reply_to:message.source_id,attachments:[{filename:'笔记.txt',content:'YQ=='}]}])
  assert.deepEqual(writes.at(-1).data.answered,[message.source_id])
  assert.equal(writes.at(-1).data.drafts.length,0)
})
test('a stale workspace prevents any submission, and a lost SMTP receipt keeps the persisted lock',async t=>{
  const broken=await setup(t,{saveWorkspace:async()=>({ok:false,error:{message:'版本已变化'}})})
  await broken.session.send(broken.session.find(broken.id))
  assert.equal(broken.calls.length,0)
  assert.match(broken.session.read().saving,/版本已变化/)
  assert.equal(broken.session.find(broken.id).locked,false)
  for(const send of [async()=>{throw Error('timeout')},async()=>ok({status:'unknown',accepted:[],refused:[]})]){
    const {session,id,writes}=await setup(t,{send})
    await session.send(session.find(id))
    assert.equal(session.find(id).locked,true)
    assert.equal(writes.at(-1).data.drafts[0].locked,true)
    assert.equal(session.read().answered.length,0)
  }
})
test('partial acceptance preserves a draft addressed only to the refused recipients',async t=>{
  const {session,id,writes}=await setup(t,{send:async()=>ok({status:'submitted',accepted:[message.sender_email],refused:['lost@example.test']})})
  session.edit(id,{to:'lin@example.test, lost@example.test'})
  await session.send(session.find(id))
  const saved=writes.at(-1).data
  assert.equal(saved.drafts.length,1)
  assert.equal(saved.drafts[0].to,'lost@example.test')
  assert.equal(saved.drafts[0].locked,false)
  assert.deepEqual(saved.answered,[message.source_id])
})
test('rejected primary recipient does not mark the original message as answered',async t=>{
  const {session,id,writes}=await setup(t,{send:async()=>ok({status:'submitted',accepted:['other@example.test'],refused:[message.sender_email]})})
  session.edit(id,{to:'lin@example.test, other@example.test'})
  await session.send(session.find(id))
  assert.deepEqual(writes.at(-1).data.answered,[])
})
test('a refreshed mailbox cannot send a stale draft when its revision changes while locking',async t=>{
  const {session,id,desk,api,calls}=await setup(t)
  api.saveWorkspace=async()=>{desk.session(sender,5);return ok({version:'new'})}
  await session.send(session.find(id))
  assert.equal(calls.length,0)
  assert.match(session.read().error,/变化/)
})
test('model context is never cut in the middle of JSON or silently used to replace a longer draft',async t=>{
  const {session,api}=await setup(t)
  let calls=0
  api.consult=async()=>{calls++;return ok({text:'部分内容'})}
  await assert.rejects(session.consult('revise','委婉一点',{body:'字'.repeat(65000)},{provider:'example',model:'test'}),/过长/)
  assert.equal(calls,0)
})
test('account changes revoke cached mail, summaries, model access and in-flight reference choices',async t=>{
  const {session,id,desk}=await setup(t)
  session.patch({model:{provider:'synthetic',model:'test'},summarize:true,summaries:{secret:'private'},answer:{text:'private'}})
  session.change(id,d=>({...d,references:[{text:'private'}],pending:'obsolete'}))
  desk.session(sender,5)
  assert.deepEqual(session.read().rows,[])
  assert.deepEqual(session.read().summaries,{})
  assert.equal(session.read().model,null)
  assert.equal(session.read().answer,null)
  assert.equal(session.read().summarize,false)
  assert.equal(session.find(id).pending,null)
  assert.deepEqual(session.find(id).references,[])
  assert.equal(session.find(id).body,'明天见。')
})
test('unverified recipient receipts never discard a locked draft',async t=>{
  const {session,id}=await setup(t,{send:async()=>accepted(['unknown@example.test'])})
  await session.send(session.find(id))
  assert.equal(session.find(id).locked,true)
  assert.equal(session.find(id).sending,false)
  assert.equal(session.read().answered.length,0)
})
test('a stale response or a transient gateway failure does not revoke a mailbox',async()=>{
  const {createMailVisibility}=await import('../src/visibility.js')
  const visible=createMailVisibility()
  let release
  const older=visible.refresh(()=>new Promise(resolve=>{release=resolve}))
  assert.equal(await visible.refresh(async()=>ok(true)),true)
  release(ok(false))
  assert.equal(await older,undefined)
  assert.equal(visible.getSnapshot(),true)
  assert.equal(await visible.refresh(async()=>{throw Error('offline')}),undefined)
  assert.equal(await visible.refresh(async()=>ok(false)),false)
  visible.dispose()
})

test('combined mail keeps duplicate ids, local flags and drafts bound to their mailbox',async t=>{
  const {session,desk}=await setup(t)
  const other=desk.session({...sender,id:'other',user:'other@example.test'},4)
  await other.load()
  const latest={...message,occurred_at:'2026-12-01T18:00:00Z',payload:{unread:true}}
  session.patch({rows:[latest],seen:[latest.source_id],answered:[latest.source_id]})
  other.patch({rows:[{...latest,occurred_at:'2026-12-02T18:00:00Z'}],drafts:session.read().drafts})
  const view=tab=>mailIndex([session,other],{tab,query:''})
  assert.deepEqual(view('all').map(x=>x.owner),[other,session])
  assert.equal(new Set(view('all').map(x=>x.key)).size,2)
  assert.deepEqual(view('unread').map(x=>x.owner),[other])
  assert.deepEqual(view('answered').map(x=>x.owner),[session])
  assert.equal(new Set(view('drafts').map(x=>x.key)).size,2)
  desk.restrict([sender])
  assert.deepEqual(view('all').map(x=>x.owner),[session])
})

test('a failed inbox read stops loading and retry recovers without resending', async t => {
  const {session, api, calls} = await setup(t)
  api.inbox = async () => ({ok:false, error:{message:'读取超时'}})
  await session.load()
  assert.equal(session.read().loading, false)
  assert.equal(session.read().error, '读取超时')
  assert.equal(session.needsRefresh, true)
  api.inbox = async () => ok({items:Object.freeze([message])})
  await session.load()
  assert.equal(session.read().loading, false)
  assert.equal(session.read().error, '')
  assert.equal(session.needsRefresh, false)
  assert.deepEqual(calls, [])
})
