import { pairedPipe } from './service-pipe.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { devPolicy } from '../../dsh-alcor-organizer/src/dev-policy.js'
import { sharingRequest,query,writing } from './service-contract.js'
import { choices } from './service-adapters.js'
import { randomUUID } from 'node:crypto'

const duration=15*60*1000, session=8*60*60*1000
async function chooseSubmission(signal) {
  const {stdout}=await promisify(execFile)('/usr/bin/osascript',['-e',
    'POSIX path of (choose file with prompt "选择文件后将立即上传并正式提交该作业。取消可中止。")'],{signal})
  const path=stdout.replace(/\n$/,'')
  check(path.startsWith('/') && !/[\r\n]/.test(path))
  return path
}
async function approve(lease,signal,detail,upload=false) {
  signal.throwIfAborted()
  check(lease.write && !lease.pending)
  const {promise,resolve}=Promise.withResolvers()
  const abort=()=>resolve(false)
  lease.pending={resolve,review:{id:randomUUID(),detail,upload}}
  signal.addEventListener('abort',abort,{once:true})
  try { check(await promise) }
  finally { lease.pending=null;signal.removeEventListener('abort',abort) }
  signal.throwIfAborted()
  return upload ? chooseSubmission(signal) : true
}
function check(ok) { if (!ok) throw Error('临时授权无效。') }
const off={state:'off'}
export function createSharing(ctx,dev,outbound=()=>devPolicy()?.sending===true) {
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
      lease.pending=null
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
  function activate(lease,expiresAt,write) {
    clearTimeout(lease.timer)
    lease.expiresAt=expiresAt
    lease.write=write
    lease.state='active'
    lease.timer=setTimeout(lease.stop,Math.max(0,expiresAt-Date.now()))
    lease.timer.unref()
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
    return lease ? {id:lease.id,state:lease.state,expiresAt:lease.expiresAt,write:!!lease.write,
      ...(lease.pending?{review:lease.pending.review}:{}),...(lease.option?{label:lease.option.label}:{})} : off
  }
  async function offer(service,lease,option,input) {
    check(!input.write || option.writable)
    lease.write=!!input.write
    const extended=!!input.session
    lease.option=option
    return lease.pipe.listen(lease.signal,async wire=>{
      check(current(service)===lease)
      activate(lease,extended?Date.now()+session:lease.expiresAt,lease.write)
      wire.write({service,expiresAt:lease.expiresAt,write:lease.write})
      let remaining=extended?200:20
      while (!lease.signal.aborted) {
        const input=query(service).parse(await wire.read())
        check(current(service)===lease && remaining-- > 0)
        const signal=AbortSignal.any([lease.signal,AbortSignal.timeout(90000)])
        try {
          check(!writing(input.command) || lease.write)
          const result=await option.run(input,signal,(detail,upload)=>approve(lease,signal,detail,upload))
          check(current(service)===lease)
          wire.write(Array.isArray(result)?{rows:result}:result)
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
    if (action==='shareDecide') {
      check(!dev && lease?.pending?.review.id===input.ticket)
      const pending=lease.pending
      lease.pending=null
      pending.resolve(input.allow)
      return status(service)
    }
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
      return {options:options.map(({id,label,writable})=>({id,label,writable}))}
    }
    if (action==='shareRun') {
      check(dev && lease?.state==='active' && !lease.busy)
      check(!input.id || input.id===lease.id)
      if(input.command) {
        check(input.id===lease.id && input.prompt===undefined && (!writing(input.command) || lease.write))
        if(input.command.op==='send') check(outbound())
      }
      const args=query(service).parse(input.command?{command:input.command}:input.prompt===undefined?{}:{prompt:input.prompt})
      lease.sending=input.command?.op==='send'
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
      finally { lease.sending=false;lease.busy=false;caller.removeEventListener('abort',cancel) }
      check(Array.isArray(response.rows) && response.rows.every(text=>typeof text==='string'))
      return {id:lease.id,rows:response.rows,...(Array.isArray(response.items)?{items:response.items}:{})}
    }
    check(!lease && (dev?action==='shareConnect':action==='shareStart'))
    const next=start(service)
    try {
      if (!dev) {
        const option=menus.get(service)?.find(row=>row.id===input.option)
        menus.delete(service)
        check(option)
        option.valid()
        const code=await offer(service,next,option,input)
        owner()
        check(current(service)===next)
        return {...status(service),code}
      }
      next.wire=await next.pipe.connect(input.code)
      const hello=await next.wire.read()
      owner()
      check(hello.service===service && Number.isSafeInteger(hello.expiresAt) &&
        hello.expiresAt>Date.now() && hello.expiresAt<=Date.now()+session && current(service)===next)
      activate(next,hello.expiresAt,hello.write===true)
      return status(service)
    } catch (error) { next.stop();throw error }
  }
  return {
    cancelSend(){
      const mail=leases.get('email')
      if (mail?.sending) mail.stop()
    },
    revoke:stopAll,close(){closed=true;stopAll()},
    async handle(request,call) {
      try { return await handle(request,call) }
      catch { throw Error('服务不可用或授权已失效，请检查两端连接和授权范围。') }
    },
  }
}
