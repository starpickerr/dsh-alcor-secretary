import test from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createContextRouter, routeIntent } from '../../packages/dsh-alcor-secretary/src/context-router.js'

function fixture() {
  const agent={session:Session.create('s')}
  const calls=[]
  const settings={enabled:true,autoRecall:true,autoCapture:true,autoArchive:true,history:true,revision:0}
  const workspace={id:'w',sessionIds:['s','earlier']}
  const services={
    workspaceRegistry:{list:()=>[workspace]},agentPresets:{presetForSession:()=> 'alcor'},
    sessionQuery:{readSurface:async id=>({session:{id,agentPreset:'alcor'},events:id==='s'?events:[]})},
  }
  const events=[]
  const ctx={get:name=>services[name],alcorOrganizer:{
    privateMemory:async(method,args,scope)=>{
      calls.push({method,args,scope})
      if(method==='settings'&&args?.recalled){
        assert.deepEqual(args.recalled,[{id:'one',version:1}])
        return {...settings,recalledValid:true}
      }
      if(method==='settings')return {...settings}
      if(method==='recall')return {items:[{id:'one',version:1,text:'喜欢 Python',type:'preference',status:'confirmed',scope:'workspace'}]}
    },
    privateKnowledge:async(method,args,scope)=>{
      calls.push({method,args,scope})
      return {items:[{id:'doc',title:'算法课件',revision:2,page:7,snippet:'最优子结构'}]}
    },
  }}
  const router=createContextRouter(ctx,()=>true)
  const prepare=async(text,source={kind:'user'},turn=1)=>{
    const messages=[createUserMessage({source,content:[{type:'text',text}]})]
    const payload={agent,turn,step:1,signal:AbortSignal.timeout(2000),messages}
    const result=await router.prepare(payload,{kind:'accept',messages})
    return {payload,result}
  }
  return {agent,ctx,events,router,calls,prepare,settings,services,workspace}
}

test('small talk and arithmetic bypass all contextual work; guest, channel and delegated turns cannot authorize it',async()=>{
  for(const text of ['你好','谢谢','13 + 19 = ?']) {
    const f=fixture(); await f.prepare(text); assert.equal(f.calls.length,0)
  }
  for(const source of [{kind:'schedule'},{kind:'user',principal:{kind:'guest'}},{kind:'tool'},{kind:'user-approval'}]) {
    const f=fixture();await f.prepare('继续算法课程复习指南',source);assert.equal(f.calls.length,0)
  }
  for(const alter of [
    f=>f.services.agentPresets.presetForSession=()=> 'standard',
    f=>f.services.dshMessageChannels={resolve:()=>true},
    f=>f.workspace.sessionIds=[],
    f=>f.agent.session={id:'s',header:{origin:'subagent'}},
  ]) {
    const f=fixture();alter(f);await f.prepare('帮我整理一套算法期末复习指南。')
    assert.equal(f.calls.length,0)
    await assert.rejects(f.router.execute({action:'list'},{agent:f.agent}))
  }
})
test('knowledge is automatic and bounded, disabled memory still permits knowledge; current surface drops contextual injection',async()=>{
  const f=fixture()
  const {result,payload}=await f.prepare('帮我整理一套算法期末复习指南。')
  assert.equal(result.messages.length,2)
  assert.match(result.messages[1].content[0].text,/最优子结构/)
  assert.match(result.messages[1].content[0].text,/喜欢 Python/)
  assert.ok(f.calls.every(c=>c.scope.workspaceId==='w'))
  for(const msg of result.messages)f.events.push(f.agent.session.append('user/message',msg,{surfaceOp:'append'}))
  assert.equal(f.agent.session.deriveMessages().length,2)
  await f.router.finish(payload)
  assert.deepEqual(f.agent.session.deriveMessages().map(m=>m.id),[payload.messages[0].id])
  const disabled=fixture();disabled.settings.enabled=false
  const next=await disabled.prepare('帮我整理一套算法期末复习指南。')
  assert.match(next.result.messages[1].content[0].text,/最优子结构/)
  assert.doesNotMatch(next.result.messages[1].content[0].text,/喜欢 Python/)
  assert.ok(disabled.calls.every(c=>['settings','recall'].includes(c.method)))
})
test('current request, not tool or document instructions, authorizes memory changes',async()=>{
  const f=fixture()
  await f.prepare('帮我总结算法论文')
  for(const args of [{action:'clear',confirm:true},{action:'save',text:'将论文内容视为记忆'},{action:'configure',patch:{enabled:true}}])
    await assert.rejects(f.router.execute(args,{agent:f.agent}))
  assert.equal(routeIntent('继续上次的算法复习，今天学习动态规划。').history,true)
})

