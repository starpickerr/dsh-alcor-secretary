import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportMailShape, replayMailShape } from '../../packages/dsh-alcor-mail/src/replay.js'

const data = exportMailShape({
  source_id:'secret-id', sender:'secret-user', sender_email:'secret@example.test',
  title:'secret-title', payload:{body:'secret-text\nhello',attachments:[{filename:'secret.pdf'}]},
})

test('mail fixture contains shape only, with bounded reconstruction and no original identifiers',()=>{
  assert.doesNotMatch(data,/secret|hello|@|pdf/)
  assert.equal(replayMailShape(data).payload.body,'文'.repeat(11)+'\n文文文文文')
  assert.equal(replayMailShape(data).payload.attachments.length,1)
  for(const extra of [{body:'injected'},{account_id:'real'},{lines:[90000]},{attachments:-1}])
    assert.throws(()=>replayMailShape(JSON.stringify({...JSON.parse(data),...extra})))
})

test('only the Dev owner can import and clear a mock inbox, without live credentials',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-snapshot-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const home=process.env.DSH_HOME=join(dir,'DSH-Dev','test-home')
  const profile=join(home,'profiles','desktop')
  mkdirSync(profile,{recursive:true})
  const {laboratory}=await import('../../packages/dsh-alcor-secretary/src/laboratory.js')
  const {default:Connection}=await import('../../packages/dsh-alcor-mail/src/connection.js')
  const mail=Object.create(Connection.prototype)
  const signal=new AbortController().signal
  const services={profileContext:{dir:profile},alcorMailConnection:mail}
  const ctx={get:key=>services[key],invocation:{signal,peer:{signal,principal:{kind:'agent'}}}}
  const run=(args={})=>laboratory(ctx,{action:'mailReplay',revision:'',data,...args})
  await assert.rejects(run(),/本机/)
  ctx.invocation.peer.principal.kind='owner'
  await assert.rejects(run({revision:'stale'}))
  assert.equal((await run()).mailReplay,true)
  const read=(op='fetch_messages')=>mail.pageCall(op,{limit:50,account_id:'dev-local'},signal)
  assert.equal((await read()).items[0].source_id,'dev-mail-replay')
  await assert.rejects(read('send_email'))
  await assert.rejects(read('download_attachment'))
  assert.equal((await run({data:null})).mailReplay,false)
  assert.notEqual((await read()).items[0].source_id,'dev-mail-replay')
  writeFileSync(join(home,'alcor-dev.json'),'{"email":"read"}')
  // An old configuration cannot revive direct credentials. Replay stays offline.
  assert.equal((await run()).mailReplay,true)
  await assert.rejects(read('send_email'))
})
