import test from 'node:test'
import {execFileSync} from 'node:child_process'
import {python} from './platform-python.mjs'

test('Mac storage migration, cleanup, references and recovery', () => {
  execFileSync(python,['-B','product/tests/storage.py'])
})

import assert from 'node:assert/strict'
import {MailSession} from '../../packages/dsh-alcor-mail/src/mail-session.js'

test('expiring inbox data never rewrites drafts or read markers',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const session=new MailSession({inbox:async()=>({ok:true,value:{items:[{source_id:'one'}]}})},{id:'a',host:'a'},1)
  session.patch({ready:true,editing:'work',drafts:[{id:'work',locked:true}],seen:['one']})
  await session.load()
  assert.equal(session.read().rows.length,1)
  t.mock.timers.tick(7*86400000)
  assert.deepEqual(session.read().rows,[])
  assert.deepEqual(session.read().drafts,[{id:'work',locked:true}])
  assert.equal(session.read().editing,'work')
  assert.deepEqual(session.read().seen,['one'])
  session.close()
})
