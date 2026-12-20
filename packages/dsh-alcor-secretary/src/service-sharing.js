import { pairedPipe } from './service-pipe.js'
import { sharingRequest,query } from './service-contract.js'
import { choices } from './service-adapters.js'
import { randomUUID } from 'node:crypto'

const duration=15*60*1000
function check(ok) { if (!ok) throw Error('临时授权无效。') }
const off={state:'off'}
export function createSharing(ctx,dev) {
  const leases=new Map(),menus=new Map()
  let closed=false
  const stopAll=()=>{
    menus.clear()
    for (const lease of leases.values()) lease.stop()
  }
  function start(service) {
    const controller=new AbortController()
    const lease={id:randomUUID(),state:'waiting',expiresAt:Date.now()+duration,signal:controller.signal,stop}
    function stop() {
      if (controller.signal.aborted) return
      controller.abort()
      clearTimeout(lease.timer)
      lease.pipe.close()
      if (leases.get(service)===lease) leases.delete(service)
    }
    lease.pipe=pairedPipe(service,stop)
    lease.timer=setTimeout(stop,duration)
    lease.timer.unref()
    leases.set(service,lease)
    return lease
  }
  function current(service) {
    const lease=leases.get(service)
    if (lease) {
      try { check(Date.now()<lease.expiresAt);lease.option?.valid() }
      catch { lease.stop();return }
    }
    return lease
  }
  function status(service) {
    const lease=current(service)
    return lease ? {id:lease.id,state:lease.state,expiresAt:lease.expiresAt,...(lease.option?{label:lease.option.label}:{})} : off
  }
  async function offer(service,lease,option) {
    lease.option=option
    return lease.pipe.listen(lease.signal,async wire=>{
      check(current(service)===lease)
      lease.state='active'
      wire.write({service,expiresAt:lease.expiresAt})
      let remaining=20
      while (!lease.signal.aborted) {
        const input=query(service).parse(await wire.read())
        check(current(service)===lease && remaining-- > 0)
        const signal=AbortSignal.any([lease.signal,AbortSignal.timeout(90000)])
        try {
          const rows=await option.run(input,signal)
          check(current(service)===lease)
          wire.write({rows})
        } catch {
          if (current(service)!==lease) return
          wire.write({failed:true})
        }
      }
    })
  }
  async function handle(request,call) {
    function owner() {
      check(!closed && call?.peer?.principal?.kind==='owner' && call.signal?.aborted===false && call.peer.signal?.aborted===false)
    }
    owner()
    const input=sharingRequest.parse(request)
    const {action,service}=input
    const lease=current(service)
    if (action==='shareStatus') return status(service)
    if (action==='shareStop') {
      menus.delete(service)
      lease?.stop()
      return off
    }
    if (action==='shareOptions') {
      check(!dev && !lease)
      const pending=[]
      menus.set(service,pending)
      const options=await choices(ctx,service)
      owner()
      check(menus.get(service)===pending && !current(service))
      menus.set(service,options)
      return {options:options.map(({id,label})=>({id,label}))}
    }
    if (action==='shareRun') {
      check(dev && lease?.state==='active' && !lease.busy)
      const args=query(service).parse(input.prompt===undefined?{}:{prompt:input.prompt})
      lease.busy=true
      const cancel=()=>lease.stop()
      const caller=AbortSignal.any([call.signal,call.peer.signal])
      caller.addEventListener('abort',cancel,{once:true})
      let response
      try {
        lease.wire.write(args)
        response=await lease.wire.read()
        owner()
        check(current(service)===lease)
      } catch (error) { lease.stop();throw error }
      finally { lease.busy=false;caller.removeEventListener('abort',cancel) }
      check(Array.isArray(response.rows) && response.rows.every(text=>typeof text==='string'))
      return {id:lease.id,rows:response.rows}
    }
    check(!lease && (dev?action==='shareConnect':action==='shareStart'))
    const next=start(service)
    try {
      if (!dev) {
        const option=menus.get(service)?.find(row=>row.id===input.option)
        menus.delete(service)
        check(option)
        option.valid()
        const code=await offer(service,next,option)
        owner()
        check(current(service)===next)
        return {...status(service),code}
      }
      next.wire=await next.pipe.connect(input.code)
      const hello=await next.wire.read()
      owner()
      check(hello.service===service && Number.isSafeInteger(hello.expiresAt) &&
        hello.expiresAt>Date.now() && hello.expiresAt<=next.expiresAt && current(service)===next)
      next.expiresAt=hello.expiresAt
      next.state='active'
      return status(service)
    } catch (error) { next.stop();throw error }
  }
  return {
    revoke:stopAll,close(){closed=true;stopAll()},
    async handle(request,call) {
      try { return await handle(request,call) }
      catch { throw Error('服务不可用或授权已失效，请检查两端连接和授权范围。') }
    },
  }
}
