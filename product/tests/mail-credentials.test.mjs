import { loadSourceModule } from './source-test-modules.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Credentials from '@deepseek-ai/dsh-credentials-local'
import Authorization from '@deepseek-ai/dsh-authorization'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Executor from '@deepseek-ai/dsh-tool-executor-native'

for (const [owner,file] of [['builtin-mail','connection.js'],['mail','connection.js']]) test(owner+' mail owns native credential lifecycle, preserves other mailboxes and revokes stale MCP connections', async t => {
  const { default: MailConnection } = await loadSourceModule(t, owner, file)
  const dir = await mkdtemp(join(tmpdir(), 'alcor-mail-credentials-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filename = join(dir, '.credentials.yaml'); const command = join(dir, 'synthetic-mail.mjs')
  await writeFile(command, `
import {createInterface} from 'node:readline';
const accounts=JSON.parse(process.env.ALCOR_EMAIL_CREDENTIAL).accounts;
for await (const line of createInterface({input:process.stdin})) {
 const r=JSON.parse(line); if(r.id===undefined) continue; let result;
 if(r.method==='initialize') result={protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'synthetic-mail',version:'1'}};
 else if(r.method==='tools/list') result={tools:['list_sources','test_connection','list_folders','get_cursors','fetch_messages','download_attachment','send_email'].map(name=>({name,inputSchema:{type:'object',additionalProperties:true}}))};
 else result={content:[],structuredContent:{value:r.params.name==='test_connection'?(accounts.find(a=>a.id===r.params.arguments.payload.id)?.folder==='AuthFailure'?{connected:false,folder_accessible:false,error_code:'auth_failed'}:{connected:true,folder_accessible:true}):accounts.map(a=>({user:a.user}))}};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
}`, { mode: 0o700 })
  const config = { command:process.execPath, args:[command], cwd: dir, dataDir: dir }
  const make = async input => {
    const ctx = new Context(); ctx.provide('logger', { warn() {} })
    await ctx.plugin(Credentials, { path: filename, watch: false }).await(); await ctx.plugin(Authorization).await()
    await ctx.plugin(SystemPrompt, {}).await(); await ctx.plugin(Tools).await(); await ctx.plugin(Executor).await()
    await ctx.plugin(MailConnection, input ?? config).await()
    return ctx
  }
  let ctx = await make(); t.after(() => ctx.fiber.dispose())
  const account = { host: 'imap.example.com', user: 'one@example.com', password: 'first-synthetic-secret', port: 993, folder: 'INBOX', enabled: true }
  let state = await ctx.alcorMailConnection.state()
  assert.equal(state.configured, false)
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account })
  assert.equal(state.connected, true)
  assert.equal(state.accounts.length, 1)
  if (owner==='builtin-mail') assert.equal(ctx.alcorMailConnection.visible(),true)
  const first = state.accounts[0]
  assert(!JSON.stringify(state).includes(account.password))
  assert(!JSON.stringify(config).includes(account.password))
  assert.equal((await ctx.alcorMailConnection.check({ id: first.id })).status, 'ready')
  if (owner === 'builtin-mail') {
    const mail = ctx.alcorMailConnection
    const before = await readFile(filename)
    const initial = await mail.network()
    assert.deepEqual(initial.routes, [])
    assert.deepEqual(Object.keys(initial.accounts[0]).sort(), ['enabled','folder','id','user'])
    const routes = [{id:first.id, port:7897}]
    const next = await mail.saveNetwork({expectedRevision:initial.revision,routes})
    assert.deepEqual(next.routes, routes)
    assert(next.revision > initial.revision)
    await assert.rejects(mail.saveNetwork({expectedRevision:initial.revision,routes:[]}), /邮箱已变化/)
    await mail.saveNetwork({expectedRevision:next.revision,routes:[]})
    assert.deepEqual(await readFile(filename), before)
    state = await mail.state()
  }
  const operations = [
    ['test_connection', { payload: { id: first.id } }],
    ...['list_folders', 'get_cursors', 'fetch_messages'].map(name => [name, { account_id: first.id }]),
    ['download_attachment', { account_id: first.id, attachment_id: 'synthetic-attachment' }],
    ['send_email', { account_id: first.id, to: ['recipient@example.test'], subject: 'test', body: 'test' }],
  ]
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account: { ...first, password: '', enabled: false } })
  if (owner==='builtin-mail') {
    assert.equal(state.connected,false)
    assert.equal(ctx.alcorMailConnection.visible(),false)
    assert.equal(ctx.alcorMailConnection.connection,null)
    assert(!ctx.tools.executable('mcp__email__list_sources'))
  }
  for (const [name, args] of operations) {
    const result = await ctx.tools.execute({ signal: AbortSignal.timeout(5000), calls: [{ type: 'tool-call', id: 'disabled-' + name, name: 'mcp__email__' + name, arguments: JSON.stringify(args) }] })
    assert.equal(result.results[0].result.isError, true)
    assert(JSON.stringify(result).includes('邮箱未开启'))
  }
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account: { ...first, password: '', enabled: true } })
  assert.equal((await ctx.alcorMailConnection.check({ id: first.id })).status, 'ready')
  for (const [name, args] of operations) {
    const result = await ctx.tools.execute({ signal: AbortSignal.timeout(5000), calls: [{ type: 'tool-call', id: 'enabled-' + name, name: 'mcp__email__' + name, arguments: JSON.stringify(args) }] })
    assert.equal(result.results[0].result.isError, false)
  }
  const stale = state.revision
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account: { ...account, user: 'two@example.com', password: 'second-synthetic-secret', folder:'AuthFailure' } })
  await assert.rejects(ctx.alcorMailConnection.save({ expectedRevision: stale, account }), /已变化/)
  const failed=await ctx.alcorMailConnection.check({id:state.accounts.find(row=>row.user==='two@example.com').id})
  assert.deepEqual(failed,{status:'query_failed',code:'auth_failed'})
  assert(!JSON.stringify(failed).includes('synthetic-secret'))
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account: { ...first, password: '', folder: 'Archive' } })
  assert.equal(state.accounts.length, 2)
  assert((await readFile(filename, 'utf8')).includes('first-synthetic-secret'))
  await ctx.fiber.dispose(); ctx = await make()
  assert.equal((await ctx.alcorMailConnection.state()).connected, true)
  state = await ctx.alcorMailConnection.state()
  for (const row of [...state.accounts]) state = await ctx.alcorMailConnection.remove({ id: row.id, expectedRevision: state.revision })
  assert.equal(state.connected, false)
  assert(!ctx.tools.executable('mcp__email__list_sources'))
  assert(!(await readFile(filename, 'utf8')).includes('synthetic-secret'))
  state = await ctx.alcorMailConnection.save({ expectedRevision: state.revision, account })
  await ctx.fiber.dispose(); ctx = await make({ ...config, command: join(dir, 'missing-command') })
  assert.equal((await ctx.alcorMailConnection.state()).configured, true)
  assert.equal((await ctx.alcorMailConnection.state()).connected, false)
})


