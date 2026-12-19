import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverBriefingSources, readBriefingSourcePage, briefingSourceOptions, effectiveBriefingSources, localBriefingSources } from '../../packages/dsh-alcor-organizer/src/briefing-sources.js'
import { schemas } from '../../packages/dsh-alcor-organizer/src/remote.js'
import { BriefingGenerator } from '../../packages/dsh-alcor-organizer/src/briefing.js'

const source = { source: 'plugin:notes:inbox', accountId: 'account-1', label: 'Notes', tool: 'notes_briefing_fetch', method: 'briefing_fetch', arguments: { source_id: 'inbox' } }
const options = { since: '2026-11-04T00:00:00Z', until: '2026-11-05T00:00:00Z', offset: 0, cursors: {}, signal: new AbortController().signal }
const output = value => ({ results: [{ result: { isError: false, value } }] })

test('explicit local-only selection with only external preferences fails before worker or cursor changes', async () => {
  const preferences = [{source:'elearning',accountId:'school'}, ...[1,2,3].map(id=>({source:'email',accountId:`mail-${id}`}))]
  const groups = {stella_bills:false, alcor_bills:false}
  const sources = effectiveBriefingSources(preferences, localBriefingSources(), groups)
  assert.deepEqual(sources, [])
  const calls = []
  const generator = new BriefingGenerator({}, {call: async (...args) => {calls.push(args); throw new Error('unexpected worker call')}})
  await assert.rejects(generator.start({record:{date:'2026-11-07',notes:''},requestId:'synthetic',sources}), /请选择简报来源/)
  assert.deepEqual(calls, [])
})

test('installed sources remain discoverable before account setup without reading content or exposing credentials', async () => {
  const states = new Map([
    ['alcorElearning', { state: async () => ({ installed: true, configured: false, connected: false }), briefingSource: async () => null }],
    ['alcorMailConnection', { state: async () => ({ installed: true, configured: false, connected: false, accounts: [], password: 'must not expose' }) }],
  ])
  const ctx = { get: key => states.get(key), tools: { definitions: () => [], execute: async () => { assert.fail('Unconfigured sources must not execute tools') } } }
  const result = await discoverBriefingSources(ctx)
  assert.deepEqual(result.connections, [
    { package: '@starpickerr/dsh-fudan-elearning', label: 'eLearning', status: 'unconfigured' },
    { package: '@starpickerr/dsh-email', label: '邮件', status: 'unconfigured' },
  ])
  assert.deepEqual(result.sources.map(row => row.source), ['calendar_agenda', 'alcor_tasks', 'alcor_bills'])
  assert.deepEqual(result.errors, [])
  states.set('alcorElearning', { state: async () => ({ installed: true, configured: true, connected: false }), briefingSource: async () => null })
  assert.equal((await discoverBriefingSources(ctx)).connections[0].status, 'disconnected')
  states.clear()
  assert.deepEqual((await discoverBriefingSources(ctx)).connections, [])
})

test('connected account discovery replaces setup state and reports missing enabled accounts', async () => {
  const school = { source: 'elearning', accountId: 'school', tool: 'mcp__elearning__fetch', method: 'fetch', arguments: {} }
  const ctx = { get: key => key === 'alcorElearning'
    ? { state: async () => ({ installed: true, configured: true, connected: true }), briefingSource: async () => school }
    : { state: async () => ({ installed: true, configured: true, connected: true }) }, tools: {
      definitions: () => [{ name: school.tool }], execute: async () => { assert.fail('No fetch during discovery') },
    } }
  const result = await discoverBriefingSources(ctx)
  assert.deepEqual(result.sources.at(-1), school)
  assert.equal(result.connections[0].status, 'ready')
  assert.equal(result.connections[1].status, 'unavailable')
})

test('native discovery calls only explicit metadata adapters, never fetch or unrelated tools', async () => {
  const calls = []
  const ctx = { get: () => undefined, tools: {
    definitions: () => ['notes_briefing_sources', 'notes_briefing_fetch', 'dangerous_run', 'unused_briefing_sources', 'broken_briefing_sources', 'broken_briefing_fetch'].map(name => ({ name })),
    execute: async ({ calls: [call] }) => { calls.push(call.name); if (call.name.startsWith('broken')) throw new Error('offline'); return output({ sources: [{ id: 'inbox', account_id: 'account-1', label: 'Notes', secret: 'must not expose metadata extras' }] }) },
  } }
  const result = await discoverBriefingSources(ctx)
  assert.deepEqual(calls, ['notes_briefing_sources', 'broken_briefing_sources'])
  assert.deepEqual(result.sources.at(-1), source)
  assert.deepEqual(schemas.briefingSources.parse([source]), [source])
  assert.equal(result.errors.length, 1)
  assert.throws(() => schemas.briefingSources.parse([{ ...source, tool: 'dangerous_run' }]))
  assert.throws(() => schemas.briefingSources.parse([{ ...source, arguments: { source_id: 'another' } }]))
})

