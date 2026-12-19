import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import { apply as enableSessionTools } from '@deepseek-ai/dsh-tool-session-query'
import { apply } from '../../packages/dsh-alcor-secretary/src/tools.js'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'
import { schemas } from '../../packages/dsh-alcor-organizer/src/remote.js'
import { peerControl, wireRequest } from '../../packages/dsh-alcor-organizer/src/peer-schema.js'
import { loadSourceModule } from './source-test-modules.mjs'

test('only the host handles preferences, prior sessions, and session tool decisions', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const calls = []
  ctx.provide('agents', {turnBoundaryOf: () => ({lastTurn:1, openTurnStartSeq:1})})
  ctx.provide('agentPresets', {presetForSession: () => 'alcor'})
  ctx.provide('workspaceRegistry', {list: () => [{id:'w', sessionIds:['s']}]})
  ctx.provide('alcorSecretary', {})
  ctx.provide('alcorOrganizer', {
    privateMemory() { calls.push('memory') },
    privateKnowledge() { calls.push('knowledge') },
  })
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(Tools)
  await ctx.plugin(Native)
  const preset = {}, agent = { session: { id:'s', header:{agentPreset:'alcor',cwd:'/scoped'} } }
  bindScopeParent(agent,preset)
  agent.ctx = createScope(ctx,agent).ctx
  await ctx.plugin(Object.assign(inner => apply(createScope(inner,preset).ctx), {
    inject:['tools','systemPrompt','alcorSecretary','alcorOrganizer'],
  }))
  const signal = AbortSignal.timeout(5000)
  const message = createUserMessage({source:{kind:'user'},content:[{type:'text',text:'请记住我偏好简短回复，继续上次的学习计划。'}]})
  const payload = {agent, step:1, turn:1, messages:[message], signal}
  ctx.emit(scopeTarget(agent,agent),'agent/inbox/claimed',{agent,message,turn:1})
  const toolSet = await ctx.tools.resolve({agent,signal})
  t.after(() => toolSet.dispose())
  assert.equal(!!ctx.tools.executable('alcor_memory',agent,toolSet),false)
  const decision = {kind:'enter', messages:[message]}
  const result = await ctx.waterfall(scopeTarget(agent,agent),'agent/pre-step',payload,async () => decision)
  assert.deepEqual(result,decision)
  await ctx.parallel(scopeTarget(agent,agent),'agent/turn-stopping',payload)
  assert.deepEqual(calls,[])
  for (const name of ['session_search','session_event_read','session_event_search','session_trace','session_event_trace']) {
    for (const prior of [{kind:'allow'},{kind:'deny',reason:'host'}]) {
      const actual = await ctx.waterfall(scopeTarget(agent,agent),'tools/pre-execute',{name,agent,signal,arguments:{}},async () => prior)
      assert.deepEqual(actual,prior)
    }
  }
})

test('Alcor has no memory RPC or replication capability', async t => {
  const {default: Organizer} = await loadSourceModule(t,'organizer','index.ts')
  assert.equal(schemas.memory,undefined)
  assert.equal(Organizer.prototype.memory,undefined)
  assert.equal(Organizer.prototype.privateMemory,undefined)
  const id='1'.repeat(64)
  assert.equal(peerControl.safeParse({op:'memoryScope',id,workspaceId:'w'}).success,false)
  assert.equal(wireRequest.safeParse({op:'memory',dataset:randomUUID(),proof:id}).success,false)
})

test('business startup neither creates memory nor opens an old private database', async t => {
  for (const legacy of [false,true]) {
    const dir=await mkdtemp(join(tmpdir(),'alcor-no-memory-'))
    const path=join(dir,'memory.sqlite3')
    if (legacy) await writeFile(path,'untouched fixture')
    const worker=new BusinessWorker(dir,{worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
    t.after(async () => {await worker.close();await rm(dir,{recursive:true,force:true})})
    assert.deepEqual(await worker.call('source_settings'),[])
    await assert.rejects(worker.call('memory',{method:'settings',actor:'owner',args:{}}))
    assert.deepEqual((await readdir(dir)).filter(name=>name.startsWith('memory.')),legacy?['memory.sqlite3']:[])
    if (legacy) assert.equal(await readFile(path,'utf8'),'untouched fixture')
  }
})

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
