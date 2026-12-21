import { createHash } from 'node:crypto'
import { createSharing } from './service-sharing.js'
import { laboratory } from './laboratory.js'
import { development, assertDevProfile } from '../../dsh-alcor-organizer/src/dev-policy.js'
import {permits,selectedScope,publishApplication} from '../../dsh-alcor-plugin-information/src/assignments.js'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as schema } from 'zod'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { remote, overviewSchema, accountSchemas, ownershipSchema } from './remote.js'
import { ProductSpaces } from './space-host.js'
import { installPresetRoster, registerSecretaryPresets } from './session-presets.js'
import { initializeProfile } from '../../dsh-alcor-organizer/src/profile-migration.js'
import { RuntimeLogs } from './log-host.js'
import { logHistory, logSchemas } from './log-contract.js'

const domainSpec = defineDomain({
  name: 'alcor_secretary', version: 1,
  tables: { installation: domainTable(schema.object({ installedAt: schema.string().datetime() }).strict()) },
})

function assertCompatibleProfile(ctx) {
  const selected = ctx.get('profileContext')?.startedBundles
  if (!Array.isArray(selected)) throw new Error('无法确认当前 Profile 的插件，已停止 Alcor 启动。')
  if (selected.includes('@stella/secretary') || selected.includes('@alcor/secretary')) throw new Error('新旧插件不能同时启用，请先停用旧包。')
}

export default class Secretary extends TypertRemoteService {
  static inject = ['credentials', 'storageDomain', 'typert', 'tools', 'workspaceRegistry', 'sessionQuery', 'agentPresets']
  static Config = z.object({ displayName: z.string().min(1).max(80).default('Alcor').volatile() })

  constructor(ctx, config) {
    assertCompatibleProfile(ctx)
    super(ctx, 'alcorSecretary', { namespace: 'alcorSecretary' })
    this.config = config
  }

  async [Service.init]() {
    assertCompatibleProfile(this.ctx)
    assertDevProfile(this.ctx.get('profileContext')?.dir)
    if (development) this.ctx.on('webserver/index-inject', rows => rows.push({kind:'global',name:'__ALCOR_DEV__',value:true}))
    publishApplication(this.ctx)
    if(process.env.ALCOR_CLIENT_SHELL==='1')this.ctx.on('webserver/index-inject',rows=>rows.push({kind:'global',name:'__ALCOR_CLIENT_SHELL__',value:true}))
    await initializeProfile(this.ctx)
    this.sharing = createSharing(this.ctx, development)
    this.ctx.effect(() => () => this.sharing.close())
    if (!development) this.ctx.on('credentials/record-updated', () => this.sharing.revoke())
    const profileDir = this.ctx.get('profileContext')?.dir
    if (profileDir) {
      const partition = createHash('sha256').update(profileDir).digest('hex')
      this.ctx.on('webserver/index-inject',rows=>rows.push({kind:'global',name:'__ALCOR_BRIEFING_PROFILE__',value:partition}))
    }
    let logDomain
    try { logDomain = await this.ctx.storageDomain.open(defineDomain({ name: 'alcor_logs', version: 1, tables: { history: domainTable(logHistory) } })) }
    catch { /* Keep Alcor available when diagnostic storage is unavailable. */ }
    this.runtimeLogs = new RuntimeLogs(this.ctx, logDomain?.table('history') ?? { get: () => undefined, put: async () => { throw new Error('日志存储不可用。') } })
    this.ctx.effect(() => async () => { await this.runtimeLogs.close(); await logDomain?.close() })
    this.ctx.logger('alcor-secretary').info('Alcor 日志采集已启动。')
    this.domain = await this.ctx.storageDomain.open(domainSpec)
    this.ctx.effect(() => () => this.domain.close())
    const spaces = await this.ctx.storageDomain.open(defineDomain({ name: 'alcor_spaces', version: 1, tables: { ownership: domainTable(ownershipSchema) } }))
    this.ctx.effect(() => () => spaces.close())
    this.productSpaces = new ProductSpaces(this.ctx, spaces.table('ownership'))
    const records = this.domain.table('installation')
    if (!records.get('product')) await records.put('product', { installedAt: new Date().toISOString() })
    this.ctx.typert.register({
      package: '@alcor/secretary', face: 'host', schemas: [],
      invocations: remote.descriptors, model: { services: [], events: [], objects: [] },
    })
    await registerSecretaryPresets(this.ctx)
    installPresetRoster(this.ctx)
  }

  @Remote
  async laboratory(request) {
    if (request?.action?.startsWith('share')) return this.sharing.handle(request, this.ctx.invocation)
    const result=await laboratory(this.ctx, request)
    if (development && request.action==='switch' && request.key==='sending' && !request.enabled)
      this.sharing.cancelSend()
    return result
  }

  @Remote
  async logs(request) {
    return this.runtimeLogs.list(logSchemas[0].parse(request))
  }

  @Remote
  async spaces(request) {
    accountSchemas.spaces[0].parse(request)
    return this.productSpaces.info()
  }

  @Remote
  async claimSpace(request) {
    return this.productSpaces.claim(accountSchemas.claimSpace[0].parse(request))
  }

  @Remote
  async editProject(request) {
    return this.productSpaces.editProject(accountSchemas.editProject[0].parse(request))
  }

  @Remote
  async searchSpace(request) {
    const { space, query, sessionIds } = accountSchemas.searchSpace[0].parse(request)
    return this.productSpaces.search(query, sessionIds, space)
  }

  @Remote
  async elearningAccount(request) {
    accountSchemas.elearningAccount[0].parse(request)
    return (permits(selectedScope(this.ctx,'@alcor/elearning'),'alcor') ? this.ctx.get('alcorElearning') : undefined)?.state({ includeUsername: true }) ?? { installed: false, configured: false, connected: false, writable: false }
  }

  @Remote
  async saveElearningAccount(request) {
    const service = permits(selectedScope(this.ctx,'@alcor/elearning'),'alcor') && this.ctx.get('alcorElearning')
    if (!service) throw new Error('请先在 DSH 中配置 eLearning 连接。')
    return service.save(request)
  }

  @Remote
  async removeElearningAccount(request) {
    accountSchemas.removeElearningAccount[0].parse(request)
    const service = permits(selectedScope(this.ctx,'@alcor/elearning'),'alcor') && this.ctx.get('alcorElearning')
    if (!service) throw new Error('eLearning 连接未配置。')
    return service.remove()
  }

  @Remote
  async checkElearning(request) {
    accountSchemas.checkElearning[0].parse(request)
    if(!permits(selectedScope(this.ctx,'@alcor/elearning'),'alcor'))return {status:'disconnected'}
    return this.ctx.get('alcorElearning')?.checkConnection?.() ?? { status: 'disconnected' }
  }

  @Remote
  overview() {
    return overviewSchema.parse({
      displayName: this.config.displayName.get(),
      installedAt: this.domain.table('installation').get('product').installedAt,
      message: '准备好和你一起安排今天。',
    })
  }
}