test('native page conversion validates resource, account and timestamps before accepting content', async () => {
  const value = { source_id: 'inbox', account_id: 'account-1', items: [{ source_id: 'note-1', title: 'Note', occurred_at: options.since, snippet: 'Brief me' }], next_offset: null }
  const ctx = { tools: { execute: async ({ calls: [call] }) => {
    assert.equal(call.name, source.tool)
    assert.deepEqual(JSON.parse(call.arguments), { source_id: 'inbox', account_id: 'account-1', since: options.since, until: options.until, offset: 0, limit: 100 })
    return output(value)
  } } }
  assert.equal((await readBriefingSourcePage(ctx, source, options)).source, source.source)
  value.account_id = 'changed-account'
  await assert.rejects(readBriefingSourcePage(ctx, source, options), /不同账号/)
  value.account_id = source.accountId; value.source_id = 'private'
  await assert.rejects(readBriefingSourcePage(ctx, source, options), /范围/)
  value.source_id = 'inbox'; value.items[0].occurred_at = 'not a date'
  await assert.rejects(readBriefingSourcePage(ctx, source, options))
})

test('native pagination rechecks authorization and handles disabled providers as a failure', async () => {
  let pages = 0
  const ctx = { tools: { execute: async () => { pages++; return output({ source_id: 'inbox', account_id: 'account-1', items: [], next_offset: 1 }) } } }
  const generator = new BriefingGenerator(ctx, { call: async () => ({}) })
  await assert.rejects(generator.collect(source, options.since, options.until, options.signal, async () => { if (pages) throw new Error('revoked') }), /revoked/)
  assert.equal(pages, 1)
  ctx.tools.execute = async () => { throw new Error('plugin disabled') }
  assert.deepEqual((await generator.collect(source, options.since, options.until, options.signal)).errors, ['plugin disabled'])
})

test('course metadata refuses a changed account before calling its plugin', async () => {
  let calls = 0
  const ctx = { get: () => ({ briefingSource: async () => ({ accountId: 'new-account', tool: 'mcp__elearning__fetch' }) }), tools: { execute: async () => { calls++ } } }
  await assert.rejects(briefingSourceOptions(ctx, { source: 'elearning', accountId: 'old-account', tool: 'mcp__elearning__fetch' }), /账号已变化/)
  assert.equal(calls, 0)
})

test('eLearning briefing respects its 50-row limit and collects every subsequent page', async () => {
  const school = { source: 'elearning', accountId: 'school', tool: 'mcp__elearning__fetch', method: 'fetch', arguments: { course_ids: ['synthetic-course'] } }
  const records = Array.from({length:105}, (_,index) => ({source:'elearning',account_id:'school',source_id:'item-'+index,payload:{resource_type:'assignment'}}))
  const offsets = []
  const ctx = { tools: { execute: async ({calls:[call]}) => {
    assert.equal(call.name,school.tool)
    const args=JSON.parse(call.arguments)
    if (args.limit > 50) throw new Error('limit must be between 1 and 50')
    assert.deepEqual(args.course_ids,['synthetic-course'])
    assert.equal(args.since,options.since)
    assert.equal(args.until,options.until)
    offsets.push(args.offset)
    const page=records.slice(args.offset,args.offset+args.limit)
    return output({structuredContent:{value:{source_items:page,next_offset:args.offset+page.length<records.length?args.offset+page.length:null,errors:[]}}})
  } } }
  const result=await new BriefingGenerator(ctx,{call:async()=>({})}).collect(school,options.since,options.until,options.signal)
  assert.deepEqual(result.errors,[])
  assert.deepEqual(result.items,records)
  assert.deepEqual(offsets,[0,50,100])
})


test('old eLearning adapters fail clearly instead of silently reading without incremental state', async () => {
  const config={source:'elearning',accountId:'school',tool:'mcp__elearning__fetch',method:'fetch',arguments:{}}
  const ctx={tools:{schemas:()=>[{name:config.tool,parameters:{properties:{since:{type:'string'}}}}],execute:async()=>assert.fail('Old full fetch must not run')}}
  await assert.rejects(readBriefingSourcePage(ctx,config,options),/不支持增量读取/)
})


