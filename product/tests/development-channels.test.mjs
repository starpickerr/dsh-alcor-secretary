import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const bundle=await build({entryPoints:[fileURLToPath(new URL('../../packages/dsh-alcor-secretary/src/development.jsx',import.meta.url))],
  bundle:true,write:false,packages:'external',format:'cjs',platform:'node'})
const module={exports:{}}
new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,()=>({}))
const {channelView,channelRequest}=module.exports
const active={role:'dev',peer:'daily',channel:'qq',active:true,state:'active',mode:'write',kind:'group',sending:true,expiresAt:5000,
  alias:'private-label',account:'private-account',grantId:'private-id',code:'private-code'}

test('Dev channels only display matching live host leases, never config IDs or token fields',()=>{
  const view=channelView('qq',active,true,1000)
  assert.deepEqual(view,{mode:'write',available:true,scope:'指定群聊',sending:true,expiresAt:5000})
  assert.equal(channelView('qq',{...active,kind:'private'},true,1000).scope,'指定联系人')
  assert.equal(channelView('qq',{...active,mode:'read'},true,1000).sending,false)
  assert.equal(channelView('qq',active,false,1000).sending,false)
  assert.equal(channelView('qq',{...active,sending:false},true,1000).sending,false)
  for(const lease of [undefined,{},...[
    {mode:'scope'},{channel:'wechat'},{active:false},{role:'daily'},{peer:'dev'},{expiresAt:1000},
    {expiresAt:'99999999999'},{state:'off'},{state:'unavailable'},
  ].map(patch=>({...active,...patch}))]) {
    const safe=channelView('qq',lease,true,1000)
    assert.equal(safe.mode,'mock')
    assert.equal(safe.sending,false)
    assert.equal(safe.expiresAt,0)
    assert.doesNotMatch(JSON.stringify(safe),/private-/)
  }
  assert.equal(channelView('qq',null,true,1000).available,false)
})

test('temporary access uses explicit, channel-bound confirmation and code-free revocation',()=>{
  const code='a'.repeat(41)+'-_'
  assert.deepEqual(channelRequest('wechat','read',code,'1'),{action:'channelConnect',channel:'wechat',mode:'read',code,revision:'1',confirm:true})
  assert.deepEqual(channelRequest('qq','write',code,'2'),{action:'channelConnect',channel:'qq',mode:'write',code,revision:'2',confirm:true})
  for(const invalid of ['','phone','a'.repeat(42),'a'.repeat(44),'*'.repeat(43)]) assert.throws(()=>channelRequest('qq','write',invalid,'1'))
  assert.throws(()=>channelRequest('qq','scope',code,'1'))
  assert.throws(()=>channelRequest('other','read',code,'1'))
  assert.deepEqual(channelRequest('qq','mock',code,'3'),{action:'channelStop',channel:'qq'})
})

test('only an explicit authentication signal from this same paired daily channel can request re-scanning',()=>{
  const off={...active,active:false,state:'off',mode:'mock',reason:'auth-required'}
  assert.equal(channelView('qq',off,false).reauth,true)
  for(const status of [active,{...off,channel:'wechat'},{...off,role:'daily'},{...off,reason:'disconnected'},
    {...off,reason:'expired'},{...off,reason:undefined},{...off,state:'unavailable'}]) {
    assert.ok(!channelView('qq',status,false).reauth)
  }
})
