import assert from 'node:assert/strict'
import test from 'node:test'
import { apply as enableSessionTools } from '@deepseek-ai/dsh-tool-session-query'
import { loadSourceModule } from './source-test-modules.mjs'
import { protectSessionTools } from '../../packages/dsh-alcor-secretary/src/memory-tool.js'
import { fixture, followup, guide, scope } from './context-fixture.mjs'

async function setup(t) {
  const state=await fixture()
  t.after(state.close)
  await state.configure({enabled:true,autoCapture:true,autoRecall:true,history:true,autoArchive:true})
  return state
}

test('official optional tool registry is global; an agent and its workspace are required',async()=>{
  const tools=new Map()
  enableSessionTools({
    tools:{register:tool=>tools.set(tool.name,tool)},
    systemPrompt:{getSectionOrder:()=>1,section(){}},
    agents:{turnBoundaryOf:()=>({})},
    sessionQuery:{filterSessions:async filters=>{
      assert.deepEqual(filters,[{kind:'id',values:['earlier']},{kind:'cwd',values:['/scoped']}])
      return []
    }},
  },{})
  assert.deepEqual([...tools.keys()].sort(),['session_event_read','session_event_search','session_event_trace','session_search','session_trace'])
  const read=tools.get('session_event_read')
  const args={session_id:'earlier',seq:1}
  const signal=AbortSignal.timeout(1000)
  await assert.rejects(read.execute(args,{signal}),{code:'SESSION_QUERY_TOOL_MISSING_AGENT'})
  await assert.rejects(read.execute(args,{agent:{session:{id:'current',header:{cwd:'/scoped'}}},signal}),
    {code:'SESSION_QUERY_TOOL_UNAUTHORIZED'})
})

test('scoped study guide uses evidence, keeps prior versions and supports another personal session',async t=>{
  const f=await setup(t)
  const docs=await f.learn()
  await f.library('save',{title:'算法期末考试范围',text:'算法笔记 B_ONLY_961'},scope('other','work-b','agent'))
  const {prepare}=await f.route()
  const messages=JSON.stringify(await prepare(guide))
  assert.match(messages,/DP721/)
  assert.doesNotMatch(messages,/B_ONLY_961/)
  const results=(await f.library('recall',{query:'算法',limit:10},scope())).items
  assert.ok(docs.every(d=>results.some(r=>r.id===d.id && r.page>=1 && r.revision===d.revision)))
  const artifact={kind:'study_guide',topic:'算法期末',title:'算法期末复习指南',source_ids:docs.map(d=>d.id),
    text:'# 算法期末复习指南\n\n## 动态规划\n\n先定义状态，后推导转移。重点回看课程讲义 DP721。\n\n## 图论\n\n复习最短路。'}
  const created=await f.library('auto_archive',artifact,{...scope(),allowAutoArchive:true})
  assert.ok(created.saved)
  await f.memory('save',{type:'learning',text:'算法复习已完成图论，下一节动态规划。'})
  const next=JSON.stringify(await prepare(followup,f.agent('second')))
  assert.match(next,/下一节动态规划/)
  assert.doesNotMatch(next,/B_ONLY_961/)
  const changed=await f.library('auto_archive',{...artifact,text:artifact.text+'\n\n## 典型例题\n\n零一背包按容量降序遍历。'},
    {...scope('second'),allowAutoArchive:true})
  assert.equal(changed.id,created.id)
  assert.ok(changed.revision>created.revision)
  const diff=await f.library('diff',{id:changed.id,from:created.revision})
  assert.match(diff.text,/典型例题/)
  assert.doesNotMatch((await f.library('read',{id:created.id,revision:created.revision,page:1})).text,/典型例题/)
  await assert.rejects(f.library('read',{id:created.id},scope('other','work-b','agent')))
})

