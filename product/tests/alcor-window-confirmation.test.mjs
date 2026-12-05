import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'

test('the Dev child accepts only its matching desktop result', async t => {
  const module = new URL('../../packages/dsh-alcor-secretary/src/mac-delete-confirmation.js', import.meta.url)
  const id = 'a'.repeat(64)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { confirmMacDeletion } from ${JSON.stringify(module.href)};
    const confirmed = await confirmMacDeletion({ version: 1, kind: 'delete', operation_id: ${JSON.stringify(id)},
      detail: 'synthetic technical evidence', displayDetail: 'synthetic targets' }, AbortSignal.timeout(4000));
    process.send({ confirmed }, () => process.disconnect());
  `], { env: { ...process.env, DSH_ALCOR_WINDOW_CONFIRM: '1' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  t.after(() => child.kill())
  const [request] = await once(child, 'message')
  assert.deepEqual(request, { type: 'alcor-delete-confirm', id, detail: 'synthetic targets', technicalDetails: 'synthetic technical evidence' })
  const result = once(child, 'message')
  child.send({ type: 'alcor-delete-result', id: 'b'.repeat(64), confirmed: true })
  child.send({ type: 'alcor-delete-result', id, confirmed: false })
  assert.deepEqual((await result)[0], { confirmed: false })
})
