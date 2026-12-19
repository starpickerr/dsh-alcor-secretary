import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { python } from './platform-python.mjs'

test('planning: dated budgets, subscription review, alert evidence and isolated history', () => {
  execFileSync(python, ['-B','product/tests/finance-planning.py'])
})