test('no selected sources cannot return a previous implicitly local daily report', async () => {
  const generator=new BriefingGenerator({}, {call:async()=>assert.fail('Empty selection must not load or reuse a previous report')})
  await assert.rejects(generator.generate({record:{date:'2026-11-06',notes:''},requestId:'same-scheduled-id',parent:{},sources:[]}),/请选择简报来源/)
})


test('plugin account availability replaces external briefing subscriptions while preserving saved course scope', async () => {
  const { effectiveBriefingSources } = await import('../../packages/dsh-alcor-organizer/src/briefing-sources.js')
  const mail = id => ({ source: 'email', accountId: id, tool: 'mcp__email__fetch_messages', arguments: { account_id: id } })
  const school = { source: 'elearning', accountId: 'school', tool: 'mcp__elearning__fetch', arguments: {} }
  const local = { source: 'alcor_tasks', accountId: 'local' }
  const preferences = [mail('disabled'), { ...school, arguments: { course_ids: ['chosen'] } }]
  const available = [mail('enabled-1'), mail('enabled-2'), school, local]
  const effective = effectiveBriefingSources(preferences, available)
  assert.deepEqual(effective.filter(row => row.source === 'email').map(row => row.accountId), ['enabled-1', 'enabled-2'])
  assert.deepEqual(effective.find(row => row.source === 'elearning').arguments, { course_ids: ['chosen'] })
  const changedSchool = { ...school, accountId: 'new-school' }
  assert.deepEqual(effectiveBriefingSources(preferences, [changedSchool], { elearning: true }), [])
  assert.deepEqual(effectiveBriefingSources([{ ...changedSchool, arguments: { course_ids: ['confirmed'] } }], [changedSchool])[0].arguments,
    { course_ids: ['confirmed'] })
  assert(!effective.some(row => row.source === 'alcor_tasks'), 'No implicit local sources')
  assert.deepEqual(effectiveBriefingSources(preferences, []), [], 'Disabled integration cannot retain access through an old preference')
  assert.deepEqual(effectiveBriefingSources([], available).find(row => row.source === 'elearning').arguments, {})
})


test('briefing group switches cannot bypass disabled plugins and preserve independent plugin availability', async () => {
  const { effectiveBriefingSources } = await import('../../packages/dsh-alcor-organizer/src/briefing-sources.js')
  const mail = { source: 'email', accountId: 'enabled', tool: 'mcp__email__fetch_messages', arguments: { account_id: 'enabled' } }
  const local = { source: 'alcor_tasks', accountId: 'local' }
  assert.deepEqual(effectiveBriefingSources([], [mail], { email: false }), [])
  assert.deepEqual(effectiveBriefingSources([], [], { email: true }), [])
  assert.deepEqual(effectiveBriefingSources([], [mail], { email: true }), [mail])
  assert.deepEqual(effectiveBriefingSources([], [local], { alcor_tasks: true }), [local])
  assert.deepEqual(effectiveBriefingSources([local], [local], { alcor_tasks: false }), [])
  const one = { source: 'plugin:notes:one', accountId: 'notes', tool: 'notes_briefing_fetch' }
  const two = { ...one, source: 'plugin:notes:two' }
  assert.deepEqual(effectiveBriefingSources([one], [one, two], { 'plugin:notes': true }), [one])
})

test('briefing uses the current connector course scope rather than old briefing preferences', async () => {
  const { effectiveBriefingSources } = await import('../../packages/dsh-alcor-organizer/src/briefing-sources.js')
  const source = { source: 'elearning', accountId: 'school', tool: 'mcp__elearning__fetch' }
  const previous = [{ ...source, arguments: { course_ids: ['old'] } }]
  for (const course_ids of [['new'], null]) {
    const current = { ...source, arguments: { course_ids } }
    assert.deepEqual(effectiveBriefingSources(previous, [current]), [current])
    assert.deepEqual(effectiveBriefingSources(previous, [current], { elearning: false }), [])
  }
})


test('school briefing passes every resource type to editable model rules', async () => {
  const school = {source:'elearning',accountId:'school',method:'fetch',tool:'mcp__elearning__fetch',arguments:{}}
  const rows = ['assignment','announcement','grade','file','assignment'].map((kind,id) => ({source_id:String(id),payload:{resource_type:kind}}))
  const ctx = {tools:{execute:async () => output({source_items:rows,next_offset:null,cursors:{elearning_state:'checkpoint'}})}}
  const page = await readBriefingSourcePage(ctx,school,options)
  assert.deepEqual(page.source_items,rows)
  assert.deepEqual(page.cursors,{elearning_state:'checkpoint'})
})

