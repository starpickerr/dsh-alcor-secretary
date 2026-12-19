import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { python } from './platform-python.mjs'

test('bill accounts, advances and loans use posted facts without double counting', async () => {
  await promisify(execFile)(python,['-B', fileURLToPath(new URL('./bill-accounts.py', import.meta.url))])
})

test('native worker exposes reversible account edits and linked partial settlements', async t => {
  const { BusinessWorker } = await import('../../packages/dsh-alcor-organizer/src/business.js')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { default: assert } = await import('node:assert/strict')
  const root = await mkdtemp(join(tmpdir(), 'alcor-accounts-'))
  const worker = new BusinessWorker(root, { worker: new URL('../../packages/dsh-alcor-secretary/business/worker.py', import.meta.url) })
  t.after(async () => { await worker.close(); await rm(root,{recursive:true,force:true}) })
  const call = (method, args = {}, request_id) => worker.call('invoke', {domain:'bills',method,arguments:args,request_id})
  const account = await call('create_account', {name:'测试钱包',kind:'wechat'},'wallet')
  const base = {name:'试验材料',amount_minor:60000,currency:'CNY',entry_type:'expense',account_id:account.id,occurred_at:'2026-03-01T04:05:06Z'}
  const row = await call('create_ledger',base,'materials')
  const claim = await call('save_obligation',{id:row.id,patch:{kind:'advance',due_on:'2026-03-08'},expectedRevision:row.revision},'claim')
  const args = {id:claim.id,amount_minor:30000,account_id:account.id,occurred_at:'2026-03-02T06:00:00Z',expectedRevision:claim.revision}
  const paid = await call('settle_obligation',args,'first')
  assert.equal(paid.obligation.state,'partial')
  assert.deepEqual(await call('settle_obligation',args,'first'),paid)
  assert.equal((await call('get_account',{id:account.id})).balance_minor,'-30000')
  const {items:[pending]} = await call('list_obligations',{state:'overdue',as_of:'2026-03-09'})
  assert.equal(pending.remaining_minor,'30000')
  await assert.rejects(call('save_obligation',{id:claim.id,patch:{task_id:'untrusted'},expectedRevision:pending.revision},'forbidden'))
  assert.equal((await call('get_obligation',{id:row.id})).settlements.length,1)
})

test('finance fixture populates an isolated owner through the normal entry and replays without duplication', async () => {
  await promisify(execFile)(python,['-B', fileURLToPath(new URL('./bill-finance-fixtures.py', import.meta.url))])
})
