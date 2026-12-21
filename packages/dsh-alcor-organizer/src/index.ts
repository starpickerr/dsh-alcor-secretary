import { toolDefinitions } from '../../dsh-alcor-plugin-information/src/host-tools.js'
import { appleOwnership, appleSyncForAlcor } from '../../dsh-alcor-apple/src/host.js'
import { requireOwner, resolveWorkspace, checkInternal } from './knowledge-scope.js'
import { isDeepStrictEqual } from 'node:util'
import { chooseIndexSource, chooseLocalFile, revealFile, manageStorage, prepareStorage } from './storage.js'
import { indexKnowledgeFile } from './knowledge-files.js'
import { development, devPolicy, assertDevProfile } from './dev-policy.js'
import { PeerReplica, peerStorage } from './peer-replica.js'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { reportHostFailure } from './worker-diagnostic.js'
import { permits, selectedScope } from '../../dsh-alcor-plugin-information/src/assignments.js'
import { Service } from '@deepseek-ai/cordis'
import { createDeletePageHost } from '../../dsh-alcor-secretary/src/delete-page-host.js'
import { billDeleteTitle, deleteTargetKey } from '../../dsh-alcor-secretary/src/security-local-delete-gate.js'
import { z } from 'zod'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { exchangeRate } from './exchange-rate.js'
import { remote, schemas, jobSchema } from './remote.js'
import { callAutomation } from './page-tools.js'
import { alcorTarget, automationDeleteUnavailable } from './automation.js'
import { recordSchema, buildBriefing } from './records.js'
import { BusinessWorker, resolveBusinessPython } from './business.js'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { ReminderDelivery } from './reminders.js'
import { BriefingGenerator } from './briefing.js'
import { discoverBriefingSources, briefingSourceOptions, effectiveBriefingSources, localBriefingSources } from './briefing-sources.js'
import { initializeProfile } from './profile-migration.js'
import { closeOrganizer } from './shutdown.js'

const spec = defineDomain({ name: 'alcor_organizer', version: 1, tables: {
  records: domainTable(recordSchema), jobs: domainTable(jobSchema),
  schedules: domainTable(z.object({ id: z.string() }).strict()),
} })
const briefingPushChannel = z.enum(['wechat', 'qq'])
const briefingPushSettings = z.object({ selection: z.object({ channel: briefingPushChannel, grant: z.uuid() }).strict().nullable().optional() }).strict()
const briefingGenerationSettings = briefingPushSettings.extend({ preferences: z.object({
  task_prompt: z.string().optional(), task_target: z.enum(['new', 'new_once', 'current']).optional(),
  task_workspace_id: z.string().optional(), time_zone: z.string().optional(),
}).strict().optional() })
const agentBriefingPush = z.object({ channel: briefingPushChannel.nullable().optional() }).strict()

function assertCompatibleProfile(ctx) {
  const selected = ctx.get('profileContext')?.startedBundles
  if (!Array.isArray(selected)) throw new Error('无法确认当前 Profile 的插件，已停止 Alcor 启动。')
  if (selected.includes('@stella/secretary') || selected.includes('@alcor/secretary')) throw new Error('新旧插件不能同时启用，请先停用旧包。')
}

export default class Organizer extends TypertRemoteService {
  private appleOwner: 'builtin' | 'standalone' | 'local'
  get standaloneApple() { return this.appleOwner === 'standalone' }
  get ownsAppleSources() { return this.appleOwner === 'builtin' }
  readonly agentHubDetached = true
  static inject = ['credentials', 'storageDomain', 'typert', 'schedule', 'subagents', 'sessionController', 'agentPresets', 'tools', 'workspaceRegistry']
  private domain
  private businessWorker
  private peerReplica: PeerReplica
  private knowledgeWorker?: BusinessWorker
  private createKnowledgeWorker: () => BusinessWorker
  private briefingGenerator
  private briefingPushRevision = Symbol()
  private active = true
  private queue = Promise.resolve()
  private calendarPageSyncs = new Map<string, Promise<unknown>>()
  private exportAuthorizers = new WeakMap()
  private deleteAuthorizers = new WeakMap()
  private pageDeletes = createDeletePageHost({
    prepare: (request, authorize) => this.prepareApprovedDelete(request, authorize),
    commit: (prepared, authorize) => this.commitApprovedDelete(prepared, authorize),
    trace: ({ id, domain, stage, count }) => {
      const logger = this.ctx.logger('alcor-' + domain)
      const event = stage === 'pending' || stage === 'not_started' ? 'pending' : stage === 'needs_review' ? 'failed' : 'succeeded'
      const message = `[business_operation_${event}] delete.${stage} · 请求 ${id}\n项目数：${count}`
      if (stage === 'needs_review') logger.warn(message)
      else logger.info(message)
    },
  })

  constructor(ctx) { assertCompatibleProfile(ctx); super(ctx, 'alcorOrganizer', { namespace: 'alcorOrganizer' }) }

  async [Service.init]() {
    assertCompatibleProfile(this.ctx)
    assertDevProfile(this.ctx.get('profileContext')?.dir)
    await initializeProfile(this.ctx)
    this.domain = await this.ctx.storageDomain.open(spec)
    const profile = this.ctx.get('profileContext')
    const directory = join(profile?.dir ?? dshHomePath('profiles', 'default'), 'alcor', 'business')
    const options = {
      python: await resolveBusinessPython(),
      diagnostic: (message, level = 'warn', domain?) =>
        this.ctx.logger(domain ? `alcor-${domain}` : 'alcor-organizer')[level](message),
    }
    await prepareStorage(directory,options.python)
    this.appleOwner = appleOwnership(profile?.startedBundles, process.platform, !!this.ctx.get('dshAppleSettings'))
    const standaloneApple = this.appleOwner === 'standalone'
    if (standaloneApple) this.ctx.on('webserver/index-inject', rows =>
      rows.push({kind:'global',name:'__ALCOR_STANDALONE_APPLE__',value:true}))
    this.businessWorker = new BusinessWorker(directory, {...options, appleNative:this.ownsAppleSources, standaloneApple})
    this.createKnowledgeWorker = () => new BusinessWorker(directory, {...options, worker:new URL('../business/knowledge_worker.py',import.meta.url)})
    try { await this.businessWorker.call('migrate', { records: [...this.domain.table('records').entries()].map(([, value]) => value) }) }
    catch (error) { await this.businessWorker.close(); await this.domain.close(); throw error }
    this.ctx.inject(['agentHub'], ctx => { void ctx.agentHub.importLegacyJobs([...this.domain.table('jobs').entries()].map(([,value])=>value)).catch(error=>this.ctx.logger.warn('旧协作记录导入失败：'+error.message)) })
    this.briefingGenerator = new BriefingGenerator(this.ctx, this.businessWorker)
    try { await this.briefingGenerator.repairLegacyWorkspaces() }
    catch (error) { reportHostFailure(this.ctx, 'briefing', 'briefing.repairWorkspace', error, '读取或保存历史简报工作区修复进度失败，下次启动时重试。') }
    const {key:peerKey,file} = peerStorage(hostname(), directory, development)
    this.peerReplica = new PeerReplica({
      appleNative: this.businessWorker.appleNative,
      file,
      worker: (req, authorize?) => {
        const dispatch = worker => {
          authorize?.()
          return worker.call('peer_sync', req)
        }
        return req.domain === 'knowledge' ? dispatch(this.libraryWorker()) : this.serialize(() => dispatch(this.businessWorker))
      },
      diagnostic: (level, message) => this.ctx.logger('alcor-device-sync')[level](message),
      credential: async create => {
        const service = this.ctx.credentials
        const record = create ? await service.modifyRecord(peerKey, async current =>
          current ? undefined : { kind:'grant', payload:{seed:randomBytes(32).toString('hex')} }) : await service.readRecord(peerKey)
        const seed = record?.payload?.seed
        if (typeof seed !== 'string' || !/^[0-9a-f]{64}$/.test(seed)) throw new Error('无法读取本机同步凭据。')
        return Buffer.from(seed, 'hex')
      },
    })
    await this.peerReplica.resume()
    if (development) {
      this.ctx.on('schedule/changed', () => { void this.pauseDevSchedules().catch(() => this.ctx.logger.warn('未能暂停 Dev 定时任务。')) })
      await this.pauseDevSchedules()
    }
    const reminders = new ReminderDelivery(this.businessWorker, {
      diagnostic: message => this.ctx.logger.warn(message),
      serialize: work => this.serialize(work),
      channels: () => this.ctx.get('dshMessageChannels'),
      checkApple: (domain, native) => {
        const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
        if (!apple) return null
        const args = domain === 'tasks'
          ? { kind: 'reminders', list_id: native.group, reminder_id: native.item }
          : { kind: 'calendar', calendar_id: native.group, event_id: native.item }
        return apple.invoke({ method: 'lookup_item', arguments: args })
      },
    })
    const reminderTimer = setInterval(() => { void reminders.tick() }, 30000)
    void reminders.tick()
    this.ctx.typert.register({ package: '@alcor/organizer', face: 'host', schemas: [], invocations: remote.descriptors, model: { services: [], events: [], objects: [] } })
    this.ctx.effect(() => async () => {
      this.active = false
      this.pageDeletes.close()
      clearInterval(reminderTimer)
      try {
        await this.peerReplica.close()
        await reminders.close()
        await this.briefingGenerator.close()
        await this.queue
      } finally {
        await closeOrganizer(this)
      }
    })
  }

