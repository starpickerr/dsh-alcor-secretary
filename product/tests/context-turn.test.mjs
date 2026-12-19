import test from 'node:test'
import assert from 'node:assert/strict'
import {Context} from '@deepseek-ai/cordis'
import SessionStore, {SessionId} from '@deepseek-ai/dsh-session'
import Projection from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, {createUserMessage, LlmAdapter} from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import * as SecretaryTools from '../../packages/dsh-alcor-secretary/src/tools.js'
import {fixture,guide} from './context-fixture.mjs'
import {loadSourceModule} from './source-test-modules.mjs'

// Exercise the actual agent loop, Cordis event dispatch, Organizer and both workers.
// Only the provider output and the test identity/registry are synthetic.
test('DSH turn-stopping saves and revises real scoped guides without model save calls', {timeout:15000},async t=>{
  const {default:Organizer}=await loadSourceModule(t,'organizer','index.ts')
  const f=await fixture(); t.after(f.close)
  await f.configure({enabled:true,autoCapture:true,autoRecall:true,autoArchive:true,history:true})
  await f.learn()
  const ctx=new Context();t.after(()=>ctx.fiber.dispose())
  for(const plugin of [LlmRuntime,SessionStore,Projection,SystemPrompt,Tools,Native,AgentRegistry])await ctx.plugin(plugin)
  await ctx.plugin(AgentLoop,{agents:[]})
  const outputs=[]
  const calls=[]
  class Offline extends LlmAdapter {
    async resolveModel(provider,model){return {provider,id:model,name:model}}
    async *stream(request){
      calls.push(request)
      const text=outputs.shift()
      yield {type:'block-start',index:0,blockType:'text'}
      yield {type:'text-delta',index:0,text}
      yield {type:'block-end',index:0,block:{type:'text',text}}
      yield {type:'usage',usage:{inputTokens:10,outputTokens:20,totalTokens:30}}
      yield {type:'finish',reason:{kind:'stop'}}
    }
  }
  ctx.llm.registerAdapter(['offline'],new Offline())
  for(const key of ['agentPresets','workspaceRegistry','sessionQuery'])ctx.provide(key,f.ctx.get(key))
  ctx.provide('alcorSecretary',{})
  const organizer=Object.assign(Object.create(Organizer.prototype),{
    active:true,ctx:{...f.ctx,workspaceRegistry:f.ctx.get('workspaceRegistry')},
    businessWorker:f.memoryWorker,libraryWorker:()=>f.knowledgeWorker,contextReceipts:new Map(),
  })
  ctx.provide('alcorOrganizer',organizer)
  await ctx.plugin(SecretaryTools)
  const agent=await ctx.agentLoop.create(SessionId('first'),{provider:'offline',model:'synthetic'})
  const events=[]
  f.events.set('first',events)
  ctx.on('session/event',(session,event)=>{if(session===agent.session)events.push(event)})
  async function run(prompt,answer){
    outputs.push(answer)
    const idle=new Promise(resolve=>{
      const dispose=ctx.on('agent/status',ev=>{if(ev.agent===agent&&ev.status==='idle'){dispose();resolve()}})
    })
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:prompt}]}))
    await idle
    assert.ok(!agent.session.deriveMessages().some(msg=>msg.source.kind==='alcor-context'))
    return organizer.contextReceipts.get(JSON.stringify(['work-a','first',calls.length]))?.archive??null
  }
  const main='# 算法期末复习指南\n\n## 复习范围\n\n课程重点包括动态规划与最短路径算法，先重读讲义，再整理历年错题。请自行推导状态转移，特别注意初始条件以及空间优化时的循环方向。\n\n## 复习顺序\n\n按讲义、笔记、作业顺序核对。'
  const first=await run(guide,main)
  assert.equal(calls.length,1)
  assert.ok(first?.id,'guide was not archived')
  const revised=await run('把昨天那份复习指南补充一下，增加动态规划典型例题。',main+'\n\n## 动态规划典型例题\n\n考虑背包容量。')
  assert.equal(revised.id,first.id)
  assert.equal(revised.revision,first.revision+1)
  const errors=await run('请整理一份动态规划错题复盘，包含误区、修正方法和一个例子。只给正文，不主动调用保存工具。',main.replace('算法期末复习指南','动态规划错题复盘'))
  assert.ok(errors?.id && errors.id!==first.id)
  assert.equal(calls.length,3)
  const manual=await f.library('edit',{id:first.id,revision:revised.revision,title:'算法期末复习指南',text:main+'\n保留人工校对版本。'})
  assert.equal(await run(guide,main+'\n这段不应覆盖人工校对版。'),null)
  const signal=AbortSignal.timeout(2000)
  organizer.ctx.invocation={peer:{principal:{kind:'owner'},signal},signal}
  const receipt=await organizer.contextStatus({sessionId:'first',turn:4})
  assert.equal(receipt.archive,null)
  assert.deepEqual(receipt.confirmation,{id:first.id,title:'算法期末复习指南',revision:manual.revision,page:1,reason:'confirmation_required'})
  assert.equal((await f.library('read',{id:first.id,page:1})).revision,manual.revision)
  assert.deepEqual(await organizer.contextStatus({sessionId:'first',turn:5}),{archive:null,sources:[]})
  await f.configure({temporary:true})
  assert.deepEqual(await organizer.contextStatus({sessionId:'first',turn:4}),{archive:null,sources:[]})
  await f.configure({temporary:false})
  delete organizer.ctx.invocation
  assert.equal(await run('整理一份技术方案。', '这是一个不完整的短回答。'.repeat(10)),null)
  await f.configure({temporary:true})
  assert.equal(await run(guide,main),null)
  await f.configure({temporary:false,autoArchive:false})
  assert.equal(await run(guide,main),null)
  const stats=(await f.memory('usage')).totals
  assert.equal(stats.archive.count,3)
  assert.equal(stats.model.modelCalls,6)
})
