import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { closeOrganizer } from '../../packages/dsh-alcor-organizer/src/shutdown.js'

function setup(state = 2) {
  const calls = []
  const root = { state, runtime: null }
  root.parent = { fiber: root }
  const ctx = { get root() { throw new Error('not injected') }, fiber: { parent: { fiber: root } }, schedule: { edit: async input => {
    assert.deepEqual(input, { id: 'routine', action: 'update', patch: { active: false } })
    calls.push('pause')
  } } }
  const resource = name => ({ close: async () => { calls.push(name) } })
  const domain = { ...resource('domain'), table: name => {
    assert.equal(name, 'schedules')
    return new Map([['routine', {}]])
  } }
  const owner = { ctx, domain, businessWorker: resource('business'), knowledgeWorker: resource('knowledge') }
  return { owner, calls }
}

test('disabling a live organizer pauses wakeups, stopping DSH preserves them', async () => {
  for (const state of [2, 5]) {
    const { owner, calls } = setup(state)
    await closeOrganizer(owner)
    assert.deepEqual(calls, [...(state === 2 ? ['pause'] : []), 'domain', 'business', 'knowledge'])
  }
})

test('incomplete host lifecycle data never strands the organizer domain', async () => {
  const { owner, calls } = setup()
  delete owner.ctx.fiber.parent
  delete owner.knowledgeWorker
  await closeOrganizer(owner)
  assert.deepEqual(calls, ['domain', 'business'])
})

test('a scheduler or storage exception still releases the remaining workers', async () => {
  for (const stage of ['schedule','storage']) {
    const { owner, calls } = setup()
    const failure = new Error(stage)
    if (stage === 'schedule') owner.domain.table = () => { throw failure }
    else owner.domain.close = async () => { throw failure }
    await assert.rejects(closeOrganizer(owner), e => e === failure)
    assert.deepEqual(calls, [stage === 'schedule' ? 'domain' : 'pause','business','knowledge'])
  }
})

test('Cordis distinguishes host shutdown from plugin removal without injecting root', async () => {
  for (const stopHost of [true, false]) {
    const host = new Context()
    const { owner, calls } = setup()
    host.provide('schedule', owner.ctx.schedule)
    try {
      const plugin = await host.plugin({
        name: 'organizer-lifecycle-fixture',
        inject: ['schedule'],
        apply(ctx) {
          ctx.effect(() => () => closeOrganizer({ ...owner, ctx }))
        },
      })
      if (!stopHost) await plugin.dispose()
    } finally {
      await host.fiber.dispose()
    }
    assert.deepEqual(calls, [...(stopHost ? [] : ['pause']), 'domain', 'business', 'knowledge'])
  }
})