test('briefing readiness distinguishes configured failures from disabled sources', async () => {
  const { briefingReadiness } = await import('../../packages/dsh-alcor-secretary/src/briefing-source-selection.js')
  const local = { source: 'alcor_tasks', accountId: 'local', label: '事务' }
  const mail = { source: 'email', accountId: 'configured', label: '邮件' }
  const result = briefingReadiness({
    saved: [local],
    catalog: { sources: [local], connections: [
      { package: '@starpickerr/dsh-email', status: 'disconnected' },
      { package: '@starpickerr/dsh-fudan-elearning', status: 'disconnected' },
    ] },
    retained: [local, mail],
    groups: { alcor_tasks: true, email: true, elearning: false },
  })
  assert.deepEqual(result, { available: ['事务'], missing: ['Email'] })
})

test('built-in mock mail is scoped, independent of SMTP and cannot fall through to real MCP', async () => {
  const connection = {state:async()=>({configured:true,connected:true,accounts:[{id:'dev-local',enabled:true}]}),
    mockBriefing:()=>({source:'email',accountId:'dev-local',label:'DEV',tool:'mcp__email__fetch_messages',method:'fetch_messages',arguments:{account_id:'dev-local'}}),
    pageCall:async()=>({items:[{source_id:'demo'}]})}
  const ctx = {get:key=>key==='alcorMailConnection'?connection:null,tools:{definitions:()=>[],execute:()=>assert.fail('real MCP called')}}
  const result = await discoverBriefingSources(ctx)
  const mail = result.sources.find(s=>s.source==='email')
  assert.equal(mail?.accountId,'dev-local')
  assert.equal(effectiveBriefingSources([],result.sources,{email:false}).some(s=>s.source==='email'),false)
  assert.equal((await readBriefingSourcePage(ctx,mail,options)).items.length,1)
  await assert.rejects(readBriefingSourcePage(ctx,{...mail,accountId:'other'},options),/账号/)
  connection.mockBriefing=()=>null
  await assert.rejects(readBriefingSourcePage(ctx,mail,options),/账号/)
})

test('metadata declares filter choices, lazy directory and cursor support without automatically reading a new account', async () => {
  const calls = []
  const ctx = { get:()=>undefined, tools:{
    definitions:()=>['notes_briefing_sources','notes_briefing_fetch'].map(name=>({name})),
    execute:async ({calls:[call]})=>{
      const args = JSON.parse(call.arguments); calls.push(args)
      if (call.name.endsWith('_sources')) return output({label:'笔记',incremental:true,link_fields:['url'],sources:[
        {id:'inbox',account_id:'account-1',label:'备忘',filters:[
          {key:'folders',label:'文件夹',lazy:true,options:args.include_options?[{id:'a',label:'A'}]:[]},
          {key:'types',label:'类型',options:[{id:'todo',label:'任务'},{id:'note',label:'笔记'}]}],defaults:{types:['todo']}}
      ]})
      return output({source_id:'inbox',account_id:'account-1',items:[],next_offset:null,cursors:{last:'next'}})
    }
  } }
  const catalog = await discoverBriefingSources(ctx)
  assert.deepEqual(calls,[{}])
  const row = catalog.sources.at(-1)
  assert.deepEqual(effectiveBriefingSources([], [row]),[])
  const filters = await briefingSourceOptions(ctx,row)
  assert.equal(filters[0].options[0].id,'a')
  assert.deepEqual(calls[1],{source_id:'inbox',account_id:'account-1',include_options:true})
  const [configured] = schemas.briefingSources.parse([{...row,arguments:{...row.arguments,filters:{folders:['a'],types:['todo']}}}])
  const [selected] = effectiveBriefingSources([configured],[row],{'plugin:notes':true})
  const page = await readBriefingSourcePage(ctx,selected,{...options,cursors:{last:'prev'}})
  assert.deepEqual(calls.at(-1).filters,{folders:['a'],types:['todo']})
  assert.deepEqual(calls.at(-1).cursors,{last:'prev'})
  assert.deepEqual(page.cursors,{last:'next'})
  assert.throws(()=>schemas.briefingSources.parse([{...configured,arguments:{source_id:'inbox',filters:{folders:[]}}}]))
})

