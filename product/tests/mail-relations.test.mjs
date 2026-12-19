import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { python } from './platform-python.mjs'

test('mail and briefing reuse confirmed tasks, calendar events and invoice links', async () => {
  await promisify(execFile)(python,['-B',fileURLToPath(new URL('./mail-relations.py',import.meta.url))])
})
