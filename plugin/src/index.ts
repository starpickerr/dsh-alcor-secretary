import {modeConfig,guardSource} from '../../../dsh-alcor-secretary/packages/dsh-alcor-plugin-information/src/host-policy.js'
import { registerBundledSkills } from '../../../dsh-alcor-secretary/packages/dsh-alcor-organizer/src/skills.js'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, toNamespacedPath } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import MailConnection from './connection.js'
import { remote, schemas } from './remote.js'
import { draftMail } from './draft.js'
import { initializeProfile } from '../../../dsh-alcor-secretary/packages/dsh-alcor-organizer/src/profile-migration.js'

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
  @Remote state(request) { this.checkOwner(); schemas.state[0].parse(request); return this.ctx.alcorMailConnection.state() }
  @Remote save(request) { this.checkOwner(); return this.ctx.alcorMailConnection.save(request) }
  @Remote removeAccount(request) { this.checkOwner(); return this.ctx.alcorMailConnection.remove(request) }
  @Remote check(request) { this.checkOwner(); return this.ctx.alcorMailConnection.check(request) }
  @Remote async inbox(request) {
    const signal = this.checkOwner()
    const args = schemas.inbox[0].parse(request)
    const result = await this.ctx.alcorMailConnection.pageCall('fetch_messages', { ...args, cursors: {}, lookback_days: 30, limit: 50 }, signal)
    return schemas.inbox[1].parse({ items: result.items.reverse(), partial: Boolean(result.errors?.length) })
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
  @Remote draft(request) {
    const signal = this.checkOwner()
    return draftMail(this.ctx.get('llm'), schemas.draft[0].parse(request), signal)
  }
}
export const inject = ['credentials', 'authorization', 'tools', 'typert']
export const Config=modeConfig('both')
export async function apply(ctx, config) {
  const selected = ctx.get('profileContext')?.startedBundles
  if (!Array.isArray(selected)) throw new Error('无法确认当前 Profile 的插件，已停止 Alcor 启动。')
  if (selected.includes('@stella/mail') || selected.includes('@alcor/mail')) throw new Error('新旧插件不能同时启用，请先在此 Profile 停用旧包。')
  const platform = `${process.platform}-${process.arch}`
  const bundled = new URL('../server/', import.meta.url)
  let directory = fileURLToPath(bundled)
  if (!existsSync(new URL('platform.json', bundled))) {
    try {
      const manifest = import.meta.resolve(`@starpickerr/dsh-email-${platform}/package.json`)
      directory = fileURLToPath(new URL('./server/', manifest))
    } catch (cause) {
      throw new Error(`未安装与 ${platform} 匹配的插件组件。支持 Apple 芯片 Mac 和 Windows x64；请使用包含可选依赖的安装方式。`, { cause })
    }
  }
  const { target } = JSON.parse(await readFile(join(directory, 'platform.json'), 'utf8'))
  if (target !== platform) throw new Error(`此安装包适用于 ${target}，请安装当前平台的版本。`)
  const command = toNamespacedPath(join(directory, process.platform === 'win32' ? 'email-mcp.exe' : 'email-mcp'))
  const cwd = toNamespacedPath(directory)
  await initializeProfile(ctx)
  registerBundledSkills(ctx, 'alcor-mail', new URL('../skills/', import.meta.url))
  guardSource(ctx,config,'mcp__email__')
  const profile = ctx.get('profileContext')?.dir ?? dshHomePath('profiles', 'default')
  await ctx.plugin(MailConnection, { command, cwd, dataDir: join(profile, 'alcor', 'email') }).await()
  await ctx.plugin(MailRemote).await()
}