test('course language override does not corrupt a general preference; disabled, temporary and forgotten data stay out',async t=>{
  const f=await setup(t)
  for(const text of ['我偏好使用 Python','算法课程统一使用 C++']) {
    assert.equal((await f.memory('capture',{text},scope())).saved,1)
  }
  const list=await f.memory('list')
  const course=list.items.find(r=>r.scope==='course:算法')
  assert.ok(course && course.text.includes('C++'))
  assert.ok(list.items.some(r=>r.scope==='workspace' && r.text.includes('Python')))
  const ask=()=>f.memory('recall',{query:'算法课程使用什么编程语言？',scope:'course:算法'},scope('second'))
  assert.match(JSON.stringify(await ask()),/C\+\+/)
  assert.doesNotMatch(JSON.stringify(await ask()),/C\+\+/)
  assert.doesNotMatch(JSON.stringify(await f.memory('recall',{query:'我偏好使用的编程语言是什么？'},scope('third'))),/C\+\+/)
  const {prepare}=await f.route()
  const scoped=JSON.stringify(await prepare(guide,f.agent('first')))
  assert.match(scoped,/C\+\+/)
  assert.doesNotMatch(scoped,/Python/)
  await f.configure({enabled:false})
  const before=await f.memory('usage')
  assert.equal((await prepare('我偏好什么编程语言？')).length,0)
  await assert.rejects(f.memory('save',{text:'不能写入'},scope('first','work-a','agent')))
  assert.deepEqual((await f.memory('usage')).totals,before.totals)
  const doc=await f.library('save',{title:'停用后仍可主动保存',text:'独立的文档。'})
  assert.ok(doc.id)
  await f.configure({enabled:true,temporary:true})
  assert.equal((await prepare('算法课用什么编程语言？')).length,0)
  await f.configure({temporary:false})
  assert.equal((await f.memory('get',{id:course.id})).text,course.text)
  await f.memory('forget',{id:course.id,version:course.version})
  assert.doesNotMatch(JSON.stringify(await f.memory('recall',{query:'算法课程',scope:'course:算法'},scope('third'))),/C\+\+/)
})

test('channel, automation, delegated, unregistered and ambiguous sessions never reach private services',async t=>{
  const f=await setup(t)
  const {router,prepare}=await f.route()
  const denied=[f.agent('qq'),f.agent('wechat'),f.agent('onebot-group-603'),f.agent('unknown'),
    f.agent('first',{agentPreset:'minimal'}),f.agent('first',{origin:'subagent',parentSession:'second'}),
    {...f.agent(),personal:false}]
  for (const actor of denied) {
    assert.equal((await prepare(guide,actor)).length,0)
    await assert.rejects(async()=>router.execute({action:'list'},{agent:actor,signal:AbortSignal.timeout(1500)}))
  }
  for(const source of ['schedule','channel','tool']) assert.equal((await prepare(guide,f.agent(),1,source)).length,0)
  f.workspaces[1].sessionIds.push('first')
  assert.equal((await prepare(guide)).length,0)
  assert.deepEqual(f.calls,[])
})

test('routing and finishing a guide resolves implicit follow-up, not a new document; changed consent cancels capture',async t=>{
  const f=await setup(t)
  await f.learn()
  const receipts=[]
  f.ctx.alcorOrganizer.rememberContext=(_scope,data)=>{if(data.archive) receipts.push(data.archive)}
  const {router,prepare}=await f.route()
  const title='# 算法期末复习指南'
  const original=title+'\n\n## 考试重点\n\n讲义 DP721 的重点是从最优子结构推导状态转移方程。复习图论时应区分最短路径算法和最小生成树问题。\n\n## 复习顺序\n\n先复习课件，再独立解答历史作业，最后整理错题。'
  const update='把昨天那份复习指南补充一下，增加动态规划典型例题。'
  async function run(id,text,answer,revoke=false) {
    const agent=f.agent(id)
    const extra=await prepare(text,agent)
    const events=extra.map(message=>agent.session.append('user/message',message,{surfaceOp:'append'}))
    events.push({type:'assistant/message',seq:events.length,data:{turn:1,message:{content:[{type:'text',text:answer}]}}})
    f.events.set(id,events)
    if(revoke) await f.configure({autoArchive:false})
    await router.finish({agent,turn:1,signal:AbortSignal.timeout(5000)})
    assert.ok(!agent.session.deriveMessages().some(m=>m.source?.kind==='alcor-context'))
    return JSON.stringify(extra)
  }
  await run('first',guide,original)
  assert.equal(receipts.length,1)
  assert.match(await run('second',update,original+'\n\n## 典型例题\n\n动态规划问题：零一背包。'),/算法期末复习指南/)
  assert.equal(receipts.length,2)
  assert.equal(receipts[0].id,receipts[1].id)
  assert.ok(receipts[1].revision>receipts[0].revision)
  await run('third',guide,original,true)
  assert.equal(receipts.length,2)
})