test('mail checks classify timeouts, reject stale success and never expose arbitrary connector text', async t => {
  const { default: MailConnection } = await loadSourceModule(t, 'mail', 'connection.js')
  const subject={active:'saved-credential',generation:1,ctx:{tools:{}}}
  const check=()=>MailConnection.prototype.check.call(subject,{id:'synthetic'})
  subject.ctx.tools.execute=async()=>{throw new DOMException('private-code','TimeoutError')}
  assert.deepEqual(await check(),{status:'query_failed',code:'timeout'})
  const output=value=>({results:[{result:{isError:false,value:{structuredContent:{value}}}}]})
  subject.ctx.tools.execute=async()=>output({connected:true,folder_accessible:false,message:'private-code arbitrary server reply'})
  assert.deepEqual(await check(),{status:'query_failed',code:'folder_denied'})
  subject.ctx.tools.execute=async()=>output({connected:'yes',folder_accessible:'yes'})
  assert.deepEqual(await check(),{status:'query_failed',code:'query_failed'})
  subject.ctx.tools.execute=async()=>output({connected:false,error_code:'private-code'})
  assert.deepEqual(await check(),{status:'query_failed',code:'query_failed'})
  subject.ctx.tools.execute=async()=>{subject.generation++;return output({connected:true,folder_accessible:true})}
  assert.deepEqual(await check(),{status:'disconnected'})
})

test('integrated mail yields to a running legacy connector and rejects an unknown profile', async t => {
  const { ownsMail } = await loadSourceModule(t,'builtin-mail','index.ts')
  assert.equal(ownsMail(['@starpickerr/dsh-alcor-secretary']),true)
  for (const id of ['@starpickerr/dsh-email','@alcor/mail','@stella/mail']) assert.equal(ownsMail([id]),false)
  assert.equal(ownsMail(undefined),false)
  assert.equal(ownsMail(['@starpickerr/dsh-alcor-secretary'],true),false,'a live connector wins during a hot install')
})

for (const api of ['schemas', 'getAll']) test(api + ' · built-in mailbox requires a server-enforced message count before any inbox fetch', async t => {
  const {default:Connection} = await loadSourceModule(t,'builtin-mail','connection.js')
  const {schemas} = await loadSourceModule(t,'builtin-mail','remote.js')
  const received = []
  let properties = {account_id:{type:'string'},lookback_days:{type:'integer'},cursors:{type:'object'}}
  const tools = {
    [api]:()=>[{name:'mcp__email__fetch_messages',parameters:{type:'object',properties,additionalProperties:false}}],
    execute:async({calls:[call]})=>{
      received.push(JSON.parse(call.arguments))
      return {results:[{result:{value:{structuredContent:{value:{items:[],errors:[]}}}}}]}
    },
  }
  const owner = {ctx:{tools},pageRevisions:new Map(),state:async()=>({accounts:[{id:'one',enabled:true}],revision:1,connected:true})}
  const signal = AbortSignal.timeout(5000)
  const fetchPage = (limit=50)=>Connection.prototype.pageCall.call(owner,'fetch_messages',{account_id:'one',cursors:{},lookback_days:30,limit},signal)
  assert.deepEqual(schemas.inbox[1].parse(await fetchPage()),{requiresUpdate:true})
  properties.limit={type:'string'}
  assert.deepEqual(await fetchPage(),{requiresUpdate:true})
  assert.equal(received.length,0)
  properties.limit={type:'integer'}
  await assert.rejects(fetchPage(51))
  assert.deepEqual((await fetchPage()).items,[])
  assert.deepEqual(received,[{account_id:'one',cursors:{},lookback_days:30,limit:50}])
  delete properties.limit
  assert.deepEqual(await fetchPage(),{requiresUpdate:true})
  assert.equal(received.length,1,'never retry by dropping the limit after a runtime change')
})
