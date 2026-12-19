import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { python } from './platform-python.mjs'

test('finance organization: hierarchy, matching, migration, multi-tag splits, batch concurrency and undo', () => {
  execFileSync(python, ['-B','product/tests/finance-organization.py'])
})
