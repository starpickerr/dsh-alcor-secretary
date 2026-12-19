import { python } from './platform-python.mjs'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('batch receipts, mapping, refunds, deduplication and protected undo', () => {
  execFileSync(python, ['-B','product/tests/bill-reconciliation.py'])
})
