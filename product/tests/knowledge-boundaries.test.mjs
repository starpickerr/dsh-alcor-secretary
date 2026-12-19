import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture, guide, scope} from './knowledge-fixture.mjs'

async function setup(t) {
  const f=await fixture()
  t.after(f.close)
  const {prepare,router}=await f.route()
  return {...f,prepare,router,actor:f.agent(),organizer:f.ctx.alcorOrganizer}
}

test('an active turn cannot follow a moved session to read a different workspace',async t=>{
  const f=await setup(t)
  const other=await f.library('save',{title:'other workspace',text:'private'},scope('other','work-b','agent'))
  await f.prepare('请打开我的知识库资料',f.actor)
  f.workspaces[0].sessionIds=f.workspaces[0].sessionIds.filter(id=>id!=='first')
  f.workspaces[1].sessionIds.push('first')
  await assert.rejects(f.router.knowledge('read',{id:other.id},{agent:f.actor},'other'))
  assert.ok(!f.calls.some(c=>c.service==='knowledge'&&c.method==='read'))
})

test('a superseded owner turn cannot publish a late result into the same session',async t=>{
  const f=await setup(t)
  const [doc]=await f.learn()
  await f.prepare(guide,f.actor)
  const original=f.organizer.privateKnowledge
  f.organizer.privateKnowledge=async(...args)=>{
    const row=await original(...args)
    if(args[0]==='read')await f.prepare('你好',f.actor,2)
    return row
  }
  await assert.rejects(f.router.knowledge('read',{id:doc.id},{agent:f.actor},'delayed'))
})
test('revocation during a live knowledge read must discard the response and any receipt',async t=>{
  const f=await setup(t)
  const [doc]=await f.learn()
  let granted=true
  f.ctx.tools={get:()=>granted}
  const receipts=[]
  f.organizer.rememberContext=(_,receipt)=>receipts.push(receipt)
  await f.prepare(guide,f.actor)
  const original=f.organizer.privateKnowledge
  f.organizer.privateKnowledge=async(...args)=>{
    const result=await original(...args)
    granted=false
    return result
  }
  receipts.length=0
  await assert.rejects(f.router.knowledge('read',{id:doc.id},{agent:f.actor},'revoke'))
  assert.deepEqual(receipts,[])
})

test('the scoped library worker refuses management-only operations when called as an agent',async t=>{
  const f=await setup(t)
  const [doc]=await f.learn()
  for(const [method,args] of [
    ['archive',{id:doc.id,revision:doc.revision}],
    ['batch',{action:'archive',items:[{id:doc.id,revision:doc.revision}]}],
    ['set_tags',{id:doc.id,revision:doc.revision,tags:['unauthorized']}],
    ['delete',{id:doc.id,revision:doc.revision}],
    ['restore_version',{id:doc.id,revision:doc.revision,version:doc.revision}],
  ])await assert.rejects(f.library(method,args),/当前会话不能执行/)
  assert.equal((await f.library('read',{id:doc.id})).revision,doc.revision)
})



test('only an owner in one current, non-delegated Alcor workspace can use the library',async t=>{
  const f = await setup(t)
  const subject = f.agent()
  subject.personal = false
  for (const actor of [subject, f.agent('unknown'), f.agent('qq'), f.agent('wechat'), f.agent('onebot-group-603'),
    f.agent('first',{origin:'subagent'}), f.agent('first',{agentPreset:'standard'}),
    f.agent('first',{agentPreset:'alcor-briefing'}), f.agent('first',{parentSession:'p'})]) {
    await f.prepare(guide, actor)
    assert.equal(f.router.allowed(actor),false)
    await assert.rejects(f.router.knowledge('search',{query:'算法'},{agent:actor},'invalid'))
  }
  f.workspaces[1].sessionIds.push('first')
  await f.prepare(guide,f.actor)
  assert.equal(f.router.allowed(f.actor),false)
  assert.deepEqual(f.calls,[])
})
