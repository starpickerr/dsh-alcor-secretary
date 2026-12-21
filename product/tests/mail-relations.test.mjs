import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { python } from './platform-python.mjs'

test('mail and briefing reuse confirmed tasks, calendar events and invoice links', async () => {
  await promisify(execFile)(python,['-B',fileURLToPath(new URL('./mail-relations.py',import.meta.url))])
})

import assert from 'node:assert/strict'
import {invoiceAmount,invoiceQuery} from '../../packages/dsh-alcor-mail/src/mail-invoice.js'
test('invoice lookup uses the original currency and exposes older and attachment-only matches',()=>{
  assert.deepEqual(invoiceAmount('电子发票，票款 73 元。'),{amount:'73',currency:'CNY'})
  const total=invoiceAmount('Invoice #864 | Total: USD 29.99')
  assert.deepEqual(invoiceQuery(total,25),{offset:25,limit:25,sort:'date_desc',currency:'USD',min_minor:2999,max_minor:2999})
  assert.equal(invoiceQuery(invoiceAmount('合计 JPY 3500')).min_minor,3500)
  assert.deepEqual(invoiceAmount('电子发票 000001.pdf 见附件'),{})
  assert.equal(invoiceQuery({name:'电子发票'}).currency,undefined)
  assert.deepEqual(invoiceQuery({},50),{sort:'date_desc',limit:25,offset:50})
})
