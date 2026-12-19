import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture, guide, scope} from './context-fixture.mjs'

async function setup(t,patch={}) {
  const f=await fixture()
  t.after(f.close)
  await f.configure({enabled:true,autoRecall:true,history:true,autoArchive:true,...patch})
  const {prepare,router}=await f.route()
  return {...f,prepare,router,actor:f.agent(),organizer:f.ctx.alcorOrganizer}
}

test('temporary mode skips automatic knowledge lookup even when memory is enabled; explicit owner lookup remains independent',async t=>{
  const f=await setup(t,{temporary:true})
  const [doc]=await f.learn()
  const injected=await f.prepare(guide,f.actor)
  assert.deepEqual(injected,[])
  assert.equal(f.calls.some(c=>c.service==='knowledge'&&c.method==='recall'),false)
  await f.prepare('请打开知识库里的算法讲义',f.actor,2)
  assert.equal((await f.router.knowledge('read',{id:doc.id},{agent:f.actor},'read')).id,doc.id)
})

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

test('prior sessions leaving an authorized workspace while read cannot appear in history',async t=>{
  const f=await setup(t)
  const service=f.ctx.get('sessionQuery')
  const read=service.readSurface
  f.events.set('second',[{seq:3,type:'user/message',surfaceOp:'append',data:{
    source:{kind:'user'},content:[{type:'text',text:'算法 PREVIOUS_WORKSPACE'}]}}])
  service.readSurface=async id=>{
    const result=await read(id)
    if(id==='second') {
      f.workspaces[0].sessionIds=f.workspaces[0].sessionIds.filter(item=>item!==id)
      f.workspaces[1].sessionIds.push(id)
    }
    return result
  }
  const rows=await f.prepare('继续上次的算法复习',f.actor)
  assert.ok(f.calls.some(c=>c.service==='history'&&c.id==='second'))
  assert.doesNotMatch(JSON.stringify(rows),/PREVIOUS_WORKSPACE/)
})

test('memory off does not bypass a mid-fetch switch to temporary mode',async t=>{
  const f=await setup(t,{enabled:false})
  await f.learn()
  const original=f.organizer.privateKnowledge
  f.organizer.privateKnowledge=async(...args)=>{
    const result=await original(...args)
    if(args[0]==='recall')await f.configure({temporary:true})
    return result
  }
  assert.deepEqual(await f.prepare(guide,f.actor),[])
})

test('a memory forgotten while knowledge is collected is absent from the model context',async t=>{
  const f=await setup(t)
  const entry=await f.memory('save',{type:'preference',text:'算法举例用 Python PAST_PREF'})
  const original=f.organizer.privateKnowledge
  f.organizer.privateKnowledge=async(...args)=>{
    const result=await original(...args)
    await f.memory('forget',{id:entry.id,version:entry.version})
    return result
  }
  const result=await f.prepare('算法课程举例用什么语言？查阅我的知识库',f.actor)
  assert.ok(f.calls.some(c=>c.service==='knowledge'&&c.method==='recall'))
  assert.doesNotMatch(JSON.stringify(result),/PAST_PREF/)
})

test('changing archive settings while the final assistant text is loaded cancels the stale write',async t=>{
  const f=await setup(t)
  await f.prepare(guide,f.actor)
  f.ctx.get('sessionQuery').readSurface=async()=>{
    await f.configure({autoArchive:false})
    await f.configure({autoArchive:true})
    return {events:[{seq:2,type:'assistant/message',data:{turn:1,message:{content:[
      {type:'text',text:'# 算法复习指南\n\n## 动态规划\n\n'+'从最优子结构和状态转移开始复习。'.repeat(10)}
    ]}}}]}
  }
  await f.router.finish({turn:1,agent:f.actor})
  assert.ok(!f.calls.some(c=>c.method==='auto_archive'))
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

test('temporary mode never turns an unrelated answer into permission to search or save notes',async t=>{
  const f=await setup(t,{temporary:true})
  await f.learn()
  await f.prepare('解释一下时间复杂度',f.actor)
  await assert.rejects(f.router.knowledge('search',{query:'算法'},{agent:f.actor},'autoLookup'))
  await assert.rejects(f.router.knowledge('save',{title:'implicit',text:'不要自动写入'},{agent:f.actor},'autoSave'))
  await f.prepare('请搜索知识库里的算法讲义',f.actor,2)
  const rows=await f.router.knowledge('search',{query:'算法'},{agent:f.actor},'direct')
  assert.ok(rows.items.length>0)
  await assert.rejects(f.router.knowledge('save',{title:'implicit',text:'请勿自动存储'},{agent:f.actor},'save'))
  await f.prepare('请把以下知识库笔记明确保存：排序复盘',f.actor,3)
  const saved=await f.router.knowledge('save',{title:'排序复盘',text:'比较稳定性'},{agent:f.actor},'manual')
  assert.ok(saved.id)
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

test('late finish for an older turn does not invalidate the newer owner turn',async t=>{
  const f=await setup(t)
  const [doc]=await f.learn()
  await f.prepare('请阅读算法讲义',f.actor,1)
  await f.prepare('请查阅算法知识库资料',f.actor,2)
  await f.router.finish({agent:f.actor,turn:1})
  assert.equal((await f.router.knowledge('read',{id:doc.id},{agent:f.actor},'current')).id,doc.id)
})

test('a delayed knowledge tool cannot disclose content or a receipt when temporary mode starts mid-request',async t=>{
  const f=await setup(t)
  const [doc]=await f.learn()
  const receipts=[]
  f.organizer.rememberContext=(_,receipt)=>receipts.push(receipt)
  await f.prepare('解释复杂度',f.actor)
  const invoke=f.organizer.privateKnowledge
  f.organizer.privateKnowledge=async(...args)=>{
    const response=await invoke(...args)
    await f.configure({temporary:true})
    return response
  }
  receipts.length=0
  await assert.rejects(f.router.knowledge('read',{id:doc.id},{agent:f.actor},'revoked'))
  assert.deepEqual(receipts,[])
})

test('unknown recall validation never replays a cached memory from an incompatible worker',async t=>{
  const f=await setup(t)
  await f.memory('save',{type:'preference',text:'我通常喜欢用 Python 举例。'})
  const original=f.organizer.privateMemory
  let checked=false
  f.organizer.privateMemory=async(...args)=>{
    const res=await original(...args)
    if(args[0]==='settings'&&args[1]?.recalled){
      checked=true
      delete res.recalledValid
    }
    return res
  }
  const rows=await f.prepare('我通常喜欢用什么编程语言举例？',f.actor)
  assert.ok(checked)
  assert.doesNotMatch(JSON.stringify(rows),/Python/)
})
