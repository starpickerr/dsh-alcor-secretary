import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { python } from './platform-python.mjs'

test('private memory lifecycle, budget, isolation and real worker transport', async () => {
  await promisify(execFile)(python, ['-B', fileURLToPath(new URL('private-memory.py', import.meta.url))], {timeout: 60000})
})
