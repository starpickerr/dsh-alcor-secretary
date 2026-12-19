import test from 'node:test'
import assert from 'node:assert/strict'
import { candidates, excerpts, searchContext } from '../src/mail-context.js'
const message={source_id:'<local@test>',sender:'同学',sender_email:'a@example.test',title:'复盘',payload:{body:'周二复盘',attachments:[{filename:'hidden'}]}}
const row={id:'local-secret-id',title:'课程安排',revision:4,page:1,snippet:'合成材料',workspace:'private'}
const state={rows:[message]}
const owner={account_id:'school',revision:2}
const requests=[]
const api={business:async request=>{
  requests.push(request)
  if(request.domain==='knowledge')return {ok:true,value:{items:[row]}}
  return {ok:true,value:{todo:{target_id:'private-todo',business:{title:'准备报告',status:'completed',notes:'private task notes'}}}}
}}
test('history and task progress are mailbox-specific, assistant only sees the chosen excerpt',async()=>{
  const past=candidates(state,'同学')
  assert.equal(past.length,1)
  assert.deepEqual(await excerpts([],state,api,owner),[])
  assert.deepEqual(requests,[])
  const task=await searchContext(api,owner,{kind:'task',source:message.source_id})
  const data=await excerpts([...past,...task],state,api,owner)
  assert.equal(data.length,2)
  assert.match(JSON.stringify(data),/已完成/)
  assert.doesNotMatch(JSON.stringify(data),/private|hidden|<local@test>|a@example/)
  assert.equal(requests[0].arguments.account_id,'school')
  await assert.rejects(excerpts(past,{rows:[]},api,owner),/变化/)
})
test('knowledge is searched only on request, selected passages are rechecked before submitting',async()=>{
  const count=requests.length
  assert.deepEqual(await searchContext(api,owner,{kind:'library',query:' '}),[])
  assert.equal(requests.length,count)
  const refs=await searchContext(api,owner,{kind:'library',query:'材料'})
  const result=await excerpts(refs,state,api,owner)
  assert.deepEqual(result,[{title:'课程安排',text:'合成材料'}])
  assert.equal(requests.at(-1).method,'search')
  await assert.rejects(excerpts(refs,state,{business:async()=>({ok:true,value:{items:[{...row,revision:5}]}})},owner),/变化/)
  await assert.rejects(excerpts(refs,state,{business:async()=>({ok:false,error:{message:'未授权'}})},owner),/未授权/)
})
