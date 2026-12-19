import { toolSchema } from '../../dsh-alcor-plugin-information/src/host-tools.js'
// Compatibility adapters. The generic protocol never probes arbitrary MCP tools.
import { canonicalPackage } from './package-names.js'
import {permits,selectedScope} from '../../dsh-alcor-plugin-information/src/assignments.js'
import { z } from 'zod'

export function allowedSource(ctx,tool) {
  const name=(tool?.startsWith('mcp__email__') || tool?.startsWith('mcp__mail__'))?'@alcor/mail':(tool?.startsWith('mcp__elearning__') || tool?.startsWith('elearning_briefing_'))?'@alcor/elearning':null
  return !name || permits(selectedScope(ctx,name),'alcor')
}

export async function connectorDiscovery(ctx,execute,names,sources,errors,prefixes) {
  try {
    const school = !prefixes.includes('elearning') && permits(selectedScope(ctx,'@alcor/elearning'),'alcor') && await ctx.get('alcorElearning')?.briefingSource()
    if (school && names.has(school.tool)) sources.push(school)
  } catch (error) { errors.push(`学校来源不可用：${error.message || '未返回具体原因，请检查插件连接。'}`) }
  for (const name of names) {
    if (!/^mcp__(mail|email)__list_sources$/.test(name)) continue
    const fetch = name.replace(/list_sources$/, 'fetch_messages')
    if (!names.has(fetch)) continue
    try {
      const rows = await execute(ctx, name, {}, AbortSignal.timeout(15000))
      if (!Array.isArray(rows)) throw new Error('来源目录不可用')
      for (const row of rows) if (row.source === 'email' && typeof row.account_id === 'string' && typeof row.mailbox_id === 'string') {
        sources.push({ source: 'email', accountId: row.account_id, label: String(row.name || '邮箱'), tool: fetch, method: 'fetch_messages', arguments: { account_id: row.mailbox_id } })
      }
    } catch (error) { errors.push(`邮件来源目录不可用：${error.message || '未返回具体原因，请检查连接后刷新。'}`) }
  }
  const connections = []
  for (const [service, type, name, label] of [
    ['alcorElearning', 'elearning', '@alcor/elearning', 'eLearning'],
    ['alcorMailConnection', 'email', '@alcor/mail', '邮件'],
  ]) {
    if (!permits(selectedScope(ctx,name),'alcor')) continue
    if (type==='elearning' && prefixes.includes(type) && sources.some(s=>s.source===type)) continue
    const connection = ctx.get(service)
    if (!connection) continue
    let status = 'unavailable'
    try {
      const state = await connection.state()
      const sample = type==='email' && connection.mockBriefing?.()
      if (sample) sources.push(sample)
      status = !state.configured ? 'unconfigured' : !state.connected ? 'disconnected' : type === 'email' && state.accounts?.length && !state.accounts.some(account => account.enabled) ? 'disabled' : sources.some(source => source.source === type) ? 'ready' : 'unavailable'
    } catch { /* Keep installed connections visible even when their status cannot be read. */ }
    const currentName = canonicalPackage(name)
    const started = ctx.get('profileContext')?.startedBundles || []
    connections.push({ package: [currentName, name, name.replace('@alcor/', '@stella/')].find(id => started.includes(id)) ?? currentName, label, status })
  }
  return connections
}

export async function connectorOptions(ctx, source, execute) {
  if (source.source !== 'elearning') throw new Error('此来源的范围由连接插件管理。')
  if(!permits(selectedScope(ctx,'@alcor/elearning'),'alcor'))throw Error('学校来源没有分配给 Alcor。')
  const school = ctx.get('alcorElearning')
  const current = await school?.briefingSource()
  if (!current || current.accountId !== source.accountId || current.tool !== source.tool) throw new Error('来源账号已变化，请刷新简报来源。')
  const courses = typeof school.courseOptions === 'function' ? await school.courseOptions()
    : await execute(ctx, 'mcp__elearning__list_courses', {}, AbortSignal.timeout(185000))
  return z.array(z.object({ id: z.string(), name: z.string() })).parse(courses)
}

export async function connectorPage(ctx, config, { since, until, offset, cursors, signal },execute,BriefingSourceAccessError) {
  const owner={email:'@alcor/mail',elearning:'@alcor/elearning'}[config.source]
  if(owner && !permits(selectedScope(ctx,owner),'alcor'))throw new BriefingSourceAccessError('来源没有分配给 Alcor。')
  if (config.source==='email') {
    const mail = ctx.get?.('alcorMailConnection')
    const sample = mail?.mockBriefing?.()
    if (sample || config.accountId==='dev-local') {
      if (!sample || sample.accountId!==config.accountId || sample.arguments.account_id!==config.arguments?.account_id
          || sample.tool!==config.tool) throw new BriefingSourceAccessError('邮箱账号已变化，请刷新简报来源。')
      const result = await mail.pageCall('fetch_messages',{...sample.arguments,since,until},signal)
      return {...result,source:'email',account_id:sample.accountId,next_offset:null,errors:[]}
    }
  }
  const schema = config.method === 'fetch' && config.source === 'elearning' ? toolSchema(ctx.tools, config.tool) : undefined
  if (schema && !schema.parameters.properties?.cursors) throw new Error('请更新 eLearning 插件后生成简报，当前版本不支持增量读取。')
  const args = { ...config.arguments, since, until, ...(config.method === 'fetch' ? { offset, limit: 50, cursors } : { cursors }) }
  const value = await execute(ctx, config.tool, args, signal)
  if (!value || !Array.isArray(value.items ?? value.source_items)) throw new Error('来源返回格式无效。')
  if ((value.source && value.source !== config.source) || (value.account_id && value.account_id !== config.accountId)) throw new BriefingSourceAccessError('来源账号与简报配置不一致，请重新选择账号。')
  if ((value.items ?? value.source_items).some(item => (item.source && item.source !== config.source) || (item.account_id && item.account_id !== config.accountId))) throw new BriefingSourceAccessError('来源账号已变化，请重新选择简报来源。')
  return value
}


export function legacyArguments(source,saved) {
  if (source.source==='elearning' && Object.hasOwn(source.arguments ?? {}, 'course_ids')) {
    return {...source,arguments:{...saved?.arguments,...source.arguments}}
  }
  return source.source!=='email' && saved?.arguments ? {...source,arguments:saved.arguments} : source
}

// A private service transport prevents model calls to the owner's full course directory.
export function schoolProvider(ctx) {
  if (!allowedSource(ctx,'elearning_briefing_sources')) return
  return ctx.get?.('alcorElearning')?.briefingProvider?.()
}

export function connectorMetadata(ctx,prefix,legacyPolicy) {
  if (prefix!=='elearning') return {request:{},check(){}}
  if (!schoolProvider(ctx)) throw Error('学校来源不可用。')
  return {request:{legacy_policy:legacyPolicy ?? {}},check(config,preferences){
    const old = preferences.find(s=>s.source===config.source && s.accountId===config.accountId)
    const previous = old?.arguments?.filters?.course_ids ?? old?.arguments?.course_ids
    const allowed = config.arguments.filters?.course_ids
    if (previous?.length) {
      const kept = previous.filter(id=>!allowed || allowed.includes(id))
      if (!kept.length) throw Error('课程范围已变化，请重新确认。')
      config.arguments.filters = {...config.arguments.filters,course_ids:kept}
    }
  }}
}