  private assertActive() { if (!this.active) throw new Error('功能已停用，请重新打开。') }
  private serialize(work) {
    const result = this.queue.then(() => { this.assertActive(); return work() })
    this.queue = result.catch(() => undefined)
    return result
  }
  async pauseDevSchedules() {
    if (!development || devPolicy().schedules) return
    for (const row of await this.ctx.schedule.catalog()) {
      if (row.status === 'active' && !devPolicy().schedules) {
        const result = await this.ctx.schedule.edit({id:row.id,action:'update',patch:{active:false}})
        if (result?.code) throw Error('未能暂停 Dev 定时任务。')
      }
    }
  }

  private nativeSchedule(entry) {
    return { id: entry.id, title: entry.title, prompt: entry.prompt, status: entry.status, scheduledAt: entry.scheduledAt, updatedAt: entry.updatedAt ?? null, targetSessionId: entry.lastDelivery?.targetSessionId ?? entry.target.sessionId ?? null, deliveredAt: entry.lastDelivery?.deliveredAt ?? null }
  }

  private contextReceipts = new Map()

  @Remote
  storage(request) {
    this.assertActive()
    requireOwner(this.ctx)
    const input=schemas.storage[0].parse(request)
    const root=join(this.ctx.get('profileContext').dir,'alcor')
    const check=()=>{ this.assertActive(); requireOwner(this.ctx) }
    return this.serialize(async()=>{
      const python=await resolveBusinessPython()
      check()
      return manageStorage(root,python,input,check)
    })
  }

  @Remote
  contextStatus(request) {
    this.assertActive()
    requireOwner(this.ctx)
    const {sessionId,turn}=schemas.contextStatus[0].parse(request)
    const workspaceId=resolveWorkspace(this.ctx,{sessionId})
    const key=JSON.stringify([workspaceId,sessionId,turn])
    const receipt=this.contextReceipts.get(key)
    if(!receipt)return {archive:null,sources:[]}
    return this.visibleReferences({workspaceId,sessionId},turn,receipt)
  }

  rememberContext(scope, receipt, turn) {
    checkInternal(this.ctx,scope)
    if (!Number.isSafeInteger(turn) || turn<0) return
    const key=JSON.stringify([scope.workspaceId,scope.sessionId,turn])
    const old=this.contextReceipts.get(key)
    const sources=new Map()
    for(const row of [...(old?.sources??[]),...(receipt.sources??[])]) {
      const ref=JSON.stringify([row.id,row.revision,row.page??1])
      if(!sources.has(ref))sources.set(ref,row)
    }
    this.contextReceipts.delete(key)
    const confirmation=receipt.archive?null:receipt.confirmation??old?.confirmation
    const archive=confirmation?null:receipt.archive??old?.archive??null
    this.contextReceipts.set(key,{archive,confirmation,sources:[...sources.values()].slice(0,24)})
    if(this.contextReceipts.size>128)this.contextReceipts.delete(this.contextReceipts.keys().next().value)
  }

  private async visibleReferences(scope,turn,receipt,requested?) {
    const empty=requested?{items:[]}:{archive:null,sources:[]}
    const key=JSON.stringify([scope.workspaceId,scope.sessionId,turn])
    const check=()=>{
      this.assertActive()
      requireOwner(this.ctx)
      resolveWorkspace(this.ctx,scope)
      return this.contextReceipts.get(key)===receipt
    }
    if(!receipt || !check())return empty
    const refKey=({id,revision,page=1})=>JSON.stringify([id,revision,page])
    const actual=[receipt.archive,receipt.confirmation,...receipt.sources].filter(Boolean)
    const keys=new Set(actual.map(refKey))
    const items=(requested??actual).filter(row=>keys.has(refKey(row))).map(({id,revision,page=1})=>({id,revision,page}))
    if(!items.length)return empty
    const owner={...scope,actor:'owner'}
    const rows=await this.libraryWorker().call('invoke',{domain:'knowledge',method:'resolve_references',arguments:{items},scope:owner})
    if(!check())return empty
    if(requested)return rows
    const titles=new Map(rows.items.map(row=>[refKey(row),row.title]))
    const visible=row=>row && titles.has(refKey(row))?{...row,title:titles.get(refKey(row))}:null
    const confirmation=visible(receipt.confirmation)
    return {archive:visible(receipt.archive),sources:receipt.sources.map(visible).filter(Boolean),
      ...(confirmation?{confirmation}:{})}
  }

  async privateKnowledge(method,args,scope,requestId?) {
    this.assertActive()
    checkInternal(this.ctx,scope)
    if (['auto_archive','recall','copy_to_workspace','resolve_references','parsed_asset','store_file','original','delete','delete_folder','erase_archived'].includes(method))
      throw Error('私人资料操作不受支持。')
    const worker=this.libraryWorker()
    const invoke=(method,args)=>worker.call('invoke',{domain:'knowledge',method,arguments:args,request_id:requestId,scope})
    if (method==='import') {
      const parsed=await indexKnowledgeFile(args,digest=>invoke('parsed_asset',{digest}))
      checkInternal(this.ctx,scope)
      const stored = await invoke('store_file',parsed)
      checkInternal(this.ctx,scope)
      return stored
    }
    const result=await invoke(method,args)
    checkInternal(this.ctx,scope)
    return result
  }

  @Remote
  async peerSync(request) {
    this.assertActive()
    if (['invite', 'compare', 'join', 'approve', 'grant'].includes(request?.op) && request.write !== true) {
      throw new Error('设备同步只支持双向授权。')
    }
    return this.peerReplica.control(request)
  }

  @Remote
  async peerSources(request) {
    const input = schemas.peerSources[0].parse(request)
    return this.serialize(() => this.businessWorker.call('peer_sources', input))
  }

  // Host-only, with no generic worker method or caller-supplied credentials.
  developmentRecords(kind) {
    this.assertActive()
    if (development || !['bill','briefing'].includes(kind)) throw Error('来源不可用。')
    return this.serialize(async()=> (await this.businessRecords(kind==='briefing')).filter(row=>row.kind===kind))
  }

  developmentWrite(kind,command,check) {
    this.assertActive()
    if (development || !['bill','briefing'].includes(kind)) throw Error('来源不可用。')
    return this.serialize(async()=>{
      const current=command.ref && (await this.businessRecords(kind==='briefing')).find(row=>row.id===command.ref)
      if(command.ref && (current?.kind!==kind || current.revision!==command.revision)) throw Error('记录已变化。')
      check()
      const now=new Date().toISOString()
      if(command.op==='archive' && current){
        const saved=await this.businessWorker.call('archive',{record_id:current.id,expected_revision:current.revision,archived:command.archived})
        if(saved.archived!==command.archived) throw Error('未能确认归档。')
        return
      }
      if(kind==='briefing' && command.op==='generate'){
        return this.businessWorker.call('local_briefing',{record:buildBriefing([],now.slice(0,10),command.notes,now),request_id:command.requestId})
      }
      if(kind!=='bill' || command.op!=='bill') throw Error('无效的账单操作。')
      const record=recordSchema.parse({kind,id:current?.id??command.requestId,revision:(current?.revision??0)+1,
        title:command.title,details:current?.details??'',date:command.date,amount:command.amount,
        direction:command.direction,currency:current?.currency??'CNY',status:current?.status??'paid',
        archived:false,createdAt:current?.createdAt??now,updatedAt:now})
      return this.businessWorker.call('write',{record,expected_revision:current?.revision??0})
    })
  }

