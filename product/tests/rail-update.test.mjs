import { test } from 'node:test'
import assert from 'node:assert/strict'
import { railUpdate, watchUpdates } from '../../packages/dsh-alcor-secretary/src/rail-update.js'

test('desktop update fallback preserves the available, busy, progress, retry and idle states', () => {
  assert.equal(railUpdate(), null)
  assert.equal(railUpdate({phase:'idle'}), null)
  assert.equal(railUpdate({phase:'available'}).label,'新版本')
  assert.equal(railUpdate({phase:'ready'}).disabled,false)
  assert.equal(railUpdate({phase:'installing'}).disabled,true)
  assert.equal(railUpdate({phase:'downloading',percent:42}).label, '正在下载 42%')
  assert.equal(railUpdate({phase:'downloading'}).disabled,false)
  assert.equal(railUpdate({phase:'idle',configurationError:'unknown'}).disabled,false)
  assert.equal(railUpdate({phase:'unknown'}),null)
})

test('live desktop update events supersede a slow initial response and unsubscribe on unmount', async () => {
  let subscriber, disposed = false
  const pending = Promise.withResolvers()
  const seen = []
  const stop = watchUpdates({ subscribe(cb) { subscriber = cb; return () => { disposed = true } },
    status: () => pending.promise }, state => seen.push(state.phase))
  subscriber({ phase:'available' })
  pending.resolve({ phase:'idle' })
  await pending.promise
  stop()
  subscriber({ phase:'ready' })
  assert.equal(disposed,true)
  assert.deepEqual(seen,['available'])
})
