// The two workers are real. Only the DSH transport, author identity and session log are synthetic.
import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'

export const guide = '帮我整理一套算法期末复习指南。'
export const followup = '继续上次的算法复习，今天学习动态规划。'
export const lessons = [
  ['算法课程讲义', '第六章：动态规划和最优子结构，例题编号 DP721。'],
  ['算法复习笔记', '动态规划：先定义状态，再列出转移方程。'],
  ['算法历史作业', '动态规划错题：背包容量要按降序遍历。'],
  ['算法期末考试范围', '重点考查动态规划和图论，不考网络流。'],
]
export const scope = (sessionId='first', workspaceId='work-a', actor='hook') => ({
  workspaceId, sessionId, actor, temporary:false,
})

export async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'alcor-private-test-'))
  const start = file => new BusinessWorker(dir, {worker:new URL('../../packages/dsh-alcor-secretary/business/'+file,import.meta.url)})
  const memoryWorker = start('worker.py')
  const knowledgeWorker = start('knowledge_worker.py')
  const memory = (method,args={},identity=scope('settings','work-a','owner')) =>
    memoryWorker.call('memory',{method,args,...identity})
  const library = (method,args={},identity=scope('first','work-a','agent'),request_id=randomUUID()) =>
    knowledgeWorker.call('invoke',{domain:'knowledge',method,arguments:args,request_id,...identity})
  const calls = []
  const workspaces = [{id:'work-a',sessionIds:['first','second','third','qq','wechat','onebot-group-603']},
    {id:'work-b',sessionIds:['other']}]
  const events = new Map()
  const services = {
    workspaceRegistry:{list:()=>workspaces},
    agentPresets:{presetForSession:session=>session.header.agentPreset || 'alcor'},
    dshMessageChannels:{resolve:id=>['qq','wechat'].includes(id)?{channel:id}:undefined},
    sessionQuery:{readSurface:async id=>{
      calls.push({service:'history',id})
      return {session:{id,agentPreset:'alcor'},events:events.get(id) || []}
    }},
  }
  const invoke = (service,fn) => async (method,args,identity,...rest) => {
    const record={service,method,workspace:identity?.workspaceId}
    calls.push(record)
    const start=performance.now()
    try {
      const result=await fn(method,args,identity,...rest)
      if (method==='recall') {
        record.hits=result.items.length
        record.estimate=result.estimatedTokens
        record.cacheHits=result.cacheHits
      }
      return result
    } finally {record.ms=performance.now()-start}
  }
  const ctx={
    alcorOrganizer:{privateMemory:invoke('memory',memory),privateKnowledge:invoke('knowledge',library)},
    get:key=>services[key],
  }
  const agent = (id='first',header={})=>{
    const session=Session.create(id)
    return {session:Object.keys(header).length?{id,header:{...session.header,...header}}:session,ctx}
  }
  const configure = async patch=>memory('configure',{patch,revision:(await memory('settings')).revision})
  const learn = async () => {
    const docs=[]
    for (const [title,text] of lessons) docs.push(await library('save',{title,text}))
    return docs
  }
  const route = async () => {
    const { createContextRouter } = await import('../../packages/dsh-alcor-secretary/src/context-router.js')
    const router = createContextRouter(ctx, actor=>actor?.personal !== false)
    const prepare = async (text,subject=agent(),turn=1,source='user') => {
      const messages=[createUserMessage({source:{kind:source},content:[{type:'text',text}]})]
      const payload={agent:subject,turn,step:1,signal:AbortSignal.timeout(15000),messages}
      const decision=await router.prepare(payload,{kind:'accept',messages:[...messages]})
      return decision.messages.filter(m=>m.source?.kind==='alcor-context')
    }
    return {router,prepare}
  }
  const close = async () => {
    await Promise.all([memoryWorker.close(),knowledgeWorker.close()])
    await rm(dir,{recursive:true,force:true})
  }
  return {memory,library,calls,workspaces,events,ctx,agent,configure,learn,route,close,memoryWorker,knowledgeWorker}
}
