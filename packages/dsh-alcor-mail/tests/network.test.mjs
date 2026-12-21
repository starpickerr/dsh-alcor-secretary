import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readRoutes, saveRoutes, routedAccounts } from '../src/network.js'
import { credential, inboxFromResult, routes } from '../src/remote.js'
import { readMail } from '../src/mail-session.js'

test('mailbox order is stable across repeated reads of a frozen MCP result', () => {
  const message = source_id => Object.freeze({source_id, sender:'Lee', sender_email:'lee@example.test',
    title:'test', snippet:'', occurred_at:'', payload:Object.freeze({body:''})})
  const result = Object.freeze({items:Object.freeze([message('old'), message('new')]), errors:['partial']})
  for (let i = 0; i < 2; i++) {
    const inbox = inboxFromResult(result, 'box')
    assert.deepEqual(inbox.items.map(item => item.source_id), ['new','old'])
    assert.equal(inbox.partial, true)
    assert.equal(inbox.sourceAccount, 'box')
  }
  assert.equal(result.items[0].source_id, 'old')
})

test('unresponsive reads terminate and can be retried', async () => {
  await assert.rejects(readMail(new Promise(() => {}), '读取邮件', 5), /读取邮件超时/)
  assert.equal(await readMail(Promise.resolve({ok:true, value:'next'}), '读取邮件'), 'next')
})

test('network config stores only explicit loopback ports and never modifies credentials', async t => {
  const root = await mkdtemp(join(tmpdir(), 'alcor-network-'))
  t.after(() => rm(root, {recursive:true,force:true}))
  const accounts = ['direct','proxy'].map(id => Object.freeze({id, host:'imap.example.test', user:id+'@example.test',
    enabled:true, password:'synthetic', folder:'INBOX', port:993}))
  assert.deepEqual(routedAccounts(accounts, await readRoutes(root)), accounts)
  const selected = [{id:'proxy', port:7897}]
  await saveRoutes(root, accounts, selected)
  const file = join(root,'network.json')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')), selected)
  const routed = routedAccounts(accounts, await readRoutes(root))
  assert.deepEqual(routed,[accounts[0],{...accounts[1],proxy_port:7897}])
  assert(credential.safeParse({accounts}).success)
  assert(!credential.safeParse({accounts:routed}).success)
  for (const port of [true,0,1.5,'7897',65536]) assert(!routes.safeParse([{id:'proxy',port}]).success)
  assert(!routes.safeParse([...selected,...selected]).success)
  assert(!routes.safeParse([{...selected[0],host:'elsewhere.test'}]).success)
  await assert.rejects(saveRoutes(root, accounts, [{id:'unknown',port:1234}]), /邮箱已变化/)
  assert.deepEqual(await readRoutes(root), selected)
  await saveRoutes(root, accounts, [])
  assert.deepEqual(await readRoutes(root), [])
  await writeFile(file, 'broken')
  await assert.rejects(readRoutes(root), /已停止连接/)
})