  sourceLab(input) {
    if (this.appleOwner === 'standalone') throw Error('请先停用独立 Apple 同步插件并重启。')
    return this.serialize(() => this.businessWorker.call('source_lab', input))
  }

  @Remote
  appleSource(request) {
    const input = schemas.appleSource[0].parse(request)
    const call = this.ctx.invocation
    return this.serialize(() => {
      if (call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted)
        throw new Error('仅限本机所有者管理 Apple 来源。')
      if (this.appleOwner === 'standalone') {
        if (input.action === 'tasks') return []
        throw Error('Apple 来源仍由独立插件管理，请先停用该插件并重启。')
      }
      if (input.action === 'tasks') return this.businessWorker.call('source_tasks')
      return this.businessWorker.call('apple_source',input)
    })
  }

  @Remote
  async business(request) {
    const input = schemas.business[0].parse(request)
    if (input.domain === 'briefing' && input.method === 'mail_relation') {
      const call = this.ctx.invocation
      const mail = this.ctx.get('alcorMailConnection')
      if (!mail || call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted)
        throw Error('仅本机所有者可关联此邮件。')
      const args = z.object({
        account_id:z.string().max(80), revision:z.number().int().nonnegative(), source_id:z.string().min(1).max(2000),
        command:z.object({
          open:z.literal('todo').optional(),
          expected_start_at:z.string().max(80).optional(), expected_end_at:z.string().max(80).optional(),
          kind:z.enum(['todo','calendar','invoice']).optional(), operation:z.enum(['create','link','confirm_update']).optional(),
          title:z.string().trim().min(1).max(500).optional(), target_id:z.string().min(1).max(2000).optional(),
          start_at:z.iso.datetime({offset:true}).optional(), end_at:z.iso.datetime({offset:true}).optional(),
          confirmed:z.boolean().optional(), payload:z.record(z.string(),z.json()).optional(),
        }).strict(),
      }).strict().parse(input.arguments)
      return this.serialize(async () => {
        const message = await mail.reference(args.account_id, args.revision, args.source_id)
        if (call.signal.aborted || call.peer.signal.aborted) throw Error('本次操作已取消。')
        return this.businessWorker.call('mail_relation', {message,command:args.command})
      })
    }
    if (input.domain === 'bills') {
      const call = this.ctx.invocation
      // Private host calls are already bound by the tool guard. Remote links
      // additionally require an explicit owner action on this desktop.
      if ((call && (call.peer?.principal?.kind!=='owner' || call.signal.aborted || call.peer.signal.aborted))
          || (!call && ['finance_links','link_finance_reminder'].includes(input.method)))
        throw Error('仅本机所有者能访问账单及其关联。')
      if (input.method === 'mail_invoice_source') {
        if (!call) throw Error('请从账单详情查看来源邮件。')
        const args = z.object({ledger_id:z.string().min(1).max(2000)}).strict().parse(input.arguments)
        const result = await this.businessWorker.call('mail_invoice_source', args)
        if (!result) return null
        const mail = this.ctx.get('alcorMailConnection')
        const state = await mail?.state()
        return state?.accounts.some(row=>row.enabled && row.id===result.mailbox) ? result : null
      }
      if (input.method === 'exchange_rate') {
        if (!call) throw Error('仅账单编辑器可以请求汇率。')
        try {
          return await exchangeRate(input.arguments, fetch, AbortSignal.any([call.signal, call.peer.signal]))
        } catch {
          throw Error('暂无可用汇率，可稍后重试。')
        }
      }
    }
    if ((input.domain === 'tasks' && ['delete_todo', 'delete_category', 'delete_external_todo'].includes(input.method))
        || (input.domain === 'bills' && input.method === 'delete_ledger')
        || (input.domain === 'calendar' && (['delete_category', 'exclude_occurrence'].includes(input.method)
          || (input.method === 'delete_event' && !(input.arguments.scope === 'future' && typeof input.arguments.occurrence_on === 'string'))))) {
      throw new Error('缺少可验证的本次人工确认通道，不可恢复删除暂不可用。')
    }
    if (input.method === 'reminder_channels' || input.reminderPreferences) {
      const call = this.ctx.invocation
      if (call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted) {
        throw new Error('仅 DSH 客户端所有者可设置消息提醒。')
      }
      if (input.domain !== 'tasks' && input.domain !== 'calendar') throw new Error('此项目不支持消息提醒。')
      const channels = this.ctx.get('dshMessageChannels')
      const apple = !!appleSyncForAlcor(this.ctx, this.businessWorker)
      const target = channel => channels?.ownerReminderTarget?.(channel)
      if (input.method === 'reminder_channels') {
        const id = z.string().min(1).max(200).optional().parse(input.arguments.id)
        const items = id ? await this.businessWorker.call('channel_reminder_settings', { domain: input.domain, item_id: id }) : []
        return { items, apple, grants: Object.fromEntries(['wechat', 'qq'].map(channel => [channel, target(channel)?.grant ?? null])) }
      }
      if (!(input.domain === 'tasks' ? ['create_todo', 'update_todo'] : ['create_event', 'update_event']).includes(input.method)) {
        throw new Error('消息提醒须与事务或日程一起保存。')
      }
      return this.serialize(() => {
        const reminders = Object.fromEntries(Object.entries(input.reminderPreferences).map(([channel, rule]) => {
          if (rule === null) return [channel, null]
          const owner = target(channel)
          if (!apple || !owner || owner.grant !== rule.grant) {
            throw new Error('Apple 同步或消息通道授权已变化，请重新打开编辑。')
          }
          return [channel, { at: rule.at, target: owner }]
        }))
        return this.businessWorker.call('invoke', { domain: input.domain, method: input.method, arguments: input.arguments,
          request_id: input.requestId, reminders })
      })
    }
    if (input.domain === 'knowledge') {
      this.assertActive()
      if (['store_file','parsed_asset','local_target','attach_local','finder_add','finder_target'].includes(input.method)) throw new Error('请通过文件导入入口收藏原件。')
      requireOwner(this.ctx)
      if (['auto_archive','recall','erase_archived'].includes(input.method)) throw new Error('不支持该知识库操作。')
      if(input.method==='resolve_references'){
        const {turn,items}=z.object({turn:z.number().int().nonnegative(),items:z.array(z.object({
          id:z.string().min(1).max(80),revision:z.number().int().positive(),page:z.number().int().positive(),
        }).strict()).max(25)}).strict().parse(input.arguments)
        if(!input.sessionId)throw Error('核对资料引用需要当前会话。')
        const workspaceId=resolveWorkspace(this.ctx,input)
        const receipt=this.contextReceipts.get(JSON.stringify([workspaceId,input.sessionId,turn]))
        return this.visibleReferences({workspaceId,sessionId:input.sessionId},turn,receipt,items)
      }
      if(input.method==='copy_to_workspace'){
        z.object({id:z.string().min(1).max(80),revision:z.number().int().positive()}).strict().parse(input.arguments)
      }
      const needsScope=input.method.startsWith('finder_') || ['save','create_note','import','copy_to_workspace','link_file','unlink_file','reveal_file'].includes(input.method)
      const workspaceId=(needsScope||input.workspaceId||input.sessionId) ? resolveWorkspace(this.ctx,input) : undefined
      const scope={actor:'owner',workspaceId,sessionId:input.sessionId}
      const check=()=>{
        this.assertActive()
        requireOwner(this.ctx)
        if(workspaceId)resolveWorkspace(this.ctx,scope)
      }
      const worker = this.libraryWorker()
      const invoke = async(method,args) => {
        check()
        const value=await worker.call('invoke',{domain:'knowledge',method,arguments:args,request_id:input.requestId,scope})
        check()
        return value
      }
      if (input.method==='finder_choose') {
        const args=z.object({folder:z.boolean(),id:z.uuid().optional()}).strict().parse(input.arguments)
        const path=await chooseIndexSource(args.folder)
        return path ? invoke('finder_add',{...args,path}) : null
      }
      if (input.method==='finder_reveal') {
        const args=z.object({id:z.string().max(80),revision:z.number().int().positive()}).strict().parse(input.arguments)
        await revealFile(await invoke('finder_target',args))
        return true
      }
      if (['link_file','reveal_file','unlink_file'].includes(input.method)) {
        const selected=z.object({id:z.string().min(1).max(80),revision:z.number().int().positive(),link:z.uuid()}).strict()
        if(input.method==='link_file'){
          const args=z.union([selected,z.object({collection:z.string().max(100)}).strict()]).parse(input.arguments)
          const path=await chooseLocalFile()
          return path ? invoke('attach_local',{...args,path}) : null
        }
        const args=selected.parse(input.arguments)
        if(input.method==='unlink_file')return invoke('unlink_file',args)
        await revealFile(await invoke('local_target',args))
        return true
      }
      if (input.method !== 'import') return invoke(input.method,input.arguments)
      const args = await indexKnowledgeFile(input.arguments, digest => invoke('parsed_asset',{digest}))
      return invoke('store_file',args)
    }
    if (input.domain === 'automation') return callAutomation(this, input.method, input.arguments)
    if (input.domain === 'apple') {
      if (this.businessWorker.appleNative) throw new Error('请直接使用 Alcor 事务、日程或数据来源。')
      const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
      if (!apple) throw new Error('请先安装并启用 Apple 同步插件。')
      return apple.invoke({ method: input.method, arguments: input.arguments })
    }
    if (input.domain === 'calendar' && input.method === 'list_events' && input.arguments.start && input.arguments.end) {
      // Preserve the existing refresh-before-read behavior until the outbox authorization boundary is connected.
      await this.refreshCalendarRange(input.arguments.start, input.arguments.end)
      return this.queryCalendarRange(input)
    }
    if (input.domain === 'briefing' && ['generation_settings', 'push_settings'].includes(input.method)) {
      return this.briefingPushPreferences(input.arguments, input.method === 'generation_settings')
    }
    if (input.domain === 'briefing' && input.method === 'generate') return this.startBriefing({ ...input.arguments, ...(input.requestId ? { requestId: input.requestId } : {}) })
    if (input.domain === 'briefing' && input.method === 'configure_sources') {
      const sources = schemas.briefingSources.parse(input.arguments.sources)
      const expected = input.arguments.expectedSources === undefined ? undefined : schemas.briefingSources.parse(input.arguments.expectedSources)
      return this.serialize(() => this.businessWorker.call('source_settings', { sources, ...(expected === undefined ? {} : { expected_sources: expected }) }))
    }
    if (input.domain === 'briefing' && input.method === 'source_groups') return this.businessWorker.call('source_group_settings')
    if (input.domain === 'briefing' && input.method === 'configure_source_groups') {
      const groups = schemas.sourceGroups.parse(input.arguments.groups)
      const expected = schemas.sourceGroups.parse(input.arguments.expectedGroups)
      const selection = input.arguments.sources === undefined ? {} : {
        sources: schemas.briefingSources.parse(input.arguments.sources),
        expected_sources: schemas.briefingSources.parse(input.arguments.expectedSources),
      }
      return this.serialize(() => this.businessWorker.call('source_group_settings', { groups, expected_groups: expected, ...selection }))
    }
    if (input.domain === 'briefing' && ['source_options', 'configure_course_scope','course_access_source'].includes(input.method)) {
      const call = this.ctx.invocation
      if (call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted) {
        throw new Error('请在本机插件设置中管理课程访问范围。')
      }
      if (input.method === 'course_access_source') {
        if (!permits(selectedScope(this.ctx,'@alcor/elearning'),'alcor')) return null
        return (await this.ctx.get('alcorElearning')?.briefingSource?.()) ?? null
      }
      const source = schemas.briefingSources.parse([input.arguments.source])[0]
      if (input.method === 'source_options') return briefingSourceOptions(this.ctx, source)
      if (source.source !== 'elearning') throw new Error('此来源没有课程访问范围。')
      const school = this.ctx.get('alcorElearning')
      if (typeof school?.setCourseScope !== 'function') throw new Error('请更新 eLearning 插件以设置课程访问范围。')
      return school.setCourseScope(source.accountId, input.arguments.courseIds, input.arguments.expectedCourseIds)
    }
    if (input.domain === 'briefing' && input.method === 'generation_status') return this.briefingGenerator.status()
    if (input.domain === 'briefing' && input.method === 'cancel_generation') return this.briefingGenerator.cancel(input.arguments.requestId)
    if (input.domain === 'briefing' && input.method === 'resume_generation') return this.resumeBriefing(input.arguments)
    if (input.domain === 'briefing' && input.method === 'discover_sources') return this.briefingCatalog()
    if (input.domain === 'briefing' && input.method === 'source_preferences') return this.businessWorker.call('source_settings')
    if (input.domain === 'briefing' && input.method === 'list_sources') return this.effectiveSources()
    if (input.domain === 'briefing' && input.method === 'available_sources') return toolDefinitions(this.ctx.tools).map(tool => tool.name).filter(name => /^(mcp__[A-Za-z0-9_-]+__(fetch_messages|fetch_source|fetch)|[A-Za-z0-9_-]{1,64}_briefing_fetch)$/.test(name))
    const saved = await this.serialize(() => this.businessWorker.call('invoke', { domain: input.domain, method: input.method, arguments: input.arguments, request_id: input.requestId }))
    if (input.domain !== 'tasks' || input.method !== 'complete_todo' || !saved?.queued_completion_id) return saved
    const { queued_completion_id, ...record } = saved
    const completion = record.apple_pending?.find(operation => operation.id === queued_completion_id && operation.action === 'complete' && operation.state === 'pending')
    const apple = completion && appleSyncForAlcor(this.ctx, this.businessWorker)
    if (typeof apple?.dispatchReminderCompletion !== 'function') return record
    // The Apple worker calls back into this owner's queue to commit the receipt.
    try { await apple.dispatchReminderCompletion(saved.id, completion.id) }
    catch (error) { reportHostFailure(this.ctx, 'tasks', 'apple.completeReminder', error, '无法立即确认本次 Apple 完成操作。', input.requestId) }
    return this.serialize(() => this.businessWorker.call('invoke', {
      domain: 'tasks', method: 'get_todo', arguments: { todo_id: saved.id },
    }))
  }

