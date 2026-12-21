import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
test('Dev defaults offline, restricts MCP credentials and rechecks every email send', async t=>{
  process.env.ALCOR_DEV="1"
  const home=process.env.DSH_HOME=mkdtempSync(join(tmpdir(),'dsh-dev-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const {accountsForService,mailDenied,mailPolicy} = await import('../src/dev-mail.js')
  const accounts=['test','other'].map(id=>({id,user:id+'@example.invalid',enabled:true,smtp_host:'smtp.example.invalid'}))
  const set=(email,sending=true)=>writeFileSync(join(home,'alcor-dev.json'),JSON.stringify({email,sending,emailId:accounts[0].user}))
  const denied=(op,id='test')=>mailDenied({name:'mcp__email__'+op,arguments:{account_id:id}},accounts)
  assert.ok(denied('fetch_messages'))
  for(const mode of ['read','scope','mock']){
    set(mode)
    assert.ok(denied('fetch_messages'))
    assert.ok(denied('send_email'))
    assert.deepEqual(accountsForService(accounts,mailPolicy()),[])
  }
  assert.deepEqual(accountsForService(accounts,null),accounts)
})
