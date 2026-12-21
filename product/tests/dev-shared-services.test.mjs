import test from 'node:test'
import assert from 'node:assert/strict'
import { createSharing } from '../../packages/dsh-alcor-secretary/src/service-sharing.js'

const call=()=>({peer:{principal:{kind:'owner'},signal:new AbortController().signal},signal:new AbortController().signal})
function fixture(t,alcorOrganizer) {
  const mail={generation:1,state:async()=>({connected:true,accounts:[{id:'m',user:'example',smtp_host:'example.org',enabled:true,password:'SECRET'}]})}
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
    const target={alcorOrganizer,alcorMailConnection:mail,alcorElearning:school,llm,tools}[key]
    return target && new Proxy(target,{get:(obj,k)=>k===Symbol.for('cordis.original')?obj:obj[k]})
  }}
  const daily=createSharing(ctx,false),dev=createSharing({},true,()=>true)
  t.after(()=>{daily.close();dev.close()})
  const use=(host,input,invocation=call())=>host.handle(input,invocation)
  const grant=async (service,write=false)=>{
    const {options}=await use(daily,{action:'shareOptions',service})
    assert.equal(JSON.stringify(options).includes('SECRET'),false)
    const {code}=await use(daily,{action:'shareStart',service,option:options[0].id,confirm:true,write})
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
  const other=createSharing({},true,()=>true)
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

async function review(use,daily,service){
  for(let i=0;i<60;i++){
    const state=await use(daily,{action:'shareStatus',service})
    if(state.review) return state.review
    await new Promise(r=>setTimeout(r,5))
  }
  assert.fail('no approval request')
}
test('email is read by default and sending requires both hosts, the selected account and a one-shot approval',async t=>{
  const {dev,daily,use,tools,grant}=fixture(t)
  const service='email',command={op:'send',to:'dev@example.org',subject:'hello',body:'test'}
  const send=id=>use(dev,{action:'shareRun',service,id,command})
  await grant(service)
  const {id}=await use(dev,{action:'shareStatus',service})
  await assert.rejects(send(id))
  await use(daily,{action:'shareStop',service})
  await new Promise(r=>setTimeout(r,25))
  await grant(service,true)
  const status=await use(dev,{action:'shareStatus',service})
  assert.equal(status.write,true)
  await assert.rejects(send(id))
  await assert.rejects(use(dev,{action:'shareRun',id:status.id,service,command:{...command,account_id:'other'}}))
  const calls=[]
  tools.execute=async({calls:[c]})=>{
    calls.push([c.name,JSON.parse(c.arguments)])
    return {results:[{result:{value:{structuredContent:{value:{accepted:[command.to],refused:[]}}}}}]}
  }
  const pending=send(status.id)
  const ticket=await review(use,daily,service)
  const decision={service,action:'shareDecide',ticket:ticket.id,allow:true}
  assert.match(ticket.detail,/dev@example.org/)
  await assert.rejects(use(dev,decision))
  await assert.rejects(use(daily,{...decision,ticket:crypto.randomUUID()}))
  assert.equal(calls.length,0)
  await use(daily,decision)
  await pending
  await assert.rejects(use(daily,decision))
  assert.deepEqual(calls,[['mcp__email__send_email',{account_id:'m',to:[command.to],subject:'hello',body:'test'}]])
  const denied=assert.rejects(send(status.id))
  const next=await review(use,daily,service)
  await use(daily,{...decision,ticket:next.id,allow:false})
  await denied
  assert.equal(calls.length,1)
})
test('business grants only project their module and require current authorization for changes', async t=>{
  const record={kind:'bill',id:crypto.randomUUID(),title:'账单',date:'2026-01-02',amount:'5',currency:'CNY',direction:'expense',status:'paid',revision:1,business:{secret:'PRIVATE'}}
  const calls=[]
  const service='bills'
  const {use,daily,dev,grant}=fixture(t,{async developmentRecords(kind){
    assert.equal(kind,'bill')
    return [record]
  },async developmentWrite(kind,command,check){check();calls.push([kind,command])}})
  await grant(service,true)
  const {id}=await use(dev,{action:'shareStatus',service})
  const request={service,action:'shareRun',id}
  const result=await use(dev,request)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/)
  assert.equal(result.items[0].title,'账单')
  const command={op:'bill',title:'修改',amount:'9.50',direction:'expense',date:'2026-02-11',ref:record.id,revision:1}
  for(const bad of [{op:'generate',notes:''},{...command,revision:4},{...command,amount:'-12'}])
    await assert.rejects(use(dev,{...request,command:bad}))
  await use(dev,{...request,command})
  assert.equal(calls.length,1)
  const pending=assert.rejects(use(dev,{...request,command:{op:'archive',ref:record.id,revision:1,archived:true}}))
  await review(use,daily,service)
  await use(daily,{service,action:'shareStop'})
  await pending
  assert.equal(calls.length,1)
})
test('school access cannot bypass visible courses, choose local files or submit without daily confirmation',async t=>{
  const {daily,dev,grant,use,tools}=fixture(t)
  const service='school'
  await grant(service,true)
  const {id}=await use(dev,{action:'shareStatus',service})
  const calls=[]
  tools.execute=async({calls:[c]})=>{
    calls.push(c.name)
    const value=c.name.endsWith('list_courses')?[{id:'1',name:'课程'}]:
      {course_id:'1',assignment_id:'2',name:'论文',submission:{attempt:0},description:'PRIVATE'}
    return {results:[{result:{value:{structuredContent:{value}}}}]}
  }
  const run=command=>use(dev,{action:'shareRun',service,id,command})
  const q={op:'assignment',course:'1',assignment:'2'}
  await assert.rejects(run({...q,course:'3'}))
  assert.doesNotMatch(JSON.stringify(await run(q)),/PRIVATE/)
  const command={...q,op:'submit',attempt:0}
  await assert.rejects(run({...command,file:'/private/test'}))
  await assert.rejects(run({...command,attempt:1}))
  const pending=assert.rejects(run(command))
  const ticket=await review(use,daily,service)
  assert.equal(ticket.upload,true)
  await use(daily,{action:'shareDecide',service,ticket:ticket.id,allow:false})
  await pending
  assert.equal(calls.filter(name=>name.endsWith('submit_assignment')).length,0)
})

test('an extended grant is opt-in and expires with no automatic reconnection',async t=>{
  const {daily,dev,use}=fixture(t)
  const service='briefing'
  assert.deepEqual((await use(daily,{action:'shareOptions',service})).options,[])
  const {options}=await use(daily,{action:'shareOptions',service:'school'})
  const offer=await use(daily,{action:'shareStart',service:'school',option:options[0].id,confirm:true,session:true})
  assert.ok(offer.expiresAt<=Date.now()+900000)
  const connected=await use(dev,{action:'shareConnect',service:'school',code:offer.code,confirm:true})
  assert.ok(connected.expiresAt>Date.now()+7*3600000)
  t.mock.method(Date,'now',()=>connected.expiresAt)
  for(const host of [dev,daily]) assert.equal((await use(host,{action:'shareStatus',service:'school'})).state,'off')
})
