import { MemoryChannel } from './peer-memory.js'
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { MergePreview, compareInvite } from './peer-preview.js'
import { hostname, networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
import * as grants from './peer-grants.js'
import { addressHasRelay, addressHasRoute, addressId, knowledgeHistoryBlocked, openPeerNetwork } from './peer-network.js'
import { peerControl, originalDomains, peerDomains, signedRoster, invitation, wireRequest } from './peer-schema.js'

const edPrivate = Buffer.from('302e020100300506032b657004220420', 'hex')
const edPublic = Buffer.from('302a300506032b6570032100', 'hex')
const bytes = text => Buffer.from(text, 'utf8')
const deny = () => { throw new Error('设备、数据范围或邀请未经授权。') }
const subset = (values, allowed) => values.every(value => allowed.includes(value))
const all = { domains:peerDomains, write:true }
const scopeOf = ({domains,write}) => ({domains,write})
const loggedActions = new Set(['start','pause','address','approve','reject','grant','revoke','resolve','sync'])
const modeNames = new Map([['network','局域网 / 私网'],['iroh','自动连接'],['relay','仅中继']])
const routeNames = new Map([['network','局域网 / 私网'],['direct','直连'],['relay','中继']])
const domainNames = { bills:'账单', tasks:'事务', calendar:'日程', knowledge:'知识库' }
const failureReasons = new Map([
  ['EADDRINUSE','端口已被占用'], ['ETIMEDOUT','连接超时'], ['ECONNREFUSED','对端未接受连接'],
  ['ECONNRESET','连接已中断'], ['ENETUNREACH','网络不可达'], ['EHOSTUNREACH','对端不可达'],
  ['同步连接超时。','连接超时'], ['对端拒绝了同步请求。','对端拒绝请求，请检查配对和授权'],
  ['没有可用的直连地址或中继。','没有可用的直连地址或中继'],
  ['对方的连接地址没有可用的中继。','对端没有可用中继，请更新连接地址'],
  ['设备、数据范围或邀请未经授权。','设备、数据范围或邀请未经授权'],
  ['中继尚未就绪，请连接中继后再生成邀请。','中继尚未就绪'],
  [knowledgeHistoryBlocked, knowledgeHistoryBlocked],
])
function syncFailure(error, fallback) {
  const system = failureReasons.has(error?.code) ? error.code : 'PEER_SYNC_FAILED'
  // Match known literals; a remote response or native exception may contain private data.
  return { code:system, reason:failureReasons.get(error?.code) ?? failureReasons.get(error?.message) ?? fallback }
}

export function peerCredentialKey(host, directory) {
  const fingerprint = createHash('sha256').update(JSON.stringify([host, directory])).digest('hex')
  // Keep existing valid names; every DSH credential segment must start with a letter.
  return 'alcor-peer/' + (/^[0-9]/.test(fingerprint) ? 'd-' + fingerprint : fingerprint)
}
export function peerStorage(host, directory, development) {
  // The old roster contains incompatible signed addresses. Do not rewrite or resume it in Dev.
  const file = join(directory, development ? 'peer-devices-dev.sqlite3' : 'peer-devices.sqlite3')
  return {file, key:peerCredentialKey(host, development ? file : directory)}
}
function allowed(request, limit) {
  return subset(request.domains, limit.domains) && (!request.write || limit.write)
}
// Keep every valid bind available under connection settings; only suggest a private device network.
export function localNetwork(interfaces = networkInterfaces()) {
  const addresses = new Set()
  let tail, lan, localV6
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const {address, internal} of entries || []) {
      if (internal || !isIP(address) || address.includes('%')) continue
      addresses.add(address)
      if (/^(docker|veth|br-|virbr|bridge|vEthernet|VMware|VirtualBox|vboxnet)/i.test(name)) continue
      const [first, second] = address.split('.').map(Number)
      if (/^(tailscale|utun)/i.test(name) && first === 100 && second >= 64 && second <= 127) tail ??= address
      else if (first === 10 || (first === 192 && second === 168) || (first === 172 && second >= 16 && second <= 31)) lan ??= address
      else if (/^f[cd][0-9a-f]{2}:/i.test(address)) localV6 ??= address
    }
  }
  addresses.add('127.0.0.1')
  return { addresses:[...addresses], suggestedHost:tail || lan || localV6 || '127.0.0.1' }
}
function message(kind, value) {
  return bytes(JSON.stringify(['alcor-sync-v1', kind, value]))
}
function witnessedChange(dataset, domain, event, sig) {
  return [dataset, domain, event.id, event.origin, sig]
}
function verified(id, data, signature) {
  const key = createPublicKey({key:Buffer.concat([edPublic,Buffer.from(id,'hex')]), format:'der',type:'spki'})
  return typeof signature === 'string' && /^[0-9a-f]{128}$/.test(signature) && verify(null, data, key, Buffer.from(signature,'hex'))
}
function checkRoster(raw, owner, dataset) {
  const signed = signedRoster.parse(raw)
  const body = signed.body
  if (body.owner !== owner || body.dataset !== dataset || !verified(owner,message('members',body),signed.sig)) deny()
  if (!body.members.some(m=>m.id===owner && m.write && subset(originalDomains,m.domains)) ||
      (body.members.some(m=>m.id!==owner && m.domains.includes('knowledge')) &&
       !body.members.some(m=>m.id===owner && m.domains.includes('knowledge')))
      || new Set(body.members.map(m=>m.id)).size !== body.members.length
      || body.members.some(m=>addressId(m.address)!==m.id)) deny()
  return signed
}
function decodeInvite(text) {
  let value
  try {
    value = invitation.parse(JSON.parse(Buffer.from(text.slice(7),'base64url').toString('utf8')))
    if (addressId(value.address)!==value.owner) deny()
  } catch { throw new Error('无法识别邀请，请重新复制完整内容。') }
  if (value.expires <= Date.now()) throw new Error('邀请已过期，请重新生成。')
  return value
}

