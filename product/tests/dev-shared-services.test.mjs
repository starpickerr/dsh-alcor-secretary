import test from 'node:test'
import assert from 'node:assert/strict'
import { createSharing } from '../../packages/dsh-alcor-secretary/src/service-sharing.js'

const call=()=>({peer:{principal:{kind:'owner'},signal:new AbortController().signal},signal:new AbortController().signal})
function fixture(t) {
  const mail={generation:1,state:async()=>({connected:true,accounts:[{id:'m',user:'example',enabled:true,password:'SECRET'}]})}
  const school={generation:2,state:async()=>({connected:true})}
  const llm={listProviders:()=>[{id:'test'}],listModels:async()=>[{id:'demo',name:'Demo'}],
    async *stream(options) {
      assert.equal(options.provider,'test')
      assert.equal(options.model,'demo')
      assert.equal(options.tools,undefined)
      yield {type:'text-delta',text:'收到'}
      yield {type:'finish',reason:{kind:'stop'}}
    }}
  const tools={async execute({calls:[c]}) {
    const value=c.name==='mcp__email__fetch_messages'
      ? {items:[{title:'收件',payload:{body:'SECRET'}}]}
      : [{name:'课程',token:'SECRET'}]
    return {results:[{result:{value:{structuredContent:{value}}}}]}
  }}
  const ctx={get:key=>{
    const target={alcorMailConnection:mail,alcorElearning:school,llm,tools}[key]
    return target && new Proxy(target,{get:(obj,k)=>k===Symbol.for('cordis.original')?obj:obj[k]})
  }}
  const daily=createSharing(ctx,false),dev=createSharing({},true)
  t.after(()=>{daily.close();dev.close()})
  const use=(host,input,invocation=call())=>host.handle(input,invocation)
  const grant=async service=>{
    const {options}=await use(daily,{action:'shareOptions',service})
    assert.equal(JSON.stringify(options).includes('SECRET'),false)
    const {code}=await use(daily,{action:'shareStart',service,option:options[0].id,confirm:true})
    await use(dev,{action:'shareConnect',service,code,confirm:true})
    return code
  }
  return {daily,dev,grant,use,tools,mail,school}
}
test('paired services only return explicitly projected data and pin the selected model',async t=>{
  const {grant,dev,use,daily}=fixture(t)
  for(const [service,result] of [['email','收件'],['school','课程'],['model','收到']]) {
    const code=await grant(service)
    const out=await use(dev,{action:'shareRun',service,...(service==='model'?{prompt:'合成测试'}:{})})
    assert.ok(JSON.stringify(out).includes(result))
    assert.doesNotMatch(JSON.stringify(out),/SECRET/)
    await assert.rejects(use(dev,{action:'shareRun',service,method:'send_email'}))
    await use(daily,{action:'shareStop',service})
    await assert.rejects(use(dev,{action:'shareRun',service}))
    await assert.rejects(use(dev,{action:'shareConnect',service,code,confirm:true}))
  }
})
test('caller identity, role, consent, peer disconnect and changed accounts fail closed',async t=>{
  const {grant,dev,use,daily,mail}=fixture(t)
  const options={action:'shareOptions',service:'email'}
  await assert.rejects(use(daily,options,{...call(),peer:{principal:{kind:'agent'},signal:call().signal}}))
  await assert.rejects(use(dev,options))
  await assert.rejects(use(daily,{action:'shareStart',service:'email',option:'m'}))
  await grant('email')
  mail.generation++
  await assert.rejects(use(dev,{action:'shareRun',service:'email'}))
})
test('revocation discards in-flight output',async t=>{
  const {grant,dev,use,daily,tools}=fixture(t)
  const pending=Promise.withResolvers()
  tools.execute=({signal})=>new Promise((_,reject)=>{
    pending.resolve()
    signal.addEventListener('abort',()=>reject(Error('SECRET')),{once:true})
  })
  await grant('school')
  const response=assert.rejects(use(dev,{action:'shareRun',service:'school'}),e=>!e.message.includes('SECRET'))
  await pending.promise
  await use(daily,{action:'shareStop',service:'school'})
  await response
})
test('a code is restricted to one peer and service, and expires from issuance', async t=>{
  const {daily,dev,grant,use}=fixture(t)
  const code=await grant('email')
  const other=createSharing({},true)
  t.after(()=>other.close())
  for (const service of ['school','email']) {
    await assert.rejects(use(other,{action:'shareConnect',service,code,confirm:true}))
  }
  const state=await use(daily,{action:'shareStatus',service:'email'})
  assert.equal(state.state,'active')
  assert.ok(!JSON.stringify(state).includes(code))
  t.mock.method(Date,'now',()=>state.expiresAt)
  for (const host of [dev,daily]) assert.equal((await use(host,{action:'shareStatus',service:'email'})).state,'off')
  await assert.rejects(use(dev,{action:'shareRun',service:'email'}))
})
test('a revoked menu cannot grant and Dev cannot choose a tool or mailbox',async t=>{
  const {daily,dev,use,grant,tools}=fixture(t)
  const {options}=await use(daily,{action:'shareOptions',service:'school'})
  daily.revoke()
  await assert.rejects(use(daily,{action:'shareStart',service:'school',confirm:true,option:options[0].id}))
  await grant('email')
  const received=[]
  tools.execute=async({calls})=>{
    received.push(...calls)
    return {results:[{result:{value:{structuredContent:{value:{items:[]}}}}}]}
  }
  await assert.rejects(use(dev,{action:'shareRun',service:'email',prompt:'unexpected'}))
  await use(dev,{action:'shareRun',service:'email'})
  assert.deepEqual(received.map(c=>[c.name,JSON.parse(c.arguments)]),[
    ['mcp__email__fetch_messages',{account_id:'m',cursors:{},lookback_days:7,limit:20}],
  ])
  daily.revoke()
  await assert.rejects(use(dev,{action:'shareRun',service:'email'}))
})
