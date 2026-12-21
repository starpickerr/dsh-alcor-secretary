import {guardSource} from '../../dsh-alcor-plugin-information/src/host-policy.js'
import { registerBundledSkills } from '../../dsh-alcor-organizer/src/skills.js'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import MailConnection from './connection.js'
import { inboxFromResult, remote, schemas } from './remote.js'
import { readWorkspace, saveWorkspace } from './workspace.js'
import { consultMail } from './consult.js'
import { draftMail } from './draft.js'

class MailRemote extends TypertRemoteService {
  static inject = ['typert', 'alcorMailConnection']
  private sending = new Set<string>()
  constructor(ctx) { super(ctx, 'alcorMail', { namespace: 'alcorMail' }) }
  async [Service.init]() { this.ctx.typert.register({ package: '@alcor/mail', face: 'host', schemas: [], invocations: remote.descriptors, model: { services: [], events: [], objects: [] } }) }
  private checkOwner() {
    const call = this.ctx.invocation
    if (call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted) throw new Error('请在本机 DSH 中操作邮箱。')
    return AbortSignal.any([call.signal, call.peer.signal, AbortSignal.timeout(90000)])
  }
  @Remote async visible(request) {
    this.checkOwner()
    schemas.visible[0].parse(request)
    return this.ctx.alcorMailConnection.visible()
  }
  @Remote state(request) { this.checkOwner(); schemas.state[0].parse(request); return this.ctx.alcorMailConnection.state() }
  @Remote save(request) { this.checkOwner(); return this.ctx.alcorMailConnection.save(request) }
  @Remote removeAccount(request) { this.checkOwner(); return this.ctx.alcorMailConnection.remove(request) }
  @Remote network(request) { this.checkOwner(); schemas.network[0].parse(request); return this.ctx.alcorMailConnection.network() }
  @Remote saveNetwork(request) { this.checkOwner(); return this.ctx.alcorMailConnection.saveNetwork(request) }
  @Remote check(request) { this.checkOwner(); return this.ctx.alcorMailConnection.check(request) }
  @Remote async inbox(request) {
    const signal = this.checkOwner()
    const args = schemas.inbox[0].parse(request)
    const connection = this.ctx.alcorMailConnection
    const generation = connection.generation
    const result = await connection.pageCall('fetch_messages', { ...args, cursors: {}, lookback_days: 30, limit: 50 }, signal)
    if (result.requiresUpdate) return {requiresUpdate:true}
    if (connection.generation !== generation) throw Error('账号已变化，请刷新。')
    signal.throwIfAborted()
    const inbox = inboxFromResult(result, args.account_id)
    connection.rememberInbox(args.account_id, inbox)
    return inbox
  }
  private async workspaceAccount(args) {
    const state = await this.ctx.alcorMailConnection.state()
    const account = state.accounts.find(row => row.enabled && row.id === args.account_id)
    if (!account || state.revision !== args.revision) throw Error('发件账号已变化，请刷新邮箱。')
    return account
  }
  @Remote async readWorkspace(request) {
    const signal = this.checkOwner()
    const args = schemas.readWorkspace[0].parse(request)
    const account = await this.workspaceAccount(args)
    const result = await readWorkspace(this.ctx.alcorMailConnection.config.dataDir, account)
    await this.workspaceAccount(args)
    signal.throwIfAborted()
    return result
  }
  @Remote async saveWorkspace(request) {
    const signal = this.checkOwner()
    const args = schemas.saveWorkspace[0].parse(request)
    const connection = this.ctx.alcorMailConnection
    return connection.update(async () => {
      const account = await this.workspaceAccount(args)
      signal.throwIfAborted()
      return saveWorkspace(connection.config.dataDir, account, args.version, args.data, signal)
    })
  }
  @Remote async attachment(request) {
    const signal = this.checkOwner()
    return schemas.attachment[1].parse(await this.ctx.alcorMailConnection.pageCall('download_attachment', schemas.attachment[0].parse(request), signal))
  }
  @Remote async send(request) {
    const signal = this.checkOwner()
    const { revision, ...args } = schemas.send[0].parse(request)
    const state = await this.ctx.alcorMailConnection.state()
    if (revision !== state.revision || !state.accounts.some(row => row.id === args.account_id && row.enabled && row.smtp_host))
      throw new Error('发件邮箱已变化或未设置 SMTP，请刷新后重新核对。')
    if (!args.body.trim()) throw new Error('请输入邮件正文。')
    if (this.sending.has(args.account_id)) throw new Error('此邮箱已有邮件正在提交。')
    this.sending.add(args.account_id)
    try {
      const result = await this.ctx.alcorMailConnection.pageCall('send_email', args, signal, revision)
      const submitted = schemas.send[1].safeParse({ ...result, status: 'submitted' })
      return submitted.success ? submitted.data : { status: 'unknown', accepted: [], refused: [] }
    } finally { this.sending.delete(args.account_id) }
  }
  @Remote async models(request) {
    this.checkOwner()
    schemas.models[0].parse(request)
    const llm = this.ctx.get('llm')
    if (!llm) return []
    const entries = await Promise.all(llm.listProviders().map(async ({ id }) => {
      try { return (await llm.listModels(id)).map(model => ({ provider: id, model: model.id, label: model.name || model.id })) }
      catch { return [] }
    }))
    return entries.flat()
  }
  @Remote async consult(request) {
    const signal = this.checkOwner()
    const args = schemas.consult[0].parse(request)
    await this.workspaceAccount(args)
    const result = await consultMail(this.ctx.get('llm'), args, signal)
    await this.workspaceAccount(args)
    signal.throwIfAborted()
    return result
  }
  @Remote draft(request) {
    const signal = this.checkOwner()
    return draftMail(this.ctx.get('llm'), schemas.draft[0].parse(request), signal)
  }
}
// A legacy installation keeps ownership until disabled. Never run two credential
// handlers, MCP clients, or send endpoints for the same profile.
export function ownsMail(bundles, running = false) {
  // A hot installation can precede the next profileContext.startedBundles snapshot.
  return !running && Array.isArray(bundles) && !bundles.some(id=>['@starpickerr/dsh-email','@alcor/mail','@stella/mail'].includes(id))
}

export const inject = ['credentials','authorization','tools','typert','alcorSecretary','alcorOrganizer']
export async function apply(ctx) {
  if (!ownsMail(ctx.get('profileContext')?.startedBundles, !!ctx.get('alcorMailConnection'))) return
  const platform = 'darwin-arm64'
  let directory
  try {
    directory = fileURLToPath(new URL(`../native/mail/${platform}/`, import.meta.url))
    const {target} = JSON.parse(await readFile(join(directory,'platform.json'),'utf8'))
    if (target!==platform || process.platform!=='darwin' || process.arch!=='arm64') throw Error('platform')
  } catch {
    directory = null
  }
  const cwd = directory || fileURLToPath(new URL('.',import.meta.url))
  const executable = join(cwd, 'email-mcp')
  const command = directory && existsSync(executable) ? executable : 'unavailable'
  registerBundledSkills(ctx, 'alcor-mail', new URL('./mail-skills/', import.meta.url))
  guardSource(ctx,{productScope:{get:()=> 'alcor'}},'mcp__email__')
  const profile = ctx.get('profileContext')?.dir ?? dshHomePath('profiles', 'default')
  await ctx.plugin(MailConnection, { command, cwd, dataDir: join(profile, 'alcor', 'email') }).await()
  await ctx.plugin(MailRemote).await()
  ctx.on('webserver/index-inject',rows=>rows.push({kind:'global',name:'__ALCOR_MAIL__',value:true}))
}