  // Private (not @Remote): a model-supplied principal, grant or confirmation
  // flag is never a substitute for a live owner turn and the destination guard.
  financeForAgent(request, authorize: () => boolean) {
    const target = z.string().trim().min(1).max(200)
    const source = z.object({kind:z.enum(['loan','refund','subscription','reimbursement']),id:target,
      domain:z.enum(['tasks','calendar'])}).strict()
    const schema = z.discriminatedUnion('method',[
      z.object({method:z.literal('finance_links'),arguments:source,requestId:target}).strict(),
      z.object({method:z.literal('link_finance_reminder'),arguments:source.extend({
        when:z.iso.datetime({offset:true}).optional(),target_id:target.optional(),
      }).refine(v=>!!v.when!==!!v.target_id),requestId:target}).strict(),
    ])
    const input = schema.parse(request)
    if (this.ctx.invocation || typeof authorize!=='function' || !authorize()) throw Error('无法验证本次账单联动授权。')
    return this.serialize(async () => {
      this.assertActive()
      if (!authorize()) throw Error('账单联动授权已撤销。')
      const data = await this.businessWorker.call('invoke',{domain:'bills',method:input.method,
        arguments:input.arguments,request_id:input.requestId})
      if (!authorize()) throw Error('授权已变化，未返回记录，请核对后再操作。')
      const visible = row => row?.status==='unavailable' ? {status:'unavailable'} : row
      return input.method==='finance_links' ? {items:data.items.map(visible)} : visible(data)
    })
  }

