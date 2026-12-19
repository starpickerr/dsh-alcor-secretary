import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readWorkspace, saveWorkspace } from '../src/workspace.js'
import { schemas } from '../src/remote.js'

const account = { id:'a', user:'a@example.test', host:'imap.example.test', port:993, folder:'INBOX', enabled:true }
const draft = { id:crypto.randomUUID(), to:'b@example.test', subject:'计划', body:'待确认', instruction:'更礼貌',
  attachments:[{ filename:'报告.txt',content:'eA==' }], replyId:'<r@example.test>', updated:1, locked:false }
const data = { drafts:[draft], seen:['<r@example.test>'], answered:[] }
test('private draft, addresses, instructions and reviewed file bytes stay in the original mailbox', async t => {
  const dir = await mkdtemp(join(tmpdir(),'mail-workspace-'))
  t.after(()=>rm(dir,{ recursive:true, force:true }))
  const empty = await readWorkspace(dir,account)
  const saved = await saveWorkspace(dir,account,empty.version,data)
  assert.deepEqual((await readWorkspace(dir,account)).data,data)
  for (const changes of [{ user:'c@example.test' },{ host:'another.test' },{ id:'b' },{folder:'Shared'}]) {
    assert.deepEqual((await readWorkspace(dir,{...account,...changes})).data.drafts,[])
  }
  await assert.rejects(saveWorkspace(dir,account,empty.version,{...data,drafts:[]}),/其他窗口/)
  assert.notEqual(saved.version,empty.version)
  const [name] = await readdir(join(dir,'workspaces'))
  assert.ok(!name.includes('@'))
  assert.equal((await stat(join(dir,'workspaces',name))).mode & 0o777,0o600)
  await saveWorkspace(dir,account,saved.version,{...data,drafts:[]})
  assert.deepEqual((await readWorkspace(dir,account)).data.drafts,[])
})
test('drafts reject path traversal and cannot be redirected to another profile',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'mail-workspace-'))
  t.after(()=>rm(dir,{ recursive:true, force:true }))
  await symlink(tmpdir(),join(dir,'workspaces'))
  await assert.rejects(saveWorkspace(dir,account,'',data))
  const send = { revision:1, account_id:'a', to:['b@example.test'], subject:'x', body:'y' }
  assert.ok(schemas.send[0].safeParse({...send,attachments:draft.attachments,in_reply_to:draft.replyId}).success)
  for(const bad of [{filename:'../report',content:'eA=='},{filename:'a.txt',path:'/secret'},{filename:'bad\nheader',content:'eA=='}]) {
    assert.ok(!schemas.send[0].safeParse({...send,attachments:[bad]}).success)
  }
})
