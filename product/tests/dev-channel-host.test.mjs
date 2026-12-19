import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'

test('Dev borrows only a live owner-scoped channel, never a persisted account',async t=>{
  const root=mkdtempSync(join(tmpdir(),'alcor-channel-scope-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const home=process.env.DSH_HOME=join(root,'DSH-Dev','test-home')
  const profile=join(home,'profiles','desktop'),file=join(home,'alcor-dev.json')
  mkdirSync(profile,{recursive:true})
  const stale={revision:'initial',email:'scope',emailId:'fixture',school:'read',calendar:'read',
    schedules:true,notifications:true,auto:true,qq:'scope',wechat:'read',qqId:'legacy-qq',wechatId:'legacy-wechat'}
  writeFileSync(file,JSON.stringify(stale))
  const {laboratory}=await import('../../packages/dsh-alcor-secretary/src/laboratory.js')
  const {savePolicy,devPolicy}=await import('../../packages/dsh-alcor-organizer/src/dev-policy.js')
  const owner=()=>({signal:new AbortController().signal,peer:{principal:{kind:'owner'},signal:new AbortController().signal}})
  const ctx={invocation:owner(),get:k=>services[k]}
  const old={devRefresh(){assert.fail('never call old login pathways')}}
  const services={profileContext:{dir:profile},dshMessageChannels:old}
  const run=args=>laboratory(ctx,args)
  const code=randomBytes(32).toString('base64url')
  const connect={action:'channelConnect',channel:'qq',mode:'read',code,revision:'initial',confirm:true}
  const stop={action:'channelStop',channel:'qq'}
  const status=()=>run({action:'channelStatus',channel:'qq'})
  const result=await run({action:'state'})
  assert.equal(result.config.qq,'mock')
  assert.equal(result.config.wechatId,'')
  assert.equal(result.channels,false)
  assert.equal(result.channelSharing.qq.state,'unavailable')
  assert.equal(result.config.emailId,'fixture')
  assert.ok(result.config.schedules && result.config.notifications && result.config.auto)
  await assert.rejects(run(connect))
  await assert.rejects(run({action:'configure',service:'qq',mode:'read',account:'legacy',revision:'initial'}))
  assert.throws(()=>savePolicy(profile,'initial',{wechat:'scope',wechatId:'account'}))
  const live=new Map(),calls=[],refresh=[]
  const statusOf=channel=>({channel,role:'dev',mode:'mock',active:false,sending:false,expiresAt:0,...live.get(channel)})
  const adapter=services.dshMessageChannels={
    devChannelStatus:statusOf,
    devRefresh:channel=>{refresh.push(channel);if(channel!=='sending')live.delete(channel)},
    devChannelControl:async(args,call)=>{
      assert.equal(call,ctx.invocation)
      calls.push(args.action)
      if(args.action==='stop')live.delete(args.channel)
      if(args.action==='connect'){
        assert.equal(args.code,code)
        assert.deepEqual(Object.keys(args).sort(),['action','channel','code','mode'])
        live.set(args.channel,{mode:args.mode,active:true,expiresAt:Date.now()+60000,sending:true,kind:'group',
           alias:'private-name',conversation:'private-id',grantId:'secret',code})
      }
      return statusOf(args.channel)
    },
  }
  for(const bad of [{confirm:false},{mode:'scope'},{code:'bad'},{revision:'stale'},{channel:'other'},
      {account:'real'},{seconds:300},{sending:true},{conversation:'private:1'}])
    await assert.rejects(run({...connect,...bad}))
  for(const req of [connect,stop,{action:'channelStatus',channel:'wechat'}]){
    ctx.invocation.peer.principal.kind='agent'
    await assert.rejects(run(req))
    ctx.invocation=owner()
  }
  assert.deepEqual(calls,[])
  live.set('qq',{reason:'auth-required'})
  assert.equal((await status()).reason,'auth-required')
  live.set('qq',{reason:'disconnected'})
  assert.equal((await status()).reason,undefined)
  await assert.rejects(run({...stop,reason:'auth-required'}))
  live.clear()
  const paired=await run(connect)
  assert.deepEqual(calls,['connect'])
  assert.equal(paired.channelSharing.qq.mode,'read')
  assert.equal(paired.channelSharing.qq.sending,false)
  assert.equal(paired.channelSharing.qq.kind,'group')
  live.get('qq').reason='auth-required'
  assert.equal((await status()).reason,undefined)
  assert.equal(paired.channelSharing.wechat.mode,'mock')
  assert.equal(paired.config.qq,'mock')
  for(const secret of [code,'secret','private-name','private-id','legacy-'])assert.ok(!JSON.stringify(paired).includes(secret))
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(stale))
  await assert.rejects(run({...connect,mode:'write'}))
  await run({...connect,channel:'wechat',mode:'write'})
  await run(stop)
  assert.equal((await status()).active,false)
  assert.equal((await run({action:'channelStatus',channel:'wechat'})).sending,false)
  const switched=await run({action:'switch',revision:'initial',key:'sending',enabled:true})
  assert.deepEqual(refresh,['sending'])
  assert.equal(switched.channelSharing.wechat.sending,true)
  assert.equal(switched.config.emailId,'fixture')
  assert.equal(switched.config.school,'read')
  const persisted=JSON.parse(readFileSync(file,'utf8'))
  for (const [k,v] of Object.entries(stale)) if (k!=='revision') assert.equal(persisted[k],v)
  assert.equal(switched.config.qq,'mock')
  assert.equal(switched.config.qqId,'')
  assert.equal(switched.config.wechatId,'')
  const before=readFileSync(file,'utf8')
  live.get('wechat').expiresAt=Date.now()-1
  assert.equal((await run({action:'channelStatus',channel:'wechat'})).mode,'mock')
  assert.equal(readFileSync(file,'utf8'),before)
  assert.equal(devPolicy().sending,true)
  live.set('qq',{role:'daily',mode:'write',active:true,expiresAt:Date.now()+10000})
  assert.equal((await status()).state,'unavailable')
  live.clear()
  const controller=new AbortController()
  ctx.invocation.peer.signal=controller.signal
  const control=adapter.devChannelControl
  adapter.devChannelControl=async(args,call)=>{
    const value=await control(args,call)
    controller.abort()
    return value
  }
  const next={...connect,revision:switched.config.revision}
  await assert.rejects(run(next))
  assert.equal(live.has('qq'),false)
  ctx.invocation=owner()
  let release
  adapter.devChannelControl=async(args,call)=>{
    if(args.action==='connect')await new Promise(resolve=>{release=resolve})
    return control(args,call)
  }
  const linking=run(next)
  await assert.rejects(run(next))
  await run(stop)
  release()
  await assert.rejects(linking)
  assert.equal((await status()).mode,'mock')
  adapter.devChannelControl=async()=>{throw Error('do not expose '+code)}
  await assert.rejects(run(next),error=>!String(error).includes(code))
  adapter.devChannelStatus=()=>{throw Error('unavailable '+code)}
  assert.equal((await status()).state,'unavailable')
})

test('daily diagnostic export is separate from Dev channel control',async()=>{
  // The actual production role is exercised in a clean process with no personal profile.
  const {execFileSync}=await import('node:child_process')
  const env={...process.env}
  delete env.ALCOR_DEV
  delete env.DSH_HOME
  execFileSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict'
    import {laboratory} from './packages/dsh-alcor-secretary/src/laboratory.js'
    const signal=new AbortController().signal
    const ctx={invocation:{signal,peer:{principal:{kind:'owner'},signal}},get:key=>{
      assert.notEqual(key,'dshMessageChannels');return key==='alcorOrganizer'?{sourceLab:async()=>[]}:undefined
    }}
    assert.deepEqual(await laboratory(ctx,{action:'trace'}),[])
    await assert.rejects(laboratory(ctx,{action:'channelStatus',channel:'qq'}),/仅限开发环境/)
  `],{env})
})
