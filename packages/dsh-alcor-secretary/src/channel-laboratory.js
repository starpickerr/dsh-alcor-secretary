// The message service alone owns the IPC capability. A policy file, a stale
// adapter or an RPC field must never double as a login or a grant.
import {devPolicy} from '../../dsh-alcor-organizer/src/dev-policy.js'

const pending = new Map()
const failure = () => Error('通道授权未生效，请核对两端版本、授权码和访问范围。')

export function supportsSharing(service) {
  return typeof service?.devChannelStatus==='function' && typeof service.devChannelControl==='function'
    && typeof service.devRefresh==='function'
}

export function channelStatus(service,channel,config) {
  const mock={role:'dev',peer:'daily',channel,state:'unavailable',active:false,mode:'mock',expiresAt:0,sending:false}
  if (!supportsSharing(service)) return mock
  try {
    const row=service.devChannelStatus(channel)
    if (row?.role!=='dev' || row.channel!==channel) return mock
    if (row.active===false && row.mode==='mock') {
      return {...mock,state:'off',...(row.reason==='auth-required'?{reason:'auth-required'}:{})}
    }
    if (row.active!==true || !['read','write'].includes(row.mode) || !Number.isSafeInteger(row.expiresAt)) return mock
    const left=row.expiresAt-Date.now()
    if (left<=0) return {...mock,state:'off'}
    if (left>3600000) return mock
    return {...mock,state:'active',active:true,mode:row.mode,expiresAt:row.expiresAt,
      sending:row.mode==='write' && row.sending===true && config.sending===true,
      alias:'测试会话', ...(['private','group'].includes(row.kind)?{kind:row.kind}:{})}
  } catch { return mock }
}

export async function controlChannel({ctx,call,owner,profile,input,config}) {
  const service=ctx.get('dshMessageChannels')
  if (!supportsSharing(service)) throw Error('当前通道版本不支持临时授权，请升级后重试。')
  const {channel}=input
  const key=profile+':'+channel
  if (input.action==='channelStop') {
    // Revoke immediately, including when a one-time code is being redeemed.
    const current=pending.get(key)
    if (current) current.cancelled=true
    try {
      await service.devChannelControl({action:'stop',channel},call)
      owner()
      if (channelStatus(service,channel,config).state!=='off') throw failure()
    } catch { throw Error('未能确认断开，请在正式端撤销授权。') }
    return
  }
  if (input.revision!==config.revision) throw Error('设置已变更，请刷新后重试。')
  if (pending.has(key) || channelStatus(service,channel,config).state!=='off') throw failure()
  const attempt={cancelled:false}
  pending.set(key,attempt)
  try {
    await service.devChannelControl({action:'connect',channel,mode:input.mode,code:input.code},call)
    owner()
    const fresh=devPolicy()
    if (attempt.cancelled || fresh.revision!==input.revision ||
        channelStatus(service,channel,fresh).mode!==input.mode) throw failure()
  } catch {
    // Never echo a broker error (it could include a code). Only the v2
    // service supports this synchronous, stop-only revocation path.
    try { await service.devRefresh(channel) } catch { /* broker expiry still applies */ }
    throw failure()
  } finally { pending.delete(key) }
}
