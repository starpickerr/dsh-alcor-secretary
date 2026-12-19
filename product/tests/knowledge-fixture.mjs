import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { BusinessWorker } from '../../packages/dsh-alcor-organizer/src/business.js'
import { createKnowledgeAccess } from '../../packages/dsh-alcor-secretary/src/knowledge-access.js'
export const guide = '帮我整理一套算法期末复习指南。'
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

  const knowledgeWorker = start('knowledge_worker.py')
  const library = (method,args={},identity=scope('first','work-a','agent'),request_id=randomUUID()) =>
    knowledgeWorker.call('invoke',{domain:'knowledge',method,arguments:args,request_id,...identity})
  const calls = []
  const workspaces = [{id:'work-a',sessionIds:['first','second','third','qq','wechat','onebot-group-603']},
    {id:'work-b',sessionIds:['other']}]
  const services = {
    workspaceRegistry:{list:()=>workspaces},
    agentPresets:{presetForSession:session=>session.header.agentPreset || 'alcor'},
    dshMessageChannels:{resolve:id=>['qq','wechat'].includes(id)?{channel:id}:undefined},
  }
  const ctx={
    alcorOrganizer:{privateKnowledge:(method,...args)=>{
      calls.push({service:'knowledge',method})
      return library(method,...args)
    }},
    get:key=>services[key],
  }
  const agent = (id='first',header={})=>({session:{id,header:{...Session.create(id).header,...header}},ctx})
  const learn = () => Promise.all(lessons.map(([title,text]) => library('save',{title,text})))
  const route = () => {
    const router = createKnowledgeAccess(ctx, actor=>actor?.personal !== false)
    const prepare = (text,subject=agent(),turn=1) => {
      const messages=[createUserMessage({source:{kind:'user'},content:[{type:'text',text}]})]
      router.begin({agent:subject,turn,messages})
    }
    return {router,prepare}
  }
  const close = async () => {
    await knowledgeWorker.close()
    await rm(dir,{recursive:true,force:true})
  }
  return {library,calls,workspaces,ctx,agent,learn,route,close,knowledgeWorker}
}
