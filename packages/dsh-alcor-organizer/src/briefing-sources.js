import { toolDefinitions } from '../../dsh-alcor-plugin-information/src/host-tools.js'
import { directory, nativeSource, pluginPage, sourceId, validFilters } from './briefing-protocol.js'
import { connectorDiscovery, connectorPage, connectorOptions, allowedSource, legacyArguments, connectorMetadata, schoolProvider } from './briefing-connectors.js'
import { briefingSourceGroup, briefingGroupEnabled } from './source-groups.js'
import { randomUUID } from 'node:crypto'

const pluginPrefix = /^([A-Za-z0-9_-]{1,64})_briefing_sources$/
export class BriefingSourceAccessError extends Error {}

async function execute(ctx, name, args, signal) {
  if(!allowedSource(ctx,name))throw new BriefingSourceAccessError('来源已从 Alcor 移出。')
  if (name==='elearning_briefing_fetch' || name==='elearning_briefing_sources') {
    const service = schoolProvider(ctx)
    if (!service) throw new BriefingSourceAccessError('课程来源不可用。')
    const result = await (name.endsWith('_sources') ? service.sources(args) : service.fetch(args,signal))
    if (!schoolProvider(ctx)) throw new BriefingSourceAccessError('课程来源已停用。')
    return result
  }
  const batch = await ctx.tools.execute({ signal, calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }] })
  if(!allowedSource(ctx,name))throw new BriefingSourceAccessError('来源分配已变化。')
  const result = batch.results[0]?.result
  if (!result || result.isError) {
    let detail = result?.error?.message || '来源插件未返回结果，请检查插件连接与状态。'
    try {
      const parsed = JSON.parse(detail)
      if (typeof parsed.error_code === 'string' && typeof parsed.message === 'string') detail = `[${parsed.error_code}] ${parsed.message}`
    } catch { /* Host errors can also be plain text. */ }
    throw new Error(`${name}：${detail}`)
  }
  return result.value?.structuredContent?.value ?? result.value
}

export function localBriefingSources() {
  return [{ source: 'calendar_agenda', accountId: 'local', label: 'Alcor 日程' }, { source: 'alcor_tasks', accountId: 'local', label: 'Alcor 事务' }, { source: 'alcor_bills', accountId: 'local', label: 'Alcor 账单' }]
}

export async function discoverBriefingSources(ctx, {preferences=[],legacyPolicy}={}) {
  const sources = localBriefingSources(), errors = [], providers = []
  const names = new Set(toolDefinitions(ctx.tools).map(tool => tool.name).filter(name=>allowedSource(ctx,name)))
  const prefixes = [...names].map(name=>pluginPrefix.exec(name)?.[1]).filter(prefix =>
    prefix && prefix !== 'elearning' && names.has(prefix + '_briefing_fetch'))
  if (schoolProvider(ctx)) prefixes.push('elearning')
  const results = await Promise.allSettled(prefixes.map(async prefix => {
    const metadata = await connectorMetadata(ctx,prefix,legacyPolicy)
    const raw = await execute(ctx,prefix+'_briefing_sources',metadata.request,AbortSignal.timeout(15000))
    const catalog = directory.parse(raw)
    return catalog.sources.map(row => {
      if (!validFilters(row.filters,row.defaults)) throw Error('来源默认范围无效。')
      const source = sourceId(prefix,row.id)
      const args = {source_id:row.id}
      if (row.models?.length) args.models = row.models
      if (catalog.incremental) args.incremental = true
      if (row.defaults) args.filters = row.defaults
      const config = {source,accountId:row.account_id,label:row.label,tool:prefix+'_briefing_fetch',method:'briefing_fetch',arguments:args}
      metadata.check(config,preferences)
      return {config,provider:{source,accountId:config.accountId,label:catalog.label ?? prefix,description:catalog.description ?? '',
        filters:row.filters,links:catalog.link_fields ?? [],incremental:!!catalog.incremental}}
    })
  }))
  results.forEach((result,index)=>{
    if (result.status==='rejected') {
      errors.push(prefixes[index]+' 的简报来源目录不可用，请检查连接。')
      return
    }
    for (const {config,provider} of result.value) {
      providers.push(provider)
      sources.push(config)
    }
  })
  const connections = await connectorDiscovery(ctx,execute,names,sources,errors,prefixes)
  return { sources: [...new Map(sources.map(source => [JSON.stringify([source.source,source.accountId]), source])).values()], connections, providers, errors }
}

export async function briefingSourceOptions(ctx, source) {
  if (source.method!=='briefing_fetch') return connectorOptions(ctx,source,execute)
  const config = nativeSource.parse(source)
  const prefix = config.tool.slice(0,-'_briefing_fetch'.length)
  const metadata = await connectorMetadata(ctx,prefix)
  metadata.check(config,[])
  const catalog = directory.parse(await execute(ctx,prefix+'_briefing_sources',{
    source_id:config.arguments.source_id,account_id:config.accountId,include_options:true,
  },AbortSignal.timeout(185000)))
  const row = catalog.sources.find(item=>item.account_id===config.accountId && item.id===config.arguments.source_id)
  if (!row) throw Error('来源账号已变化，请刷新简报来源。')
  return row.filters
}

export async function readBriefingSourcePage(ctx, config, window) {
  if (config.method!=='briefing_fetch') return connectorPage(ctx,config,window,execute,BriefingSourceAccessError)
  if (!nativeSource.safeParse(config).success) throw new BriefingSourceAccessError('插件来源标识无效，请重新选择。')
  const { since, until, offset, cursors, signal } = window
  const {source_id,filters,incremental,models} = config.arguments
  const value = pluginPage.parse(await execute(ctx,config.tool,{source_id,account_id:config.accountId,since,until,offset,limit:100,
    ...(models ? {models} : {}),...(filters ? {filters} : {}),...(incremental ? {cursors} : {})},signal))
  if (value.account_id!==config.accountId || value.source_id!==source_id) throw new BriefingSourceAccessError('插件返回了不同账号或范围的数据，已拒绝使用。')
  return {...value,source:config.source}
}

// A briefing source needs both plugin/account availability and its independent source switch.
export function effectiveBriefingSources(preferences, available, groups = {}, providers = []) {
  return available.flatMap(source=>{
    const group = briefingSourceGroup(source)
    const native = source.method==='briefing_fetch'
    if (!briefingGroupEnabled(group,preferences,groups,native)) return []
    const scoped = preferences.filter(item=>briefingSourceGroup(item)===group)
    const saved = scoped.find(item=>item.source===source.source && item.accountId===source.accountId &&
      (item.tool===source.tool || native && item.method!=='briefing_fetch'))
    // A switch enables the saved choices, never future accounts added to a provider.
    if (!saved && (native || scoped.length && (group==='elearning' || group.startsWith('plugin:')))) return []
    if (!native) return [legacyArguments(source,saved)]
    const filters = saved.arguments?.filters
    if (!filters) return [source]
    const merged = {...source.arguments.filters,...filters}
    if (source.source === 'elearning' && source.arguments.filters?.course_ids && merged.course_ids) {
      merged.course_ids=merged.course_ids.filter(id=>source.arguments.filters.course_ids.includes(id))
      if (!merged.course_ids.length) return []
    }
    const provider = providers.find(row => row.source === source.source && row.accountId === source.accountId)
    if (provider && !validFilters(provider.filters, merged)) return []
    return [{...source,arguments:{...source.arguments,filters:merged}}]
  })
}
