import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent, createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import Sessions from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import Agents from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import Approval from '@deepseek-ai/dsh-user-approval'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import * as Ptc from '@deepseek-ai/dsh-tool-executor-ptc'
import { apply } from '../../packages/dsh-alcor-secretary/src/tools.js'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'

for (const mode of ['native', 'ptc']) test(`${mode}: secretary registered tool uses current user turn, native approval and real owner`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'alcor-local-runtime-')), output = await mkdtemp(join(process.cwd(), '.alcor-local-runtime-'))
  const worker = new BusinessWorker(root, { worker: new URL('../../packages/dsh-alcor-secretary/business/worker.py', import.meta.url) }), ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose(); await worker.close(); await rm(root, { recursive: true, force: true }); await rm(output, { recursive: true, force: true }) })
  const file = join(output, 'organizer.mjs')
  await build({ entryPoints: ['packages/dsh-alcor-organizer/src/index.ts'], outfile: file, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node24', logLevel: 'silent' })
  const Organizer = (await import(pathToFileURL(file).href)).default, organizer = Object.create(Organizer.prototype)
  organizer.active = true; organizer.queue = Promise.resolve(); organizer.businessWorker = worker
  organizer.ctx = { get: () => undefined }; organizer.deleteAuthorizers = new WeakMap()
  for (const plugin of [Sessions, Projections, Agents, SystemPrompt, Tools]) await ctx.plugin(plugin, {})
  await ctx.plugin(Approval, { policy: 'never' })
  let ptcInput
  if (mode === 'ptc') {
    ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body', isolation: 'synthetic', executionInstructions: '', resolve: value => value,
      run: async request => { try { return { logs: [], value: await request.bindings[0].functions.alcor_business(ptcInput) } } catch (error) { return { logs: [], error: { kind: 'exception', message: error.message } } } }, release: async () => {} })
    ctx.provide('workingDirectory', { ensure: async () => tmpdir() }); await ctx.plugin(Ptc)
  } else await ctx.plugin(Native)
  ctx.provide('alcorSecretary', {}); ctx.provide('alcorOrganizer', organizer)
  let permission
  ctx.provide('permissionPresets', { current: () => permission })
  const session = ctx.sessions.create('synthetic-runtime'); session.append('turn/start', { turn: 1 })
  const inbox = []
  const agent = { ctx, options: { subagentDepth: 0 }, session, inject: message => inbox.push(message) }, preset = {}
  bindScopeParent(agent, preset)
  let answer = 'rejected', asks = 0
  const confirmPlan = async () => { asks++; return answer === 'allowed-once' }
  await ctx.plugin(Object.assign(inner => apply(createScope(inner, preset).ctx, { confirmPlan }), { inject: ['tools', 'systemPrompt', 'alcorSecretary', 'alcorOrganizer'] }))
  const turn = kind => ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step', { agent, messages: [...inbox.splice(0), { source: { kind } }] }, async () => {})
  const row = await worker.call('invoke', { domain: 'tasks', method: 'create_todo', arguments: { payload: { title: 'Synthetic runtime' } } })
  const call = async (callId, input = { domain: 'tasks', method: 'delete_todo', arguments: { todo_id: row.id } }) => {
    ptcInput = input
    const block = mode === 'ptc' ? { type: 'tool-call', id: callId, name: 'run_code', arguments: JSON.stringify({ code: 'synthetic', description: 'Delete task' }) }
      : { type: 'tool-call', id: callId, name: 'alcor_business', arguments: JSON.stringify(ptcInput) }
    return (await ctx.tools.execute({ agent, signal: AbortSignal.timeout(5000), calls: [block] })).results[0].result
  }
  await turn('schedule'); assert.equal((await call('schedule')).isError, true); assert.equal(asks, 0)
  session.append('turn/end', { turn: 1, reason: 'completed' })
  ctx.approval.setPolicy(agent, 'ask')
  assert.deepEqual(inbox.map(message => message.source.kind), ['user-approval'])
  session.append('turn/start', { turn: 2 })
  await turn('user')
  permission = 'read-only'
  assert.equal((await call('read-only')).isError, true)
  assert.equal(asks, 0)
  permission = 'workspace-write'
  assert.equal((await call('deny')).isError, true)
  assert.equal(asks, 1)
  answer = 'allowed-once'; const allowed = await call('allow'); assert.equal(allowed.isError, false, JSON.stringify(allowed)); assert.equal(asks, 2)
  await assert.rejects(() => worker.call('invoke', { domain: 'tasks', method: 'get_todo', arguments: { todo_id: row.id } }), /not found/)
  const replay = await call('allow'); assert.equal(replay.isError, false, JSON.stringify(replay)); assert.equal(asks, 2)
  const invoke = (method, args) => worker.call('invoke', { domain: 'tasks', method, arguments: args })
  const batchRows = await Promise.all(['Batch A', 'Batch B'].map(title => invoke('create_todo', { payload: { title } })))
  const batch = { domain: 'tasks', method: 'delete_todo', arguments: { ids: batchRows.map(item => item.id) } }
  permission = 'read-only'
  assert.equal((await call('batch-read-only', batch)).isError, true)
  assert.equal(asks, 2)
  permission = 'workspace-write'
  const batchResult = await call('batch-allow', batch)
  assert.equal(batchResult.isError, false, JSON.stringify(batchResult))
  assert.equal(asks, 3)
  for (const item of batchRows) await assert.rejects(() => invoke('get_todo', { todo_id: item.id }), /not found/)
  permission = 'danger-full-access'
  ctx.approval.setPolicy(agent, 'never')
  await turn('user')
  const direct = await worker.call('invoke', { domain: 'tasks', method: 'create_todo', arguments: { payload: { title: 'Synthetic full-access deletion' } } })
  const result = await call('direct', { domain: 'tasks', method: 'delete_todo', arguments: { todo_id: direct.id } })
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(asks, 3)
  await assert.rejects(() => worker.call('invoke', { domain: 'tasks', method: 'get_todo', arguments: { todo_id: direct.id } }), /not found/)
  let dispatches = 0; organizer.business = async () => { dispatches++; return {} }
  for (const [method, args] of [['one_time', { direction: 'export', confirm: true }], ['transfer_batch', { direction: 'export', confirm: true, token: 'forged' }], ['resolve_category_conflict', { choice: 'keep_apple' }], ['start_sync', { confirm_local_deletions: true }], ['sync', { confirm_local_deletions: 'yes' }], ['sync', { confirm_deletions: 1 }]]) {
    const blocked = await call('apple-' + method, { domain: 'apple', method, arguments: args })
    assert.equal(blocked.isError, true, method); assert.match(JSON.stringify(blocked), /具体目标审批|无法验证导出目标|无法验证导出范围/)
  }
  assert.equal(dispatches, 0)
})
