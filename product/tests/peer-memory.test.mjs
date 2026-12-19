import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { PeerReplica } from '../../packages/dsh-alcor-organizer/src/peer-replica.js'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'
import { python } from './platform-python.mjs'

async function device(t, name) {
  const dir=await mkdtemp(join(tmpdir(),'alcor-memory-peer-'))
  const service=new BusinessWorker(dir,{python,worker:new URL('../../packages/dsh-alcor-secretary/business/worker.py',import.meta.url)})
  const seed=randomBytes(32), requests=[]
  const node=new PeerReplica({file:join(dir,'devices.sqlite3'),credential:async()=>seed,workspaceIds:()=>['A','B'],
    worker:(req,authorize)=>{ authorize?.(); requests.push(req.domain); return service.call('peer_sync',req) },interval:3600000})
  t.after(async()=>{await node.close();await service.close();await rm(dir,{recursive:true,force:true})})
  const socket=createServer()
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve))
  const {port}=socket.address()
  await new Promise(resolve=>socket.close(resolve))
  await node.control({op:'start',mode:'network',host:'127.0.0.1',port})
  const memory=(method,args={},workspaceId='A')=>service.call('memory',{method,args,workspaceId,actor:'owner'})
  const scope=(other,workspaceId)=>node.control({op:'memoryScope',id:other.node.self,workspaceId})
  return {node,memory,scope,requests}
}

test('only bilateral workspace grants allow direct memory sync; no roster or tool escalation',async t=>{
  const a=await device(t,'owner'), b=await device(t,'member')
  const permission={domains:['bills'],write:true}
  const {invite}=await a.node.control({op:'invite',...permission})
  const {plan}=await b.node.control({op:'compare',invite,...permission})
  await b.node.control({op:'join',invite,plan,name:'Other',...permission})
  await a.node.control({op:'approve',id:b.node.self,...permission})
  await b.node.finishJoin()
  const pull=()=>b.node.sync(a.node.self)
  const peer=()=>b.node.state().peers[0]
  await pull()
  assert.equal(peer().memoryState,'off')
  assert.ok(!a.requests.includes('memory') && !b.requests.includes('memory'))
  assert.ok(!peer().domains.includes('memory'))
  await assert.rejects(a.scope(b,'invalid'))
  await a.scope(b,'A')
  await b.scope(a,'B')
  for(const d of [a,b]) await d.memory('configure',{patch:{enabled:true}})
  const row=await a.memory('save',{text:'偏好使用 Python',type:'preference'})
  await a.memory('save',{text:'不同工作区不共享'},'B')
  await a.memory('save',{text:'项目偏好',scope:'project:test'})
  await pull()
  assert.equal(peer().memoryState,'scope')
  assert.equal((await b.memory('list')).total,0)
  await b.scope(a,'A')
  await pull()
  assert.equal(peer().memoryState,'synced')
  const result=await b.memory('list')
  assert.equal(result.total,1)
  assert.equal(result.items[0].status,'inferred')
  assert.equal(result.items[0].source,'peer')
  assert.equal(result.items[0].text,'偏好使用 Python')
  assert.ok(!JSON.stringify(b.node.state()).includes('Python'))
  await a.memory('configure',{patch:{temporary:true}})
  await pull()
  assert.equal(peer().memoryState,'blocked')
  await a.memory('configure',{patch:{temporary:false}})
  await a.memory('forget',{id:row.id,version:row.version})
  await pull()
  assert.equal((await b.memory('list')).total,0)
  await a.memory('save',{text:'我是合成用户'})
  await a.scope(b,null)
  await pull()
  assert.equal((await b.memory('list')).total,0)
  assert.equal(peer().memoryState,'waiting')
})

test('memory tombstones, rollback, workspace-scoped knowledge and private folder filtering',async ()=>{
  const {execFileSync}=await import('node:child_process')
  execFileSync(python,['-B','product/tests/peer-context.py'])
})
