import test from 'node:test'
import {execFileSync} from 'node:child_process'
import {python} from './platform-python.mjs'
test('finance changes, source switches, explicit links and safe retries',()=>{
  execFileSync(python,['-B','product/tests/finance-links.py'])
})
