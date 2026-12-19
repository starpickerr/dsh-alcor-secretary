export const types = {
  background:'个人背景', preference:'偏好', learning:'学习', work:'工作', project:'项目',
  decision:'决定', goal:'目标', milestone:'里程碑', temporary:'短期',
}
export const statuses = {confirmed:'已确认',inferred:'待确认',conflict:'有冲突',expired:'已过期'}
export const origins = {manual:'手动添加',user:'用户指定',auto:'自动提取',inference:'推断',peer:'设备同步'}
export const buckets = {core:'核心记忆',dynamic:'动态记忆',knowledge:'知识库',history:'会话历史',
  background:'背景与提取',archive:'成果归档',model:'模型整轮'}
export const scopes = {workspace:'当前工作区',course:'课程',project:'项目',session:'原会话'}
export const pageSize = 20

export async function memoryCall(api,method,args={},workspaceId,settings) {
  const control = ['settings','configure','workspaces'].includes(method)
  if (!control && (!workspaceId || settings?.temporary)) throw Error('当前无法访问工作区记忆。')
  const result = await api.memory({method,args,...(!control && {workspaceId})})
  if (!result?.ok) throw Error(result?.error?.message || '无法访问记忆，请刷新后重试。')
  return result.value
}

// Never infer identity from display names or paths.
export function clientScope(items,sessionId) {
  const owners = sessionId && items.filter(row=>row.sessionIds?.includes(sessionId))
  return owners?.length===1 ? owners[0].workspaceId : null
}

export function scopeAllowed(peer,workspaceId,items) {
  return peer.memoryEligible===true && peer.memoryState!=='upgrade' && !!workspaceId &&
    items.some(item=>item.id===workspaceId)
}

export function memoryArgs({query,type,status,offset}) {
  return {limit:pageSize,offset,...(query.trim()&&{query:query.trim()}),...(type&&{type}),...(status&&{status})}
}

function localTime(expiry) {
  if (!expiry) return ''
  const stamp = new Date(expiry)
  return new Date(+stamp-stamp.getTimezoneOffset()*60000).toISOString().slice(0,16)
}

export function memoryDraft(row) {
  const [scopeKind,...parts]=(row?.scope||'workspace').split(':')
  return {text:row?.text??'',type:row?.type||'preference',pinned:!!row?.pinned,
    expiry:localTime(row?.expiresAt),scopeKind,scopeName:parts.join(':')}
}

export function updateFor(draft,row) {
  const text=draft.text.trim()
  if (!text) throw Error('请填写记忆内容。')
  if(/[\r\n]/.test(text)) throw Error('每条记忆仅支持一行文字。')
  const result={text,type:draft.type,pinned:draft.pinned,expiresAt:null}
  if (draft.expiry) {
    const time=new Date(draft.expiry)
    if (!Number.isFinite(+time)||localTime(time)!==draft.expiry) throw Error('请选择有效的本地时间。')
    result.expiresAt=draft.expiry===localTime(row?.expiresAt)?row.expiresAt:time.toISOString()
  }
  if (draft.scopeKind==='workspace') result.scope='workspace'
  else if (['course','project'].includes(draft.scopeKind)) {
    if (!draft.scopeName.trim()) throw Error('请填写范围名称。')
    result.scope=draft.scopeKind+':'+draft.scopeName.trim()
  } else if (draft.scopeKind!=='session'||!row?.scope?.startsWith('session:')) throw Error('不支持这个作用范围。')
  if (row&&draft.confirmed) result.status='confirmed'
  if (row) Object.assign(result,{id:row.id,version:row.version})
  return result
}

export function tokenRows(totals={}) {
  // Never sum the per-bucket estimates into a reported model measurement.
  return [...new Set([...Object.keys(buckets),...Object.keys(totals)])].map(bucket=>{
    const row=totals[bucket]??{}
    return {bucket,label:buckets[bucket]||'其他',estimatedTokens:row.estimatedTokens??0,
      actualTokens:row.actualTokens??null,actualInputTokens:row.actualInputTokens??null,
      actualOutputTokens:row.actualOutputTokens??null,modelCalls:row.modelCalls??0,cacheHits:row.cacheHits??0,count:row.count??0}
  })
}
