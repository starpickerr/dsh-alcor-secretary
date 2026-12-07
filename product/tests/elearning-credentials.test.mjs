import { loadSourceModule } from './source-test-modules.mjs'
import { assertPrivatePermissions } from './private-permissions.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Credentials from '@deepseek-ai/dsh-credentials-local'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import Authorization from '@deepseek-ai/dsh-authorization'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Executor from '@deepseek-ai/dsh-tool-executor-native'

test('eLearning uses native DSH credentials, rotates and revokes the live MCP, and survives restart', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'stella-native-credentials-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = join(folder, '.credentials.yaml')
  const command = join(folder, 'synthetic-mcp.mjs')
  const fixture = await readFile(new URL('./fixtures/mcp-server.mjs', import.meta.url), 'utf8')
  await writeFile(command, fixture.replace("'synthetic-course'", "JSON.parse(process.env.ALCOR_ELEARNING_CREDENTIAL).username"), { mode: 0o700 })
  // Keep the real credential service and stdio transport; swap only the standalone connector executable.
  const runtime = {
    name: 'synthetic-elearning-runtime',
    setup(build) {
      build.onResolve({ filter: /^\.\/runtime-cache\.js$/ }, () => ({ path: 'runtime', namespace: 'synthetic' }))
      build.onResolve({ filter: /^@deepseek-ai\/dsh-mcp-client$/ }, ({ namespace, path }) =>
        namespace === 'synthetic' ? { path, external: true } : { path: 'transport', namespace: 'synthetic' })
      build.onLoad({ filter: /^runtime$/, namespace: 'synthetic' }, () => ({
        contents: `export const resolveRuntime = async () => ({command:process.execPath,cwd:${JSON.stringify(folder)}})`,
      }))
      build.onLoad({ filter: /^transport$/, namespace: 'synthetic' }, () => ({
        contents: `import * as real from '@deepseek-ai/dsh-mcp-client'
          export const Config = real.Config
          export const apply = (ctx, config) => real.apply(ctx, {...config,args:[${JSON.stringify(command)},...config.args]})`,
      }))
    },
  }
  const { default: Elearning, accountKey } = await loadSourceModule(t, 'elearning', 'elearning.js', [runtime])
  const config = { profile: 'synthetic-elearning', dataDir: folder, command: process.execPath, cwd: folder, args: [] }
  const makeContext = async () => {
    const ctx = new Context()
    ctx.provide('logger', { warn() {} })
    await ctx.plugin(Credentials, { path: filename, watch: false }).await()
    await ctx.plugin(Authorization).await()
    await ctx.plugin(SystemPrompt, {}).await()
    await ctx.plugin(Tools).await()
    await ctx.plugin(Executor).await()
    const fiber = await ctx.plugin(Elearning, config).await()
    return { ctx, fiber }
  }
  let { ctx } = await makeContext()
  t.after(() => ctx.fiber.dispose())
  const transferNames = ['download_file', 'get_assignment', 'submit_assignment'].map(name => 'mcp__elearning__' + name)
  const call = async (name = 'mcp__elearning__list_courses') => (await ctx.tools.execute({ signal: AbortSignal.timeout(5000), calls: [{ type: 'tool-call', id: 'test', name, arguments: '{}' }] })).results[0].result
  assert.deepEqual(await ctx.alcorElearning.state(), { installed: true, configured: false, connected: false, writable: true })
  await assert.rejects(ctx.alcorElearning.save({ username: '', password: 'synthetic' }))
  assert.equal(ctx.authorization.describe(accountKey).label, '复旦 eLearning')
  await ctx.credentials.set(credentialRef('UNRELATED_MODEL_API_KEY'), 'synthetic-model-key')
  await ctx.alcorElearning.save({ username: 'first-account', password: 'first-synthetic-secret' })
  assert((await ctx.alcorElearning.state()).connected)
  assert.equal((await ctx.alcorElearning.checkConnection()).status, 'ready')
  assert.deepEqual(await ctx.alcorElearning.state(), { installed: true, configured: true, connected: true, writable: true })
  assert.equal((await ctx.alcorElearning.state({ includeUsername: true })).username, 'first-account')
  const source = await ctx.alcorElearning.briefingSource()
  assert.equal(source.source, 'elearning')
  assert(!JSON.stringify(source).includes('first-synthetic-secret'))
  const firstResult = await call(); assert(JSON.stringify(firstResult).includes('first-account'), JSON.stringify(firstResult))
  for (const name of transferNames) {
    assert.equal((await call(name)).isError, false)
    const deny = ctx.tools.guard(execution => execution.name === name ? 'DSH host denied transfer' : undefined)
    assert.equal((await call(name)).isError, true)
    deny()
  }
  await assertPrivatePermissions(filename, 0o600)
  assert.equal((await ctx.credentials.readRecord(accountKey)).payload.password, 'first-synthetic-secret')
  assert(!JSON.stringify(await ctx.alcorElearning.state()).includes('synthetic-secret'))
  assert(!JSON.stringify(config).includes('synthetic-secret'))
  // A mutation between admission and execution must reject the old connection.
  const removeGate = ctx.on('tools/pre-execute', async (_execution, next) => {
    await ctx.credentials.deleteRecord(accountKey)
    return next()
  })
  assert.equal((await call()).isError, true)
  removeGate()
  await ctx.alcorElearning.save({ username: 'second-account', password: 'second-synthetic-secret' })
  assert.notEqual((await ctx.alcorElearning.briefingSource()).accountId, source.accountId)
  assert(JSON.stringify(await call()).includes('second-account'))
  assert(!(await readFile(filename, 'utf8')).includes('first-synthetic-secret'))
  await ctx.fiber.dispose()
  ;({ ctx } = await makeContext())
  assert((await ctx.alcorElearning.state()).connected)
  assert.equal((await ctx.alcorElearning.state({ includeUsername: true })).username, 'second-account')
  assert(JSON.stringify(await call()).includes('second-account'))
  const state = await ctx.alcorElearning.remove()
  assert.equal(state.configured, false)
  assert.equal(state.connected, false)
  assert.equal(state.username, undefined)
  assert.equal(await ctx.alcorElearning.briefingSource(), null)
  assert.equal(ctx.tools.executable('mcp__elearning__list_courses'), undefined)
  for (const name of transferNames) {
    assert.equal(ctx.tools.executable(name), undefined)
    assert.equal((await call(name)).isError, true)
  }
  assert(!(await readFile(filename, 'utf8')).includes('second-synthetic-secret'))
  assert.equal((await ctx.credentials.resolve(credentialRef('UNRELATED_MODEL_API_KEY'))).value, 'synthetic-model-key')
})

