import { toolSchema } from '../../dsh-alcor-plugin-information/src/host-tools.js'
import { mailDenied, accountsForService, mailPolicy, sample, secondSample } from './dev-mail.js'
import { replayMailShape } from './replay.js'
import { checkMessages } from './check-status.js'
import { randomUUID } from 'node:crypto'
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { readRoutes, saveRoutes, routedAccounts } from './network.js'
import { credential, schemas } from './remote.js'

export const mailKey = credentialKey('alcor-email', 'accounts')

const accountCalls = new Set(['mcp__email__get_cursors', 'mcp__email__fetch_messages', 'mcp__email__list_folders', 'mcp__email__test_connection', 'mcp__email__download_attachment', 'mcp__email__send_email'])
function accountDenied(execution, record) {
  const denied = mailDenied(execution, record?.payload?.accounts ?? [])
  if (denied) return denied
  if (!accountCalls.has(execution.name)) return
  const args = execution.arguments
  const id = args?.account_id ?? args?.payload?.id
  if (!record?.payload?.accounts?.some(account => account.id === id && account.enabled)) return '邮箱未开启或已移除，请在Alcor 邮箱设置中开启。'
}

export default class MailConnection extends Service {
  static inject = ['credentials', 'authorization', 'tools']
  static Config = z.object({ command: z.string().required(), args: z.array(z.string()).default([]), cwd: z.string().required(), dataDir: z.string().required() })
  constructor(ctx, config) {
    super(ctx, 'alcorMailConnection')
    this.config = config; this.generation = 0; this.active = null; this.pending = Promise.resolve(); this.updates = Promise.resolve(); this.closed = false
    this.pageRevisions = new Map()
    this.messageRefs = new Map()
  }
  async [Service.init]() {
    if (!mailPolicy()) this.ctx.authorization.registerFlow({ key: mailKey, label: '邮件账号', methods: [{ id: 'settings', label: '邮箱与授权码' }], async run(session) {
      const value = await session.prompt({ kind: 'secret', message: '邮件账号设置' })
      await session.commit({ kind: 'grant', payload: credential.parse(JSON.parse(value)) })
    } })
    this.ctx.on('tools/pre-execute', async (execution, next) => {
      const decision = await next()
      if (!execution.name.startsWith('mcp__email__')) return decision
      const generation = this.generation
      const record = await this.ctx.credentials.readRecord(mailKey)
      const expected = this.pageRevisions.get(execution.callId)
      if (generation !== this.generation || expected !== undefined && expected !== generation || !this.active || JSON.stringify(record) !== this.active) return { kind: 'deny', reason: '邮箱未开启、凭据已变化或连接未就绪。' }
      if (execution.name === 'mcp__email__send_email' && expected === undefined &&
          (execution.arguments?.attachments || execution.arguments?.in_reply_to || execution.arguments?.thread_root)) {
        return { kind: 'deny', reason: '带附件或关联原文的邮件请在编辑器核对后发送。' }
      }
      const reason = accountDenied(execution, record)
      return reason ? { kind: 'deny', reason } : decision
    })
    this.ctx.tools.guard(execution => !execution.name.startsWith('mcp__email__') ? undefined : !this.active ? '邮箱未开启、凭据已变化或连接未就绪。' : accountDenied(execution, JSON.parse(this.active)))
    this.ctx.on('credentials/record-updated', key => { if (key === mailKey) return this.refresh() })
    this.ctx.effect(() => async () => { this.closed = true; this.generation++; this.active = null; await this.pending; await this.connection?.dispose() })
    await this.refresh().catch(() => undefined)
  }
  mockBriefing() {
    return mailPolicy()?.email === 'mock' ? {source:'email',accountId:sample.id,label:'DEV · 模拟邮箱',
      tool:'mcp__email__fetch_messages',method:'fetch_messages',arguments:{account_id:sample.id}} : null
  }
  rememberInbox(mailbox, result) {
    if (this.closed) return
    const refs = new Map()
    for (const row of result.items || []) {
      if (!row.source_id || row.source_id === 'dev-mail-replay') continue
      refs.set(row.source_id, {
        source:'email', mailbox, account_id:result.sourceAccount || mailbox,
        source_id:row.source_id, thread_id:row.thread_id || '',
        title:row.title.slice(0,500) || '邮件', occurred_at:row.occurred_at,
      })
    }
    this.messageRefs.set(mailbox, refs)
  }
  async reference(mailbox, revision, sourceId) {
    const state = await this.state()
    const ref = this.messageRefs.get(mailbox)?.get(sourceId)
    if (this.closed || !ref || !state.connected || this.generation !== revision || state.revision !== revision ||
        !state.accounts.some(account => account.id === mailbox && account.enabled)) throw Error('邮件来源已变化，请刷新收件箱后重试。')
    return ref
  }
  loadPreview(data) {
    if (this.closed || mailPolicy()?.email !== 'mock') throw Error('仅限开发版模拟邮箱。')
    this.preview = data === null ? null : replayMailShape(data)
  }
  devRefresh() { return this.refresh() }
  refresh() {
    this.messageRefs.clear()
    this.preview = null
    this.hasMailbox = false
    const generation = ++this.generation
    this.active = null
    const operation = this.pending.then(async () => {
      await this.connection?.dispose(); this.connection = null
      if (this.closed || generation !== this.generation) return
      if (mailPolicy()?.email === 'mock' || this.config.command === 'unavailable') return
      const record = await this.ctx.credentials.readRecord(mailKey)
      if (!record) return
      const parsed = record.kind === 'grant' && credential.safeParse(record.payload)
      if (!parsed?.success) throw new Error('邮箱凭据格式无效。')
      const accounts = accountsForService(parsed.data.accounts, mailPolicy()).filter(row => row.enabled)
      if (!accounts.length || this.closed || generation !== this.generation) return
      const routes = await readRoutes(this.config.dataDir)
      if (this.closed || generation !== this.generation) return
      this.hasMailbox = true
      this.connection = this.ctx.inject(['tools'], async inner => {
        await McpClient.apply(inner, McpClient.Config({ transport: 'stdio', serverName: 'email', command: this.config.command,
          args: [...this.config.args, '--data-dir', this.config.dataDir, '--dsh-credentials'], cwd: this.config.cwd,
          env: { ALCOR_EMAIL_CREDENTIAL: JSON.stringify({accounts:routedAccounts(accounts,routes)}) }, toolCallTimeoutMs: 120000, failOnStartupError: true }))
      })
      await this.connection.await()
      if (!this.closed && generation === this.generation) this.active = JSON.stringify(record)
    })
    this.pending = operation.catch(() => { this.ctx.logger.warn('邮件连接未就绪，请检查插件设置。') })
    return operation
  }
  visible() {
    return !this.closed && (mailPolicy()?.email === 'mock' || this.hasMailbox === true)
  }
  async state() {
    if (mailPolicy()?.email === 'mock') return {installed:true,configured:true,connected:true,writable:false,revision:this.generation,accounts:[sample,secondSample]}
    const info = await this.ctx.credentials.describeRecord(mailKey)
    const record = await this.ctx.credentials.readRecord(mailKey)
    const parsed = record?.kind === 'grant' && credential.safeParse(record.payload)
    const installed = this.config.command !== 'unavailable'
    return { installed, configured: !!parsed?.success, connected: !!this.active, writable: installed && info.writable, revision: this.generation,
      accounts: parsed?.success ? accountsForService(parsed.data.accounts,mailPolicy()).map(({ password, ...row }) => row) : [] }
  }
  update(work) {
    const result = this.updates.then(work)
    this.updates = result.catch(() => undefined)
    return result
  }
  async current(expectedRevision) {
    if (this.closed || expectedRevision !== this.generation) throw new Error('邮箱设置已变化，请刷新后重试。')
    if (mailPolicy()?.email === 'mock') throw Error('模拟邮箱不可更改真实账号。')
    if (this.config.command === 'unavailable') throw Error('当前平台的内置邮件组件不可用。')
    const record = await this.ctx.credentials.readRecord(mailKey)
    return record ? credential.parse(record.payload).accounts : []
  }
  save(request) {
    const input = schemas.save[0].parse(request)
    return this.update(async () => {
      const accounts = await this.current(input.expectedRevision)
      const existing = input.account.id && accounts.find(row => row.id === input.account.id)
      if (input.account.id && !existing) throw new Error('邮箱已移除，请刷新后重试。')
      const next = { ...existing, ...input.account, id: existing?.id ?? randomUUID(), password: input.account.password || existing?.password || '' }
      const value = credential.parse({ accounts: [...accounts.filter(row => row.id !== next.id), next] })
      const identity = row => [row.host.toLowerCase(), row.user.toLowerCase(), row.port, row.folder].join('|')
      if (new Set(value.accounts.map(identity)).size !== value.accounts.length) throw new Error('此邮箱与文件夹已添加。')
      await this.ctx.authorization.begin({ key: mailKey, interaction: { notify() {}, prompt: async () => JSON.stringify(value) } })
      await this.pending
      return this.state()
    })
  }
  remove(request) {
    const input = schemas.removeAccount[0].parse(request)
    return this.update(async () => {
      const accounts = await this.current(input.expectedRevision)
      if (!accountsForService(accounts,mailPolicy()).some(row => row.id === input.id)) throw new Error('邮箱已移除，请刷新后重试。')
      const remaining = accounts.filter(row => row.id !== input.id)
      this.ctx.authorization.cancel(mailKey)
      if (remaining.length) await this.ctx.authorization.begin({ key: mailKey, interaction: { notify() {}, prompt: async () => JSON.stringify({ accounts: remaining }) } })
      else await this.ctx.credentials.deleteRecord(mailKey)
      await this.pending
      return this.state()
    })
  }
  async network() {
    const {accounts,revision}=await this.state()
    const saved=await readRoutes(this.config.dataDir)
    if (this.closed || revision!==this.generation) throw Error('邮箱已变化，请刷新设置。')
    return {revision, accounts:accounts.map(({id,user,folder,enabled})=>({id,user,folder,enabled})),
      routes:saved.filter(route=>accounts.some(row=>row.id===route.id))}
  }
  saveNetwork(request) {
    const {expectedRevision,routes}=schemas.saveNetwork[0].parse(request)
    return this.update(async()=>{
      const state=await this.network()
      if (state.revision!==expectedRevision) throw Error('邮箱已变化，请刷新设置。')
      await saveRoutes(this.config.dataDir,state.accounts,routes)
      try { await this.refresh() }
      catch { throw Error('分流已保存，但邮件服务启动失败。请重新读取设置并重试。') }
      return this.network()
    })
  }
  async check(request) {
    const { id } = schemas.check[0].parse(request)
    if (!this.active) return { status: 'disconnected' }
    const generation = this.generation
    const signal = AbortSignal.timeout(35000)
    try {
      const batch = await this.ctx.tools.execute({ signal, calls: [{ type: 'tool-call', id: randomUUID(), name: 'mcp__email__test_connection', arguments: JSON.stringify({ payload: { id } }) }] })
      if (generation !== this.generation || !this.active) return { status: 'disconnected' }
      if (signal.aborted) return { status: 'query_failed', code: 'timeout' }
      const result = batch.results[0]?.result
      const value = result?.value?.structuredContent?.value
      const smtp = value?.smtp ? {smtp:value.smtp} : {}
      if (!result?.isError && value?.connected === true && value?.folder_accessible === true) return { status: 'ready', ...smtp }
      const code = value?.connected === true && value?.folder_accessible === false ? 'folder_denied' : Object.hasOwn(checkMessages, value?.error_code) ? value.error_code : 'query_failed'
      return { status: 'query_failed', code, ...smtp }
    } catch (error) {
      if (generation !== this.generation || !this.active) return { status: 'disconnected' }
      return { status: 'query_failed', code: signal.aborted || error?.name === 'TimeoutError' ? 'timeout' : 'query_failed' }
    }
  }
  async pageCall(name, args, signal, expectedRevision) {
    if (mailPolicy()?.email === 'mock') {
      if (name === 'fetch_messages' && args.account_id === secondSample.id && args.limit === 50 && !args.since && !args.until) {
        const now = Date.now()
        const note = (id,title,body,minutes,extra={}) => ({
          source_id:'<dev-'+id+'@example.invalid>',sender:'林然',sender_email:'lin@example.invalid',title,snippet:body,
          occurred_at:new Date(now-minutes*60000).toISOString(),payload:{body,unread:true,attachments:[]},...extra,
        })
        return {items:[
          note('first','课程报告','请周五前确认提交计划。',360),
          note('invoice','电子发票已开具','合成电子发票，票款 73 元。',100,{sender:'铁路出行',sender_email:'no-reply@example.invalid'}),
          note('later','回复：课程报告','请回复邮件，并附上 PDF 报告。',75,{thread_id:'<dev-first@example.invalid>'}),
          note('meeting','周二复盘时间调整','周二复盘提前到 09:00，请今天 18:00 前确认能否参加。',30)
        ]}
      }
      if (name !== 'fetch_messages' || args.account_id !== sample.id) throw Error('模拟邮箱不会访问或发送真实邮件。')
      // Only a local inbox request sees the sample. Briefing and background calls stay synthetic.
      if (this.preview && args.limit === 50 && !args.since && !args.until) return {items:[this.preview]}
      const time = args.until ? new Date(Date.parse(args.until)-1000) : new Date()
      const day = time.toISOString().slice(0,10)
      if (args.since && time.getTime()<Date.parse(args.since)) return {items:[]}
      return {items:[{source_id:'dev-message-'+day,sender:'开发组',sender_email:'test@example.invalid',
        title:'DEV · 会议提醒',snippet:'周二 9:00 复盘',occurred_at:time.toISOString(),payload:{body:'周二 9:00 复盘。这是一封本地模拟邮件。',attachments:[]}}]}
    }
    const { accounts, connected, revision } = await this.state()
    if (!connected || !accounts.some(row => row.enabled && row.id === args.account_id)) throw new Error('邮箱未开启或连接未就绪。')
    if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('邮箱设置已变化，请刷新后重试。')
    signal.throwIfAborted()
    if (name==='fetch_messages') {
      // The released 0.3.1 runtime and the newer frozen server both identify
      // as MCP 1.1.0. Only the live tool schema distinguishes a bounded inbox.
      if (!Number.isInteger(args.limit) || args.limit<1 || args.limit>50) throw Error('收件箱每次最多读取 50 封邮件。')
      const schema = toolSchema(this.ctx.tools, 'mcp__email__fetch_messages')
      if (schema?.parameters?.properties?.limit?.type!=='integer') return {requiresUpdate:true}
    }
    if (name === 'send_email' && (args.attachments?.length || args.in_reply_to)) {
      const properties = toolSchema(this.ctx.tools, 'mcp__email__send_email')?.parameters?.properties
      if ((args.attachments?.length && !properties?.attachments) || (args.in_reply_to && !properties?.in_reply_to))
        throw Error('邮件服务尚不支持所选附件或关联回复，未发送。请先更新内置组件。')
      const root = this.messageRefs.get(args.account_id)?.get(args.in_reply_to)?.thread_id
      if (properties?.thread_root && root && /^<[^\s<>\x00-\x1f\x7f]{1,900}>$/.test(root)) {
        args = {...args, thread_root:root}
      }
    }
    const id = randomUUID()
    this.pageRevisions.set(id, revision)
    let result
    try {
      const batch = await this.ctx.tools.execute({ signal, calls: [{
        type: 'tool-call', id, name: 'mcp__email__' + name, arguments: JSON.stringify(args),
      }] })
      result = batch.results[0]?.result
    } catch {
      if (name === 'send_email') return
      throw new Error('邮箱操作未完成，请检查连接后重试。')
    } finally { this.pageRevisions.delete(id) }
    const value = result?.value?.structuredContent?.value
    if (!result?.isError && value) return value
    let code
    try { code = JSON.parse(result?.error?.message).error_code } catch {}
    if (code === 'proxy_failed') throw Error(checkMessages.proxy_failed)
    if (name === 'send_email') {
      if (['smtp_auth_failed','smtp_connection_failed','smtp_rejected','smtp_unconfigured','invalid_message'].includes(code)) {
        throw new Error('SMTP 未接收本次提交，请核对发信设置、邮箱和收件地址。')
      }
      return
    }
    throw new Error('邮箱操作未完成，请检查连接和邮箱权限。')
  }
}
