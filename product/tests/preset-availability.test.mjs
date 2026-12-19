import test from 'node:test'
import assert from 'node:assert/strict'
import {startSecretarySession} from '../../packages/dsh-alcor-secretary/src/mode.js'

test('missing, broken or unreachable Alcor never receives a new session or forwards its draft',async()=>{
  for (const response of [
    {ok:true,value:{presets:[{id:'standard',isDefault:true}]}},
    {ok:true,value:{presets:[{id:'alcor',broken:'unavailable'}]}},
    {ok:false,error:{code:'gateway/invocation-unavailable'}},
    null,
  ]) {
    const calls=[]
    const ctx={remote:{agentPresets:{list:async()=>{if(!response)throw Error('offline');return response}}},
      uiWorkspace:{startSession:(...args)=>{calls.push(args)}}}
    await assert.rejects(async()=>startSecretarySession(ctx,'private'),/Alcor 暂不可用/)
    assert.deepEqual(calls,[])
  }
})

import {watchSecretary} from '../../packages/dsh-alcor-secretary/src/preset-availability.js'
import {leaveSecretary} from '../../packages/dsh-alcor-secretary/src/mode.js'
import {Context} from '@deepseek-ai/cordis'

test('real Cordis lifecycle withdraws stale panels, recovers once and never revives a disposed action',async t=>{
  const ctx=new Context()
  globalThis.window=new EventTarget()
  t.after(async()=>{await ctx.fiber.dispose();delete globalThis.window})
  const native={id:'standard',isDefault:true}
  let presets=[native], panel='stella-tasks', live=0, creates=0, start
  ctx.provide('remote',{agentPresets:{list:async()=>({ok:true,value:{presets}})},$on:()=>()=>{}})
  ctx.provide('layout',{panelInfo:{getSnapshot:()=>({activePanelId:panel})},selectPanel:v=>{panel=v}})
  ctx.provide('uiWorkspace',{startSession:()=>{creates++}})
  await watchSecretary(ctx,scope=>{
    scope.effect(()=>{live++;return ()=>{live--}})
    start=()=>startSecretarySession(scope,'private draft')
  },leaveSecretary)
  assert.equal(live,0)
  assert.equal(panel,null)
  const refresh=async()=>{window.dispatchEvent(new Event('focus'));await new Promise(r=>setImmediate(r))}
  presets=[native,{id:'alcor'}]
  await refresh();await refresh()
  assert.equal(live,1)
  await start()
  const stale=start
  panel='alcor-bills'
  presets=[native,{id:'alcor',broken:'failed'}]
  await assert.rejects(start,/暂不可用/)
  assert.equal(live,0)
  assert.equal(panel,null)
  panel='plugins'
  await refresh()
  assert.equal(panel,'plugins')
  presets=[native,{id:'alcor'}]
  await refresh()
  await assert.rejects(stale,/暂不可用/)
  await start()
  assert.equal(creates,2)
  assert.equal(live,1)
})

test('only an authoritative roster can repair an unavailable, explicitly selected Alcor default',async t=>{
  globalThis.window=new EventTarget()
  t.after(()=>delete globalThis.window)
  const standard={id:'standard'}
  const selected={status:'ready',writable:true,revision:7,value:{selectedDefault:'alcor'}}
  for(const [settings,rows,expected] of [
    [selected,[standard],true],
    [selected,[standard,{id:'alcor',broken:'failed',isDefault:true}],true],
    [selected,[{...standard,broken:'failed'}],false],
    [selected,null,false],
    [selected,[standard,{id:'third-party',isDefault:true}],false],
    [{...selected,writable:false},[standard],false],
    [{...selected,value:{selectedDefault:'custom'}},[standard],false],
  ]) {
    const updates=[]
    const ctx={
      effect:()=>{},
      configForms:{get:()=>({getSnapshot:()=>settings})},
      remote:{agentPresets:{list:async()=>rows?{ok:true,value:{presets:rows}}:{ok:false}},
        settings:{update:async(...args)=>updates.push(args)}},
    }
    await watchSecretary(ctx,()=>assert.fail('stale UI mounted'),()=>{})
    assert.deepEqual(updates,expected?[['agent-preset-registry',{selectedDefault:'standard'},7]]:[])
  }
})
