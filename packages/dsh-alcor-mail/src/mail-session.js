import { addressList, editDraft, mailboxKey, mailRows, makeDraft, savedDraft } from './smart-mail.js'

export async function unwrap(pending) {
  const result = await pending
  if (!result?.ok) throw new Error(result?.error?.message || '邮件操作未完成。')
  return result.value
}

// Bound waiting even if the host transport stops delivering replies. Never retry writes here.
export async function readMail(pending, label, timeout = 15000) {
  let timer
  try {
    return await Promise.race([
      unwrap(pending),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + '超时，请刷新重试。')), timeout)
      }),
    ])
  } finally { clearTimeout(timer) }
}

const recent = (ids, id) => [id,...ids.filter(value=>value!==id)].slice(0,500)

// One controller per mailbox lives for the lifetime of this DSH view service.
// Only drafts and local read/reply markers are saved in the profile.
export class MailSession {
  constructor(api, account, revision) {
    this.api = api
    this.key = mailboxKey(account)
    this.account = account
    this.revision = revision
    this.listeners = new Set()
    this.snapshot = {
      tab:'all', selected:'', query:'', answer:null, rows:[], drafts:[], seen:[], answered:[],
      editing:'', notice:null, error:'', saving:'', ready:false, loading:true,
      model:null, summarize:false, summaries:{}, sourceAccount:account.id,
    }
    this.queue = Promise.resolve()
    this.request = 0
    this.generation = 0
    this.written = 0
    this.closed = false
  }
  subscribe = fn => { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  read = () => this.snapshot
  owner() { return { account_id:this.account.id, revision:this.revision } }
  patch(update, persist=false) {
    if (this.closed) return
    this.snapshot = { ...this.snapshot, ...update }
    if (persist) {
      this.generation++
      clearTimeout(this.timer)
      this.timer = setTimeout(()=>{ this.flush().catch(()=>{}) },400)
    }
    for (const listener of this.listeners) listener()
  }
  find(id) { return this.snapshot.drafts?.find(draft=>draft.id===id) }
  refreshAccount(account,revision) {
    this.account=account
    if (revision===this.revision) return
    this.revision=revision
    this.request++
    this.needsRefresh=true
    const drafts=this.snapshot.drafts.map(d=>({...d,references:[],pending:null,suggestion:null,clarification:'',lastInstruction:''}))
    this.patch({rows:[],summaries:{},answer:null,model:null,summarize:false,drafts,loading:false})
  }
  async load() {
    this.needsRefresh=false
    const request = ++this.request
    this.patch({ loading:true, error:'', notice:null })
    try {
      if (!this.snapshot.ready) {
        const saved = await readMail(this.api.readWorkspace(this.owner()), '读取本地草稿')
        if (request !== this.request || this.closed) return
        this.version = saved.version
        this.patch({ ...saved.data, ready:true, saving:'' })
      }
      const result = await readMail(this.api.inbox({account_id:this.account.id}), '读取邮件', 90000)
      if (request !== this.request || this.closed) return
      if (result.requiresUpdate) throw Error('邮件组件不支持限量读取，请先更新内置组件。')
      clearTimeout(this.expiry)
      this.expiry=setTimeout(()=>this.clearInbox(),7*86400000)
      this.expiry.unref?.()
      const rows = result.items
      if (this.jump) {
        const jump=this.jump
        this.jump=null
        if (result.sourceAccount===jump.account_id && rows.some(row=>row.source_id===jump.source_id)) {
          this.patch({selected:jump.source_id,editing:'',tab:'all',query:''})
        } else this.patch({error:'来源邮件不在当前邮箱最近 30 天的 50 封邮件内，或邮箱已变化。'})
      }
      const selected = rows.find(row=>row.source_id===this.snapshot.selected) || rows[0]
      this.patch({ rows, sourceAccount:result.sourceAccount || this.account.id, selected:selected?.source_id || '',
        answer:null, summaries:{}, notice:result.partial ? '部分邮件未能读取，已显示可用内容。' : null })
    } catch (e) {
      if (request === this.request && !this.closed) {
        this.needsRefresh=true
        this.patch({ error:e.message })
      }
    } finally { if (request===this.request) this.patch({loading:false}) }
  }
  flush() {
    clearTimeout(this.timer)
    const save = async () => {
      if (this.closed || this.written === this.generation || !this.snapshot.ready) return
      const generation = this.generation
      const { drafts, seen, answered } = this.snapshot
      try {
        const result = await unwrap(this.api.saveWorkspace({ ...this.owner(),version:this.version,
          data:{ drafts:drafts.map(savedDraft), seen, answered } }))
        this.version = result.version
        this.written = generation
        this.patch({ saving:'' })
      } catch (e) {
        this.patch({ saving:'草稿尚未保存。' + e.message })
        throw e
      }
    }
    this.queue = this.queue.then(save,save)
    return this.queue
  }
  clearInbox() {
    clearTimeout(this.expiry)
    if (this.closed) return
    this.request++
    this.needsRefresh=true
    this.patch({rows:[],summaries:{},answer:null,selected:'',loading:false,notice:'收件缓存已清理，请刷新获取邮件。'})
  }
  close() {
    clearTimeout(this.expiry)
    clearTimeout(this.timer)
    this.closed = true
    this.listeners.clear()
    this.snapshot = {}
  }
  select(id) {
    this.patch({selected:id, editing:'', seen:recent(this.snapshot.seen,id), answer:null},true)
  }
  compose(original) {
    const drafts=this.snapshot.drafts
    const previous = original && drafts.find(d=>d.replyId===original.source_id)
    if (previous) { this.patch({editing:previous.id,notice:null});return }
    if (drafts.length>=50) { this.patch({notice:'已保存 50 份草稿，请先清理未使用的草稿。'});return }
    const draft=makeDraft(original)
    this.patch({editing:draft.id,drafts:[draft,...drafts],notice:null,answer:null},true)
  }
  change(id, fn, persist=false) {
    const current=this.find(id)
    if (!current || this.closed) return
    const next=fn(current)
    if (next===current) return
    this.patch({ drafts:this.snapshot.drafts.map(d=>d===current?next:d) },persist)
  }
  edit(id, fields) {
    this.change(id,d=>d.locked ? d : editDraft(d,fields),true)
  }
  discard(id) {
    if (this.find(id)?.sending) return
    this.patch({drafts:this.snapshot.drafts.filter(d=>d.id!==id), editing:this.snapshot.editing===id?'':this.snapshot.editing},true)
  }
  async consult(mode,instruction,context,model=this.snapshot.model) {
    if (!model) throw Error('请先选择一个 DSH 模型。')
    const serialized=JSON.stringify(context)
    if (serialized.length>64000) throw Error('参考内容过长，请缩小选区或减少参考资料。')
    const response = await unwrap(this.api.consult({...this.owner(),provider:model.provider,model:model.model,
      mode,instruction,context:serialized}))
    if (this.closed) throw Error('邮箱已关闭。')
    if (model!==this.snapshot.model) throw Error('选用的模型已变化，请重新生成。')
    return response
  }
  async send(reviewed) {
    const id=reviewed.id
    const draft=this.find(id)
    if (!draft || draft.locked || draft!==reviewed || !this.account.smtp_host) return
    const request = { ...this.owner(), to:addressList(draft.to), subject:draft.subject, body:draft.body,
      ...(draft.attachments.length && { attachments:draft.attachments }),
      ...(/^<[^\s<>\x00-\x1f\x7f]{1,900}>$/.test(draft.replyId) && { in_reply_to:draft.replyId }) }
    // Persist the lock before SMTP. Even a crash or an uncertain result must
    // not silently enable a second submission.
    this.change(id,d=>({...d,locked:true,sending:true}),true)
    let receipt
    try {
      await this.flush()
      if (this.closed) return
      if (request.revision!==this.revision) throw Error('发件账号已变化，请刷新后重新核对。')
      const response=await Promise.resolve().then(()=>this.api.send(request)).catch(()=>null)
      receipt=response ? await unwrap(response) : {status:'unknown'}
    } catch (error) {
      this.change(id,d=>({...d,locked:false,sending:false}),true)
      this.patch({error:error.message})
      return
    }
    if (this.closed) return
    const handled=[...(receipt?.accepted || []),...(receipt?.refused || [])]
    if (receipt?.status!=='submitted' || handled.length!==request.to.length ||
        !request.to.every(address=>handled.includes(address))) {
      this.change(id,d=>({...d,sending:false}))
      this.patch({notice:'发信结果未知，已锁定本草稿。请先到原邮箱核对，不要重复发送。'})
      return
    }
    const { answered, drafts, editing } = this.snapshot
    const original=this.snapshot.rows.find(row=>row.source_id===draft.replyId)
    const done=original && receipt.accepted.includes(original.sender_email)
    // Keep only refused addresses editable. Accepted recipients cannot be
    // resubmitted simply by retrying the remaining draft.
    const remaining=receipt.refused.length>0
    const retry=remaining && editDraft(draft,{to:receipt.refused.join(', '),locked:false,sending:false})
    this.patch({ drafts:remaining?drafts.map(d=>d.id===id?retry:d):drafts.filter(d=>d.id!==id),
      editing:!remaining&&editing===id?'':editing,
      answered:done?recent(answered,draft.replyId):answered,
      notice:'SMTP 已接收 '+receipt.accepted.length+' 个地址。'+(remaining?'未接收的地址已保留在草稿中：'+receipt.refused.join('、'):'')
    },true)
    await this.flush().catch(()=>{})
  }
}

// Index references only. A Message-ID (or a draft id) is not unique across accounts.
export function mailIndex(sessions, {tab, query}) {
  const drafts=tab==='drafts'
  const needle=query.trim().toLowerCase()
  const items=sessions.flatMap(owner=>{
    if (owner.closed) return []
    const state=owner.read()
    const rows=drafts ? state.drafts.filter(d=>
      [d.to,d.subject,d.body].join(' ').toLowerCase().includes(needle)
    ) : mailRows({...state,tab,query})
    return rows.map(row=>({owner,row,key:JSON.stringify([owner.key,drafts?row.id:row.source_id]),
      time:drafts?row.updated:Date.parse(row.occurred_at)||0}))
  })
  return items.sort((a,b)=>b.time-a.time)
}

export function createMailDesk(api) {
  const sessions=new Map()
  return {
    active:'', left:true, right:true,
    session(account,revision) {
      const key=mailboxKey(account)
      if (!sessions.has(key)) sessions.set(key,new MailSession(api,account,revision))
      const session=sessions.get(key)
      session.refreshAccount(account,revision)
      return session
    },
    restrict(accounts) {
      const allowed=new Set(accounts.map(mailboxKey))
      for (const [key,session] of sessions) {
        if (!allowed.has(key)) { session.close(); sessions.delete(key) }
      }
    },
    clearInbox() { for (const session of sessions.values()) session.clearInbox() },
    dispose() {
      for (const session of sessions.values()) session.flush().catch(()=>{}).finally(()=>session.close())
      sessions.clear()
    },
  }
}
