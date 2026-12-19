// An extra bilateral grant, NOT a roster domain: old clients keep their signed
// memberships and cursors. Direct, authenticated pulls only. Never relay text,
// expose it in preview/status, write it to the ordinary event journal, or log it.
import { createHash, randomUUID } from 'node:crypto'

const scopeKey = id => 'private-memory:'+id
const scopeProof = (dataset,workspace) => createHash('sha256').update(JSON.stringify(['memory:v1',dataset,workspace])).digest('hex')

export class MemoryChannel {
  constructor(peer,workspaceIds) {
    this.peer=peer
    this.workspaceIds=workspaceIds
    this.states=new Map()
  }
  eligible(id) {
    const peer=this.peer, roster=peer.roster()
    return !!(this.workspaceIds && id!==peer.self && peer.caps?.write &&
      peer.peer(id)?.write && peer.peer(peer.self)?.write && [peer.self,id].includes(roster?.owner))
  }
  current(id) {
    if (!this.eligible(id)) return null
    const peer=this.peer, scope=peer.read(scopeKey(id))
    if (!scope?.workspace || scope.dataset!==peer.roster()?.dataset || scope.self!==peer.self) return null
    const ids=this.workspaceIds()
    if (!Array.isArray(ids) || ids.filter(value=>value===scope.workspace).length!==1) return null
    return scope
  }
  status(id) {
    const current=this.current(id)
    return {memoryEligible:this.eligible(id),memoryWorkspaceId:current?.workspace ?? null,
      memoryState:current ? this.states.get(id) || 'waiting' : 'off'}
  }
  forget(id) {
    this.states.delete(id)
    this.peer.db?.prepare('DELETE FROM settings WHERE k=?').run(scopeKey(id))
  }
  async grant(id,workspace) {
    if (!this.peer.peer(id) || id===this.peer.self) throw Error('设备没有配对。')
    if (workspace==null) this.forget(id)
    else {
      if (!this.eligible(id) || this.workspaceIds().filter(value=>value===workspace).length!==1)
        throw Error('请先确认设备授权并选择本机现有工作区。')
      this.peer.store(scopeKey(id),{dataset:this.peer.roster().dataset,self:this.peer.self,workspace,revision:randomUUID()})
      this.states.set(id,'waiting')
    }
    // Let any operation already executing finish before acknowledging revocation.
    await Promise.allSettled(this.peer.receiving)
  }
  authorize(id,scope) {
    const peer=this.peer, endpoint=peer.endpoint, membership=peer.membership
    return ()=>{
      if (!endpoint || endpoint!==peer.endpoint || peer.membership!==membership ||
          !scope || scope.revision!==this.current(id)?.revision) throw Error('记忆同步授权已变化。')
    }
  }
  async serve(id,proof) {
    const scope=this.current(id)
    if (!scope) return {state:'waiting'}
    if (scopeProof(scope.dataset,scope.workspace)!==proof) return {state:'scope'}
    const guard=this.authorize(id,scope)
    guard()
    const response=await this.peer.worker({op:'memoryRead',domain:'memory',localOrigin:this.peer.self,
      partner:id,workspaceId:scope.workspace},guard)
    guard()
    return response
  }
  async pull(id,address,capability) {
    const scope=this.current(id)
    if (!scope) return
    if (capability!==1) { this.states.set(id,'upgrade');return }
    const peer=this.peer,guard=this.authorize(id,scope)
    const request={domain:'memory',localOrigin:peer.self,partner:id,workspaceId:scope.workspace}
    try {
      guard()
      const local=await peer.worker({...request,op:'enabled'},guard)
      guard()
      if (!local.enabled) { this.states.set(id,'blocked');return }
      const {body}=await peer.endpoint.request(address,{op:'memory',dataset:scope.dataset,
        proof:scopeProof(scope.dataset,scope.workspace)})
      guard()
      if (['waiting','scope','blocked'].includes(body?.state)) { this.states.set(id,body.state);return }
      if (body?.state!=='snapshot' || !Array.isArray(body.items)) throw Error()
      const pending=Promise.resolve(peer.worker({...request,op:'memoryApply',items:body.items},guard))
      peer.receiving.add(pending)
      const result=await pending.finally(()=>peer.receiving.delete(pending))
      guard()
      this.states.set(id,result?.state==='synced'?'synced':'blocked')
    } catch {
      if (scope.revision===this.current(id)?.revision) this.states.set(id,'blocked')
    }
  }
}
