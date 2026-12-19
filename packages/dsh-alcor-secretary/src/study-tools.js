import { toolDefinitions } from '../../dsh-alcor-plugin-information/src/host-tools.js'
import {routeIntent} from './context-router.js'

// A narrow relevance mask for clearly educational turns, not an authorization
// grant. Explicit mixed requests still go through all of DSH's normal checks.
const study = /复习|课程笔记|学习(?:资料|计划|进度)|讲义|课件|错题|练习题|题库|备考|论文|研究笔记|课程作业|学习[\p{L}]{2,18}|(?:整理|根据|阅读|总结|提炼).*(?:课堂|笔记|教材)|study guide|lecture notes|review my|practice questions|research paper/iu
const business = /日程|行程|日历|考试(?:时间|日期)|计划表|安排|时间表|空闲|待办|任务|事务|提醒|定时|自动化|账单|开销|消费|预算|简报|日报|报销|日记|日签|打卡|截止日期|行事历|约会|schedule|agenda|calendar|tasks?|to-?dos?|bills?|budget|remind|briefing/i
const local = /终端|程序|代码|编程|调试|编译|运行|执行|验证|实践|模拟|脚本|仓库|项目目录|本地|文件|桌面|附件|导出|下载|上传|导入|路径|源码|示例工程|命令行|写入|生成.{0,6}(?:ppt|pdf|word)|[\\/]|\.(?:md|pdf|tex|docx?|pptx?|py|js|ts|cpp|java|xlsx?|csv|png|jpe?g)\b|\b(?:bash|shell|pwsh|terminal|files?|code|coding|program|compile|run|execute|test|debug|implementation|implement)\b/i
const external = /邮箱|邮件|收件箱|微信|校园|教务|课程平台|课程网站|公告|联网|网页|网上|网址|搜网|搜索引擎|外部|插件|工具|授权|允许|使用.+查|查收|发给|发送|检索网站|\b(?:e-?learning|e-?mail|qq|web|search the internet|github|mcp|canvas|notion)\b/i
const explicit = /(?:调用|使用|打开|运行|用)\s*(?:alcor_|mcp__|session_)|(?:查看|检查|诊断|分析).*(?:日志|故障|报错|连接)|所有(?:数据源|来源|可用资料)|all available sources/i
const shellNames=new Set(['bash','pwsh','read','read_image','edit','write','glob','grep','apply_patch','job_output','job_list','job_kill'])
const serviceName=/^(?:alcor_(?:business|review_tasks|generate_briefing|import_bills|import_dates|export_bills|read_logs)|schedule_.+)$/

// A question about the owner's habits is not an implicit request to search
// their documents. Leave mixed, historical and explicit source requests alone.
function preferenceOnly(text) {
  if(!/(?:我(?:的[\p{L}]{0,8}|平时|一般|通常|最|更|比较)?(?:习惯|偏好|喜欢|常用|通常用)|\bmy preferences?\b|\bdo I (?:usually|prefer|like)\b)/iu.test(text)
    || !/[?？]|什么|哪种|哪些|如何|吗|\b(?:what|which|how)\b/i.test(text)
    || /查找|查询|查阅|搜|检索|参考|根据|对照|阅读|总结|记录|保存|修改|笔记|讲义|教材|档案|历史|复习|\b(?:search|library|look up|materials?|history)\b/i.test(text))return false
  const intent=routeIntent(text)
  return !intent.skip && !intent.history && !intent.knowledge
}

export function studyFilter(text) {
  if(explicit.test(text))return null
  if(preferenceOnly(text))return name=>name==='alcor_knowledge'
  if(!study.test(text))return null
  const needsBusiness=business.test(text), needsFiles=local.test(text), needsExternal=external.test(text)
  return name => (!needsBusiness && serviceName.test(name)) ||
      (!needsFiles && shellNames.has(name)) ||
      (!needsExternal && /^(?:mcp__email__|mcp__mail__|mcp__elearning__)/.test(name))
}

export function registerStudyScope(ctx) {
  const turns=new Map()
  function release(agent) {
    const saved=turns.get(agent)
    turns.delete(agent)
    saved?.dispose?.()
    return saved
  }
  ctx.on('agent/disposed',({agent})=>release(agent))
  ctx.effect(()=>()=>{for(const agent of turns.keys())release(agent)})
  // This event precedes tools.resolve / system prompt assembly. Restrict only
  // inherited tools. Some presets own a local shell: also check dispatch below.
  ctx.on('agent/inbox/claimed',({agent,turn,message})=>{
    if(message.source?.kind==='user-approval')return
    const old=release(agent)
    if(message.source?.kind!=='user'||message.source.principal!==undefined ||
      ctx.get('agentPresets')?.presetForSession(agent.session)!=='alcor')return
    const blocks=message.content||[]
    if(blocks.some(block=>block.type!=='text'))return
    const text=(old?.turn===turn ? old.text+'\n':'')+blocks.map(block=>block.text).join('\n')
    const deny=studyFilter(text)
    if(!deny)return
    const state={turn,text,deny}
    turns.set(agent,state)
    const names=toolDefinitions(ctx.tools, agent).map(tool=>tool.name).filter(deny)
    const scoped=agent.ctx?.get?.('tools')
    if(!names.length || !scoped?.restrict)return
    try { state.dispose=scoped.restrict({deny:names}) }
    catch {
      // A local tool cannot be named in restrict(). Keep the execution
      // guard, and still mask every global tool from the prompt.
      const globals=toolDefinitions(ctx.tools).map(t=>t.name).filter(deny)
      if(globals.length)state.dispose=scoped.restrict({deny:globals})
    }
  })
  ctx.tools.guard(execution=>{
    const state=turns.get(execution.agent)
    if(state && state.turn===ctx.get('agents')?.turnBoundaryOf(execution.agent.session)?.lastTurn && state.deny(execution.name))
      return execution.name==='alcor_knowledge'
        ? '本轮仅询问个人偏好，请以已授权的偏好为准，缺少依据时说明未知。'
        : '当前学习请求未涉及此来源，请依据已有知识资料回答。'
  })
}