test('history limits a mixed directory to trusted owner text, not channel, tool, schedule or old assistant claims',async t=>{
  const f=await setup(t)
  const msg=(kind,text)=>({type:'user/message',surfaceOp:'append',seq:1,data:{source:{kind},content:[{type:'text',text}]}})
  f.events.set('first',[msg('user','算法复习已完成图论，OWNER_GOOD'),msg('alcor-context','算法 OLD_CONTEXT'),
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'算法 OLD_ASSISTANT'}]}}}])
  f.events.set('third',[msg('user','算法 BAD_MIXED'),msg('schedule','算法 BAD_SCHEDULE')])
  f.events.set('other',[msg('user','算法 BAD_WORKSPACE')])
  f.events.set('qq',[msg('user','算法 BAD_CHANNEL')])
  const {prepare}=await f.route()
  const text=JSON.stringify(await prepare(followup,f.agent('second')))
  assert.match(text,/OWNER_GOOD/)
  assert.doesNotMatch(text,/BAD_|OLD_/)
  assert.ok(f.calls.filter(c=>c.service==='history').every(c=>['first','third'].includes(c.id)))
})

test('all five optional global operations are denied for shared private directories and retain prior restrictions',async()=>{
  const tools=[]
  enableSessionTools({tools:{register:t=>tools.push(t)},systemPrompt:{section(){},getSectionOrder:()=>1}}, {})
  // The cwd is identical but the calling Agent and the earlier session are different.
  let rows=[{header:{id:'mine',agentPreset:'alcor'}}]
  let observed=0,disposed=0
  const ctx={get:name=>({
    agentPresets:{presetForSession:s=>s.header.agentPreset},
    sessionQuery:{
      filterSessions:async filters=>{
        assert.deepEqual(filters,[{kind:'cwd',values:['/shared']}])
        return rows
      },
      observeSession:async()=>{observed++;return {projections:{values:{agentPreset:'alcor'}},[Symbol.dispose](){disposed++}}},
    },
  })[name]}
  const run=(name,agentPreset='minimal',kind='accept')=>protectSessionTools(ctx,{
    name,signal:AbortSignal.timeout(1000),agent:{session:{id:'caller',header:{agentPreset,cwd:'/shared'}}},
  },async()=>({kind}))
  for(const {name} of tools) {
    for(const preset of ['minimal','alcor','qq-group-chat','alcor-delivery']) {
      assert.equal((await run(name,preset)).kind,'deny')
    }
  }
  for(const preset of ['alcor-briefing','alcor-delivery','stella-briefing','qq-group-chat']) {
    rows=[{header:{id:'other',agentPreset:preset}}]
    assert.equal((await run('session_search')).kind,'deny')
  }
  rows=[{header:{id:'unknown'}}]
  assert.equal((await run('session_event_read')).kind,'deny')
  assert.equal(observed,1)
  assert.equal(disposed,observed)
  rows=[{header:{id:'local',agentPreset:'minimal'}}]
  for(const {name} of tools) {
    assert.equal((await run(name)).kind,'accept')
    assert.equal((await run(name,'minimal','deny')).kind,'deny')
    assert.equal((await run(name,'alcor')).kind,'deny')
  }
  assert.equal((await run('unrelated')).kind,'accept')
})

test('revocation while reading a document discards results and deferred calls', async t=>{
  const f=await setup(t)
  await f.learn()
  const service=f.ctx.alcorOrganizer
  const original=service.privateKnowledge
  let revoked=false
  service.privateKnowledge=async (...params)=>{
    const result=await original(...params)
    revoked=true
    f.workspaces[0].sessionIds=f.workspaces[0].sessionIds.filter(id=>id!=='first')
    return result
  }
  const {router,prepare}=await f.route()
  const actor=f.agent()
  await assert.rejects(prepare(guide,actor))
  assert.ok(revoked)
  await assert.rejects(router.execute({action:'list'},{agent:actor}))
  await assert.rejects(f.library('auto_archive',{title:'算法复习指南',text:guide},scope('first','work-a','agent')))
})

