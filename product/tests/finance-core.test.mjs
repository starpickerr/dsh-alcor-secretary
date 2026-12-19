import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { python } from './platform-python.mjs'

test('versioned native ledger: migration, exact allocation, time zones, cache and cross-period accounting', () => {
  execFileSync(python, ['-B','product/tests/finance-core.py'])
})