  private libraryWorker() {
    if (!this.knowledgeWorker || this.knowledgeWorker.closed) this.knowledgeWorker = this.createKnowledgeWorker()
    return this.knowledgeWorker
  }

  @Remote
  readCalendarRange(request) {
    const dates = schemas.readCalendarRange[0].parse(request)
    return this.queryCalendarRange({domain:'calendar', method:'list_events', arguments:dates})
  }

  @Remote
  async syncCalendarRange(request) {
    const {start, end} = schemas.syncCalendarRange[0].parse(request)
    this.assertActive()
    const key = start + '/' + end
    const pending = this.calendarPageSyncs.get(key)
    if (pending) return pending
    const refresh = this.refreshCalendarRange(start, end)
      .then(result => result ?? null)
      .finally(() => this.calendarPageSyncs.delete(key))
    this.calendarPageSyncs.set(key, refresh)
    return refresh
  }

  private async refreshCalendarRange(start, end) {
    if (development && !devPolicy().auto) return
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    if (!apple) return
    try { return await apple.invoke({ method: 'sync_range', arguments: { kind: 'calendar', start, end } }) }
    catch (error) { return { status: 'error', reason: error instanceof Error ? error.message : 'Apple 日程加载失败' } }
  }

  private queryCalendarRange(input) {
    return this.serialize(() => this.businessWorker.call('invoke', { domain: input.domain, method: input.method, arguments: input.arguments, request_id: input.requestId }))
  }

