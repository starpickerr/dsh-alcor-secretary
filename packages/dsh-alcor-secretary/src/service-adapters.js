// Only the daily host uses its already configured providers. A lease pins the
// actual service and account generation, never a password or a provider URL.
import { organizerOperation,schoolOperation } from './service-operations.js'
import { randomUUID } from 'node:crypto'
import { permits, selectedScope } from '../../dsh-alcor-plugin-information/src/assignments.js'

// Cordis may create a fresh context proxy on every lookup. Compare only
// the service identity. Always invoke methods through the scoped proxy.
const identity = value => value?.[Symbol.for('cordis.original')] ?? value

function requireAccess(ok) {
  if (!ok) throw Error('服务或授权范围已变更，请重新授权。')
}
async function readTool(ctx,name,args,signal) {
  const {results}=await ctx.get('tools').execute({signal,calls:[
    {id:randomUUID(),type:'tool-call',name,arguments:JSON.stringify(args)},
  ]})
  const result=results[0]?.result
  requireAccess(result && !result.isError)
  return result.value?.structuredContent?.value
}

async function generate(llm,provider,model,prompt,signal) {
  let text='',complete=false
  for await (const chunk of llm.stream({provider,model,signal,maxTokens:1024,
    system:'这是独立开发测试。仅回答当前文本，不调用工具。',
    messages:[{role:'user',content:[{type:'text',text:prompt}]}]})) {
    signal.throwIfAborted()
    if (chunk.type==='text-delta') text+=chunk.text
    if (chunk.type==='finish') complete=chunk.reason.kind==='stop'
    requireAccess(text.length<=32000)
  }
  requireAccess(complete && text.trim())
  return [text]
}

export async function choices(ctx,service) {
  const business=service==='bills'||service==='briefing'
  const name=business?'alcorOrganizer':{email:'alcorMailConnection',school:'alcorElearning',model:'llm'}[service]
  const source=ctx.get(name)
  if (!source) return []
  const generation=source.generation
  const allowed=()=>business || service==='model' || permits(selectedScope(ctx,service==='email'?'@alcor/mail':'@alcor/elearning'),'alcor')
  if (!allowed()) return []
  function option(label,read,writable=false) {
    const valid=()=>requireAccess(identity(ctx.get(name))===identity(source) && !source.closed && source.generation===generation && allowed())
    return {id:randomUUID(),label,writable,valid,async run(input,signal,approve) {
      valid()
      const check=()=>{valid();signal.throwIfAborted()}
      const rows=await read(input,signal,approve,check)
      valid()
      signal.throwIfAborted()
      return rows
    }}
  }
  if (service==='model') {
    const providers=await source.listProviders()
    return (await Promise.all(providers.map(async ({id})=>{
      try {
        return (await source.listModels(id)).map(model=>option(id+' · '+(model.name||model.id),
          ({prompt},signal)=>generate(source,id,model.id,prompt,signal)))
      } catch { return [] }
    }))).flat()
  }
  if(business) {
    if(!source.developmentRecords || !source.developmentWrite) return []
    const kind=service==='bills'?'bill':'briefing'
    return [option(service==='bills'?'正式版账单':'正式版简报（可能含其他来源的摘要）',
      ({command},signal,approve,check)=>organizerOperation(source,kind,command,approve,check),true)]
  }
  const state=await source.state()
  if (!state.connected || !Number.isSafeInteger(generation)) return []
  if (service==='school') return [option('当前账号可见的课程和作业',({command},signal,approve,check)=>
    schoolOperation(command,(method,args)=>{
      check()
      return readTool(ctx,'mcp__elearning__'+method,args,signal)
    },approve),true)]
  return state.accounts.filter(a=>a.enabled).map(({id,user,folder,smtp_host})=>option(user+' · '+(folder||'INBOX'),async ({command},signal,approve,check)=>{
    if(command) {
      const {to,subject,body}=command
      await approve(['发件人 '+user,'收件人 '+to,'主题 '+subject,body].join('\n'))
      check()
      const sent=await readTool(ctx,'mcp__email__send_email',{account_id:id,to:[to],subject,body},signal)
      requireAccess(sent?.accepted?.includes(to) && !sent.refused?.length)
      return ['发件服务器已接受。']
    }
    const result=await readTool(ctx,'mcp__email__fetch_messages',{account_id:id,cursors:{},lookback_days:7,limit:20},signal)
    requireAccess(Array.isArray(result?.items) && !result.errors?.length)
    return result.items.slice(-20).reverse().map(row=>[row.occurred_at,row.sender,row.title].filter(v=>typeof v==='string').map(v=>v.slice(0,300)).join(' · '))
  },!!smtp_host))
}