test('school connection checks distinguish safe failure categories without showing raw errors', async t => {
  const { checkConnection } = await loadSourceModule(t, 'elearning', 'elearning.js')
  const { checkMessage } = await import('../../packages/dsh-alcor-plugin-information/src/elearning-status.js')
  const check = result => checkConnection({ tools: { executable: () => true, execute: async () => ({ results: [{ result }] }) } })
  for (const code of ['browser_unavailable', 'browser_missing',
    'network_error', 'login_form_error', 'login_timeout', 'login_required', 'permission_denied']) {
    const result = await check({ isError: true, error: { message: JSON.stringify({ error_code: code, message: 'synthetic-secret' }) } })
    assert.equal(result.code, code)
    assert.equal(result.status, code === 'login_required' ? 'login_required' : 'query_failed')
    assert(!checkMessage(result).includes('synthetic-secret'))
  }
  assert.deepEqual(await check({ isError: true, error: { message: 'Login: private URL and credentials' } }), { status: 'query_failed', code: 'query_failed' })
  assert.deepEqual(await check({ isError: true, error: { message: JSON.stringify({
    error_code: 'unrecognized_tool_error', message: 'private URL and credentials',
  }) } }), { status: 'query_failed', code: 'query_failed' })
  const browserFailures = ['browser_unavailable', 'browser_missing']
    .map(code => checkMessage({ status: 'query_failed', code }))
  assert.equal(new Set(browserFailures).size, 2)
  for (const message of browserFailures) {
    assert.match(message, /重新安装 eLearning 插件/)
    assert.doesNotMatch(message, /(?:Edge|Chrome|Chromium)|打开浏览器/)
  }
  assert.deepEqual(await check({ value: { structuredContent: { value: [] } } }), { status: 'ready', courseCount: 0 })
  assert.equal((await checkConnection({ tools: { executable: () => false } })).status, 'disconnected')
})