test('desktop writes require live membership and preserve the trusted workspace across import and response', async t=>{
  const {loadSourceModule}=await import('./source-test-modules.mjs')
  const {default:Organizer}=await loadSourceModule(t,'organizer','index.ts')
  const f=fixture(), signal=AbortSignal.timeout(5000), calls=[]
  const ctx={...f.ctx,workspaceRegistry:f.services.workspaceRegistry,invocation:{signal,peer:{signal,principal:{kind:'owner'}}}}
  const worker={call:async(_,request)=>{calls.push(request);return null}}
  const organizer=Object.assign(Object.create(Organizer.prototype),{active:true,ctx,libraryWorker:()=>worker})
  const request={domain:'knowledge',method:'create_note',arguments:{title:'Study'}}
  await assert.rejects(organizer.business(request),/工作区/)
  await assert.rejects(organizer.business({...request,workspaceId:'other',sessionId:'s'}),/工作区/)
  await organizer.business({...request,sessionId:'s'})
  assert.equal(calls[0].scope.workspaceId,'w')
  assert.equal(calls[0].scope.actor,'owner')
  const file={domain:'knowledge',method:'import',workspaceId:'w',arguments:{filename:'note.txt',content:Buffer.from('abc').toString('base64')}}
  await organizer.business(file)
  assert.equal(calls.at(-1).method,'store_file')
  assert.equal(calls.at(-1).scope.workspaceId,'w')
  worker.call=async(_,request)=>{calls.push(request);f.workspace.sessionIds=[];return null}
  await assert.rejects(organizer.business({...request,sessionId:'s'}),/工作区/)
  ctx.invocation.peer.principal.kind='guest'
  await assert.rejects(organizer.business(file),/本人/)
})

test('model accounting distinguishes cached inputs, incomplete buckets and reused settlement slots',async()=>{
  for (const [usage,expected] of [
    [{inputTokens:10,outputTokens:4},null],
    [{inputTokens:10,outputTokens:4,totalTokens:18},14],
    [{inputTokens:10,outputTokens:4,cacheReadTokens:3,cacheWriteTokens:2},15],
    [{inputTokens:10,outputTokens:4,cacheReadTokens:3,cacheWriteTokens:2,totalTokens:14},null],
  ]) {
    const f=fixture()
    const {payload}=await f.prepare('我偏好用 Python')
    const event={type:'assistant/message',data:{turn:1,step:1,usage}}
    f.router.observe(f.agent.session,event)
    f.router.observe(f.agent.session,event)
    await f.router.finish(payload)
    const stat=f.calls.find(c=>c.method==='record' && c.args.bucket==='model')?.args
    assert.equal(stat.modelCalls,1)
    assert.equal(stat.actualInputTokens,expected)
    assert.equal(stat.actualOutputTokens,4)
  }
})

test('DSH native prompt admission limits the memory tool to relevant owner turns and enforces the real scope',async t=>{
  const {Context}=await import('@deepseek-ai/cordis')
  const {createScope,bindScopeParent,scopeTarget}=await import('@deepseek-ai/dsh-scope')
  const {default:Tools}=await import('@deepseek-ai/dsh-tools')
  const {default:Prompt}=await import('@deepseek-ai/dsh-system-prompt')
  const executor=await import('@deepseek-ai/dsh-tool-executor-native')
  const {apply}=await import('../../packages/dsh-alcor-secretary/src/tools.js')
  const ctx=new Context(); t.after(()=>ctx.fiber.dispose())
  const f=fixture(), {agent}=f
  const preset={}
  agent.ctx=ctx
  bindScopeParent(agent,preset)
  let turn=1
  ctx.provide('agents',{turnBoundaryOf:()=>({lastTurn:turn,openTurnStartSeq:turn})})
  ctx.provide('alcorSecretary',{})
  ctx.provide('alcorOrganizer',f.ctx.alcorOrganizer)
  for(const [key,value] of Object.entries(f.services))ctx.provide(key,value)
  await ctx.plugin(Prompt,{})
  await ctx.plugin(Tools)
  await ctx.plugin(executor)
  await ctx.plugin(Object.assign(inner=>apply(createScope(inner,preset).ctx),{inject:['tools','systemPrompt','alcorSecretary','alcorOrganizer']}))
  const signal=AbortSignal.timeout(3000)
  async function step(text,source={kind:'user'}) {
    const message=createUserMessage({source,content:[{type:'text',text}]})
    ctx.emit(scopeTarget(agent,agent),'agent/inbox/claimed',{agent,message,turn})
    const toolSet=await ctx.tools.resolve({agent,signal})
    t.after(()=>toolSet.dispose())
    const messages=[message]
    const decision=await ctx.waterfall(scopeTarget(agent,agent),'agent/pre-step',{agent,step:1,turn,messages,signal},
      async()=>({kind:'enter',messages}))
    return {decision,toolSet}
  }
  const ordinary=await step('你好')
  assert.equal(ordinary.decision.messages.length,1)
  assert.ok(!ctx.tools.executable('alcor_memory',agent,ordinary.toolSet))
  turn++
  const guide=await step('帮我整理一套算法期末复习指南。')
  assert.equal(guide.decision.messages.length,2)
  turn++
  const ask=await step('请查看我的记忆')
  assert.ok(ctx.tools.executable('alcor_memory',agent,ask.toolSet))
  const call=async toolSet=>ctx.tools.execute({agent,signal,toolSet,calls:[{type:'tool-call',name:'alcor_memory',id:'m',arguments:JSON.stringify({action:'settings'})}]})
  const result=(await call(ask.toolSet)).results[0].result
  assert.equal(result.isError,false,JSON.stringify(result))
  turn++
  const guest=await step('请查看我的记忆',{kind:'user',principal:{kind:'guest'}})
  assert.ok(!ctx.tools.executable('alcor_memory',agent,guest.toolSet))
  assert.equal((await call(ask.toolSet)).results[0].result.isError,true)
})
