import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { python } from './platform-python.mjs'

test('native finance replication keeps old ledger envelopes and refuses semantic downgrades', async () => {
  await promisify(execFile)(python,['-B', fileURLToPath(new URL('./bill-peer-v2.py', import.meta.url))])
})