// Host-only management. The network exposes join, membership exchange and bounded pulls, never DSH RPC.
export class PeerReplica {
  constructor({file, credential, worker, workspaceIds, appleNative = false, network = openPeerNetwork, interval = 30000, diagnostic = () => {}}) {
    this.appleNative = appleNative
    this.credential = credential
    this.worker = worker
    this.network = network
    this.interval = interval
    this.file = file
    this.diagnostic = diagnostic
    try { if (existsSync(file)) this.openStore() }
    catch { this.error='同步设置无法读取，未启动同步。' }
    this.config = this.read('config') || {enabled:false,mode:'network',host:'',port:47621}
    this.membership = this.read('membership')
    this.caps = this.read('caps') || all
    this.self = this.read('self') || ''
    this.inflight = new Map()
    this.receiving = new Set()
    this.results = new Map()
    this.memory = new MemoryChannel(this,workspaceIds)
    this.legacyLedgerPeers = new Set()
    this.requests = new Map()
    this.generation = 0
    this.controls = Promise.resolve()
  }
  openStore() {
    if (this.db) return
    mkdirSync(dirname(this.file), {recursive:true})
    const db = new DatabaseSync(this.file)
    try { db.exec(`CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS signatures(id TEXT,origin TEXT,sig TEXT NOT NULL,PRIMARY KEY(id,origin));
      CREATE TABLE IF NOT EXISTS witnesses(dataset TEXT,domain TEXT,id TEXT,origin TEXT,witness TEXT NOT NULL,
        PRIMARY KEY(dataset,domain,id,origin));
      CREATE TABLE IF NOT EXISTS cursors(device TEXT, domain TEXT, n INTEGER NOT NULL, PRIMARY KEY(device,domain));`) }
    catch (error) { db.close(); throw error }
    this.db = db
  }
  read(k) { const row=this.db?.prepare('SELECT v FROM settings WHERE k=?').get(k); return row && JSON.parse(row.v) }
  store(k,v) { this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(k,JSON.stringify(v)) }
  roster() { return this.membership?.body }
  peer(id) { return this.roster()?.members.find(row=>row.id===id) }
  admin() { if (!this.privateKey || this.roster()?.owner !== this.self) deny() }
  supports(domain) { return !this.appleNative || !['tasks','calendar'].includes(domain) }
  requireDomain(d) { if (!this.supports(d) || !this.endpoint || !this.caps.domains.includes(d) || !this.peer(this.self)?.domains.includes(d)) deny() }
  signed(kind,value) { return sign(null,message(kind,value),this.privateKey).toString('hex') }
  publish(members) {
    const prior=this.roster()
    // Keep the original signed scope until a member is actually granted access to the library.
    const ownerDomains=members.some(m=>m.id!==this.self && m.domains.includes('knowledge')) ? peerDomains : originalDomains
    members=members.map(m=>m.id===this.self ? {...m,domains:ownerDomains} : m)
    const body={dataset:prior?.dataset || randomUUID(),owner:this.self,version:(prior?.version || 0)+1,members}
    const sig=this.signed('members',body)
    this.adopt(checkRoster({body,sig},body.owner,body.dataset))
  }
  refreshOwnAddress(address) {
    const roster=this.roster()
    if (roster?.owner!==this.self || this.peer(this.self).address===address) return
    if (this.config.mode==='relay' && !addressHasRelay(address)) return
    this.publish(roster.members.map(member=>member.id===this.self?{...member,address}:member))
  }
  adopt(signed) {
    const prior=this.roster()
    // A previously skipped author or domain can become eligible anywhere in a relayed log.
    if (prior && (prior.members.length !== signed.body.members.length || signed.body.members.some(m => {
      const old=this.peer(m.id)
      return !old || m.write !== old.write || !subset(m.domains,old.domains) || !subset(old.domains,m.domains)
    }))) this.db.exec('DELETE FROM cursors')
    if (prior?.dataset === signed.body.dataset && signed.body.owner !== this.self) {
      const member = signed.body.members.find(m => m.id === this.self)
      const narrowed = grants.intersection(this.caps, member || {domains:[],write:false})
      if (!allowed(this.caps, narrowed)) { this.caps=narrowed; this.store('caps', narrowed) }
    }
    for (const member of prior?.members || []) {
      const next=signed.body.members.find(row=>row.id===member.id)
      if (prior.dataset!==signed.body.dataset || !next?.write ||
          !signed.body.members.some(row=>row.id===this.self && row.write) ||
          !subset(member.domains,next.domains)) this.memory.forget(member.id)
    }
    this.store('membership',signed)
    this.membership=signed
  }
  async resume() {
    if (this.config.enabled) {
      const started=performance.now()
      try {
        await this.start(this.config)
        this.report('info','resume',started)
      } catch (error) {
        this.error='同步未能重新开启，请检查连接设置后重试。'
        this.report('warn','resume',started,'',syncFailure(error,'未能恢复同步，请检查连接设置'))
      }
    }
  }
  report(level, operation, started, detail = '', failure, selectedMode = this.config.mode) {
    const marker = failure ? 'business_operation_failed' : 'business_operation_succeeded'
    const mode = modeNames.get(selectedMode) ?? '未知连接方式'
    const elapsed = Math.round(performance.now()-started)
    const message = `[${marker}] device_sync.${operation}${failure ? ' · '+failure.code : ''} · ${mode}${detail} · 耗时 ${elapsed} ms · 请求 ${randomUUID()}`
    try { this.diagnostic(level, failure ? message+'\n原因：'+failure.reason : message) }
    catch { /* Runtime log failures do not affect synchronization. */ }
  }
  async loadIdentity() {
    const seed=await this.credential(!this.self)
    if (!Buffer.isBuffer(seed) || seed.length!==32) throw new Error('设备密钥不可用，请先解锁原凭据。')
    const key=createPrivateKey({key:Buffer.concat([edPrivate,seed]),format:'der',type:'pkcs8'})
    const id=createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('hex')
    if (this.self && this.self!==id) throw new Error('设备身份发生变化，同步已停止。')
    return {seed,key,id}
  }
  async start(config) {
    if (config.mode !== 'relay' && (!localNetwork().addresses.includes(config.host) || !isIP(config.host) || !Number.isInteger(config.port)))
      throw new Error('请选择当前设备的网络地址和端口。')
    if (config.relay && (config.mode==='network' || !/^https:\/\//.test(config.relay))) throw new Error('中继地址必须是 HTTPS。')
    const publicRelay=config.mode!=='network' && !config.relay && config.publicRelay===true
    if (config.mode==='relay' && !config.relay && !publicRelay) throw new Error('互联网连接需要选择中继服务。')
    await this.stopNetwork()
    const {seed,key,id}=await this.loadIdentity()
    this.openStore()
    const generation=this.generation
    const endpoint=await this.network({...config,seed,handle:(sender,req)=>this.incoming(generation,sender,req)})
    try {
      if (endpoint.id!==id || this.generation!==generation) throw new Error('同步端点身份不一致。')
      this.privateKey=key
      this.self=id
      this.store('self',id)
      this.endpoint=endpoint
      this.config={mode:config.mode,host:config.host ?? this.config.host,port:config.port ?? this.config.port,relay:config.relay || '',publicRelay,enabled:true}
      if (!this.membership) this.publish([{id,name:hostname(),address:endpoint.address(),...all}])
      else this.refreshOwnAddress(endpoint.address())
      this.store('config',this.config)
      this.error=''
      this.timer=setInterval(()=>this.tick(),this.interval)
      this.timer.unref?.()
      this.tick()
    } catch (e) { await this.stopNetwork(); await endpoint.close().catch(()=>{}); throw e }
  }
  tick() {
    if (this.endpoint) this.refreshOwnAddress(this.endpoint.address())
    if (this.joining) void this.finishJoin().catch(()=>{})
    for (const peer of this.roster()?.members || []) if (peer.id!==this.self && this.peer(this.self)) void this.sync(peer.id).catch(()=>{})
  }
  async stopNetwork() {
    this.generation++
    clearInterval(this.timer)
    const endpoint=this.endpoint
    this.endpoint=null
    this.issued=null
    this.preview=null
    this.joining=null
    this.requests.clear()
    if (endpoint) await endpoint.close()
    await Promise.allSettled([...this.inflight.values()])
    this.privateKey=null
  }
  async close() {
    this.closed=true
    await this.controls.catch(()=>{})
    await this.stopNetwork()
    this.db?.close()
  }
  state() {
    const member=this.peer(this.self)
    const local={domains:this.caps.domains.filter(d=>this.supports(d) && member?.domains.includes(d)),write:!!member?.write && this.caps.write}
    return {enabled:!!this.endpoint,local,availableDomains:peerDomains.filter(d=>this.supports(d)),scopeOffer:member ? grants.received(this) : null,grantDecision:grants.decision(this),relayReady:this.endpoint?.relayReady?.() ?? null,relay:this.config.relay || '',publicRelay:this.config.publicRelay===true,mode:this.config.mode,host:this.config.host,port:this.config.port,deviceName:hostname(),...localNetwork(),
      self:this.self,address:this.endpoint?.address() || '',owner:this.roster()?.owner || '',error:this.error || '',joining:!!this.joining,
      requests:[...this.requests.values()].filter(r=>r.expires>Date.now()).map(({id,name,domains,write,counts})=>({id,name,domains,write,counts})),
      peers:(this.roster()?.members || []).filter(m=>m.id!==this.self).map(member=>{
        const {address:_,...m}=member
        const status=this.results.get(m.id)
        return {...m,...status,...this.memory.status(m.id),...(this.legacyLedgerPeers.has(m.id) && !status?.error ?
          {error:'旧版设备仅接收基础账单，升级后将补同步扩展流水。'} : {}),syncing:this.inflight.has(this.addressOf(member)),
          offered:this.roster().owner===this.self ? grants.offeredTo(this,m.id) : null}
      })}
  }
  control(raw) {
    const parsed=peerControl.safeParse(raw)
    if (!parsed.success) return Promise.reject(new Error(
      ['preview','compare','join'].includes(raw?.op) ? '邀请或配对选项无效，请检查后重试。' : '设置无效，请检查后重试。'))
    const req=parsed.data
    const started=performance.now()
    const task=this.controls.then(async()=>{
      if (this.closed) throw new Error('插件已停用。')
      const r=await this.manage(req)
      if (loggedActions.has(req.op) && req.op!=='sync') this.report('info',req.op,started)
      return r??this.state()
    }).catch(error=>{
      if (loggedActions.has(req.op) && req.op!=='sync') {
        this.report('warn',req.op,started,'',syncFailure(error,'操作未完成，请检查同步设置'),req.mode)
      }
      if (error.code==='EADDRINUSE') throw new Error('此连接已被占用，请在连接设置中更换端口。')
      if (['ETIMEDOUT','ECONNREFUSED','ECONNRESET','ENETUNREACH','EHOSTUNREACH'].includes(error.code))
        throw new Error('联系不到设备，请确认两台设备均已开启同步。')
      if (error.name==='SyntaxError' && req.op==='address') throw new Error('无法识别连接地址，请重新复制。')
      // Native transports and the host can report implementation details instead of user-facing text.
      if (!error.message || !/^[\p{Script=Han}]/u.test(error.message) || error.message.includes('\n'))
        throw new Error('操作未完成，请检查连接后重试。')
      throw error
    })
    this.controls=task.catch(()=>{})
    return task
  }
  async manage(req) {
    if (req.domains?.some(d=>!this.supports(d))) throw new Error('事务与日程由 Apple 管理，不参与设备复制。')
    if (req.op==='status') return this.state()
    if (req.op==='memoryScope') return this.memory.grant(req.id,req.workspaceId)
    if (req.op==='pause') {
      this.config={...this.config,enabled:false}
      if(this.db) this.store('config',this.config)
      await this.stopNetwork()
      return
    }
    if (req.op==='start') { await this.start(req); return }
    if (req.op==='address') {
      if (!this.peer(this.self) || !this.peer(req.id) || req.id===this.self || addressId(req.address)!==req.id) deny()
      if (!addressHasRoute(req.address)) throw new Error('此设备地址没有可用路径，请在对方连接就绪后重新复制。')
      this.store('address:'+req.id,req.address)
      return
    }
    if (req.op==='grant' || req.op==='revoke') {
      if (this.roster()?.owner!==this.self) deny()
      const paused=!this.endpoint
      if (paused) this.privateKey=(await this.loadIdentity()).key
      try {
        grants.change(this,req)
        this.db.prepare('DELETE FROM cursors WHERE device=?').run(req.id)
        this.results.delete(req.id)
        this.legacyLedgerPeers.delete(req.id)
        // Already-dispatched writes finish before revocation is acknowledged; queued writes recheck the new roster.
        await Promise.allSettled(this.receiving)
        if (!paused) this.tick()
      } finally {
        if (paused) this.privateKey=null
      }
      return
    }
    if (!this.endpoint) throw new Error('请先开启设备同步。')
    if (req.op==='preview') {
      const {owner,domains,expires,write}=decodeInvite(req.invite)
      return {owner,domains:domains.filter(d=>this.supports(d)),expires,write}
    }
    if (req.op==='invite') {
      this.admin()
      const address=this.endpoint.address()
      if (this.config.mode==='relay' && !addressHasRelay(address)) throw new Error('中继尚未就绪，请连接中继后再生成邀请。')
      this.refreshOwnAddress(address)
      const value={v:1,owner:this.self,dataset:this.roster().dataset,address,
        token:randomBytes(24).toString('hex'),expires:Date.now()+300000,...scopeOf(req)}
      this.requests.clear()
      this.preview=null
      this.issued=value
      return {invite:'alcor1.'+bytes(JSON.stringify(value)).toString('base64url'),relayReady:this.config.relay || this.config.publicRelay ? addressHasRelay(value.address) : null}
    }
    if (req.op==='join' || req.op==='compare') {
      const inv=decodeInvite(req.invite)
      if ((this.read('joined') && this.roster().dataset===inv.dataset) || inv.owner===this.self || !allowed(req,inv) || (this.roster().dataset!==inv.dataset && (this.roster().members.length!==1 || this.read('joined')))) deny()
      if (req.op==='compare') return compareInvite(this.endpoint,inv,req.domains,domain=>
        this.worker({op:'manifest',domain,localOrigin:this.self,salt:inv.token}))
      this.joining={inv,plan:req.plan,name:req.name,...scopeOf(req)}
      await this.finishJoin()
      return
    }
    if (req.op==='approve' || req.op==='reject') {
      this.admin()
      const pending=this.requests.get(req.id)
      if (!pending || pending.expires<Date.now()) deny()
      if (req.op==='approve') {
        if (!allowed(req,pending) || this.roster().members.length>=64) deny()
        this.store('joined',true)
        this.publish([...this.roster().members.filter(m=>m.id!==req.id),{id:req.id,name:pending.name,address:pending.address,...scopeOf(req)}])
      }
      this.issued=null
      this.preview=null
      this.requests.clear()
      return
    }
    if (req.op==='acceptGrant' || req.op==='rejectGrant') {
      grants.choose(this,req)
      // An offline decision stays local and is retried in the next authenticated owner handshake.
      await this.sync(this.roster().owner).catch(()=>{})
      return
    }
    if (req.op==='sync') {
      await this.sync(req.id)
      const member=this.peer(req.id)
      if (!member || !this.endpoint) deny()
      const started=performance.now()
      try { await this.endpoint.request(this.addressOf(member),{op:'wake',dataset:this.roster().dataset}) }
      catch (error) {
        this.report('warn','notify',started,'',syncFailure(error,'本机已拉取，但未能通知对端同步'))
        throw error
      }
      this.report('info','notify',started,' · 对端已响应同步请求')
      return
    }
    this.requireDomain(req.domain)
    if (req.op==='resolve' && (!this.peer(this.self).write || !this.caps.write)) deny()
    return this.worker({...req,op:req.op==='conflicts'?'status':'resolve',localOrigin:this.self})
  }
  async finishJoin() {
    const joining=this.joining
    if (!joining) return
    const {inv,...request}=joining
    if (Date.now()>=inv.expires) { this.joining=null; throw new Error('配对邀请已过期。') }
    const {body}=await this.endpoint.request(inv.address,{op:'join',dataset:inv.dataset,token:inv.token,address:this.endpoint.address(),...request})
    if (joining!==this.joining || !this.endpoint || body.pending) return
    const signed=checkRoster(body.roster,inv.owner,inv.dataset)
    const me=signed.body.members.find(m=>m.id===this.self)
    if (!me || !allowed(me,request)) deny()
    this.db.exec('BEGIN')
    try {
      this.store('joined',true)
      this.store('caps',scopeOf(me))
      this.db.exec('DELETE FROM cursors')
      this.adopt(signed)
      this.db.exec('COMMIT')
    } catch(e) {this.db.exec('ROLLBACK');throw e}
    this.caps=scopeOf(me)
    this.joining=null
    this.tick()
  }
  addressOf(member) {
    const saved=this.read('address:'+member.id)
    return saved && addressHasRoute(saved) ? saved : member.address
  }
  async incoming(generation, sender, raw) {
    if (!this.endpoint || generation!==this.generation) deny()
    const req=wireRequest.parse(raw)
    if (req.dataset!==this.roster().dataset || sender===this.self) deny()
    if (req.op==='compare') {
      this.admin()
      const inv=this.issued
      if (!inv || inv.token!==req.token || inv.expires<=Date.now() || !inv.domains.includes(req.domain)) deny()
      this.preview ??= new MergePreview(sender)
      if (this.preview.sender!==sender) deny()
      const result=await this.preview.compare(req.domain,req.offset,req.rows,req.done,()=>
        this.worker({op:'manifest',domain:req.domain,localOrigin:this.self,salt:inv.token}))
      if (this.issued!==inv || inv.expires<=Date.now() || generation!==this.generation) deny()
      return result
    }
    if (req.op==='join') {
      this.admin()
      if (addressId(req.address)!==sender) deny()
      if (this.peer(sender)) return {roster:this.membership}
      const inv=this.issued
      if (!inv || inv.token!==req.token || inv.expires<Date.now() || !allowed(req,inv)) deny()
      if (this.requests.size && !this.requests.has(sender)) deny()
      if (this.preview?.sender!==sender || this.preview.plan!==req.plan) deny()
      this.requests.set(sender,{id:sender,...req,counts:this.preview.counts(req.domains),expires:inv.expires})
      return {pending:true}
    }
    if (req.op==='roster') {
      const next=checkRoster(req.roster,this.roster().owner,req.dataset)
      if (!this.peer(sender) && !next.body.members.some(m=>m.id===sender)) deny()
      if (next.body.version>this.roster().version) this.adopt(next)
      if (!this.peer(sender)) deny()
      if (req.address) {
        if (addressId(req.address)!==sender) deny()
        if (addressHasRoute(req.address) && this.addressOf(this.peer(sender))!==req.address) this.store('address:'+sender,req.address)
      }
      const grantState = this.self===this.roster().owner ? grants.ownerReply(this,sender,req.grantDecision) : {}
      return {roster:this.membership,finance:2,...(this.memory.eligible(sender)?{memory:1}:{}),...grantState}
    }
    if (req.op==='memory') {
      if (!this.peer(sender) || !this.peer(this.self)) deny()
      return this.memory.serve(sender,req.proof)
    }
    if (req.op==='wake') {
      if (!this.peer(sender) || !this.peer(this.self)) deny()
      await this.sync(sender)
      return {ok:true}
    }
    if (!this.peer(sender)?.domains.includes(req.domain)) deny()
    // Older signed rosters may include Apple domains. Reveal no rows and
    // preserve their cursor so the peer can continue with the other domains.
    if (!this.supports(req.domain)) return {events:[],next:req.after,more:false}
    this.requireDomain(req.domain)
    const membership=this.membership
    const page=await this.worker({op:'export',domain:req.domain,localOrigin:this.self,after:req.after,limit:64})
    // The worker can export a received event before its proof has reached this process.
    if (this.receiving.size) await Promise.allSettled(this.receiving)
    if (generation!==this.generation || membership!==this.membership || !this.endpoint) deny()
    const events=[]
    if (req.domain==='bills' && req.finance===2) this.legacyLedgerPeers.delete(sender)
    for (const event of page.events) {
      // Signed changes cannot be edited in transit. Only send an extension
      // when the recipient explicitly requests its schema after negotiation.
      if (req.domain==='bills' && req.finance!==2 && (event.value?.finance_v2 || event.value?.entry?.finance_v2)) {
        this.legacyLedgerPeers.add(sender)
        continue
      }
      const author=this.peer(event.origin)
      const witness=this.db.prepare('SELECT witness FROM witnesses WHERE dataset=? AND domain=? AND id=? AND origin=?')
        .get(req.dataset,req.domain,event.id,event.origin)?.witness
      if ((!author?.write || !author.domains.includes(req.domain)) && !witness) continue
      const sig=event.origin===this.self
        ? (this.caps.write || witness) && this.signed('change',[req.dataset,event.id])
        : this.db.prepare('SELECT sig FROM signatures WHERE id=? AND origin=?').get(event.id,event.origin)?.sig
      if (!sig && event.origin!==this.self) throw new Error('变更签名不可用，保留续传位置。')
      if (sig) events.push(witness ? {event,sig,witness} : {event,sig})
    }
    return {events,next:page.next,more:page.more}
  }
  sync(id) {
    if (id===this.self || !this.endpoint || !this.peer(id) || !this.peer(this.self)) return Promise.reject(new Error('设备未配对。'))
    const address=this.addressOf(this.peer(id))
    // A user can repair the route while an attempt using the old address is timing out.
    if (this.inflight.has(address)) return this.inflight.get(address)
    const started=performance.now(), generation=this.generation
    const run=this.pull(id,address,started).catch(error=>{
      if (generation===this.generation && this.peer(id) && this.addressOf(this.peer(id))===address) {
        const previous=this.results.get(id)
        const failure=syncFailure(error,'未能同步，请确认对端在线、配对有效')
        if (previous?.error!==failure.reason) this.report('warn','pull',started,'',failure)
        this.results.set(id,{...previous,error:failure.reason})
      }
      throw error
    }).finally(()=>this.inflight.delete(address))
    this.inflight.set(address,run)
    return run
  }
  async pull(id,address,started) {
    const endpoint=this.endpoint
    const owner=this.roster().owner, dataset=this.roster().dataset
    const grantDecision = id===owner ? grants.decision(this) : undefined
    const ownAddress=endpoint.address()
    const hello=await endpoint.request(address,{op:'roster',dataset,roster:this.membership,
      address:addressHasRoute(ownAddress) ? ownAddress : undefined,grantDecision})
    if (this.endpoint!==endpoint || !this.peer(id)) deny()
    const next=checkRoster(hello.body.roster,owner,dataset)
    if (next.body.version>this.roster().version) this.adopt(next)
    if (!this.peer(this.self) || !this.peer(id)) deny()
    const previous=this.results.get(id), lastConnected=new Date().toISOString()
    this.results.set(id,{...previous,route:hello.route,lastConnected})
    if (id===owner) grants.processReply(this,hello.body)
    let route=hello.route, pending=false, deferred=0, changes=0, historyBlocked=false
    const affected=[]
    for (const domain of this.peer(this.self).domains) {
      if (!this.supports(domain) || !this.caps.domains.includes(domain) || !this.peer(id)?.domains.includes(domain)) continue
      // An upgraded reader never inherits a cursor that skipped v2 entries.
      // Journal IDs deduplicate replayed baseline changes.
      const finance=domain==='bills' && hello.body.finance===2
      const cursorDomain=finance ? 'bills:v2' : domain
      let accepted=0, remaining=0, conflicts=0
      for (let batch=0;batch<32;batch++) {
        const after=this.db.prepare('SELECT n FROM cursors WHERE device=? AND domain=?').get(id,cursorDomain)?.n || 0
        let response
        try { response=await endpoint.request(address,{op:'pull',domain,dataset,after,...(finance ? {finance:2} : {})}) }
        catch (error) {
          if (domain!=='knowledge' || error?.message!==knowledgeHistoryBlocked) throw error
          historyBlocked=true
          break
        }
        const {events,next,more}=response.body
        if (this.endpoint!==endpoint || !this.peer(id)?.domains.includes(domain)) deny()
        this.requireDomain(domain)
        if (!Array.isArray(events) || events.length>64 || !Number.isSafeInteger(next) || next<after || (more && next===after)) deny()
        for (const { event, sig, witness } of events) {
          if (event?.domain !== domain || typeof event.origin !== 'string' || typeof event.id !== 'string' ||
              !/^[0-9a-f]{64}$/.test(event.origin) || !/^[0-9a-f]{64}$/.test(event.id) ||
              !verified(event.origin, message('change', [dataset,event.id]), sig)) deny()
          const author = this.peer(event.origin)
          if (witness !== undefined) {
            if (!verified(owner, message('witness', witnessedChange(dataset, domain, event, sig)), witness)) deny()
          } else if (!author?.write || !author.domains.includes(domain)) deny()
        }
        if (events.length) {
          const authorize=()=>{
            if (this.endpoint!==endpoint || !this.peer(id)?.domains.includes(domain)) deny()
            this.requireDomain(domain)
            for (const {event,witness} of events) {
              const author=this.peer(event.origin)
              if (witness===undefined && (!author?.write || !author.domains.includes(domain))) deny()
            }
          }
          const receive=Promise.resolve(this.worker({op:'receive',domain,localOrigin:this.self,events:events.map(row=>row.event)},authorize)).then(applied=>{
            const retained=new Set(applied.retained)
            // The cursor is advanced only after retained events have a proof. A retry fills interrupted proof writes.
            const persist=this.db.prepare('INSERT OR IGNORE INTO signatures VALUES (?,?,?)')
            for (const { event, sig } of events) if (retained.has(event.id)) persist.run(event.id,event.origin,sig)
            if (this.endpoint!==endpoint || !this.peer(id)?.domains.includes(domain)) deny()
            this.requireDomain(domain)
            for (const { event, sig, witness } of events) {
              if (!retained.has(event.id)) continue
              const author = this.peer(event.origin)
              // Only the owner may certify an exact event the Worker has verified and the roster still permits.
              const receipt = witness ?? (this.self===owner && author?.write && author.domains.includes(domain)
                ? this.signed('witness', witnessedChange(dataset, domain, event, sig)) : null)
              if (receipt) this.db.prepare('INSERT OR IGNORE INTO witnesses VALUES (?,?,?,?,?)')
                .run(dataset,domain,event.id,event.origin,receipt)
            }
            return applied
          })
          this.receiving.add(receive)
          const applied=await receive.finally(()=>this.receiving.delete(receive))
          accepted+=applied.accepted
          if (!more || batch===31) { remaining=applied.pending; conflicts=applied.conflicts.length }
        } else if (!more || batch===31) {
          const state=await this.worker({op:'status',domain,localOrigin:this.self})
          remaining=state.pending; conflicts=state.conflicts.length
        }
        if (this.endpoint!==endpoint || !this.peer(id)?.domains.includes(domain)) deny()
        this.db.prepare('INSERT INTO cursors VALUES (?,?,?) ON CONFLICT(device,domain) DO UPDATE SET n=max(n,excluded.n)').run(id,cursorDomain,next)
        route=response.route
        if (!more) break
        if (batch===31) pending=true
      }
      changes+=accepted
      deferred+=remaining+conflicts
      if (accepted || remaining || conflicts)
        affected.push(`${domainNames[domain]}：新增变更 ${accepted}，待处理 ${remaining}，冲突 ${conflicts}`)
    }
    await this.memory.pull(id,address,hello.body.memory)
    if (this.endpoint!==endpoint || !this.peer(id)) deny()
    const detail=' · 路径：'+(routeNames.get(route) ?? '未知')+(affected.length ? ' · '+affected.join('；') : '')
    if (historyBlocked) {
      if (changes || previous?.error!==knowledgeHistoryBlocked) this.report('warn','pull',started,detail,syncFailure(new Error(knowledgeHistoryBlocked)))
    } else if (deferred && (changes || previous?.deferred!==deferred || previous?.error)) {
      this.report('warn','pull',started,detail,{code:'PEER_SYNC_DEFERRED',reason:'部分变更待处理；依赖到齐后重试，有冲突时请检查冲突'})
    } else if (!deferred && (changes || previous?.route!==route || previous?.error || previous?.deferred)) {
      this.report('info','pull',started,detail)
    }
    this.results.set(id,{route,lastConnected,pending,deferred,lastSync:historyBlocked || pending || deferred ? previous?.lastSync : new Date().toISOString(),
      error:historyBlocked ? knowledgeHistoryBlocked : ''})
  }
}