test('service protocol preserves existing course access and inclusion policy, never activates a changed account', async () => {
  const { briefingSourceCards } = await import('../../packages/dsh-alcor-secretary/src/briefing-source-selection.js')
  const existing = [{source:'elearning',accountId:'A',tool:'mcp__elearning__fetch',method:'fetch',arguments:{course_ids:['1','2']}}]
  const legacyPolicy={grade:'published',course_grade:'exclude'}
  let enabled=true,account='A',failed=false
  const service={
    state:async()=>({configured:true,connected:true}),
    briefingProvider:()=>({
      sources:async({legacy_policy})=>{
        assert.deepEqual(legacy_policy,legacyPolicy)
        if (failed) throw Error('unavailable')
        return {label:'eLearning',sources:[{id:'courses',label:'课程',account_id:account,
          filters:[{key:'course_ids',label:'课程',lazy:true},{key:'resource_types',label:'类型',options:[{id:'grade',label:'单项成绩'},{id:'course_grade',label:'课程总评'}]}],
          defaults:{course_ids:['1','3'],resource_types:['grade']}}]}
      },
    }),
  }
  const ctx={get:key=>enabled && key==='alcorElearning'?service:null,tools:{definitions:()=>[]}}
  const discover=()=>discoverBriefingSources(ctx,{preferences:existing,legacyPolicy})
  const result=await discover()
  const [row]=effectiveBriefingSources(existing,result.sources)
  assert.deepEqual(row.arguments.filters,{course_ids:['1'],resource_types:['grade']})
  assert.equal(row.source,'elearning')
  assert.deepEqual(effectiveBriefingSources([],result.sources),[])
  account='changed'
  assert.deepEqual(effectiveBriefingSources(existing,(await discover()).sources,{elearning:true}),[])
  failed=true
  const partial=await discover()
  assert.deepEqual(partial.sources,localBriefingSources())
  assert.equal(partial.errors.length,1)
  enabled=false
  const removed=await discover()
  assert(!briefingSourceCards([],removed,existing).some(card=>card.key==='elearning'))
})

test('a provider switch cannot subscribe a changed account or reuse removed filter values', () => {
  const row = { ...source, arguments: { ...source.arguments, filters: { sections: ['today'] } } }
  const groups = { 'plugin:notes': true }
  assert.deepEqual(effectiveBriefingSources([], [row], groups), [])
  assert.deepEqual(effectiveBriefingSources([row], [{ ...row, accountId: 'other' }], groups), [])
  const provider = {source: row.source, accountId: row.accountId, filters: [{ key:'sections', options:[{id:'today'}] }]}
  assert.deepEqual(effectiveBriefingSources([row], [row], groups, [provider]), [row])
  const stale = { ...row, arguments: { ...row.arguments, filters: { sections: ['removed'] } } }
  assert.deepEqual(effectiveBriefingSources([stale], [row], groups, [provider]), [])
  assert.deepEqual(effectiveBriefingSources([row], [row], groups, [{...provider, filters:[]}]), [])
})

test('duplicate source identities and reserved school tools cannot hide a separate school or mail service', async () => {
  const calls = []
  const legacy = { source:'elearning', accountId:'school', tool:'mcp__elearning__fetch', method:'fetch', arguments:{} }
  const school = { briefingSource:async()=>legacy, state:async()=>({configured:true,connected:true}) }
  const mail = { state:async()=>({configured:true,connected:true}) }
  const ctx = {
    get: name => ({ alcorElearning:school, alcorMailConnection:mail })[name],
    tools: {
      definitions: () => ['duplicate_briefing_sources', 'duplicate_briefing_fetch', 'elearning_briefing_sources',
        'elearning_briefing_fetch', 'email_briefing_sources', 'email_briefing_fetch',
        'mcp__elearning__fetch', 'mcp__email__list_sources', 'mcp__email__fetch_messages'].map(name=>({name})),
      execute: async ({calls:[call]}) => {
        calls.push(call.name)
        if (call.name==='mcp__email__list_sources') return output([{source:'email',account_id:'inbox',mailbox_id:'first'}])
        const item = { id:'feeds', account_id:'home', label:'Feeds' }
        return output({sources:call.name.startsWith('duplicate') ? [item,item] : [item]})
      },
    },
  }
  const catalog = await discoverBriefingSources(ctx)
  assert.ok(!calls.includes('elearning_briefing_sources'))
  assert.ok(catalog.sources.some(row=>row.source==='elearning' && row.accountId==='school'))
  assert.equal(catalog.connections.find(row=>row.label==='邮件')?.status, 'ready')
  assert.ok(catalog.sources.some(row=>row.source==='plugin:email:feeds'))
  assert.ok(!catalog.sources.some(row=>row.source.startsWith('plugin:duplicate:')))
  assert.equal(catalog.errors.length,1)
})
