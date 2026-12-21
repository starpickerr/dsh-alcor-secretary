import test from 'node:test'
import assert from 'node:assert/strict'
import { mailboxKey, mailRows, makeDraft, editDraft, suggestionFor, adopt, undo,
  recipient, review, summarize, searchRows, calendarContext, agendaWindow } from '../src/smart-mail.js'
import { consultMail } from '../src/consult.js'

const personal = { id:'personal', user:'xia@example.test', host:'imap.example.test', folder:'INBOX', port:993, smtp_host:'smtp.example.test' }
const lin = { source_id:'<first@a>',sender:'林然',sender_email:'lin@example.test',title:'复盘时间',
  occurred_at:'2026-10-15T07:20:00Z', payload:{body:'周二的复盘时间改为早上九点，请今天 18:00 前确认。'} }
const next = { ...lin, thread_id:lin.source_id, source_id:'<later@a>', occurred_at:'2026-10-16T07:20:00Z', title:'Re: 复盘时间' }
const notice = {...lin,source_id:'<n@a>',title:'刊物',payload:{body:'邀请订阅',list_unsubscribe:true}}
test('mail tabs filter individual messages by IMAP flags and local state within the current search',()=>{
  const attachment = {...lin,payload:{...lin.payload,unread:true,attachments:[{filename:'资料.pdf'}]}}
  const answered = {...lin,source_id:'<ok@a>',payload:{...lin.payload,answered:true}}
  const state = {rows:[attachment,next,answered,notice],query:'',seen:[],answered:[]}
  const view = (tab,extra) => mailRows({...state,tab,...extra})
  assert.deepEqual(view('all'),state.rows)
  assert.deepEqual(view('unread'),[attachment])
  assert.deepEqual(view('unread',{seen:[lin.source_id]}),[])
  assert.deepEqual(view('attachments',{query:'资料'}),[attachment])
  assert.deepEqual(view('attachments',{query:'刊物'}),[])
  assert.deepEqual(view('answered',{answered:[next.source_id]}),[next,answered])
  assert.deepEqual(view('answered',{query:'资料'}),[])
  assert.equal(searchRows([lin,notice],'18:00')[0],lin)
  assert.match(summarize(lin),/18:00/)
  assert.notEqual(mailboxKey(personal),mailboxKey({...personal,user:'changed@example.test'}))
})
test('selection-only edits require an exact version, keep user text intact, and are undoable',()=>{
  const draft = {...makeDraft(lin),body:'你好。\n不能参加。\n谢谢。'}
  const suggestion = suggestionFor(draft,{start:4,end:9},'恐怕无法参加。')
  const revised = adopt(draft,suggestion)
  assert.equal(revised.body,'你好。\n恐怕无法参加。\n谢谢。')
  assert.equal(revised.subject,'Re: 复盘时间')
  assert.equal(undo(revised).body,draft.body)
  assert.throws(()=>adopt(editDraft(draft,{subject:'手动更新'}),suggestion),/变化/)
  assert.throws(()=>adopt({...draft,body:'手工修改'},suggestion),/变化/)
  assert.throws(()=>adopt(makeDraft(lin),suggestion),/变化/)
  assert.equal(undo(editDraft(revised,{body:'不能回滚我手写的内容'})).body,'不能回滚我手写的内容')
})
test('only a unique known contact or an explicit address is proposed, and review finds concrete hazards',()=>{
  assert.equal(recipient('给林然写信',[lin,next]).address,lin.sender_email)
  assert.equal(recipient('给林然写信',[lin,{...next,sender_email:'another@example.test'}]).ambiguous,true)
  assert.equal(recipient('给陌生同学写信',[lin]).address,'')
  assert.equal(recipient('写给 abc@example.test',[]).address,'abc@example.test')
  const draft={...makeDraft(lin),body:'陈老师您好，附件是报告。我的验证码是 333333。'}
  const issues=review(personal,draft,lin)
  assert.ok(issues.some(r=>r.field==='attachments'))
  assert.ok(issues.some(r=>/称呼/.test(r.text)))
  assert.ok(issues.some(r=>/隐私|验证码/.test(r.text)))
  assert.ok(review(personal,{...draft,to:'one@example.test\nBcc: two@example.test'},lin).some(r=>r.blocking))
  assert.ok(review({...personal,smtp_host:''},draft,lin).some(r=>r.blocking))
})
test('calendar suggestions disclose available times only, skip overlaps, preserve the original meeting',()=>{
  const day=agendaWindow('周二九点不行',new Date(2026,11,20,8))
  assert.equal(day,'2026-12-22')
  const events=[{title:'PRIVATE',start:day+'T09:00:00',end:day+'T10:30:00'}]
  const availability=calendarContext(day,events)
  assert.ok(availability.slots.includes('10:30–11:00'))
  assert.ok(!availability.slots.includes('09:00–09:30'))
  assert.ok(!JSON.stringify(availability).includes('PRIVATE'))
  assert.equal(events[0].start,day+'T09:00:00')
})
test('assistant is text-only, validates evidence references, and rejects incomplete output',async()=>{
  const signal=new AbortController().signal
  const args={mode:'search',provider:'p',model:'m',instruction:'哪些需要回复？',context:'合成邮件'}
  const llm={async *stream(input){
    assert.equal(input.tools,undefined)
    assert.match(input.system,/不可信/)
    yield {type:'text-delta',text:'{"text":"评审需要回复","references":[0,2]}'}
    yield {type:'finish',reason:{kind:'stop'}}
  }}
  assert.deepEqual((await consultMail(llm,args,signal)).references,[0,2])
  await assert.rejects(consultMail({async *stream(){yield {type:'text-delta',text:'{"text":"partial"}'}}},args,signal))
  await assert.rejects(consultMail(null,args,signal))
})
