import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../examples/briefing-notes/index.mjs'
import { discoverBriefingSources, effectiveBriefingSources, readBriefingSourcePage } from '../../packages/dsh-alcor-organizer/src/briefing-sources.js'
import { briefingSourceCards, sourceSwitchRequest } from '../../packages/dsh-alcor-secretary/src/briefing-source-selection.js'

for (const api of ['definitions', 'getAll']) test(api + ' · a standalone DSH example can be discovered, selected, paged and withdrawn without a built-in adapter', async () => {
  const tools = new Map(), calls = []
  const ctx = { get: () => undefined, tools: {
    register: definition => tools.set(definition.name, definition),
    [api]: () => Array.from(tools.values()),
    execute: async ({calls:[call], signal}) => {
      calls.push(call.name)
      const value = await tools.get(call.name).execute(JSON.parse(call.arguments), { signal })
      return { results: [{ result: { value } }] }
    },
  } }
  const since = new Date(Date.now() - 60000).toISOString()
  apply(ctx)
  const catalog = await discoverBriefingSources(ctx)
  assert.deepEqual(calls, ['example_notes_briefing_sources'])
  assert.deepEqual(catalog.errors, [])
  const card = briefingSourceCards([],catalog).find(item => item.title === '示例笔记')
  assert.ok(card)
  const activate = sourceSwitchRequest(card, true, {groups:{},retained:[],catalog})
  const select = (prefs, groups) => effectiveBriefingSources(prefs,catalog.sources,groups,catalog.providers)
  assert.deepEqual(select([],{}), [])
  const [row] = select(activate.sources, activate.groups)
  assert.equal(row.accountId, 'demo-account')
  const window = { since, until:new Date().toISOString(), cursors:{}, offset:0, signal:new AbortController().signal }
  const first = await readBriefingSourcePage(ctx,row,window)
  assert.deepEqual(first.items.map(item=>item.source_id),['note-1'])
  assert.deepEqual((await readBriefingSourcePage(ctx,row,{...window,cursors:first.cursors})).items,[])
  const fetch = tools.get(row.tool).execute
  const args = { source_id:'notes', account_id:row.accountId, since, until:window.until, offset:0, limit:1,
    filters:{folders:['work','study']} }
  const page = await fetch(args,{})
  assert.equal(page.next_offset,1)
  const last = await fetch({...args,offset:page.next_offset},{})
  assert.equal(last.next_offset,null)
  assert.deepEqual(last.items.map(item=>item.source_id),['note-2'])
  await assert.rejects(fetch({...args,account_id:'other'},{}))
  await assert.rejects(fetch({...args,filters:{folders:[]}},{}))
  await assert.rejects(fetch(args,{agent:{}}))
  const off = sourceSwitchRequest(card,false,{ groups:activate.groups,retained:activate.sources,catalog })
  assert.deepEqual(select(activate.sources,off.groups),[])
  tools.clear()
  const removed = await discoverBriefingSources(ctx)
  assert.deepEqual(effectiveBriefingSources(activate.sources,removed.sources,activate.groups,removed.providers),[])
  assert.ok(!briefingSourceCards([],removed,activate.sources).some(item=>item.key===card.key))
})