  // Host-only path: never expose an approval callback or prepared snapshot over Typert.
  approvedBillDelete(request, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function') throw new Error('删除需要真实会话的具体单次审批。')
    return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      return this.businessWorker.call('commit_bill_delete', { entry_id: request.id, operation_id: request.operation_id, revision: request.revision, snapshot: request.snapshot })
    })
  }

  // Host-only: prepared snapshots and authorization callbacks never cross Typert.
  prepareLocalDelete(request, authorize) {
    if (typeof authorize !== 'function') throw new Error('无法验证删除授权。')
    return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      return this.businessWorker.call('local_delete_prepare', request)
    })
  }

  commitLocalDelete(request, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function') throw new Error('删除需要真实会话的具体单次审批。')
    return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      return this.businessWorker.call('local_delete_commit', request)
    })
  }

  async prepareApprovedDelete(request, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function') throw new Error('删除需要真实会话的具体单次审批。')
    const { domain, method, arguments: args, operation_id } = request
    if (domain === 'bills' && method === 'delete_ledger') return this.serialize(async () => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      const receipt = await this.businessWorker.call('invoke', { domain, method: 'get_operation', arguments: { operationId: operation_id } })
      if (receipt) {
        const verified = await this.businessWorker.call('verify_bill_delete_replay', { entry_id: args.id, operation_id, ...(args.expectedRevision === undefined ? {} : { expected_revision: args.expectedRevision }) })
        if (authorize() !== true) throw new Error('删除授权已失效。')
        return { kind: 'receipt', request, plan: verified }
      }
      const row = await this.businessWorker.call('invoke', { domain, method: 'get_ledger', arguments: { id: args.id } })
      if (authorize() !== true || !row || row.id !== args.id || !Number.isSafeInteger(row.revision) || row.revision < 1
          || (args.expectedRevision !== undefined && args.expectedRevision !== row.revision)) throw new Error('账单已变化，请刷新后重新确认。')
      const snapshot = createHash('sha256').update(JSON.stringify(row)).digest('hex')
      return { kind: 'bill', request, plan: { id: row.id, snapshot, billSnapshot: row,
        targets: [{ id: row.id, title: billDeleteTitle(row) }] } }
    })
    if (!['tasks', 'calendar'].includes(domain)) throw new Error('未知的删除范围。')
    const task = domain === 'tasks', category = method === 'delete_category', external = method === 'delete_external_todo'
    const targetKey = deleteTargetKey(domain, method)
    const id = args[targetKey]
    const prepare = () => this.serialize(async () => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      if (!category && !external && typeof id === 'string' && id.startsWith('ek:')) {
        const plan = await this.businessWorker.call('source_delete', {domain, uid:id, operation_id, scope:args.scope ?? 'this'})
        return {kind:'eventkit',request,plan}
      }
      const receipt = await this.businessWorker.call('prepare_delete_receipt', request)
      if (receipt) return { kind: 'receipt', request, plan: receipt }
      const row = external ? null : await this.businessWorker.call('invoke', { domain,
        method: category ? 'get_category' : task ? 'get_todo' : 'get_event',
        arguments: { [task ? targetKey : 'id']: id } })
      if (authorize() !== true) throw new Error('删除授权已失效。')
      if (external || (row?.apple && !row.apple.planned)) {
        // The manager must distinguish import unlink from native category deletion first.
        if (category) return { kind: 'apple-category', request }
        const plan = await this.businessWorker.call('prepare_apple_delete', request)
        return { kind: plan.replayed ? 'receipt' : 'apple', request, plan }
      }
      if (task && !category && !row?.apple && row?.category_id && ['', 'briefing'].includes(row.source_type ?? '')) {
        const list = await this.businessWorker.call('invoke', { domain, method: 'get_category', arguments: { category_id: row.category_id } })
        if (authorize() !== true) throw new Error('删除授权已失效。')
        if (list?.apple && !list.apple.planned && list.apple.can_modify) return { kind: 'awaiting-task-binding', request }
      }
      if (!task && !category && args.occurrence_on) {
        const plan = await this.businessWorker.call('prepare_local_occurrence_delete', {
          event_id: id, occurrence_on: args.occurrence_on, scope: method === 'exclude_occurrence' ? 'this' : args.scope ?? 'this', operation_id,
        })
        return { kind: plan.replay ? 'receipt' : 'local-occurrence', request, plan }
      }
      const plan = await this.businessWorker.call('local_delete_prepare', {
        domain, target_id: id, operation_id, preserve_children: args.preserve_children ?? false, category,
      })
      return { kind: plan.replay ? 'receipt' : 'local', request, plan }
    })
    let prepared = await prepare()
    if (prepared.kind === 'awaiting-task-binding') {
      const deadline = performance.now() + 6000
      // Release the owner queue so the ordinary reminder sync can finalize its binding.
      while (prepared.kind === 'awaiting-task-binding' && performance.now() < deadline) {
        await wait(250)
        prepared = await prepare()
      }
      if (prepared.kind === 'awaiting-task-binding') throw new Error('这条事务尚未建立 Apple 关联。请等待提醒事项同步完成后重试「删除事务」。')
    }
    if (authorize() !== true) throw new Error('删除授权已失效。')
    if (!['apple', 'apple-category'].includes(prepared.kind)) return prepared
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    if (!apple) throw new Error('请先安装并启用 Apple 同步插件。')
    let live = this.deleteAuthorizers.get(authorize)
    if (!live) { live = () => this.active && authorize() === true; this.deleteAuthorizers.set(authorize, live) }
    // Do not hold the owner queue while the Apple worker calls back into that owner.
    const applePlan = await apple.prepareApprovedDelete({ domain, operation_id,
      ...(category ? { category_id: id } : { local_plan: prepared.plan }) }, live)
    if (authorize() !== true) throw new Error('删除授权已失效。')
    return { kind: applePlan.local_plan?.replayed ? 'receipt' : 'apple', request, plan: applePlan.local_plan, applePlan }
  }

  async commitApprovedDelete(prepared, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function' || authorize() !== true) throw new Error('删除需要真实会话的具体单次审批。')
    const { request, plan } = prepared, { domain, method, arguments: args, operation_id } = request
    if (prepared.kind === 'bill') return this.approvedBillDelete({ id: plan.id, operation_id, revision: plan.billSnapshot.revision, snapshot: plan.billSnapshot }, authorize)
    if (prepared.kind === 'local') return this.commitLocalDelete({ domain, target_id: plan.id, operation_id,
      snapshot: plan.snapshot, preserve_children: args.preserve_children ?? false, category: method === 'delete_category' }, authorize)
    if (prepared.kind === 'local-occurrence') return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      return this.businessWorker.call('commit_local_occurrence_delete', { event_id: plan.id, occurrence_on: plan.occurrence_on,
        scope: plan.scope, operation_id, snapshot: plan.snapshot })
    })
    if (prepared.kind === 'eventkit') return this.serialize(() => {
      if (authorize() !== true) throw new Error('Apple 删除授权已失效。')
      return this.businessWorker.call('source_delete', {domain,uid:plan.id,operation_id,scope:plan.scope,snapshot:plan.snapshot})
    })
    if (prepared.kind !== 'apple') throw new Error('未知的已批准删除。')
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    const live = this.deleteAuthorizers.get(authorize)
    this.deleteAuthorizers.delete(authorize)
    if (!apple || !live || live() !== true) throw new Error('Apple 删除授权已失效。')
    if (prepared.applePlan.mode === 'local-import-unlink') return apple.commitApprovedDelete(prepared.applePlan, live)
    await this.serialize(() => {
      if (live() !== true) throw new Error('Apple 删除授权已失效。')
      return this.businessWorker.call('commit_apple_delete', { ...request, snapshot: plan.snapshot, native_snapshot: prepared.applePlan.native,
        confirmed_intent: { version: 1, plan_fingerprint: prepared.applePlan.plan_fingerprint } })
    })
    if (live() !== true) return { status: 'pending', operation_id, pending: true, message: '删除已排队，但会话授权已失效，尚未继续发送到 Apple。' }
    try {
      return await apple.commitApprovedDelete(prepared.applePlan, live)
    } catch (error) {
      // A short-lived Apple preview may expire while the confirmation is open.
      // The durable outbox already owns this exact approved intent. Only read its state.
      if (!(error instanceof Error) || error.message !== '删除审批无效或已消费。') throw error
      const receipt = await this.serialize(() => this.businessWorker.call('prepare_delete_receipt', {
        ...request, confirmed_fingerprint: prepared.applePlan.plan_fingerprint,
      })).catch(() => null)
      if (receipt?.replayed !== true || receipt.operation_id !== operation_id ||
          receipt.confirmed_fingerprint !== prepared.applePlan.plan_fingerprint) throw error
      if (receipt.state === 'cancelled') throw new Error('此次删除已取消。')
      let status = receipt.state, message
      if (receipt.targetConflict || receipt.state === 'uncertain' || (receipt.has_error && receipt.state !== 'done')) {
        status = 'needs_review'; message = '已保留删除确认，目标或同步结果需要核对。请在 Apple 同步中查看。'
      } else if (receipt.state === 'pending') message = '删除已确认，等待同步。'
      else if (receipt.state === 'sending') message = '删除已确认，正在同步。'
      else if (receipt.state === 'done') message = '删除已完成。'
      else throw error
      this.ctx.logger?.('alcor-organizer').info('本次 Apple 删除未获执行许可，已核实原确认回执 · %s · 操作 %s', status, operation_id)
      return { status, operation_id, pending: receipt.pending, message }
    }
  }

  approvedDeletePeer(request, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function'
        || !['apple_begin_approved_delete', 'apple_finish_approved_delete', 'apple_reset_approved_delete', 'commit_import_category_delete'].includes(request.action)) throw new Error('未知的已批准删除回执。')
    return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除授权已失效。')
      return this.businessWorker.call(request.action, request.input)
    })
  }

  approvedDeletePreparePeer(request, authorize) {
    if (this.ctx.invocation || typeof authorize !== 'function'
        || !['prepare_import_category_delete', 'prepare_apple_delete'].includes(request.action)) throw new Error('未知的删除预览。')
    return this.serialize(() => {
      if (authorize() !== true) throw new Error('删除会话已失效。')
      return this.businessWorker.call(request.action, request.input)
    })
  }

  prepareConfirmedDelete(request) {
    if (this.ctx.invocation || !this.active) throw new Error('已确认操作的续办入口不可用。')
    return this.serialize(() => {
      this.assertActive()
      return this.businessWorker.call('prepare_confirmed_delete', request)
    })
  }

  verifyConfirmedDeleteFinish(request) {
    if (this.ctx.invocation || !this.active) throw new Error('已确认操作的回执入口不可用。')
    return this.serialize(() => {
      this.assertActive()
      return this.businessWorker.call('verify_confirmed_delete_finish', request)
    })
  }

  async prepareApprovedExport(request, authorize) {
    this.assertActive()
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    if (!apple || this.ctx.invocation) throw new Error('Apple 导出审批入口不可用。')
    let live = this.exportAuthorizers.get(authorize)
    if (!live) { live = () => this.active && authorize() === true; this.exportAuthorizers.set(authorize, live) }
    return apple.prepareApprovedExport(request, live)
  }

  async commitApprovedExport(plan, authorize) {
    this.assertActive()
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    if (!apple || this.ctx.invocation) throw new Error('Apple 导出审批入口不可用。')
    const live = this.exportAuthorizers.get(authorize)
    this.exportAuthorizers.delete(authorize)
    if (!live) throw new Error('导出审批无效或已消费。')
    return apple.commitApprovedExport(plan, live)
  }

  @Remote
  async preparePageDelete(request) {
    return this.pageDeletes.preview(this.ctx.invocation, schemas.preparePageDelete[0].parse(request))
  }

  @Remote
  async commitPageDelete(request) {
    return this.pageDeletes.commit(this.ctx.invocation, schemas.commitPageDelete[0].parse(request))
  }

  @Remote
  async cancelPageDelete(request) {
    return this.pageDeletes.cancel(this.ctx.invocation, schemas.cancelPageDelete[0].parse(request))
  }

  private async businessRecords(skipBills = false) {
    const current = await this.businessWorker.call('records', skipBills ? {skip_bills:true} : {})
    const days = new Map()
    for (const [,record] of this.domain.table('records').entries()) if (record.kind === 'briefing') days.set(record.date,record)
    for (const record of current) if (record.kind === 'briefing') days.set(record.date,record)
    return [...current.filter(record => record.kind !== 'briefing'), ...days.values()]
  }

  // Only the live explicit restore call may access these conditional owner methods.
  restoreAppleItem(request, authorize) {
    const apple = appleSyncForAlcor(this.ctx, this.businessWorker)
    if (this.ctx.invocation || !this.active || !apple || typeof authorize !== 'function') throw new Error('本地恢复入口不可用。')
    return apple.restoreItem(request, () => this.active && authorize() === true)
  }

  itemRestorePeer(request, authorize) {
    if (this.ctx.invocation || !this.active || typeof authorize !== 'function'
        || !['apple_capture_item_restore', 'apple_verify_item_restore', 'apple_restore_item'].includes(request.method)
        || !['tasks', 'calendar'].includes(request.domain)) throw new Error('未知的本地恢复调用。')
    return this.serialize(() => {
      if (!this.active || authorize() !== true) throw new Error('本地恢复会话已失效。')
      return this.businessWorker.call('item_restore_peer', request)
    })
  }

  boundConflictPeer(request, authorize) {
    if (this.ctx.invocation || !this.active || typeof authorize !== 'function'
        || !['apple_commit_bound_conflict', 'apple_verify_bound_conflict'].includes(request.method)
        || !['tasks', 'calendar'].includes(request.domain)) throw new Error('未知的具体冲突调用。')
    return this.serialize(() => {
      if (!this.active || authorize() !== true) throw new Error('冲突处理会话已失效。')
      return this.businessWorker.call('bound_conflict_peer', request)
    })
  }

  applePeer(request) {
    return this.serialize(() => this.businessWorker.call('apple_peer', request))
  }

  @Remote
  async read(request) {
    const call = this.ctx.invocation
    if (call && (call.peer?.principal?.kind!=='owner' || call.signal.aborted || call.peer.signal.aborted))
      throw Error('仅本机所有者能访问账单。')
    const {skipBills} = schemas.read[0].parse(request); this.assertActive()
    const owned = new Set([...this.domain.table('schedules').keys()])
    const schedules = (await this.ctx.schedule.catalog()).filter(entry => owned.has(entry.id)).map(entry => this.nativeSchedule(entry))
    return { records: await this.businessRecords(skipBills), jobs: [], schedules }
  }

  @Remote
  async write(request) {
    const call = this.ctx.invocation
    if (request?.record?.kind==='bill' && call && (call.peer?.principal?.kind!=='owner' || call.signal.aborted || call.peer.signal.aborted))
      throw Error('仅本机所有者能访问账单。')
    const input = schemas.write[0].parse(request)
    if (input.record.kind === 'briefing') throw new Error('简报通过生成入口保存，不能伪造来源。')
    return this.serialize(() => this.businessWorker.call('write', { record: input.record, expected_revision: input.expectedRevision }))
  }

  @Remote
  async archive(request) {
    const call = this.ctx.invocation
    if (call && (call.peer?.principal?.kind!=='owner' || call.signal.aborted || call.peer.signal.aborted))
      throw Error('仅本机所有者能访问账单。')
    const input = schemas.archive[0].parse(request)
    if (!this.domain.table('records').get(input.id) || this.domain.table('records').get(input.id).kind !== 'briefing') {
      return this.serialize(() => this.businessWorker.call('archive', { record_id: input.id, expected_revision: input.expectedRevision, archived: input.archived }))
    }
    return this.serialize(() => this.domain.table('records').update(input.id, current => {
      if (current.revision !== input.expectedRevision) throw new Error('记录已变化，请刷新后重试。')
      return { ...current, archived: input.archived, revision: current.revision + 1, updatedAt: new Date().toISOString() }
    }))
  }

  @Remote
  async briefing(request) {
    const input = schemas.briefing[0].parse(request)
    return this.serialize(async () => {
      const table = this.domain.table('records')
      const existing = table.get(input.requestId)
      if (existing) {
        if (existing.kind !== 'briefing') throw new Error('操作标识已被占用。')
        if (existing.date !== input.date || existing.notes !== input.notes) throw new Error('同一操作标识不能用于不同简报。')
        return existing
      }
      const now = new Date().toISOString()
      const record = buildBriefing([], input.date, input.notes, now)
      return this.businessWorker.call('local_briefing', { record, request_id: input.requestId })
    })
  }

  async legacySchoolCourseScope(accountId) {
    const sources = await this.businessWorker.call('source_settings')
    const ids = sources.find(row => row.source === 'elearning' && row.accountId === accountId)?.arguments?.course_ids
    return Array.isArray(ids) && ids.length ? ids : undefined
  }

  private async briefingCatalog() {
    const preferences = await this.businessWorker.call('source_settings')
    const legacyPolicy = this.ctx.get('alcorElearning')?.briefingProvider
      ? (await this.businessWorker.call('invoke',{domain:'briefing',method:'get_preferences',arguments:{}})).elearning_policy
      : undefined
    return discoverBriefingSources(this.ctx,{preferences,legacyPolicy})
  }

  private async effectiveSources(localOnly = false) {
    const [preferences, catalog, groups] = await Promise.all([
      this.businessWorker.call('source_settings'),
      localOnly ? { sources: localBriefingSources(), providers: [] } : this.briefingCatalog(),
      this.businessWorker.call('source_group_settings'),
    ])
    return effectiveBriefingSources(preferences, catalog.sources, groups, catalog.providers)
  }

  async localBriefingSources() {
    return this.effectiveSources(true)
  }

  private briefingAuthorization(sources) {
    const localOnly = sources.every(source => source.accountId === 'local' && localBriefingSources().some(local => local.source === source.source) && !source.tool && !source.method)
    return async () => {
      this.assertActive()
      const allowed = await this.effectiveSources(localOnly)
      for (const source of sources) if (!allowed.some(saved => saved.source === source.source && saved.accountId === source.accountId && saved.tool === source.tool && saved.method === source.method && isDeepStrictEqual(saved.arguments,source.arguments))) throw new Error('来源已关闭、账号或范围已变化，请检查简报来源开关与插件设置。')
    }
  }

  @Remote
  async startBriefing(request) {
    const input = schemas.startBriefing[0].parse(request)
    this.assertActive()
    let parent
    if (input.parentSessionId) {
      const found = await this.ctx.sessionController.resolveAgent(input.parentSessionId)
      if ('error' in found) throw new Error('发起会话无法读取，请刷新后重试。')
      parent = found.agent
    }
    const sources = input.sources ?? await this.effectiveSources()
    return this.briefingGenerator.start({ record: {...buildBriefing([], input.date, input.notes, new Date().toISOString()), ...(input.focus ? {focus:input.focus} : {})}, requestId: input.requestId,
      parent, workspaceId: input.workspaceId, sources, trigger:input.trigger, authorize: this.briefingAuthorization(sources) })
  }

  @Remote
  async generateBriefing(request) {
    const input = schemas.generateBriefing[0].parse(request)
    await this.startBriefing(input)
    return this.briefingGenerator.wait(input.requestId)
  }

  private briefingPushPreferences(request, includePreferences) {
    const { selection, preferences } = includePreferences ? briefingGenerationSettings.parse(request) : { ...briefingPushSettings.parse(request), preferences: undefined }
    const call = this.ctx.invocation
    if (call?.peer?.principal?.kind !== 'owner' || call.signal.aborted || call.peer.signal.aborted) {
      throw new Error('仅 DSH 客户端所有者可设置简报推送。')
    }
    return this.serialize(async () => {
      call.signal.throwIfAborted()
      call.peer.signal.throwIfAborted()
      const channels = this.ctx.get('dshMessageChannels')
      const supportsBriefing = typeof channels?.sendOwnerBriefing === 'function'
      if (selection && !supportsBriefing) throw new Error('请先安装或更新信息通道插件，以发送简报正文。')
      const target = selection && channels?.ownerReminderTarget?.(selection.channel)
      if (selection && target?.grant !== selection.grant) throw new Error('通道授权已变化，请重新选择。')
      if (selection !== undefined) this.briefingPushRevision = Symbol()
      const result = await this.businessWorker.call('briefing_push_settings', { include_preferences: includePreferences, preferences,
        ...(selection === undefined ? {} : { value: selection ? { channel: selection.channel, target } : null }) })
      const saved = includePreferences ? result.push : result
      const grants = Object.fromEntries(briefingPushChannel.options.map(channel => [channel, supportsBriefing ? channels.ownerReminderTarget?.(channel)?.grant ?? null : null]))
      return { channel: saved?.channel ?? null, grants, ...(channels && !supportsBriefing ? { requiresChannelUpdate: true } : {}),
        ...(supportsBriefing && saved && saved.target.grant !== grants[saved.channel] ? { revoked: true } : {}),
        ...(includePreferences ? { preferences: result.preferences } : {}) }
    })
  }

  // The tool supplies a live owner-turn check, not a caller-controlled recipient or grant.
  briefingPushForAgent(request, authorize: () => boolean) {
    const { channel } = agentBriefingPush.parse(request)
    return this.serialize(async () => {
      if (!authorize()) throw new Error('仅主人在桌面主对话中可设置简报推送。')
      const channels = this.ctx.get('dshMessageChannels')
      const supportsBriefing = typeof channels?.sendOwnerBriefing === 'function'
      if (channel && !supportsBriefing) throw new Error('请先安装或更新信息通道插件，以发送简报正文。')
      const target = channel && channels?.ownerReminderTarget?.(channel)
      if (channel && !target) throw new Error('所选通道未绑定主人或未授权发送。')
      if (channel !== undefined) this.briefingPushRevision = Symbol()
      const saved = await this.businessWorker.call('briefing_push_settings',
        channel === undefined ? {} : { value: channel ? { channel, target } : null })
      const current = saved && channels?.ownerReminderTarget?.(saved.channel)
      return { channel: saved?.channel ?? null, ...(channels && !supportsBriefing ? { requiresChannelUpdate: true } : {}),
        ...(supportsBriefing && saved && current?.grant !== saved.target.grant ? { revoked: true } : {}) }
    })
  }

  // Host-only: the public briefing RPC's trigger is a placement hint, not send authority.
  async generateScheduledBriefing(request, messageIds: readonly string[]) {
    const record = await this.generateBriefing(request)
    if (!record.body.trim()) return record
    try {
      const delivery = await this.serialize(async () => {
        const saved = await this.businessWorker.call('briefing_push_settings')
        const channels = this.ctx.get('dshMessageChannels')
        if (!saved || !channels?.sendOwnerBriefing || !messageIds.length) return
        // Schedule change notices use the same source kind, but have no delivery receipt.
        const tasks = await this.ctx.schedule.catalog()
        if (!tasks.some(({ lastDelivery }) => lastDelivery && lastDelivery.targetSessionId === request.parentSessionId
            && messageIds.includes(lastDelivery.messageId))) return
        const target = channels.ownerReminderTarget?.(saved.channel)
        if (target?.grant !== saved.target.grant || target?.account !== saved.target.account || target?.owner !== saved.target.owner) return
        if (!await this.businessWorker.call('claim_briefing_push', { date: record.date, request_id: request.requestId })) return
        // Re-enabling a channel must not resume a document that was already stopped.
        const revision = this.briefingPushRevision
        const stillEnabled = () => this.active && revision === this.briefingPushRevision && this.ctx.get('dshMessageChannels') === channels
        return { channels, ...saved, stillEnabled }
      })
      if (delivery?.stillEnabled()) {
        const outcome = await delivery.channels.sendOwnerBriefing(delivery.channel, delivery.target, record.body, request.requestId, delivery.stillEnabled)
        if (outcome.delivery !== 'sent') {
          const progress = outcome.totalParts ? `（确认 ${outcome.deliveredParts}/${outcome.totalParts} 段）` : ''
          this.ctx.logger('alcor-briefing').warn(`简报已保存，但通道未确认完整送达${progress}，不会自动重发。`)
        }
      }
    } catch {
      this.ctx.logger('alcor-briefing').warn('简报已保存，但通道推送未能完成。')
    }
    return record
  }

  @Remote
  async resumeBriefing(request) {
    const { requestId } = schemas.resumeBriefing[0].parse(request)
    const run = await this.businessWorker.call('briefing_run', { method: 'get', request_id: requestId })
    return this.briefingGenerator.resume(requestId, this.briefingAuthorization(run.sources))
  }

  @Remote
  async briefingConversation(request) {
    const input = schemas.briefingConversation[0].parse(request)
    return this.serialize(async () => {
      const preferences = await this.businessWorker.call('invoke', { domain: 'briefing', method: 'get_preferences', arguments: {} })
      if (preferences.task_target !== 'new_once') throw new Error('执行位置已更改，请重新生成简报。')
      const registry = this.ctx.workspaceRegistry
      const workspaceId = preferences.task_workspace_id || input.workspaceId || registry.list()[0]?.id
      const workspace = workspaceId ? registry.get(workspaceId) : undefined
      if (workspaceId && !workspace) throw new Error('关联工作区不可用，请重新选择。')
      const binding = await this.businessWorker.call('briefing_run', { method: 'session' })
      if (binding && binding.workspaceId === (workspaceId || '') && !registry.archivedSessionIds.includes(binding.sessionId) && workspace?.sessionIds.includes(binding.sessionId)) {
        const found = await this.ctx.sessionController.resolveAgent(binding.sessionId)
        if ('error' in found && found.error.code !== 'session/not-found') throw new Error('简报会话暂时不可用，请稍后重试。')
        if (!('error' in found) && this.ctx.agentPresets.presetForSession(found.agent.session) === 'alcor') return { sessionId: binding.sessionId }
      }
      const created = await this.ctx.sessionController.create({ agentPreset: 'alcor', ...(workspaceId ? { workspaceId } : {}) })
      await this.ctx.sessionController.rename({ sessionId: created.sessionId, title: '生成/更新简报' })
      const placed = registry.list().find(item => item.sessionIds.includes(created.sessionId))
      await this.businessWorker.call('briefing_run', { method: 'session', binding: { sessionId: created.sessionId, workspaceId: placed?.id || workspaceId || '' } })
      return { sessionId: created.sessionId }
    })
  }

  @Remote
  async briefingRuns(request) {
    const input = schemas.briefingRuns[0].parse(request)
    this.assertActive()
    return this.businessWorker.call('briefing_run', { method: 'history', ...input })
  }

  @Remote
  async automation(request) {
    const input = schemas.automation[0].parse(request)
    try {
      const result = await this.executeAutomation(input)
      if (result?.code) reportHostFailure(this.ctx, 'automation', 'automation.' + input.action, result, '调度服务返回失败回执。')
      return result
    } catch (error) {
      const known = [automationDeleteUnavailable, '只能读取 Alcor 自动化。', '只能管理 Alcor 自动化。']
      reportHostFailure(this.ctx, 'automation', 'automation.' + input.action, error, known.includes(error.message) ? error.message : '调度服务未完成该操作。')
      throw error
    }
  }

  private async executeAutomation(input) {
    this.assertActive()
    if (development && !devPolicy().schedules && (input.action === 'create' || input.request?.patch?.active === true)) {
      throw Error('开发环境已关闭定时任务，请手动运行或在设置中启用。')
    }
    if (input.action === 'deleteInactive' || (input.action === 'edit' && input.request.action === 'delete')) {
      throw new Error(automationDeleteUnavailable)
    }
    if (input.action === 'catalog') {
      const owned = new Set([...this.domain.table('schedules').keys()])
      return (await this.ctx.schedule.catalog()).filter(entry => input.scope === 'all' || owned.has(entry.id))
        .map(entry => ({ ...entry, sourceLabel: owned.has(entry.id) ? 'Alcor' : 'DSH' }))
    }
    if (input.action === 'history') {
      if (input.scope === 'alcor' && !this.domain.table('schedules').get(input.request.id)) throw new Error('只能读取 Alcor 自动化。')
      return this.ctx.schedule.history(input.request)
    }
    return this.serialize(async () => {
      if (input.action === 'create') {
        if (input.scope === 'all') return this.ctx.schedule.create(input.request)
        const entry = await this.ctx.schedule.create({ ...input.request, target: alcorTarget(input.request.target, undefined) })
        try {
          this.assertActive()
          await this.domain.table('schedules').put(entry.id, { id: entry.id })
        } catch (error) {
          await this.ctx.schedule.edit({ id: entry.id, action: 'update', patch: { active: false } })
          throw error
        }
        return entry
      }
      const owned = this.domain.table('schedules').get(input.request.id)
      if (input.scope === 'alcor' && !owned) throw new Error('只能管理 Alcor 自动化。')
      if (input.action === 'run') return this.ctx.schedule.run(input.request)
      let change = input.request
      if (owned && change.action === 'update' && change.patch.target) {
        const current = await this.ctx.schedule.view({ id: change.id })
        if ('code' in current) return current
        change = { ...change, patch: { ...change.patch, target: alcorTarget(change.patch.target, current) } }
      }
      const result = await this.ctx.schedule.edit(change)
      return result
    })
  }

  // Public view/history do not reveal pendingDelivery; no host outcome proves deletion is safe.
  approvedAutomationDelete(_request, _authorize, _signal, _actorSessionId?) {
    throw new Error(automationDeleteUnavailable)
  }

  async taskReview() {
    this.assertActive()
    const records = await this.businessRecords(true)
    const tasks = records.filter(item => item.kind === 'task' && !item.archived)
    return { open: tasks.filter(item => item.status !== 'done').map(item => ({ title: item.title, due: item.due, details: item.details })), completed: tasks.filter(item => item.status === 'done').length }
  }

  @Remote
  async createSchedule(request) {
    const input = schemas.createSchedule[0].parse(request)
    const timing = input.timing.kind === 'daily' ? { kind: 'daily', daily: { time: input.timing.time, time_zone: input.timing.timeZone } } : input.timing
    return this.nativeSchedule(await this.automation({ scope: 'alcor', action: 'create', request: { title: input.title, prompt: input.prompt, timing } }))
  }

  @Remote
  async editSchedule(request) {
    const input = schemas.editSchedule[0].parse(request)
    const result = await this.automation({ scope: 'alcor', action: input.action === 'run' ? 'run' : 'edit', request: input.action === 'run' ? { id: input.id } : input.action === 'delete'
      ? { id: input.id, action: 'delete', expectedUpdatedAt: input.expectedUpdatedAt }
      : { id: input.id, action: 'update', patch: { active: input.action === 'resume' }, expectedUpdatedAt: input.expectedUpdatedAt } })
    if ('code' in result) throw new Error('任务已变化或不可执行，请刷新后重试。')
    return true
  }
}