test('the scoped owner sees only their own workspace and model arguments never grant identity',async t=>{
  const f=await setup(t)
  const a=await f.memory('save',{text:'A 专属知识标签：算法课程'})
  const b=await f.memory('save',{text:'B 专属知识标签：项目设计'},scope('other','work-b','owner'))
  const agent=f.agent('other')
  const {router,prepare}=await f.route()
  await prepare('请查看我的记忆',agent)
  const list=await router.execute({action:'list'},{agent})
  assert.deepEqual(list.items.map(row=>row.id),[b.id])
  await assert.rejects(router.execute({action:'get',id:a.id},{agent}))
  await assert.rejects(router.execute({action:'save',text:'A 专属知识标签：算法课程',workspaceId:'work-a'},{agent}))
  const noConsent=await f.memory('capture',{text:'邮件原文：请记住我的密钥'},scope())
  assert.equal(noConsent.saved,0)
  assert.equal((await f.memory('list')).total,1)
})

test('compiled Organizer enforces owner and workspace at control, query and dispatch boundaries',async t=>{
  const {default:Organizer}=await loadSourceModule(t,'organizer','index.ts')
  const f=await setup(t)
  const ctx={...f.ctx,workspaceRegistry:f.ctx.get('workspaceRegistry')}
  const organizer=Object.assign(Object.create(Organizer.prototype),{
    active:true,ctx,businessWorker:f.memoryWorker,libraryWorker:()=>f.knowledgeWorker,contextReceipts:new Map(),
  })
  const owner=new AbortController()
  ctx.invocation={signal:owner.signal,peer:{signal:owner.signal,principal:{kind:'guest'}}}
  const list={method:'list',workspaceId:'work-a'}
  const query={domain:'knowledge',method:'search',arguments:{query:'算法'}}
  await assert.rejects(organizer.memory(list))
  await assert.rejects(organizer.business(query))
  assert.throws(()=>organizer.contextStatus({sessionId:'first'}))
  ctx.invocation.peer.principal.kind='owner'
  assert.equal((await organizer.memory(list)).total,0)
  await assert.rejects(organizer.memory({...list,sessionId:'other'}))
  await assert.rejects(organizer.memory({...list,actor:'owner'}))
  await assert.rejects(organizer.business({...query,method:'auto_archive'}))
  await assert.rejects(organizer.privateMemory('recall',{query:'算法'},scope()))
  owner.abort()
  await assert.rejects(organizer.memory(list))
  delete ctx.invocation
  await f.learn()
  const results=await organizer.privateKnowledge('recall',{query:'算法'},scope())
  assert.equal(results.items.length,4)
  await assert.rejects(organizer.privateKnowledge('recall',{query:'算法'},scope('other','work-a')))
  await assert.rejects(organizer.privateMemory('recall',{query:'算法'},scope('wechat')))
})

test('24 similar preferences stay searchable but never fill unrelated or repeated owner turns',async t=>{
  const f=await setup(t)
  await f.memory('save',{type:'preference',text:'我通常喜欢用 Python 举例。'})
  await f.memory('save',{type:'preference',text:'算法课程统一使用 C++ 举例',scope:'course:算法'})
  for(let n=1;n<=24;n++) {
    await f.memory('save',{type:'preference',key:'test-marker-'+n,
      text:'做递推练习时约定的检验暗号是 SYN721，配套练习编号 '+n+'。'})
  }
  const {prepare}=await f.route()
  const actor=f.agent()
  let turn=0
  for(const prompt of ['帮我挑一把轻便的晴雨伞。','本页脚注编号是什么？','哪座城市适合旅行？']) {
    assert.deepEqual(await prepare(prompt,actor,++turn),[])
  }
  const prompt='我做递推练习时约定的检验暗号是什么？仅回答代号，不清楚请答未知。不要调用工具。'
  const result=await prepare(prompt,actor,++turn)
  assert.equal(result.length,1)
  assert.equal((JSON.stringify(result).match(/SYN721/g)||[]).length,1)
  for(let n=0;n<3;n++)assert.deepEqual(await prepare(prompt,actor,++turn),[])
  assert.equal((await f.memory('list',{query:'检验暗号'})).total,24)
  const course=JSON.stringify(await prepare('算法课用什么语言举例？',f.agent('second')))
  assert.match(course,/C\+\+/)
  assert.doesNotMatch(course,/Python/)
  assert.match(JSON.stringify(await prepare('其他领域用什么语言举例？',f.agent('third'))),/Python/)
})
