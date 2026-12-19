import {defineTool} from '@deepseek-ai/dsh-tools'

export const memoryReads=['settings','list','get','usage','history']
export const memoryWrites=['save','update','forget','clear','prune','configure']
const privatePreset = id=>['alcor','alcor-briefing','alcor-delivery','stella','stella-briefing','qq-group-chat'].includes(id)
const terminalSearch = new Set(['session_search','session_event_search','session_trace','session_event_trace','session_event_read'])

// The optional official plugin exposes raw event tools on the shared registry. Its
// cwd check alone does not distinguish an Alcor owner from another agent in that cwd.
export async function protectSessionTools(ctx,execution,next) {
  const prior=await next()
  if(!terminalSearch.has(execution.name) || prior?.kind==='deny')return prior
  const deny={kind:'deny',reason:'此范围含 Alcor 私人会话。仅可使用受限的本人历史检索。'}
  const {agent,signal}=execution
  const cwd=agent?.session?.header?.cwd
  if(!cwd || privatePreset(ctx.get('agentPresets')?.presetForSession(agent.session)))return deny
  try {
    const query=ctx.get('sessionQuery')
    const rows=await query.filterSessions([{kind:'cwd',values:[cwd]}],signal)
    for(const {header} of rows) {
      if(privatePreset(header.agentPreset) || ctx.get('dshMessageChannels')?.resolve?.(header.id))return deny
      if(!header.agentPreset) {
        const observed=await query.observeSession(header.id,{signal})
        try {
          const preset=observed.projections?.values?.agentPreset
          if(!preset || privatePreset(preset))return deny
        } finally {observed[Symbol.dispose]()}
      }
    }
    return prior
  } catch {return deny}
}

export function registerMemoryTool(ctx,router) {
  // DSH claims the inbox immediately before resolving conditional tools. Do not
  // put the memory schema in ordinary requests (even when recall is enabled).
  const claims=new WeakMap()
  ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
    if(message.source?.kind==='user-approval')return
    const owner=message.source?.kind==='user' && message.source.principal===undefined
    const text=owner && message.content.filter(b=>b.type==='text').map(b=>b.text).join(' ')
    claims.set(agent,{turn,requested:owner && /记忆|记住|记得|忘记|遗忘|忘掉|临时(模式|对话)|偏好|历史会话|上次|以后|记下|记一下|memor(?:y|ies)|forget|remember/i.test(text)})
  })
  ctx.tools.register(defineTool({
    name:'alcor_memory',
    description:'Owner-only memory and scoped user-history lookup. Use only a direct request. For edits use current id/version. Read alcor-knowledge for controls.',
    parameters:{
      action:{type:'string',enum:[...memoryReads,...memoryWrites],required:true},
      query:{type:'string'},id:{type:'string'},version:{type:'integer'},scope:{type:'string'},
      text:{type:'string'},type:{type:'string'},expiresAt:{type:'string'},pinned:{type:'boolean'},
      status:{type:'string'},key:{type:'string'},limit:{type:'integer'},offset:{type:'integer'},
      patch:{type:'object',additionalProperties:true},revision:{type:'integer'},confirm:{type:'boolean'},
    },
    output:{schema:{type:'object',additionalProperties:true},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
    execute:(args,execution)=>router.execute(args,execution),
  }),{when:({agent})=>{
    const claim=claims.get(agent)
    return !!claim?.requested && ctx.get('agents')?.turnBoundaryOf(agent.session)?.lastTurn===claim.turn &&
      ctx.get('agentPresets')?.presetForSession(agent.session)==='alcor'
  }})
}
